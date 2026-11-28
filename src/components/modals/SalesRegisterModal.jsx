import { useState, useMemo, useEffect } from "react";
import { useData } from "../../context/DataContext";
import { useAuth } from "../../context/AuthContext";
import { useMessageBox } from "../../context/MessageBoxContext";
import { FaEdit, FaTrash, FaSearch, FaArrowLeft, FaArrowRight, FaAngleDoubleLeft, FaAngleDoubleRight, FaCalendarAlt, FaFileInvoice } from "react-icons/fa";
import { doc, runTransaction } from "firebase/firestore";
import { db } from "../../firebase";
import DateFilterModal from "./DateFilterModal";

export default function SalesRegisterModal({ isOpen, onClose, onEditVoucher, onViewVoucher }) {
    const { salesVouchers, products, appId, dataScopeId, ownerId } = useData();
    const { currentUser } = useAuth();
    const { showMessageBox } = useMessageBox();
    const [searchTerm, setSearchTerm] = useState("");
    const [isSearchOpen, setIsSearchOpen] = useState(false);
    const [isDetailedView, setIsDetailedView] = useState(false);
    const [sortConfig, setSortConfig] = useState({ key: 'date', direction: 'desc' });
    const [currentPage, setCurrentPage] = useState(1);
    const itemsPerPage = 15;

    const [dateFilter, setDateFilter] = useState({ type: 'all', value: null });
    const [activeDateModal, setActiveDateModal] = useState(null);
    const [showDateMenu, setShowDateMenu] = useState(false);

    const targetScope = dataScopeId || ownerId || currentUser?.uid;

    // Reset page when filter/sort changes
    useEffect(() => {
        setCurrentPage(1);
    }, [searchTerm, sortConfig, dateFilter]);

    useEffect(() => {
        function handleKeyDown(e) {
            if (e.key === 'F2') {
                if (e.altKey) {
                    setActiveDateModal('range');
                } else {
                    setActiveDateModal('single');
                }
                e.preventDefault();
            }
        }
        if (isOpen) {
            window.addEventListener('keydown', handleKeyDown);
            document.body.style.overflow = 'hidden';
        }
        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            document.body.style.overflow = 'unset';
        };
    }, [isOpen]);

    const handleSort = (key) => {
        setSortConfig(prev => ({
            key,
            direction: prev.key === key && prev.direction === 'asc' ? 'desc' : 'asc'
        }));
    };

    const filteredVouchers = useMemo(() => {
        if (!isOpen) return [];
        let filtered = salesVouchers.filter(v =>
            (v.date && v.date.includes(searchTerm)) ||
            (v.buyerName && v.buyerName.toLowerCase().includes(searchTerm.toLowerCase()))
        );

        const today = new Date().toISOString().split('T')[0];
        if (dateFilter.type === 'today') {
            filtered = filtered.filter(v => v.date && v.date.startsWith(today));
        } else if (dateFilter.type === 'single') {
            filtered = filtered.filter(v => v.date && v.date.startsWith(dateFilter.value));
        } else if (dateFilter.type === 'range') {
            const start = dateFilter.value.start;
            const end = dateFilter.value.end;
            filtered = filtered.filter(v => {
                const d = v.date ? v.date.split('T')[0] : "";
                return d >= start && d <= end;
            });
        }

        filtered.sort((a, b) => {
            let valA = a[sortConfig.key];
            let valB = b[sortConfig.key];

            if (sortConfig.key === 'date') {
                valA = new Date(a.date || a.timestamp);
                valB = new Date(b.date || b.timestamp);
            } else if (sortConfig.key === 'buyerName') {
                valA = (valA || "").toLowerCase();
                valB = (valB || "").toLowerCase();
            }

            if (valA < valB) return sortConfig.direction === 'asc' ? -1 : 1;
            if (valA > valB) return sortConfig.direction === 'asc' ? 1 : -1;
            return 0;
        });

        return filtered;
    }, [salesVouchers, searchTerm, isOpen, sortConfig, dateFilter]);

    const totalQuantity = useMemo(() => {
        return filteredVouchers.reduce((total, v) => {
            const items = v.items || [];
            const voucherQty = items.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0);
            return total + voucherQty;
        }, 0);
    }, [filteredVouchers]);

    if (!isOpen) return null;

    async function handleDelete(voucher) {
        if (!currentUser) return;

        showMessageBox(
            "Confirm Delete",
            "Are you sure you want to delete this sales voucher? This will INCREASE the stock (reversal).",
            'confirm',
            async () => {
                try {
                    await runTransaction(db, async (transaction) => {
                        const voucherRef = doc(db, `artifacts/${appId}/users/${targetScope}/salesVouchers`, voucher.id);

                        // 1. Combine rows per product so duplicate lines do not overwrite each other
                        const quantitiesByProduct = new Map();
                        for (const item of voucher.items) {
                            if (!item.productId) continue;
                            const qty = Number(item.quantity) || 0;
                            quantitiesByProduct.set(item.productId, (quantitiesByProduct.get(item.productId) || 0) + qty);
                        }

                        const productReads = [];
                        for (const [productId, quantity] of quantitiesByProduct) {
                            const productRef = doc(db, `artifacts/${appId}/users/${targetScope}/products`, productId);
                            productReads.push({ ref: productRef, quantity });
                        }

                        // 2. Perform Reads
                        const productDocs = await Promise.all(productReads.map(p => transaction.get(p.ref)));

                        // 3. Perform Writes (Stock Updates: Sales Delete = Increase Stock)
                        productDocs.forEach((docSnap, index) => {
                            if (docSnap.exists()) {
                                const currentStock = Number(docSnap.data().stock) || 0;
                                transaction.update(productReads[index].ref, { stock: currentStock + productReads[index].quantity });
                            }
                        });

                        // 4. Delete the voucher
                        transaction.delete(voucherRef);
                    });
                    showMessageBox("Success", "Voucher deleted and stock updated.");
                } catch (err) {
                    console.error(err);
                    showMessageBox("Error", "Failed to delete: " + err.message);
                }
            },
            null,
            true,
            "abcd"
        );
    }

    return (
        <div className="modal-overlay" onClick={onClose} style={{ alignItems: 'flex-start' }}>
            <div className="modal-content sales-register" onClick={e => { e.stopPropagation(); setShowDateMenu(false); }} style={{
                width: '100vw',
                height: '100vh',
                maxWidth: 'none',
                maxHeight: 'none',
                borderRadius: 0,
                display: 'flex',
                flexDirection: 'column',
                margin: 0
            }}>
                <button className="modal-close-btn" onClick={onClose}>&times;</button>

                <div className="sr-header">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                        <h2 className="sr-title">
                            <FaFileInvoice size={20} /> Sales Register
                        </h2>
                        {dateFilter.type !== 'all' && (
                            <span className="sr-date-scope">
                                {dateFilter.type === 'today' ? 'Today' : (dateFilter.type === 'single' ? dateFilter.value : `${dateFilter.value?.start} to ${dateFilter.value?.end}`)}
                            </span>
                        )}
                        <span className="sr-total-pill">Total Qty: {totalQuantity}</span>
                    </div>

                    <div className="controls-row" style={{ display: 'flex', gap: '15px', alignItems: 'center' }}>
                        {/* Date Filter */}
                        <div style={{ position: 'relative' }}>
                            <button
                                onClick={(e) => { e.stopPropagation(); setShowDateMenu(!showDateMenu); }}
                                className="icon-btn"
                                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#555', padding: '8px', display: 'flex', alignItems: 'center', gap: '5px', fontSize: '1.2em' }}
                                title="Date Filter"
                            >
                                <FaCalendarAlt size={18} />
                            </button>
                            {showDateMenu && (
                                <div style={{
                                    position: 'absolute', top: '100%', right: 0, marginTop: '5px',
                                    backgroundColor: 'white', border: '1px solid #ddd', borderRadius: '5px',
                                    boxShadow: '0 4px 10px rgba(0,0,0,0.1)', zIndex: 1000, width: '200px',
                                    textAlign: 'left', fontSize: '1rem', color: '#333'
                                }}>
                                    <div
                                        onClick={(e) => { e.stopPropagation(); setDateFilter({ type: 'today', value: null }); setShowDateMenu(false); }}
                                        style={{ padding: '10px 15px', cursor: 'pointer', borderBottom: '1px solid #eee' }}
                                    >
                                        Today
                                    </div>
                                    <div
                                        onClick={(e) => { e.stopPropagation(); setActiveDateModal('single'); setShowDateMenu(false); }}
                                        style={{ padding: '10px 15px', cursor: 'pointer', borderBottom: '1px solid #eee' }}
                                    >
                                        Change Date (F2)
                                    </div>
                                    <div
                                        onClick={(e) => { e.stopPropagation(); setActiveDateModal('range'); setShowDateMenu(false); }}
                                        style={{ padding: '10px 15px', cursor: 'pointer' }}
                                    >
                                        Change Period (Alt+F2)
                                    </div>
                                    <div
                                        onClick={(e) => { e.stopPropagation(); setDateFilter({ type: 'all', value: null }); setShowDateMenu(false); }}
                                        style={{ padding: '10px 15px', cursor: 'pointer', borderTop: '1px solid #eee', color: '#007bff' }}
                                    >
                                        Show All
                                    </div>
                                </div>
                            )}
                        </div>

                        <div className="search-box-container" style={{ display: 'flex', alignItems: 'center' }}>
                            {!isSearchOpen ? (
                                <button
                                    onClick={() => setIsSearchOpen(true)}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#555', padding: '8px' }}
                                    title="Search"
                                >
                                    <FaSearch size={18} />
                                </button>
                            ) : (
                                <div className="search-box" style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                                    <FaSearch style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: '#888' }} />
                                    <input
                                        autoFocus
                                        type="text"
                                        placeholder="Search..."
                                        value={searchTerm}
                                        onChange={e => setSearchTerm(e.target.value)}
                                        onBlur={() => !searchTerm && setIsSearchOpen(false)}
                                        style={{
                                            paddingLeft: '35px',
                                            paddingRight: '30px',
                                            width: '220px',
                                            paddingTop: '8px',
                                            paddingBottom: '8px',
                                            border: '1px solid #ccc',
                                            borderRadius: '20px',
                                            outline: 'none'
                                        }}
                                    />
                                    <button
                                        onClick={() => { setSearchTerm(''); setIsSearchOpen(false); }}
                                        style={{
                                            position: 'absolute',
                                            right: '8px',
                                            top: '50%',
                                            transform: 'translateY(-50%)',
                                            background: 'none',
                                            border: 'none',
                                            cursor: 'pointer',
                                            color: '#999',
                                            fontSize: '16px'
                                        }}
                                    >
                                        &times;
                                    </button>
                                </div>
                            )}
                        </div>

                        <span
                            onClick={() => setIsDetailedView(prev => !prev)}
                            style={{
                                cursor: 'pointer',
                                color: '#007bff',
                                fontWeight: '500',
                                marginLeft: '10px',
                                fontSize: '0.95em',
                                textDecoration: 'none',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '5px'
                            }}
                            title="Toggle Detailed View (F2)"
                        >
                            Detailed
                        </span>
                    </div>
                </div>

                <div className="sr-table-wrap">
                    <table className="sr-table">
                        <thead className="sr-thead">
                            <tr>
                                <th className="sr-th sr-th-sort" onClick={() => handleSort('date')}>
                                    Date {sortConfig.key === 'date' ? (sortConfig.direction === 'asc' ? '▲' : '▼') : ''}
                                </th>
                                <th className="sr-th sr-th-sort" onClick={() => handleSort('buyerName')}>
                                    Buyer Name {sortConfig.key === 'buyerName' ? (sortConfig.direction === 'asc' ? '▲' : '▼') : ''}
                                </th>
                                <th className="sr-th sr-th-right">Total Qty</th>
                                <th className="sr-th sr-th-center">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filteredVouchers.length > 0 ? (
                                filteredVouchers
                                    .slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage)
                                    .map(v => (
                                        <ViewRow
                                            key={v.id}
                                            v={v}
                                            isDetailedView={isDetailedView}
                                            products={products}
                                            onViewVoucher={onViewVoucher}
                                            onEditVoucher={onEditVoucher}
                                            handleDelete={handleDelete}
                                            onClose={onClose}
                                            showMessageBox={showMessageBox}
                                        />
                                    ))
                            ) : (
                                <tr>
                                    <td colSpan="4" style={{ textAlign: 'center', padding: '20px', color: '#888' }}>
                                        No sales vouchers found.
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>

                {filteredVouchers.length > 0 && (
                    <div className="pagination-controls">
                        <button
                            className="pagination-btn"
                            disabled={currentPage === 1}
                            onClick={() => setCurrentPage(1)}
                            title="First Page"
                        >
                            <FaAngleDoubleLeft size={12} />
                        </button>
                        <button
                            className="pagination-btn"
                            disabled={currentPage === 1}
                            onClick={() => setCurrentPage(c => c - 1)}
                            title="Previous Page"
                        >
                            <FaArrowLeft size={12} />
                        </button>
                        <span className="pagination-info">Page {currentPage} of {Math.ceil(filteredVouchers.length / itemsPerPage)}</span>
                        <button
                            className="pagination-btn"
                            disabled={currentPage === Math.ceil(filteredVouchers.length / itemsPerPage)}
                            onClick={() => setCurrentPage(c => c + 1)}
                            title="Next Page"
                        >
                            <FaArrowRight size={12} />
                        </button>
                        <button
                            className="pagination-btn"
                            disabled={currentPage === Math.ceil(filteredVouchers.length / itemsPerPage)}
                            onClick={() => setCurrentPage(Math.ceil(filteredVouchers.length / itemsPerPage))}
                            title="Last Page"
                        >
                            <FaAngleDoubleRight size={12} />
                        </button>
                    </div>
                )}
                <DateFilterModal
                    isOpen={!!activeDateModal}
                    onClose={() => setActiveDateModal(null)}
                    mode={activeDateModal}
                    onApply={(filter) => {
                        setDateFilter({ type: filter.type, value: filter.type === 'single' ? filter.date : { start: filter.start, end: filter.end } });
                        setActiveDateModal(null);
                    }}
                />
            </div>
        </div>
    );
}

