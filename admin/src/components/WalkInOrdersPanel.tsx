import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Eye, MoreVertical, Pencil, Plus, Trash2, X } from 'lucide-react';
import { AdminModal } from './AdminModal';
import { apiRequest } from '../lib/api';
import { startVisiblePolling } from '../lib/visiblePolling';
import type { WalkInOrderItem, WalkInPaymentStatus } from '../types';

type Draft = {
  customerName: string;
  contactNumber: string;
  productService: string;
  quantity: string;
  totalAmount: string;
  paymentStatus: WalkInPaymentStatus | 'Unknown';
  orderDate: string;
  completionStatus: WalkInOrderItem['completionStatus'];
};

const emptyDraft = (): Draft => ({
  customerName: '',
  contactNumber: '',
  productService: '',
  quantity: '1',
  totalAmount: '',
  paymentStatus: 'Unpaid',
  orderDate: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' }),
  completionStatus: 'Pending',
});

function money(value: number): string {
  return `₱${value.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function dateLabel(value: string): string {
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
}

function paymentClass(status: WalkInPaymentStatus | 'Unknown' | null): string {
  return status === 'Paid'
    ? 'border-[#C8DDCB] bg-[#E6F0E5] text-[#356348]'
    : status === 'Partially Paid'
      ? 'border-[#F1D89E] bg-[#FCEBC5] text-[#896613]'
      : 'border-[#DCE8ED] bg-[#F5FAFC] text-[#536F79]';
}

function completionClass(status: WalkInOrderItem['completionStatus']): string {
  return status === 'Completed'
    ? 'border-[#C8DDCB] bg-[#E6F0E5] text-[#356348]'
    : status === 'Cancelled'
      ? 'border-[#F2C5B9] bg-[#FFF0EA] text-[#A63A27]'
    : status === 'In Progress'
      ? 'border-[#BDD5E9] bg-[#DCEAF5] text-[#3D6788]'
      : 'border-[#F1D89E] bg-[#FCEBC5] text-[#896613]';
}

export function WalkInOrdersPanel({
  visible,
  search,
  onNotice,
}: {
  visible: boolean;
  search: string;
  onNotice: (message: string) => void;
}) {
  const [orders, setOrders] = useState<WalkInOrderItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<WalkInOrderItem | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [viewing, setViewing] = useState<WalkInOrderItem | null>(null);
  const [deleting, setDeleting] = useState<WalkInOrderItem | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [services, setServices] = useState<Array<{ id: string; serviceName: string; isActive: boolean; basePricePhp?: number | null; pricePhp?: string }>>([]);
  const [manualTotal, setManualTotal] = useState(false);
  const [openActionId, setOpenActionId] = useState<string | null>(null);

  useEffect(() => {
    if (!visible || services.length) return;
    let active = true;
    void apiRequest<{ services: Array<{ id: string; serviceName: string; isActive: boolean; basePricePhp?: number | null; pricePhp?: string }> }>('/api/services')
      .then((result) => { if (active) setServices(result.services.filter((service) => service.isActive)); })
      .catch(() => { if (active) setError('Active services could not be loaded. Retry before adding a walk-in record.'); });
    return () => { active = false; };
  }, [visible, services.length]);

  const loadOrders = useCallback(async (silent = false) => {
    if (!visible) return;
    if (!silent) setLoading(true);
    setError(null);
    const query = new URLSearchParams({ search: search.trim(), page: String(page), pageSize: '15' });
    try {
      const result = await apiRequest<{ orders: WalkInOrderItem[]; total: number }>(`/api/admin/walk-in-orders?${query.toString()}`);
      setOrders(result.orders);
      setTotal(result.total);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to load walk-in transactions.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [visible, search, page]);

  useEffect(() => {
    if (!visible) return;
    void loadOrders();
    return startVisiblePolling(() => loadOrders(true), 15_000);
  }, [visible, loadOrders]);

  useEffect(() => setPage(1), [search]);

  function openCreate() {
    setEditing(null);
    setDraft(emptyDraft());
    setManualTotal(false);
    setIdempotencyKey(crypto.randomUUID());
    setFormError(null);
    setEditorOpen(true);
  }

  function openEdit(order: WalkInOrderItem) {
    setEditing(order);
    setDraft({
      customerName: order.customerName,
      contactNumber: order.contactNumber,
      productService: order.productService,
      quantity: String(order.quantity),
      totalAmount: String(order.totalAmount),
      paymentStatus: order.paymentStatus ?? 'Unknown',
      orderDate: order.orderDate,
      completionStatus: order.completionStatus,
    });
    setManualTotal(true);
    setIdempotencyKey('');
    setFormError(null);
    setEditorOpen(true);
  }

  function servicePrice(serviceName: string): number | null {
    const service = services.find((item) => item.serviceName === serviceName);
    if (!service) return null;
    if (typeof service.basePricePhp === 'number' && Number.isFinite(service.basePricePhp)) return service.basePricePhp;
    const fixedPrice = /^\s*₱?\s*([\d,]+(?:\.\d{1,2})?)\s*(?:\/\s*[^–—-]+)?\s*$/u.exec(service.pricePhp ?? '');
    return fixedPrice ? Number(fixedPrice[1]!.replace(/,/g, '')) : null;
  }

  function chooseService(productService: string) {
    const price = servicePrice(productService);
    setManualTotal(false);
    setDraft((current) => ({
      ...current,
      productService,
      totalAmount: price === null ? '' : (price * Math.max(1, Number(current.quantity) || 1)).toFixed(2),
    }));
  }

  function changeQuantity(quantity: string) {
    setDraft((current) => ({
      ...current,
      quantity,
      ...(!manualTotal && servicePrice(current.productService) !== null
        ? { totalAmount: (servicePrice(current.productService)! * Math.max(1, Number(quantity) || 1)).toFixed(2) }
        : {}),
    }));
  }

  async function saveOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setFormError(null);
    const payload = {
      customerName: draft.customerName.trim(),
      contactNumber: draft.contactNumber.trim(),
      productService: draft.productService.trim(),
      quantity: Number(draft.quantity),
      totalAmount: Number(draft.totalAmount),
      paymentStatus: draft.paymentStatus,
      orderDate: draft.orderDate,
      completionStatus: draft.completionStatus,
      ...(!editing ? { idempotencyKey } : {}),
    };
    if (!editing && !services.some((service) => service.serviceName === payload.productService)) {
      setFormError('Choose an active product or service from the list.');
      savingRef.current = false;
      setSaving(false);
      return;
    }
    try {
      const response = await apiRequest<{ order: WalkInOrderItem }>(
        editing ? `/api/admin/walk-in-orders/${encodeURIComponent(editing.id)}` : '/api/admin/walk-in-orders',
        { method: editing ? 'PATCH' : 'POST', body: payload },
      );
      setOrders((current) => {
        const withoutSaved = current.filter((order) => order.id !== response.order.id);
        return page === 1 ? [response.order, ...withoutSaved].slice(0, 15) : current;
      });
      setTotal((count) => editing ? count : count + 1);
      setEditorOpen(false);
      onNotice(`${editing ? 'Walk-in record updated' : 'Walk-in record saved'} · ${response.order.referenceCode}`);
      if (page !== 1) setPage(1);
      else void loadOrders(true);
    } catch (requestError) {
      setFormError(requestError instanceof Error ? requestError.message : 'Unable to save the walk-in transaction.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deleting || deletingBusy) return;
    setDeletingBusy(true);
    try {
      await apiRequest(`/api/admin/walk-in-orders/${encodeURIComponent(deleting.id)}`, { method: 'DELETE' });
      setOrders((current) => current.filter((order) => order.id !== deleting.id));
      setTotal((count) => Math.max(0, count - 1));
      onNotice(`Walk-in record ${deleting.referenceCode} deleted.`);
      setDeleting(null);
      if (orders.length === 1 && page > 1) setPage((current) => current - 1);
      else void loadOrders(true);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to delete the walk-in transaction.');
      setDeleting(null);
    } finally {
      setDeletingBusy(false);
    }
  }

  return (
    <>
      {visible && (
        <section className="overflow-hidden rounded-2xl border border-[#DCE8ED] bg-white">
          <div className="flex flex-col gap-3 border-b border-[#F0F5F7] px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <div>
              <h2 className="text-base font-bold text-[#151515]">Walk-in transaction history</h2>
              <p className="mt-1 text-xs text-[#667982]">Walk-in Customer records · {total} {total === 1 ? 'transaction' : 'transactions'}</p>
            </div>
            <button type="button" onClick={openCreate} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-[#0799bf] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#087fa1] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf]">
              <Plus className="h-4 w-4" aria-hidden="true" />Add Record
            </button>
          </div>

          {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border-b border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#B91C1C]">
            <span>{error}</span><button type="button" onClick={() => void loadOrders()} className="font-semibold underline">Retry</button>
          </div>}

          <div className="overflow-x-auto">
            <table className="w-full min-w-[1050px] text-left text-sm">
              <thead className="border-b border-[#F5FAFC] bg-[#FAFCFD] text-xs font-semibold text-[#667982]">
                <tr>
                  <th className="px-4 py-3">Reference / Source</th><th className="px-4 py-3">Customer</th><th className="px-4 py-3">Product / service</th><th className="px-4 py-3">Qty</th><th className="px-4 py-3">Total amount</th><th className="px-4 py-3">Payment</th><th className="px-4 py-3">Order status</th><th className="px-4 py-3">Order date</th><th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F5FAFC]">
                {loading ? <tr><td colSpan={9} className="px-5 py-12 text-center text-[#667982]">Loading walk-in transactions…</td></tr>
                  : orders.length === 0 ? <tr><td colSpan={9} className="px-5 py-12 text-center text-[#667982]">No walk-in transactions match this search.</td></tr>
                    : orders.map((order) => <tr key={order.id} className="hover:bg-[#FAFCFD]">
                      <td className="px-4 py-3"><span className="block font-semibold text-[#151515]">{order.referenceCode}</span><span className="mt-1 inline-flex rounded-full bg-[#E4F8FC] px-2 py-0.5 text-[10px] font-semibold text-[#087fa1]">Walk-in Customer</span></td>
                      <td className="px-4 py-3"><span className="block font-semibold text-[#151515]">{order.customerName}</span><span className="mt-1 block text-xs text-[#667982]">{order.contactNumber || 'No contact on file'}</span></td>
                      <td className="max-w-56 whitespace-normal break-words px-4 py-3 text-[#536F79]">{order.productService}</td>
                      <td className="px-4 py-3 tabular-nums">{order.quantity}</td>
                      <td className="whitespace-nowrap px-4 py-3 font-semibold text-[#087fa1]">{money(order.totalAmount)}</td>
                      <td className="px-4 py-3"><span className={`inline-flex whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-semibold ${paymentClass(order.paymentStatus)}`}>{order.paymentStatus ?? 'Unknown'}</span></td>
                      <td className="px-4 py-3"><span className={`inline-flex whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-semibold ${completionClass(order.completionStatus)}`}>{order.completionStatus}</span></td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-[#667982]">{dateLabel(order.orderDate)}</td>
                      <td className="relative px-4 py-3 text-right"><button type="button" onClick={() => setOpenActionId((current) => current === order.id ? null : order.id)} aria-label={`Actions for walk-in order ${order.referenceCode}`} aria-expanded={openActionId === order.id} className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#536F79] hover:bg-[#F5FAFC]"><MoreVertical className="h-5 w-5" aria-hidden="true" /></button>{openActionId === order.id && <><button type="button" aria-label="Close transaction actions" className="fixed inset-0 z-20 cursor-default" onClick={() => setOpenActionId(null)} /><div role="menu" className="absolute right-3 z-30 mt-1 w-44 rounded-xl border border-[#DCE8ED] bg-white p-1.5 text-left shadow-lg"><button type="button" role="menuitem" onClick={() => { setViewing(order); setOpenActionId(null); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-sm text-[#536F79] hover:bg-[#F5FAFC]"><Eye className="h-4 w-4" />View</button><button type="button" role="menuitem" onClick={() => { openEdit(order); setOpenActionId(null); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-sm text-[#536F79] hover:bg-[#F5FAFC]"><Pencil className="h-4 w-4" />Edit</button><button type="button" role="menuitem" onClick={() => { setDeleting(order); setOpenActionId(null); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-sm text-[#A63A27] hover:bg-[#FFF0EA]"><Trash2 className="h-4 w-4" />Delete</button></div></>}</td>
                    </tr>)}
              </tbody>
            </table>
          </div>

          {total > 15 && <div className="flex items-center justify-between border-t border-[#F5FAFC] px-4 py-3 text-xs text-[#667982] sm:px-5">
            <span>Page {page} of {Math.ceil(total / 15)}</span>
            <div className="flex gap-2"><button type="button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)} className="min-h-9 rounded-lg border border-[#DCE8ED] px-3 font-semibold disabled:opacity-40">Previous</button><button type="button" disabled={page >= Math.ceil(total / 15)} onClick={() => setPage((value) => value + 1)} className="min-h-9 rounded-lg border border-[#DCE8ED] px-3 font-semibold disabled:opacity-40">Next</button></div>
          </div>}
        </section>
      )}

      {editorOpen && <AdminModal ariaLabelledBy="walk-in-order-editor-title" onBackdropClick={() => { if (!saving) setEditorOpen(false); }} className="p-2 sm:p-4">
        <form onSubmit={saveOrder} className="flex max-h-[94dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
          <div className="flex items-start justify-between gap-4 border-b border-[#F0F5F7] px-5 py-4 sm:px-6">
            <div><div className="inline-flex rounded-full bg-[#E4F8FC] px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-[#087fa1]">Walk-in Customer</div><h2 id="walk-in-order-editor-title" className="mt-2 text-xl font-bold text-[#151515]">{editing ? 'Edit walk-in record' : 'Add walk-in record'}</h2><p className="mt-1 text-sm text-[#667982]">No online customer account is required.</p></div>
            <button type="button" onClick={() => setEditorOpen(false)} disabled={saving} aria-label="Close walk-in record form" className="rounded-lg p-2 text-[#667982] hover:bg-[#F5FAFC] disabled:opacity-50"><X className="h-4 w-4" /></button>
          </div>
          <div className="grid min-h-0 grid-cols-1 gap-4 overflow-y-auto p-5 sm:grid-cols-2 sm:p-6">
            {formError && <div role="alert" className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-sm text-[#B91C1C] sm:col-span-2">{formError}</div>}
            <label className="text-xs font-semibold text-[#536F79]">Customer Name<input required maxLength={100} value={draft.customerName} onChange={(event) => setDraft((value) => ({ ...value, customerName: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#151515]" autoComplete="name" /></label>
            <label className="text-xs font-semibold text-[#536F79]">Contact Number{editing?.sourceHistoricalLogId && <span className="font-normal"> (Optional)</span>}<input required={!editing || !editing.sourceHistoricalLogId || Boolean(draft.contactNumber)} maxLength={40} value={draft.contactNumber} onChange={(event) => setDraft((value) => ({ ...value, contactNumber: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#151515]" inputMode="tel" autoComplete="tel" /></label>
            <label className="text-xs font-semibold text-[#536F79] sm:col-span-2">Product or Service{services.length ? <><input required maxLength={160} list="walk-in-active-services" value={draft.productService} onChange={(event) => chooseService(event.target.value)} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#151515]" placeholder="Search active services…" /><datalist id="walk-in-active-services">{services.map((service) => <option key={service.id} value={service.serviceName}>{typeof service.basePricePhp === 'number' ? money(service.basePricePhp) : service.pricePhp}</option>)}</datalist></> : <input disabled value="Loading active services…" className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#667982]" />}</label>
            <label className="text-xs font-semibold text-[#536F79]">Quantity<input required type="number" min="1" max="100000" step="1" value={draft.quantity} onChange={(event) => changeQuantity(event.target.value)} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#151515]" /></label>
            <label className="text-xs font-semibold text-[#536F79]">Total Amount (₱)<input required type="number" min="0" max="9999999999.99" step="0.01" value={draft.totalAmount} onChange={(event) => { setManualTotal(true); setDraft((value) => ({ ...value, totalAmount: event.target.value })); }} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#151515]" placeholder="0.00" /></label>
            <label className="text-xs font-semibold text-[#536F79]">Payment Status<select value={draft.paymentStatus} onChange={(event) => setDraft((value) => ({ ...value, paymentStatus: event.target.value as Draft['paymentStatus'] }))} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] bg-white px-3 text-sm text-[#151515]">{editing?.sourceHistoricalLogId && <option>Unknown</option>}<option>Paid</option><option>Unpaid</option><option>Partially Paid</option></select></label>
            <label className="text-xs font-semibold text-[#536F79]">Order Date<input required type="date" value={draft.orderDate} onChange={(event) => setDraft((value) => ({ ...value, orderDate: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#151515]" /></label>
            <label className="text-xs font-semibold text-[#536F79] sm:col-span-2">Order Completion Status<select value={draft.completionStatus} onChange={(event) => setDraft((value) => ({ ...value, completionStatus: event.target.value as WalkInOrderItem['completionStatus'] }))} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] bg-white px-3 text-sm text-[#151515]"><option>Pending</option><option>In Progress</option><option>Completed</option>{editing?.sourceHistoricalLogId && <option>Cancelled</option>}</select></label>
          </div>
          <div className="flex flex-col-reverse gap-2 border-t border-[#F0F5F7] p-4 sm:flex-row sm:justify-end sm:px-6"><button type="button" onClick={() => setEditorOpen(false)} disabled={saving} className="min-h-11 rounded-xl border border-[#DCE8ED] px-4 text-sm font-semibold text-[#536F79]">Cancel</button><button type="submit" disabled={saving} className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[#0799bf] px-5 text-sm font-semibold text-white hover:bg-[#087fa1] disabled:cursor-wait disabled:opacity-60">{saving ? 'Saving…' : editing ? 'Save changes' : 'Save Record'}</button></div>
        </form>
      </AdminModal>}

      {viewing && <AdminModal ariaLabelledBy="walk-in-order-view-title" onBackdropClick={() => setViewing(null)} className="p-3 sm:p-4">
        <section className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl sm:p-6">
          <div className="flex items-start justify-between gap-3"><div><span className="inline-flex rounded-full bg-[#E4F8FC] px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-[#087fa1]">Walk-in Customer</span><h2 id="walk-in-order-view-title" className="mt-2 text-xl font-bold text-[#151515]">{viewing.referenceCode}</h2></div><button type="button" onClick={() => setViewing(null)} aria-label="Close transaction details" className="rounded-lg p-2 text-[#667982] hover:bg-[#F5FAFC]"><X className="h-4 w-4" /></button></div>
          <dl className="mt-5 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2"><div><dt className="text-xs text-[#667982]">Customer</dt><dd className="mt-1 font-semibold text-[#151515]">{viewing.customerName}</dd></div><div><dt className="text-xs text-[#667982]">Contact</dt><dd className="mt-1 font-semibold text-[#151515]">{viewing.contactNumber || 'Not provided'}</dd></div><div className="sm:col-span-2"><dt className="text-xs text-[#667982]">Product or Service</dt><dd className="mt-1 font-semibold text-[#151515]">{viewing.productService}</dd></div><div><dt className="text-xs text-[#667982]">Quantity</dt><dd className="mt-1 font-semibold text-[#151515]">{viewing.quantity}</dd></div><div><dt className="text-xs text-[#667982]">Total Amount</dt><dd className="mt-1 font-semibold text-[#087fa1]">{money(viewing.totalAmount)}</dd></div><div><dt className="text-xs text-[#667982]">Payment Status</dt><dd className="mt-1 font-semibold text-[#151515]">{viewing.paymentStatus ?? 'Unknown'}</dd></div><div><dt className="text-xs text-[#667982]">Order Status</dt><dd className="mt-1 font-semibold text-[#151515]">{viewing.completionStatus}</dd></div><div><dt className="text-xs text-[#667982]">Order Date</dt><dd className="mt-1 font-semibold text-[#151515]">{dateLabel(viewing.orderDate)}</dd></div></dl>
        </section>
      </AdminModal>}

      {deleting && <AdminModal role="alertdialog" ariaLabelledBy="walk-in-delete-title" ariaDescribedBy="walk-in-delete-description" onBackdropClick={() => { if (!deletingBusy) setDeleting(null); }} className="p-3 sm:p-4">
        <section className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl sm:p-6"><h2 id="walk-in-delete-title" className="text-lg font-bold text-[#151515]">Delete walk-in transaction?</h2><p id="walk-in-delete-description" className="mt-2 text-sm leading-6 text-[#667982]">Delete <strong>{deleting.referenceCode}</strong> for {deleting.customerName}? This transaction will be removed from the database, history, and dashboard totals.</p><div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" disabled={deletingBusy} onClick={() => setDeleting(null)} className="min-h-11 rounded-xl border border-[#DCE8ED] px-4 text-sm font-semibold text-[#536F79]">Keep record</button><button type="button" disabled={deletingBusy} onClick={() => void confirmDelete()} className="min-h-11 rounded-xl bg-[#B42318] px-4 text-sm font-semibold text-white disabled:opacity-60">{deletingBusy ? 'Deleting…' : 'Delete record'}</button></div></section>
      </AdminModal>}
    </>
  );
}
