import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { AdminModal } from './AdminModal';
import { apiRequest } from '../lib/api';
import type { WalkInOrderItem, WalkInPaymentStatus } from '../types';

type Draft = {
  customerName: string;
  contactNumber: string;
  productService: string;
  quantity: string;
  totalAmount: string;
  paymentStatus: WalkInPaymentStatus;
  orderDate: string;
  completionStatus: WalkInOrderItem['completionStatus'];
};

type ServiceOption = {
  id: string;
  serviceName: string;
  isActive: boolean;
  basePricePhp?: number | null;
  pricePhp?: string;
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

export function WalkInOrdersPanel({ onNotice }: { onNotice: (message: string) => void }) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [servicesError, setServicesError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [services, setServices] = useState<ServiceOption[]>([]);
  const [manualTotal, setManualTotal] = useState(false);

  useEffect(() => {
    let active = true;
    void apiRequest<{ services: ServiceOption[] }>('/api/services')
      .then((result) => {
        if (!active) return;
        setServices(result.services.filter((service) => service.isActive));
        setServicesError(null);
      })
      .catch(() => {
        if (active) setServicesError('Active services could not be loaded. Retry before adding a walk-in record.');
      });
    return () => { active = false; };
  }, []);

  function openCreate() {
    setDraft(emptyDraft());
    setManualTotal(false);
    setIdempotencyKey(crypto.randomUUID());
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
      idempotencyKey,
    };
    if (!services.some((service) => service.serviceName === payload.productService)) {
      setFormError('Choose an active product or service from the list.');
      savingRef.current = false;
      setSaving(false);
      return;
    }
    try {
      const response = await apiRequest<{ order: WalkInOrderItem }>('/api/admin/walk-in-orders', {
        method: 'POST',
        body: payload,
      });
      setEditorOpen(false);
      onNotice(`Walk-in record saved · ${response.order.referenceCode}`);
    } catch (requestError) {
      setFormError(requestError instanceof Error ? requestError.message : 'Unable to save the walk-in transaction.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <>
      <button type="button" onClick={openCreate} className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 self-start rounded-xl bg-[#0799bf] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#087fa1] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] sm:self-auto">
        <Plus className="h-4 w-4" aria-hidden="true" />Add Record
      </button>

      {editorOpen && <AdminModal ariaLabelledBy="walk-in-order-editor-title" onBackdropClick={() => { if (!saving) setEditorOpen(false); }} className="p-2 sm:p-4">
        <form onSubmit={saveOrder} className="flex max-h-[94dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
          <div className="flex items-start justify-between gap-4 border-b border-[#F0F5F7] px-5 py-4 sm:px-6">
            <div><div className="inline-flex rounded-full bg-[#E4F8FC] px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-[#087fa1]">Walk-in Customer</div><h2 id="walk-in-order-editor-title" className="mt-2 text-xl font-bold text-[#151515]">Add walk-in record</h2><p className="mt-1 text-sm text-[#667982]">No online customer account is required.</p></div>
            <button type="button" onClick={() => setEditorOpen(false)} disabled={saving} aria-label="Close walk-in record form" className="rounded-lg p-2 text-[#667982] hover:bg-[#F5FAFC] disabled:opacity-50"><X className="h-4 w-4" /></button>
          </div>
          <div className="grid min-h-0 grid-cols-1 gap-4 overflow-y-auto p-5 sm:grid-cols-2 sm:p-6">
            {servicesError && <div role="alert" className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-sm text-[#B91C1C] sm:col-span-2">{servicesError}</div>}
            {formError && <div role="alert" className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-sm text-[#B91C1C] sm:col-span-2">{formError}</div>}
            <label className="text-xs font-semibold text-[#536F79]">Customer Name<input required maxLength={100} value={draft.customerName} onChange={(event) => setDraft((value) => ({ ...value, customerName: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#151515]" autoComplete="name" /></label>
            <label className="text-xs font-semibold text-[#536F79]">Contact Number<input required maxLength={40} value={draft.contactNumber} onChange={(event) => setDraft((value) => ({ ...value, contactNumber: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#151515]" inputMode="tel" autoComplete="tel" /></label>
            <label className="text-xs font-semibold text-[#536F79] sm:col-span-2">Product or Service{services.length ? <><input required maxLength={160} list="walk-in-active-services" value={draft.productService} onChange={(event) => chooseService(event.target.value)} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#151515]" placeholder="Search active services…" /><datalist id="walk-in-active-services">{services.map((service) => <option key={service.id} value={service.serviceName}>{typeof service.basePricePhp === 'number' ? money(service.basePricePhp) : service.pricePhp}</option>)}</datalist></> : <input disabled value="Loading active services…" className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#667982]" />}</label>
            <label className="text-xs font-semibold text-[#536F79]">Quantity<input required type="number" min="1" max="100000" step="1" value={draft.quantity} onChange={(event) => changeQuantity(event.target.value)} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#151515]" /></label>
            <label className="text-xs font-semibold text-[#536F79]">Total Amount (₱)<input required type="number" min="0" max="9999999999.99" step="0.01" value={draft.totalAmount} onChange={(event) => { setManualTotal(true); setDraft((value) => ({ ...value, totalAmount: event.target.value })); }} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#151515]" placeholder="0.00" /></label>
            <label className="text-xs font-semibold text-[#536F79]">Payment Status<select value={draft.paymentStatus} onChange={(event) => setDraft((value) => ({ ...value, paymentStatus: event.target.value as Draft['paymentStatus'] }))} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] bg-white px-3 text-sm text-[#151515]"><option>Paid</option><option>Unpaid</option><option>Partially Paid</option></select></label>
            <label className="text-xs font-semibold text-[#536F79]">Order Date<input required type="date" value={draft.orderDate} onChange={(event) => setDraft((value) => ({ ...value, orderDate: event.target.value }))} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm text-[#151515]" /></label>
            <label className="text-xs font-semibold text-[#536F79] sm:col-span-2">Order Completion Status<select value={draft.completionStatus} onChange={(event) => setDraft((value) => ({ ...value, completionStatus: event.target.value as WalkInOrderItem['completionStatus'] }))} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] bg-white px-3 text-sm text-[#151515]"><option>Pending</option><option>In Progress</option><option>Completed</option></select></label>
          </div>
          <div className="flex flex-col-reverse gap-2 border-t border-[#F0F5F7] p-4 sm:flex-row sm:justify-end sm:px-6"><button type="button" onClick={() => setEditorOpen(false)} disabled={saving} className="min-h-11 rounded-xl border border-[#DCE8ED] px-4 text-sm font-semibold text-[#536F79]">Cancel</button><button type="submit" disabled={saving || !services.length} className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[#0799bf] px-5 text-sm font-semibold text-white hover:bg-[#087fa1] disabled:cursor-wait disabled:opacity-60">{saving ? 'Saving…' : 'Save Record'}</button></div>
        </form>
      </AdminModal>}
    </>
  );
}
