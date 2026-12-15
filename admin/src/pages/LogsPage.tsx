import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, MoreVertical, Search, Trash2, X } from 'lucide-react';
import { AdminModal } from '../components/AdminModal';
import { apiRequest, getCachedApiResponse } from '../lib/api';
import { startVisiblePolling } from '../lib/visiblePolling';
import type { OrderTransactionItem } from '../types';

type LogFilter = 'All' | OrderTransactionItem['status'];

interface LogRow {
  id: string;
  source: OrderTransactionItem['source'];
  referenceCode: string;
  customerName: string;
  orderItem: string;
  quantity: number;
  totalPrice: number | null;
  orderDate: string;
  status: OrderTransactionItem['status'];
}

function formatLogDate(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(parsed);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function formatSource(source: OrderTransactionItem['source']): string {
  if (source === 'walk-in') return 'Walk-in';
  if (source === 'historical') return 'Historical';
  if (source === 'legacy') return 'Legacy record';
  return 'Online';
}

function formatStatus(status: OrderTransactionItem['status']): string {
  if (status === 'Completed') return 'Done';
  if (status === 'Cancelled') return 'Canceled';
  return status;
}

function statusClass(status: OrderTransactionItem['status']): string {
  if (status === 'Completed') return 'bg-[#EAF5EC] text-[#356348]';
  if (status === 'Cancelled') return 'bg-[#FFF0EA] text-[#A63A27]';
  if (status === 'In Progress') return 'bg-[#DCEAF5] text-[#3D6788]';
  return 'bg-[#FCEBC5] text-[#896613]';
}

export function LogsPage() {
  const requestPath = '/api/admin/order-transactions?status=All';
  const [transactions, setTransactions] = useState<OrderTransactionItem[]>(
    () => getCachedApiResponse<{ transactions: OrderTransactionItem[] }>(requestPath)?.transactions ?? [],
  );
  const [filter, setFilter] = useState<LogFilter>('All');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(() => !getCachedApiResponse(requestPath));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [openActionId, setOpenActionId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LogRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const result = await apiRequest<{ transactions: OrderTransactionItem[] }>(requestPath);
      setTransactions(result.transactions);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load order history.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLogs();
    return startVisiblePolling(() => loadLogs(), 15_000);
  }, [loadLogs]);

  const allLogs = useMemo<LogRow[]>(() => transactions
    .map((item) => ({
      id: item.id,
      source: item.source,
      referenceCode: item.referenceCode,
      customerName: item.customerName,
      orderItem: item.orderItem,
      quantity: item.quantity,
      totalPrice: item.totalAmount,
      orderDate: formatLogDate(item.orderDate),
      status: item.status,
    })), [transactions]);

  const filteredLogs = useMemo(() => {
    const query = search.trim().toLowerCase();
    return allLogs.filter((row) => {
      if (filter !== 'All' && row.status !== filter) return false;
      if (!query) return true;
      return `${row.referenceCode} ${row.customerName} ${row.orderItem} ${formatSource(row.source)}`.toLowerCase().includes(query);
    });
  }, [allLogs, filter, search]);

  const pageSize = 15;
  const totalPages = Math.max(1, Math.ceil(filteredLogs.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedLogs = useMemo(
    () => filteredLogs.slice((safePage - 1) * pageSize, safePage * pageSize),
    [filteredLogs, safePage],
  );

  async function confirmDelete() {
    if (!deleteTarget || deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    setError(null);
    try {
      await apiRequest(`/api/admin/order-transactions/${encodeURIComponent(deleteTarget.id)}`, { method: 'DELETE' });
      setTransactions((current) => current.filter((item) => item.id !== deleteTarget.id));
      setNotice(`Deleted ${deleteTarget.referenceCode}. Dashboard and customer summaries will refresh from the updated order records.`);
      setDeleteTarget(null);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Unable to delete this transaction.');
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  }

  const exportCsv = () => {
    const csvCell = (value: string | number) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const header = ['Name', 'Order Item', 'Quantity', 'Total Price', 'Order Date', 'Status', 'Source', 'Reference'];
    const lines = [
      header.map(csvCell).join(','),
      ...filteredLogs.map((row) => [
        row.customerName,
        row.orderItem,
        row.quantity,
        row.totalPrice ?? '',
        row.orderDate,
        formatStatus(row.status),
        formatSource(row.source),
        row.referenceCode,
      ].map(csvCell).join(',')),
    ];
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `order-logs_${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="w-full space-y-5">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          disabled={filteredLogs.length === 0}
          onClick={exportCsv}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[#DCE8ED] bg-white px-4 text-sm font-semibold text-[#536F79] hover:bg-[#F5FAFC] disabled:opacity-50"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          Export CSV
        </button>
      </div>

      {notice && <div role="status" className="flex items-start justify-between gap-3 rounded-xl border border-[#B9E5C8] bg-[#F0FBF4] px-4 py-3 text-sm text-[#176B38]"><span>{notice}</span><button type="button" onClick={() => setNotice(null)} aria-label="Dismiss notification" className="shrink-0 rounded p-1 hover:bg-white/70"><X className="h-4 w-4" /></button></div>}

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#B91C1C]">
          <span>{error}</span>
          <button type="button" onClick={() => void loadLogs()} className="min-h-10 rounded-lg border border-[#FCA5A5] bg-white px-3 font-semibold text-[#991B1B]">Retry</button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter logs">
          {([
            { id: 'All', label: 'All logs' },
            { id: 'Pending', label: 'Pending' },
            { id: 'In Progress', label: 'In progress' },
            { id: 'Completed', label: 'Completed' },
            { id: 'Cancelled', label: 'Canceled' },
          ] as const).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => { setFilter(tab.id); setPage(1); }}
                className={`min-h-10 rounded-full border px-4 text-xs font-semibold transition-colors ${active ? 'border-[#0799bf] bg-[#E4F8FC] text-[#087fa1]' : 'border-[#DCE8ED] bg-white text-[#667982] hover:bg-[#F5FAFC]'}`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#858585]" aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(event) => { setSearch(event.target.value); setPage(1); }}
            placeholder="Search name or order item..."
            aria-label="Search logs"
            className="h-10 w-full rounded-xl border border-[#DCE8ED] bg-white pl-10 pr-4 text-sm text-[#151515]"
          />
        </div>
      </div>

      <div className="w-full overflow-x-auto rounded-2xl border border-[#DCE8ED] bg-white">
        <table className="w-full min-w-[820px] text-left text-sm">
          <thead className="border-b border-[#DCE8ED] bg-[#F5FAFC] text-xs font-semibold text-[#667982]">
            <tr>
              <th className="px-4 py-3.5">Name</th>
              <th className="px-4 py-3.5">Order item</th>
              <th className="px-4 py-3.5">Quantity</th>
              <th className="px-4 py-3.5">Total price</th>
              <th className="px-4 py-3.5">Order date</th>
              <th className="px-4 py-3.5">Status</th>
              <th className="px-4 py-3.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#F0F4F6]">
            {loading && allLogs.length === 0 ? (
              <tr><td colSpan={7} className="px-5 py-14 text-center text-sm text-[#667982]">Loading logs...</td></tr>
            ) : pagedLogs.length === 0 ? (
              <tr><td colSpan={7} className="px-5 py-14 text-center text-sm text-[#667982]">No logs found.</td></tr>
            ) : (
              pagedLogs.map((row) => (
                <tr key={row.id} className="hover:bg-[#F8FBFC]">
                  <td className="px-4 py-3.5">
                    <p className="font-semibold text-[#151515]">{row.customerName}</p>
                    <p className="mt-0.5 text-xs text-[#667982]">{formatSource(row.source)} · {row.referenceCode}</p>
                  </td>
                  <td className="px-4 py-3.5 text-[#536F79]">{row.orderItem}</td>
                  <td className="px-4 py-3.5 tabular-nums text-[#536F79]">{row.quantity}</td>
                  <td className="px-4 py-3.5 font-medium tabular-nums text-[#151515]">{typeof row.totalPrice === 'number' ? `₱${row.totalPrice.toLocaleString()}` : '—'}</td>
                  <td className="whitespace-nowrap px-4 py-3.5 text-xs tabular-nums text-[#667982]">{row.orderDate}</td>
                  <td className="px-4 py-3.5">
                    <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${statusClass(row.status)}`}>
                      {formatStatus(row.status)}
                    </span>
                  </td>
                  <td className="relative px-4 py-3.5 text-right">
                    <button type="button" aria-label={`Actions for order ${row.referenceCode}`} aria-haspopup="menu" aria-expanded={openActionId === row.id} onClick={() => setOpenActionId((current) => current === row.id ? null : row.id)} className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[#536F79] hover:bg-[#F5FAFC]"><MoreVertical className="h-5 w-5" aria-hidden="true" /></button>
                    {openActionId === row.id && <><button type="button" aria-label="Close transaction actions" className="fixed inset-0 z-20 cursor-default" onClick={() => setOpenActionId(null)} /><div role="menu" className="absolute right-3 z-30 mt-1 w-48 rounded-xl border border-[#DCE8ED] bg-white p-1.5 text-left shadow-lg"><button type="button" role="menuitem" onClick={() => { setOpenActionId(null); setDeleteTarget(row); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-sm text-[#A63A27] hover:bg-[#FFF0EA]"><Trash2 className="h-4 w-4" aria-hidden="true" />Delete Record</button></div></>}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>

        {filteredLogs.length > pageSize && (
          <div className="flex items-center justify-between border-t border-[#DCE8ED] px-5 py-3 text-xs text-[#667982]">
            <span>Page {safePage} of {totalPages} ({filteredLogs.length} logs)</span>
            <div className="flex gap-2">
              <button type="button" disabled={safePage <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))} className="min-h-9 rounded-lg border border-[#DCE8ED] bg-white px-3 font-semibold text-[#151515] hover:bg-[#F5FAFC] disabled:opacity-50">Previous</button>
              <button type="button" disabled={safePage >= totalPages} onClick={() => setPage((current) => Math.min(totalPages, current + 1))} className="min-h-9 rounded-lg border border-[#DCE8ED] bg-white px-3 font-semibold text-[#151515] hover:bg-[#F5FAFC] disabled:opacity-50">Next</button>
            </div>
          </div>
        )}
      </div>

      {deleteTarget && <AdminModal role="alertdialog" ariaLabelledBy="delete-log-transaction-title" ariaDescribedBy="delete-log-transaction-description" onBackdropClick={() => { if (!deleting) setDeleteTarget(null); }} className="p-2 sm:p-4">
        <section className="w-full max-w-lg rounded-2xl border border-[#DCE8ED] bg-white p-5 shadow-xl sm:p-6">
          <div className="flex items-start justify-between gap-4"><div><h2 id="delete-log-transaction-title" className="text-lg font-bold text-[#151515]">Delete Order Record?</h2><p id="delete-log-transaction-description" className="mt-2 text-sm leading-6 text-[#536F79]">Are you sure you want to delete this order record? This action cannot be undone. <strong>{deleteTarget.referenceCode}</strong> · {formatSource(deleteTarget.source)} · {deleteTarget.customerName}. Dashboard statistics and customer records will be recalculated from remaining transactions.</p></div><button type="button" disabled={deleting} onClick={() => setDeleteTarget(null)} aria-label="Close confirmation" className="rounded-lg p-2 text-[#667982] hover:bg-[#F5FAFC] disabled:opacity-50"><X className="h-5 w-5" /></button></div>
          {error && <p role="alert" className="mt-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-sm text-[#B91C1C]">{error}</p>}
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" disabled={deleting} onClick={() => setDeleteTarget(null)} className="min-h-11 rounded-xl border border-[#DCE8ED] px-4 text-sm font-semibold text-[#536F79] hover:bg-[#F5FAFC] disabled:opacity-50">Cancel</button><button type="button" disabled={deleting} onClick={() => void confirmDelete()} className="min-h-11 rounded-xl bg-[#B42318] px-4 text-sm font-semibold text-white hover:bg-[#912018] disabled:opacity-60">{deleting ? 'Deleting…' : 'Delete Record'}</button></div>
        </section>
      </AdminModal>}
    </div>
  );
}
