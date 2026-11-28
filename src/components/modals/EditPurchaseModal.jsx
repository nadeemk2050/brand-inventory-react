import { useState, useEffect } from "react";
import { useData } from "../../context/DataContext";
import { useAuth } from "../../context/AuthContext";
import { useMessageBox } from "../../context/MessageBoxContext";
import { doc, runTransaction } from "firebase/firestore";
import { db } from "../../firebase";
import { FaCalendarAlt, FaTag, FaPlus, FaTimes, FaSave } from "react-icons/fa";
import SearchableSelect from "../SearchableSelect";

function ordinalSuffix(i) {
    const j = i % 10, k = i % 100;
    if (j === 1 && k !== 11) return i + "st";
    if (j === 2 && k !== 12) return i + "nd";
    if (j === 3 && k !== 13) return i + "rd";
    return i + "th";
}

export default function EditPurchaseModal({ isOpen, onClose, invoiceToEdit, onAddNewProduct, isReadOnly = false }) {
    const { products, appId, dataScopeId, ownerId } = useData();
    const { currentUser, userProfile } = useAuth();
    const { showMessageBox } = useMessageBox();

    const [date, setDate] = useState("");
    const [refNo, setRefNo] = useState("");
    const [narration, setNarration] = useState("");
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(false);

    const targetScope = dataScopeId || ownerId || currentUser?.uid;

    useEffect(() => {
        if (invoiceToEdit) {
            setDate(invoiceToEdit.date);
            setRefNo(invoiceToEdit.refNo);
            setNarration(invoiceToEdit.narration || "");
            setItems(invoiceToEdit.items.map(item => ({ ...item, key: Math.random() })));
        }
    }, [invoiceToEdit]);

    if (!isOpen || !invoiceToEdit) return null;

    const totalQuantity = items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);

    function handleAddItem() {
        setItems([...items, { productId: "", quantity: 1, key: Math.random() }]);
    }

    function handleRemoveItem(index) {
        setItems(items.filter((_, i) => i !== index));
    }

    function handleItemChange(index, field, value) {
        const newItems = [...items];
        newItems[index][field] = value;
        setItems(newItems);
    }

    async function handleSave() {
        if (!currentUser) return showMessageBox("Authentication Required", "Please log in.");

        // Validation
        if (!date || !refNo) return showMessageBox("Input Error", "Date and Reference No. are required.");
        if (items.some(i => !i.productId || i.quantity <= 0)) return showMessageBox("Input Error", "Invalid items.");

        setLoading(true);

        try {
            await runTransaction(db, async (transaction) => {
                // Map of productId -> netChange (new - old)
                const productChanges = {};

                // Subtract old items (reverse purchase = decrease stock)
                invoiceToEdit.items.forEach(item => {
                    productChanges[item.productId] = (productChanges[item.productId] || 0) - item.quantity;
                });

                // Add new items (new purchase = increase stock)
                items.forEach(item => {
                    productChanges[item.productId] = (productChanges[item.productId] || 0) + Number(item.quantity);
                });

                // Read all affected products
                for (const productId of Object.keys(productChanges)) {
                    const productRef = doc(db, `artifacts/${appId}/users/${targetScope}/products`, productId);
                    const productDoc = await transaction.get(productRef);
                    if (!productDoc.exists()) throw new Error(`Product ${productId} not found.`);

                    const currentStock = productDoc.data().stock;
                    const newStock = currentStock + productChanges[productId];

                    if (newStock < 0) throw new Error(`Stock would become negative for product ${productId}`);

                    transaction.update(productRef, { stock: newStock });
                }

                const auditUserName = (userProfile?.name && userProfile.name.trim() !== "")
                    ? userProfile.name
                    : (currentUser.displayName || currentUser.email);

                // Update invoice
                const invoiceRef = doc(db, `artifacts/${appId}/users/${targetScope}/purchaseInvoices`, invoiceToEdit.id);
                const currentEditCount = (invoiceToEdit.editCount || 0) + 1;

                transaction.update(invoiceRef, {
                    items: items.map(item => ({ productId: item.productId, quantity: Number(item.quantity) })),
                    date,
                    refNo,
                    narration,
                    lastEditedBy: auditUserName,
                    editCount: currentEditCount,
                    status: currentEditCount === 1 ? 'Edited' : `${ordinalSuffix(currentEditCount)} Time Edited`,
                    timestamp: new Date().toISOString()
                });
            });

            showMessageBox("Success", "Purchase Invoice updated successfully!");
            onClose();
        } catch (error) {
            showMessageBox("Error", "Failed to update invoice: " + error.message);
        } finally {
            setLoading(false);
        }
    }

    async function handleDelete() {
        if (!currentUser) return showMessageBox("Authentication Required", "Please log in.");

        showMessageBox("Confirm Deletion", "Are you sure? This will reverse stock changes.", "confirm", async () => {
            setLoading(true);
            try {
                await runTransaction(db, async (transaction) => {
                    // Combine rows that reference the same product so the reversal
                    // is applied once per product instead of once per row
                    const quantitiesToReverse = new Map();
                    invoiceToEdit.items.forEach(item => {
                        const qty = Number(item.quantity) || 0;
                        quantitiesToReverse.set(item.productId, (quantitiesToReverse.get(item.productId) || 0) + qty);
                    });

                    const productReads = [];
                    for (const [productId, quantity] of quantitiesToReverse) {
                        productReads.push({
                            ref: doc(db, `artifacts/${appId}/users/${targetScope}/products`, productId),
                            quantity
                        });
                    }

                    const productDocs = await Promise.all(productReads.map(p => transaction.get(p.ref)));

                    productDocs.forEach((docSnap, index) => {
                        if (docSnap.exists()) {
                            const currentStock = Number(docSnap.data().stock) || 0;
                            transaction.update(productReads[index].ref, { stock: currentStock - productReads[index].quantity });
                        }
                    });
                    const invoiceRef = doc(db, `artifacts/${appId}/users/${targetScope}/purchaseInvoices`, invoiceToEdit.id);
                    transaction.delete(invoiceRef);
                });
                showMessageBox("Success", "Invoice deleted.");
                onClose();
            } catch (error) {
                showMessageBox("Error", error.message);
            } finally {
                setLoading(false);
            }
        }, null, true);
    }

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div
                className="modal-content txn-theme-purchase"
                onClick={e => e.stopPropagation()}
                style={{
                    width: '100%',
                    maxWidth: '760px',
                    maxHeight: '90vh',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                    padding: '18px 20px'
                }}
            >
                <button className="modal-close-btn" onClick={onClose}>&times;</button>

                <div className="txn-top-bar">
                    <h2 style={{ margin: 0, fontSize: '1.25rem', whiteSpace: 'nowrap', color: '#2c3e50' }}>
                        Purchase Invoice
                        <span className="doc-badge">{isReadOnly ? 'VIEW' : 'EDIT'}</span>
                    </h2>
                    <div className="txn-top-bar-meta">
                        {isReadOnly ? (
                            <>
                                <span className="doc-meta-item" title="Invoice date">
                                    <FaCalendarAlt size={12} /> {date || '—'}
                                </span>
                                <span className="doc-meta-item" title="Reference No.">
                                    <FaTag size={12} /> {refNo || '—'}
                                </span>
                            </>
                        ) : (
                            <>
                                <input
                                    type="date"
                                    value={date}
                                    onChange={e => setDate(e.target.value)}
                                    title="Invoice date"
                                />
                                <input
                                    type="text"
                                    value={refNo}
                                    onChange={e => setRefNo(e.target.value)}
                                    placeholder="Ref No."
                                    title="Reference No."
                                />
                            </>
                        )}
                    </div>
                </div>

                <div className="txn-items-head">
                    <span>Items <span className="txn-items-count">({items.length})</span></span>
                    <span className="txn-total-qty">Qty: <strong>{totalQuantity}</strong></span>
                </div>

                <div className="txn-item-list">
                    {items.map((item, index) => {
                        const product = products.find(p => p.id === item.productId);
                        return (
                            <div key={item.key} className="txn-item-row">
                                {isReadOnly ? (
                                    <>
                                        <span className="doc-item-name">{product ? product.name : 'Unknown Product'}</span>
                                        <span className="doc-qty-badge">{Number(item.quantity) || 0} pcs</span>
                                    </>
                                ) : (
                                    <>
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
                                        <input
                                            type="number"
                                            min="1"
                                            value={item.quantity}
                                            onChange={e => handleItemChange(index, 'quantity', e.target.value)}
                                            title="Quantity"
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
                                    </>
                                )}
                            </div>
                        );
                    })}
                </div>

                {!isReadOnly && (
                    <div style={{ marginTop: '6px' }}>
                        <button type="button" className="btn btn-secondary txn-add-item-btn" onClick={handleAddItem} title="Add item">
                            <FaPlus size={11} /> Item
                        </button>
                    </div>
                )}

                <div className="txn-bottom-bar">
                    {isReadOnly ? (
                        <div className="doc-narration">
                            <span className="doc-narration-label">Narration</span>
                            <span>{narration || '—'}</span>
                        </div>
                    ) : (
                        <>
                            <textarea
                                value={narration}
                                onChange={e => setNarration(e.target.value)}
                                placeholder="Narration (optional)"
                                rows={1}
                                className="txn-narration"
                            />
                            <button
                                className="btn btn-success txn-save-btn"
                                onClick={handleSave}
                                disabled={loading}
                                title={loading ? 'Saving...' : 'Save changes'}
                                aria-label="Save changes"
                            >
                                {loading ? '…' : <FaSave size={16} />}
                            </button>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