function ViewRow({ v, isDetailedView, products, onViewVoucher, onEditVoucher, handleDelete, onClose, showMessageBox }) {
    return (
        <>
            <tr className={`sr-row${isDetailedView ? ' sr-row-detailed' : ''}`} onClick={() => onViewVoucher(v)}>
                <td className="sr-td sr-td-date">{v.date}</td>
                <td className="sr-td sr-td-buyer">{v.buyerName}</td>
                <td className="sr-td sr-td-qty">
                    {v.items ? v.items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0) : 0}
                </td>
                <td className="sr-td sr-td-actions">
                    <div className="sr-actions">
                        <button
                            className="sr-action-btn"
                            onClick={(e) => {
                                e.stopPropagation();
                                showMessageBox(
                                    "Confirm Edit",
                                    "Enter password to edit this voucher.",
                                    'confirm',
                                    () => {
                                        onClose();
                                        onEditVoucher(v);
                                    },
                                    null,
                                    true,
                                    "abcd"
                                );
                            }}
                            title="Edit"
                        >
                            <FaEdit size={15} />
                        </button>
                        <button
                            className="sr-action-btn sr-action-danger"
                            onClick={(e) => { e.stopPropagation(); handleDelete(v); }}
                            title="Remove"
                        >
                            <FaTrash size={15} />
                        </button>
                    </div>
                </td>
            </tr>
            {isDetailedView && v.items && v.items.length > 0 && (
                <tr className="sr-detail-row" onClick={() => onViewVoucher(v)}>
                    <td colSpan="4" className="sr-detail-cell">
                        <div className="sr-detail-list">
                            {v.items.map((item, idx) => {
                                const product = products.find(p => p.id === item.productId);
                                return (
                                    <div key={idx} className="sr-detail-item">
                                        <span className="sr-detail-name">{product ? product.name : "Unknown Product"}</span>
                                        <span className="sr-detail-qty">{item.quantity} pcs</span>
                                    </div>
                                );
                            })}
                        </div>
                    </td>
                </tr>
            )}
        </>
    );
}
