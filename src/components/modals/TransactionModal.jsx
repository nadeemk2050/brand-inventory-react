import { useState } from "react";
import { useData } from "../../context/DataContext";
import { useAuth } from "../../context/AuthContext";
import { useMessageBox } from "../../context/MessageBoxContext";
import { collection, doc, runTransaction } from "firebase/firestore";
import { db } from "../../firebase";
import SearchableSelect from "../SearchableSelect";
import { FaPlus, FaTimes, FaSave } from "react-icons/fa";

export default function TransactionModal({ isOpen, onClose, type, onAddNewProduct }) {
    const { products, appId, dataScopeId, ownerId } = useData();
    const { currentUser, userProfile } = useAuth();
    const { showMessageBox } = useMessageBox();

    const [date, setDate] = useState(new Date().toISOString().split('T')[0]);
    const [refOrBuyer, setRefOrBuyer] = useState("");
    const [narration, setNarration] = useState("");
    const [items, setItems] = useState([{ productId: "", quantity: 1, key: Date.now() }]);
    const [loading, setLoading] = useState(false);

    if (!isOpen) return null;

    const targetScope = dataScopeId || ownerId || currentUser?.uid;
    const isPurchase = type === 'purchase';
    const title = isPurchase ? "Purchase" : "Sale";
    const refLabel = isPurchase ? "Reference No.:" : "Buyer Name:";
    const collectionName = isPurchase ? "purchaseInvoices" : "salesVouchers";

    function handleAddItem() {
        setItems([...items, { productId: "", quantity: 1, key: Date.now() + Math.random() }]);
    }

    function handleRemoveItem(index) {
        const newItems = items.filter((_, i) => i !== index);
        setItems(newItems);
    }

    function handleItemChange(index, field, value) {
        const newItems = [...items];
        newItems[index][field] = value;
        setItems(newItems);
    }

    const totalQuantity = items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);

    async function handleSubmit(e) {
        e.preventDefault();
        if (!currentUser) return showMessageBox("Authentication Required", "Please log in.");

        if (!refOrBuyer.trim()) return showMessageBox("Input Error", `Please enter ${isPurchase ? "Reference No." : "Buyer Name"}.`);
        if (items.some(item => !item.productId || item.quantity <= 0)) {
            return showMessageBox("Input Error", "Please ensure all items have a valid product and quantity > 0.");
        }

        // Rows may reference the same product; stock must be checked against the combined quantity
        const requestedPerProduct = new Map();
        items.forEach(item => {
            const qty = Number(item.quantity) || 0;
            requestedPerProduct.set(item.productId, (requestedPerProduct.get(item.productId) || 0) + qty);
        });

        if (!isPurchase) {
            // Check stock availability
            const insufficient = [];
            requestedPerProduct.forEach((requiredQty, productId) => {
                const product = products.find(p => p.id === productId);
                const available = Number(product?.stock) || 0;
                if (!product || available < requiredQty) {
                    insufficient.push(`${product?.name || 'Unknown'} (Stock: ${available}, Req: ${requiredQty})`);
                }
            });
            if (insufficient.length > 0) {
                return showMessageBox("Insufficient Stock", "Not enough stock for:\n" + insufficient.join("\n"));
            }
        }

        setLoading(true);

        try {
            await runTransaction(db, async (transaction) => {
                // 1. Perform ALL Reads first (one read per product, with combined quantity)
                const productReads = [];
                for (const [productId, quantity] of requestedPerProduct) {
                    const productRef = doc(db, `artifacts/${appId}/users/${targetScope}/products`, productId);
                    productReads.push({ ref: productRef, productId, quantity });
                }

                const productDocs = await Promise.all(productReads.map(p => transaction.get(p.ref)));

                // 2. Perform ALL Writes
                productDocs.forEach((docSnap, index) => {
                    if (!docSnap.exists()) {
                        throw new Error(`Product ${productReads[index].productId} not found.`);
                    }

                    const currentStock = Number(docSnap.data().stock) || 0;
                    const { productId, quantity } = productReads[index];
                    const newStock = isPurchase
                        ? currentStock + quantity
                        : currentStock - quantity;

                    if (newStock < 0) {
                        throw new Error(`Stock would become negative for product ${productId}`);
                    }

                    transaction.update(productReads[index].ref, { stock: newStock });
                });

                // User name for audit log
                const auditUserName = (userProfile?.name && userProfile.name.trim() !== "")
                    ? userProfile.name
                    : (currentUser.displayName || currentUser.email);

                // Create invoice
                const nowIso = new Date().toISOString();
                const invoiceData = {
                    date,
                    [isPurchase ? 'refNo' : 'buyerName']: refOrBuyer,
                    narration,
                    items: items.map(({ productId, quantity }) => ({ productId, quantity: Number(quantity) })),
                    timestamp: nowIso,
                    // createdAt is never overwritten by edits, so the log can show when the
                    // record was added separately from its voucher date
                    createdAt: nowIso,
                    // Audit fields
                    createdBy: auditUserName,
                    lastEditedBy: auditUserName,
                    editCount: 0,
                    status: 'Created'
                };

                const newInvoiceRef = doc(collection(db, `artifacts/${appId}/users/${targetScope}/${collectionName}`));
                transaction.set(newInvoiceRef, invoiceData);
            });

            showMessageBox("Success", `${title} saved successfully!`);
            onClose();
            // Reset form
            setDate(new Date().toISOString().split('T')[0]);
            setRefOrBuyer("");
            setNarration("");
            setItems([{ productId: "", quantity: 1, key: Date.now() }]);
        } catch (error) {
            showMessageBox("Error", "Failed to save transaction: " + error.message);
        } finally {
            setLoading(false);
        }
    }

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div
                className={`modal-content ${isPurchase ? 'txn-theme-purchase' : 'txn-theme-sales'}`}
                onClick={e => e.stopPropagation()}
                style={{
                    width: '100%',
                    maxWidth: '620px',
                    maxHeight: '90vh',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                    padding: '18px 20px'
                }}
            >
                <button className="modal-close-btn" onClick={onClose}>&times;</button>
                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
                    {/* Top bar: title + date + ref */}
                    <div className="txn-top-bar">
                        <h2 style={{ margin: 0, fontSize: '1.25rem', whiteSpace: 'nowrap', color: '#2c3e50' }}>{title}</h2>
                        <div className="txn-top-bar-meta">
                            <input
                                type="date"
                                value={date}
                                onChange={e => setDate(e.target.value)}
                                title="Date"
                                required
                                style={{ padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: '6px', fontSize: '0.85rem' }}
                            />
                            <input
                                type="text"
                                value={refOrBuyer}
                                onChange={e => setRefOrBuyer(e.target.value)}
                                placeholder={isPurchase ? "Ref No." : "Buyer name"}
                                title={refLabel}
                                required
                                style={{ width: '140px', padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: '6px', fontSize: '0.85rem' }}
                            />
                        </div>
                    </div>

                    {/* Items */}
                    <div className="txn-items-head">
                        <span>Items <span className="txn-items-count">({items.length})</span></span>
                        <span className="txn-total-qty">Qty: <strong>{totalQuantity}</strong></span>
                    </div>

                    <div className="txn-item-list">
                        {items.map((item, index) => {
                            const product = products.find(p => p.id === item.productId);
                            return (
                                <div key={item.key} className="txn-item-row">
                                    <div className="txn-item-product">
                                        <SearchableSelect
                                            compact
                                            options={products}
                                            value={item.productId}
                                            onChange={(val) => handleItemChange(index, 'productId', val)}
                                            placeholder="Select Product"
                                            storageKey="recent_product_selection"
                                            onAddNew={onAddNewProduct}
                                            addNewLabel="Add Product (Ctrl+C)"
                                        />
                                    </div>
                                    {product && (
                                        <span
                                            className="txn-item-stock"
                                            title="Available stock"
                                            style={{ color: product.stock > 0 ? '#10b981' : '#ef4444' }}
                                        >
                                            {product.stock} in stock
                                        </span>
                                    )}
                                    <input
                                        type="number"
                                        min="1"
                                        value={item.quantity}
                                        onChange={e => handleItemChange(index, 'quantity', e.target.value)}
                                        title="Quantity"
                                        required
                                        className="txn-qty-input"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => handleRemoveItem(index)}
                                        title="Remove item"
                                        className="txn-remove-btn"
                                    >
                                        <FaTimes size={14} />
                                    </button>
                                </div>
                            );
                        })}
                    </div>

                    <div style={{ marginTop: '6px' }}>
                        <button
                            type="button"
                            className="btn btn-secondary txn-add-item-btn"
                            onClick={handleAddItem}
                            title="Add item"
                        >
                            <FaPlus size={11} /> Item
                        </button>
                    </div>

                    {/* Bottom bar: narration + save */}
                    <div className="txn-bottom-bar">
                        <textarea
                            value={narration}
                            onChange={e => setNarration(e.target.value)}
                            placeholder="Narration (optional)"
                            rows={1}
                            className="txn-narration"
                        />
                        <button
                            type="submit"
                            className="btn btn-success txn-save-btn"
                            disabled={loading}
                            title={loading ? 'Saving...' : 'Save'}
                            aria-label={loading ? 'Saving' : 'Save'}
                        >
                            {loading ? '…' : <FaSave size={16} />}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
