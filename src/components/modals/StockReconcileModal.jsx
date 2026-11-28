import { useMemo, useState } from "react";
import { useData } from "../../context/DataContext";
import { useAuth } from "../../context/AuthContext";
import { useMessageBox } from "../../context/MessageBoxContext";
import { doc, writeBatch, collection } from "firebase/firestore";
import { db } from "../../firebase";

// Each product performs 2 writes (stock update + audit log) and Firestore
// allows at most 500 writes per batch
const BATCH_LIMIT = 200;

function formatLocalDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

export default function StockReconcileModal({ isOpen, onClose }) {
    const { products, purchaseInvoices, salesVouchers, appId, dataScopeId, ownerId } = useData();
    const { currentUser, userProfile } = useAuth();
    const { showMessageBox } = useMessageBox();

    const [searchTerm, setSearchTerm] = useState("");
    const [selectionOverrides, setSelectionOverrides] = useState({});
    const [saving, setSaving] = useState(false);

    const targetScope = dataScopeId || ownerId || currentUser?.uid;

    const rows = useMemo(() => {
        if (!isOpen) return [];

        const purchasedByProduct = new Map();
        const soldByProduct = new Map();

        (purchaseInvoices || []).forEach(invoice => {
            (invoice.items || []).forEach(item => {
                if (!item.productId) return;
                const qty = Number(item.quantity) || 0;
                purchasedByProduct.set(item.productId, (purchasedByProduct.get(item.productId) || 0) + qty);
            });
        });

        (salesVouchers || []).forEach(voucher => {
            (voucher.items || []).forEach(item => {
                if (!item.productId) return;
                const qty = Number(item.quantity) || 0;
                soldByProduct.set(item.productId, (soldByProduct.get(item.productId) || 0) + qty);
            });
        });

        return (products || []).map(product => {
            const totalPurchased = purchasedByProduct.get(product.id) || 0;
            const totalSold = soldByProduct.get(product.id) || 0;
            const computedStock = totalPurchased - totalSold;
            const currentStock = Number(product.stock) || 0;

            return {
                id: product.id,
                name: product.name,
                totalPurchased,
                totalSold,
                computedStock,
                currentStock,
                difference: computedStock - currentStock,
                hasHistory: purchasedByProduct.has(product.id) || soldByProduct.has(product.id)
            };
        }).sort((a, b) => {
            // Products that drifted float to the top
            const aMismatch = a.difference !== 0 ? 0 : 1;
            const bMismatch = b.difference !== 0 ? 0 : 1;
            if (aMismatch !== bMismatch) return aMismatch - bMismatch;
            return a.name.localeCompare(b.name);
        });
    }, [isOpen, products, purchaseInvoices, salesVouchers]);

    const visibleRows = useMemo(() => {
        const term = searchTerm.trim().toLowerCase();
        if (!term) return rows;
        return rows.filter(row =>
            row.name.toLowerCase().includes(term) || row.id.toLowerCase().includes(term)
        );
    }, [rows, searchTerm]);

    const mismatchedRows = useMemo(() => rows.filter(row => row.difference !== 0), [rows]);
    const negativeRows = useMemo(() => rows.filter(row => row.computedStock < 0), [rows]);

    if (!isOpen) return null;

    function isSelected(row) {
        const override = selectionOverrides[row.id];
        if (override !== undefined) return override;
        // Default: everything that drifted, except products whose ledger balance is negative
        return row.difference !== 0 && row.computedStock >= 0;
    }

    function toggleRow(row) {
        setSelectionOverrides(prev => ({ ...prev, [row.id]: !isSelected(row) }));
    }

    function selectAllMismatched() {
        const next = {};
        mismatchedRows.forEach(row => { next[row.id] = row.computedStock >= 0; });
        setSelectionOverrides(next);
    }

    function clearSelection() {
        const next = {};
        rows.forEach(row => { next[row.id] = false; });
        setSelectionOverrides(next);
    }

    const selectedRows = rows.filter(row => row.difference !== 0 && isSelected(row));
    const totalAdjustment = selectedRows.reduce((sum, row) => sum + row.difference, 0);

    function handleApply() {
        if (!currentUser) return showMessageBox("Authentication Required", "Please log in.");
        if (selectedRows.length === 0) return showMessageBox("Nothing Selected", "Select at least one product to update.");
        if (!targetScope) return showMessageBox("No Data Scope", "Could not determine which company's data to update.");

        const preview = selectedRows
            .slice(0, 8)
            .map(row => `${row.name}: ${row.currentStock} \u2192 ${row.computedStock}`)
            .join("\n");
        const extra = selectedRows.length > 8 ? `\n...and ${selectedRows.length - 8} more` : "";

        showMessageBox(
            "Confirm Recalculation",
            `Stock will be overwritten from the ledger for ${selectedRows.length} product(s):\n\n${preview}${extra}`,
            'confirm',
            async () => {
                setSaving(true);
                try {
                    const auditUserName = (userProfile?.name && userProfile.name.trim() !== "")
                        ? userProfile.name
                        : (currentUser.displayName || currentUser.email || "Unknown");
                    const nowIso = new Date().toISOString();
                    const todayDate = formatLocalDate(new Date());

                    for (let i = 0; i < selectedRows.length; i += BATCH_LIMIT) {
                        const batch = writeBatch(db);
                        selectedRows.slice(i, i + BATCH_LIMIT).forEach(row => {
                            const productRef = doc(db, `artifacts/${appId}/users/${targetScope}/products`, row.id);
                            batch.update(productRef, { stock: row.computedStock });

                            // One audit entry per product so Log History shows who repaired what
                            const logRef = doc(collection(db, `artifacts/${appId}/users/${targetScope}/activityLogs`));
                            batch.set(logRef, {
                                type: 'Stock Adjustment',
                                category: 'stock-recalculation',
                                productId: row.id,
                                productName: row.name,
                                previousStock: row.currentStock,
                                newStock: row.computedStock,
                                difference: row.difference,
                                date: todayDate,
                                timestamp: nowIso,
                                createdAt: nowIso,
                                createdBy: auditUserName,
                                narration: `Stock recalculated from ledger: ${row.currentStock} \u2192 ${row.computedStock}`
                            });
                        });
                        await batch.commit();
                    }
                    setSelectionOverrides({});
                    showMessageBox(
                        "Stock Recalculated",
                        `${selectedRows.length} product(s) now match their ledger balance. Changes were recorded in Log History.`
                    );
                } catch (error) {
                    console.error(error);
                    showMessageBox("Error", "Recalculation failed: " + error.message);
                } finally {
                    setSaving(false);
                }
            }
        );
    }

    function differenceColor(difference) {
        if (difference > 0) return '#28a745';
        if (difference < 0) return '#dc3545';
        return '#888';
    }

    function rowBackground(row) {
        if (row.computedStock < 0) return '#fdecea';
        if (row.difference !== 0) return '#fff8e1';
        return 'transparent';
    }

    return (
        <div className="modal-overlay" onClick={onClose} style={{ zIndex: 1002 }}>
            <div
                className="modal-content"
                onClick={e => e.stopPropagation()}
                style={{
                    width: '100%',
                    maxWidth: '900px',
                    maxHeight: '90vh',
                    display: 'flex',
                    flexDirection: 'column',
                    padding: '24px'
                }}
            >
                <button className="modal-close-btn" onClick={onClose}>&times;</button>
                <h2 style={{ marginTop: 0 }}>Recalculate Stock</h2>

                <p style={{ margin: '0 0 12px 0', color: '#555', fontSize: '0.9em' }}>
                    Ledger stock = total purchased &minus; total sold, taken from every purchase invoice and sales voucher.
                    Your saved stock is compared against it below. Products with no history will be set to <strong>0</strong>.
                </p>

                <div style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '10px',
                    padding: '12px',
                    backgroundColor: '#e9f0f7',
                    borderRadius: '8px',
                    marginBottom: '12px',
                    fontSize: '0.9em'
                }}>
                    <span><strong>Products:</strong> {rows.length}</span>
                    <span><strong>Out of sync:</strong> <span style={{ color: mismatchedRows.length ? '#dc3545' : '#28a745' }}>{mismatchedRows.length}</span></span>
                    <span><strong>Selected:</strong> {selectedRows.length}</span>
                    <span><strong>Net adjustment:</strong> <span style={{ color: differenceColor(totalAdjustment) }}>{totalAdjustment > 0 ? `+${totalAdjustment}` : totalAdjustment}</span></span>
                </div>

                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}>
                    <input
                        type="text"
                        placeholder="Search products..."
                        value={searchTerm}
                        onChange={e => setSearchTerm(e.target.value)}
                        style={{ flex: 1, minWidth: '160px', padding: '8px' }}
                    />
                    <button className="btn btn-sm btn-secondary" onClick={selectAllMismatched} disabled={saving || mismatchedRows.length === 0}>
                        Select all
                    </button>
                    <button className="btn btn-sm btn-secondary" onClick={clearSelection} disabled={saving || rows.length === 0}>
                        Clear
                    </button>
                </div>

                <div style={{ overflow: 'auto', flex: 1, minHeight: '120px' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: '680px' }}>
                        <thead style={{ position: 'sticky', top: 0, backgroundColor: '#007bff', color: 'white', zIndex: 2 }}>
                            <tr>
                                <th style={{ padding: '10px', textAlign: 'center' }}>Fix</th>
                                <th style={{ padding: '10px', textAlign: 'left' }}>Product</th>
                                <th style={{ padding: '10px', textAlign: 'right' }}>Purchased</th>
                                <th style={{ padding: '10px', textAlign: 'right' }}>Sold</th>
                                <th style={{ padding: '10px', textAlign: 'right' }}>Ledger Stock</th>
                                <th style={{ padding: '10px', textAlign: 'right' }}>Current Stock</th>
                                <th style={{ padding: '10px', textAlign: 'right' }}>Diff</th>
                            </tr>
                        </thead>
                        <tbody>
                            {visibleRows.length === 0 ? (
                                <tr><td colSpan="7" style={{ textAlign: 'center', padding: '24px' }}>No products found.</td></tr>
                            ) : visibleRows.map(row => (
                                <tr key={row.id} style={{ borderBottom: '1px solid #eee', backgroundColor: rowBackground(row) }}>
                                    <td style={{ padding: '8px', textAlign: 'center' }}>
                                        <input
                                            type="checkbox"
                                            checked={isSelected(row)}
                                            disabled={row.difference === 0 || saving}
                                            onChange={() => toggleRow(row)}
                                            title={row.difference === 0 ? "Already matches the ledger" : "Update this product's stock"}
                                        />
                                    </td>
                                    <td style={{ padding: '10px' }}>
                                        <strong>{row.name}</strong>
                                        <div style={{ fontSize: '0.75em', color: '#777' }}>
                                            ID: {row.id}
                                            {!row.hasHistory && ' | no ledger history'}
                                        </div>
                                        {row.computedStock < 0 && (
                                            <div style={{ fontSize: '0.75em', color: '#dc3545', fontWeight: 'bold' }}>
                                                Ledger balance is negative &mdash; verify the invoices first
                                            </div>
                                        )}
                                    </td>
                                    <td style={{ padding: '10px', textAlign: 'right' }}>{row.totalPurchased}</td>
                                    <td style={{ padding: '10px', textAlign: 'right' }}>{row.totalSold}</td>
                                    <td style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold' }}>{row.computedStock}</td>
                                    <td style={{ padding: '10px', textAlign: 'right' }}>{row.currentStock}</td>
                                    <td style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', color: differenceColor(row.difference) }}>
                                        {row.difference > 0 ? `+${row.difference}` : row.difference}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>

                {negativeRows.length > 0 && (
                    <p style={{ margin: '10px 0 0 0', color: '#dc3545', fontSize: '0.85em' }}>
                        {negativeRows.length} product(s) have a negative ledger balance and are not selected by default.
                    </p>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '16px', flexWrap: 'wrap' }}>
                    <button className="btn btn-secondary" onClick={onClose} disabled={saving}>
                        Cancel
                    </button>
                    <button className="btn btn-success" onClick={handleApply} disabled={saving || selectedRows.length === 0}>
                        {saving ? 'Recalculating...' : `Recalculate ${selectedRows.length} Product(s)`}
                    </button>
                </div>
            </div>
        </div>
    );
}
