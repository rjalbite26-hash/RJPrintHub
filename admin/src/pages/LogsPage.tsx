import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Banknote, Download, Search } from 'lucide-react';
import { AdminModal } from '../components/AdminModal';
import { apiRequest, getCachedApiResponse } from '../lib/api';
import { startVisiblePolling } from '../lib/visiblePolling';
import type { OrderTransactionItem } from '../types';

type LogFilter = 'All' | OrderTransactionItem['status'];

interface LogRow {
  transaction: OrderTransactionItem;
  id: string;
  source: OrderTransactionItem['source'];
  referenceCode: string;
  customerName: string;
  orderItem: string;
  quantity: number;
  totalPrice: number | null;
  revenueAmount: number;
  paidAmount: number | null;
  refundedAmount: number;
  nonRefundableAmount: number;
  paymentStatus: OrderTransactionItem['paymentStatus'];
  paymentSource: OrderTransactionItem['paymentSource'];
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

function formatLogAmount(amount: number): string {
  return `₱${amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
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
  const [selectedPayment, setSelectedPayment] = useState<OrderTransactionItem | null>(null);
  const [paymentDraft, setPaymentDraft] = useState({ paidAmount: '0', refundedAmount: '0', nonRefundableAmount: '0' });
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [paymentNotice, setPaymentNotice] = useState<string | null>(null);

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
      transaction: item,
      id: item.id,
      source: item.source,
      referenceCode: item.referenceCode,
      customerName: item.customerName,
      orderItem: item.orderItem,
      quantity: item.quantity,
      totalPrice: item.totalAmount,
      revenueAmount: item.revenueAmount,
      paidAmount: item.paidAmount,
      refundedAmount: item.refundedAmount,
      nonRefundableAmount: item.nonRefundableAmount,
      paymentStatus: item.paymentStatus,
      paymentSource: item.paymentSource,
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
  const filteredRevenue = filteredLogs.reduce((sum, row) => sum + Math.round(row.revenueAmount * 100), 0) / 100;
  const pagedLogs = useMemo(
    () => filteredLogs.slice((safePage - 1) * pageSize, safePage * pageSize),
    [filteredLogs, safePage],
  );

  const exportCsv = () => {
    const csvCell = (value: string | number) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const header = ['Name', 'Order Item', 'Quantity', 'Total Price', 'Revenue (net)', 'Payment Record', 'Order Date', 'Status', 'Source', 'Reference'];
    const lines = [
      header.map(csvCell).join(','),
      ...filteredLogs.map((row) => [
        row.customerName,
        row.orderItem,
        row.quantity,
        row.totalPrice ?? '',
        row.revenueAmount,
        row.paymentSource === 'legacy_assumed' ? 'Assumed imported payment' : row.paymentStatus ?? 'No payment recorded',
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

  const openPaymentEditor = (order: OrderTransactionItem) => {
    setSelectedPayment(order);
    setPaymentDraft({
      paidAmount: String(order.paidAmount ?? 0),
      refundedAmount: String(order.refundedAmount ?? 0),
      nonRefundableAmount: String(order.nonRefundableAmount ?? 0),
    });
    setPaymentError(null);
    setPaymentNotice(null);
  };

  const savePayment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedPayment || paymentSaving) return;
    setPaymentSaving(true);
    setPaymentError(null);
    try {
      const saved = await apiRequest<{ transaction: OrderTransactionItem }>(
        `/api/admin/order-transactions/${encodeURIComponent(selectedPayment.id)}/payment`,
        {
          method: 'PATCH',
          body: {
            paidAmount: Number(paymentDraft.paidAmount),
            refundedAmount: Number(paymentDraft.refundedAmount),
            nonRefundableAmount: Number(paymentDraft.nonRefundableAmount),
          },
        },
      );
      setTransactions((current) => current.map((item) => item.id === saved.transaction.id ? saved.transaction : item));
      setSelectedPayment(null);
      setPaymentNotice(`Payment record saved for ${saved.transaction.referenceCode}.`);
    } catch (err) {
      setPaymentError(err instanceof Error ? err.message : 'Unable to save payment details.');
    } finally {
      setPaymentSaving(false);
    }
  };

  return (
    <div className="w-full space-y-5">
      {paymentNotice && <p role="status" className="rounded-xl border border-[#BCE6C7] bg-[#EFFAF1] px-4 py-3 text-sm font-medium text-[#356348]">{paymentNotice}</p>}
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

      <div className="rounded-xl border border-[#DCE8ED] bg-[#F5FAFC] px-4 py-3 text-sm text-[#536F79]">
        Net revenue in these results: <strong className="tabular-nums text-[#087fa1]">{formatLogAmount(filteredRevenue)}</strong>
      </div>

      <div className="w-full overflow-x-auto rounded-2xl border border-[#DCE8ED] bg-white">
        <table className="w-full min-w-[1040px] text-left text-sm">
          <thead className="border-b border-[#DCE8ED] bg-[#F5FAFC] text-xs font-semibold text-[#667982]">
            <tr>
              <th className="px-4 py-3.5">Name</th>
              <th className="px-4 py-3.5">Order item</th>
              <th className="px-4 py-3.5">Quantity</th>
              <th className="px-4 py-3.5">Total price</th>
              <th className="px-4 py-3.5">Payment</th>
              <th className="px-4 py-3.5">Net revenue</th>
              <th className="px-4 py-3.5">Order date</th>
              <th className="px-4 py-3.5">Status</th>
              <th className="px-4 py-3.5">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#F0F4F6]">
            {loading && allLogs.length === 0 ? (
              <tr><td colSpan={9} className="px-5 py-14 text-center text-sm text-[#667982]">Loading logs...</td></tr>
            ) : pagedLogs.length === 0 ? (
              <tr><td colSpan={9} className="px-5 py-14 text-center text-sm text-[#667982]">No logs found.</td></tr>
            ) : (
              pagedLogs.map((row) => (
                <tr key={row.id} className="hover:bg-[#F8FBFC]">
                  <td className="px-4 py-3.5">
                    <p className="font-semibold text-[#151515]">{row.customerName}</p>
                    <p className="mt-0.5 text-xs text-[#667982]">{formatSource(row.source)} · {row.referenceCode}</p>
                  </td>
                  <td className="px-4 py-3.5 text-[#536F79]">{row.orderItem}</td>
                  <td className="px-4 py-3.5 tabular-nums text-[#536F79]">{row.quantity}</td>
                  <td className="px-4 py-3.5 font-medium tabular-nums text-[#151515]">{typeof row.totalPrice === 'number' ? formatLogAmount(row.totalPrice) : '—'}</td>
                  <td className="px-4 py-3.5 text-xs text-[#536F79]">
                    {row.paymentSource === 'legacy_assumed' ? (
                      <span title="Assumed paid from imported completed history">Assumed paid · {formatLogAmount(row.paidAmount ?? 0)}</span>
                    ) : row.paidAmount !== null ? (
                      <span>{row.paymentStatus ?? 'Recorded'} · {formatLogAmount(row.paidAmount)}{row.refundedAmount > 0 ? ` · ${formatLogAmount(row.refundedAmount)} refunded` : ''}</span>
                    ) : <span>{row.paymentStatus ?? 'No payment recorded'}</span>}
                  </td>
                  <td className="px-4 py-3.5 font-semibold tabular-nums text-[#087fa1]">{formatLogAmount(row.revenueAmount)}</td>
                  <td className="whitespace-nowrap px-4 py-3.5 text-xs tabular-nums text-[#667982]">{row.orderDate}</td>
                  <td className="px-4 py-3.5">
                    <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${statusClass(row.status)}`}>
                      {formatStatus(row.status)}
                    </span>
                  </td>
                  <td className="px-4 py-3.5">
                    <button type="button" onClick={() => openPaymentEditor(row.transaction)} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[#DCE8ED] bg-white px-2.5 text-xs font-semibold text-[#536F79] hover:border-[#8CD9EB] hover:bg-[#F5FAFC]" aria-label={`Edit payment record for ${row.referenceCode}`}>
                      <Banknote className="h-4 w-4" aria-hidden="true" /> Payment
                    </button>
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

      {selectedPayment && (
        <AdminModal ariaLabelledBy="order-payment-title" onBackdropClick={() => !paymentSaving && setSelectedPayment(null)}>
          <form onSubmit={savePayment} className="w-full max-w-lg rounded-2xl border border-[#DCE8ED] bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="order-payment-title" className="text-lg font-bold text-[#151515]">Payment record</h2>
                <p className="mt-1 text-sm text-[#667982]">{selectedPayment.referenceCode} · {selectedPayment.customerName}</p>
              </div>
              <button type="button" onClick={() => setSelectedPayment(null)} disabled={paymentSaving} className="rounded-lg px-2 py-1 text-sm font-semibold text-[#667982] hover:bg-[#F5FAFC] disabled:opacity-50">Close</button>
            </div>
            <p className="mt-4 rounded-lg bg-[#F5FAFC] px-3 py-2.5 text-xs leading-5 text-[#536F79]">Enter the cumulative amount actually received and refunded. Completed imported history is marked as assumed paid until you save a verified payment record.</p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-semibold text-[#536F79]">Total paid (₱)
                <input required type="number" min="0" max={selectedPayment.totalAmount ?? 9999999999.99} step="0.01" value={paymentDraft.paidAmount} onChange={(event) => setPaymentDraft((current) => ({ ...current, paidAmount: event.target.value }))} className="mt-1.5 h-11 w-full rounded-lg border border-[#DCE8ED] px-3 text-sm text-[#151515]" />
              </label>
              <label className="text-xs font-semibold text-[#536F79]">Refunded (₱)
                <input required type="number" min="0" max={paymentDraft.paidAmount || 0} step="0.01" value={paymentDraft.refundedAmount} onChange={(event) => setPaymentDraft((current) => ({ ...current, refundedAmount: event.target.value }))} className="mt-1.5 h-11 w-full rounded-lg border border-[#DCE8ED] px-3 text-sm text-[#151515]" />
              </label>
              {selectedPayment.status === 'Cancelled' && <label className="text-xs font-semibold text-[#536F79] sm:col-span-2">Non-refundable amount retained (₱)
                <input required type="number" min="0" max={Math.max(0, Number(paymentDraft.paidAmount || 0) - Number(paymentDraft.refundedAmount || 0))} step="0.01" value={paymentDraft.nonRefundableAmount} onChange={(event) => setPaymentDraft((current) => ({ ...current, nonRefundableAmount: event.target.value }))} className="mt-1.5 h-11 w-full rounded-lg border border-[#DCE8ED] px-3 text-sm text-[#151515]" />
              </label>}
            </div>
            {paymentError && <p role="alert" className="mt-4 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2.5 text-sm text-[#B91C1C]">{paymentError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={paymentSaving} onClick={() => setSelectedPayment(null)} className="min-h-10 rounded-lg border border-[#DCE8ED] px-4 text-sm font-semibold text-[#536F79] disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={paymentSaving} className="min-h-10 rounded-lg bg-[#0799bf] px-4 text-sm font-semibold text-white hover:bg-[#087fa1] disabled:opacity-60">{paymentSaving ? 'Saving…' : 'Save payment'}</button>
            </div>
          </form>
        </AdminModal>
      )}
    </div>
  );
}
