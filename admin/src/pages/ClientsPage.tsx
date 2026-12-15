import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Download, FileSpreadsheet, FileText, MoreVertical, Pencil, Search, Trash2, X } from 'lucide-react';
import { AdminModal } from '../components/AdminModal';
import { WalkInOrdersPanel } from '../components/WalkInOrdersPanel';
import { apiRequest, getCachedApiResponse, SERVICE_NAMES } from '../lib/api';
import { exportCustomerRecordsToExcel, exportCustomerRecordsToPdf, type CustomerRecordExcelRow, type CustomerRecordExportRow } from '../lib/customerRecordExports';
import { startVisiblePolling } from '../lib/visiblePolling';
import type { ClientDetailProfile, ClientItem, InquiryItem, OrderTransactionItem, WalkInOrderItem } from '../types';

function formatRecordDate(value?: string | null): string {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : date.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatRecordAmount(value?: number | null): string {
  return `₱${(value ?? 0).toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function customerOrderSpend(order: OrderTransactionItem): number {
  if (order.status !== 'Completed' && order.status !== 'Done') return 0;
  // Order totals already include quantity. Total Spent follows completed order
  // values, independently of payment rows and dashboard revenue accounting.
  return typeof order.totalAmount === 'number' && Number.isFinite(order.totalAmount)
    ? Math.max(0, order.totalAmount)
    : 0;
}

function isCompletedOrder(order: OrderTransactionItem): boolean {
  return order.status === 'Completed' || order.status === 'Done';
}

function getInitials(fullName: string): string {
  return fullName.trim().split(/\s+/).slice(0, 2).map((part) => part[0] ?? '').join('').toUpperCase() || 'CU';
}

function CustomerRecordAvatar({ fullName, avatarUrl }: { fullName: string; avatarUrl?: string }) {
  const [imageFailed, setImageFailed] = useState(false);
  if (!avatarUrl || imageFailed) {
    return <div aria-hidden="true" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#E4F8FC] text-lg font-bold text-[#087fa1]">{getInitials(fullName)}</div>;
  }
  return <img src={avatarUrl} alt="" onError={() => setImageFailed(true)} className="h-14 w-14 shrink-0 rounded-full border border-[#DCE8ED] object-cover" />;
}

type CustomerDetailTab = 'overview' | 'history';
type CustomerExportFormat = 'excel' | 'pdf';
type CustomerSourceFilter = 'all' | 'online' | 'walk-in';

function formatSourceLabel(source: OrderTransactionItem['source']): string {
  return source === 'walk-in' || source === 'historical' ? 'Walk-in' : 'Online';
}

function customerSourceLabel(client: ClientItem): string {
  const sourceTypes = client.sourceTypes?.length
    ? [...new Set(client.sourceTypes)]
    : client.sourceType ? [client.sourceType] : [];
  const hasWalkIn = sourceTypes.some((source) => source === 'walk-in' || source === 'historical');
  const hasOnline = sourceTypes.some((source) => source === 'online' || source === 'legacy');
  if (hasOnline && hasWalkIn) return 'Online + Walk-in';
  if (hasWalkIn) return 'Walk-in';
  return hasOnline ? 'Online' : 'Customer';
}

function getRecordServiceName(client: ClientItem): string {
  const serviceId = client.serviceId?.trim();
  if (serviceId && SERVICE_NAMES[serviceId]) return SERVICE_NAMES[serviceId];
  const item = client.orderItem?.trim();
  if (!item) return '—';
  if (SERVICE_NAMES[item]) return SERVICE_NAMES[item];
  return item.replace(/[-_]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function getRecordStatusLabel(status?: ClientItem['orderStatus']): string {
  if (status === 'Done' || status === 'Completed') return 'Completed';
  if (status === 'Cancelled') return 'Canceled';
  if (status === 'In Progress') return 'In Progress';
  return status || '—';
}

function toEditableWalkInOrder(order: OrderTransactionItem): WalkInOrderItem {
  const converted = /^walk-in:historical:([^:]+):([0-9a-f-]+)$/i.exec(order.id);
  const date = new Date(order.orderDate);
  return {
    id: converted?.[2] ?? order.id.replace(/^walk-in:/, ''),
    sourceHistoricalLogId: converted?.[1] ?? order.sourceHistoricalLogId ?? null,
    referenceCode: order.referenceCode,
    customerName: order.customerName,
    contactNumber: order.contactInfo,
    productService: order.orderItem,
    quantity: order.quantity,
    totalAmount: order.totalAmount ?? 0,
    paymentStatus: order.paymentStatus,
    orderDate: Number.isNaN(date.getTime()) ? order.orderDate.slice(0, 10) : date.toISOString().slice(0, 10),
    completionStatus: order.status === 'Completed' || order.status === 'Done'
      ? 'Completed'
      : order.status === 'In Progress'
        ? 'In Progress'
        : order.status === 'Cancelled' ? 'Cancelled' : 'Pending',
    statusUpdatedAt: order.statusUpdatedAt,
    completedAt: order.completedAt,
    createdAt: order.createdAt,
    updatedAt: order.statusUpdatedAt || order.createdAt,
  };
}

function localDateKey(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function isValidDateInput(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function formatDateInput(value: string): string {
  if (!isValidDateInput(value)) return value;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year!, month! - 1, day!, 12).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatExportOrderDate(value?: string | null): string {
  if (!value) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
}

async function fetchAllMatchingCustomerRecords(searchValue: string, source: CustomerSourceFilter = 'all'): Promise<ClientItem[]> {
  // Keep export requests at the same page size as the visible records table.
  // The backend enriches each page, so asking for 100 at once can time out on
  // production data even though the smaller customer-list requests succeed.
  const pageSize = 15;
  const clients: ClientItem[] = [];
  let total = 0;
  let page = 1;
  do {
    const query = new URLSearchParams({
      scope: 'customer-records',
      search: searchValue.trim(),
      sort: 'newest',
      source,
      page: String(page),
      pageSize: String(pageSize),
    });
    const result = await apiRequest<{ clients: ClientItem[]; total: number }>(`/api/admin/clients?${query.toString()}`, { timeoutMs: 45_000 });
    clients.push(...result.clients);
    total = result.total;
    page += 1;
    if (result.clients.length === 0) break;
  } while (clients.length < total);
  return clients;
}

async function fetchCustomerExportRows(clients: ClientItem[]): Promise<CustomerRecordExcelRow[]> {
  const rows: CustomerRecordExcelRow[] = [];
  const batchSize = 6;
  for (let start = 0; start < clients.length; start += batchSize) {
    const batch = clients.slice(start, start + batchSize);
    const details = await Promise.all(batch.map(async (client) => ({
      client,
      detail: await apiRequest<{ client: ClientItem; inquiries: InquiryItem[]; orders?: OrderTransactionItem[] }>(
        `/api/admin/clients/${encodeURIComponent(client.id)}`,
        { timeoutMs: 45_000 },
      ),
    })));

    for (const { client, detail } of details) {
      const completedInquiries = detail.inquiries.filter((inquiry) =>
        inquiry.serviceId !== 'General Inquiry' && (inquiry.status === 'Completed' || Boolean(inquiry.completedAt)),
      );
      const completedItems: CustomerRecordExcelRow[] = completedInquiries.map((inquiry) => {
        const serviceName = SERVICE_NAMES[inquiry.serviceId] || inquiry.serviceId;
        const quantity = typeof inquiry.quantity === 'number' && Number.isFinite(inquiry.quantity) && inquiry.quantity > 0
          ? inquiry.quantity
          : 1;
        const total = typeof inquiry.totalPrice === 'number' && Number.isFinite(inquiry.totalPrice) && inquiry.totalPrice >= 0
          ? inquiry.totalPrice
          : null;
        return {
          name: detail.client.fullName || client.fullName,
          orderItem: serviceName,
          quantity,
          total,
          orderDate: formatExportOrderDate(inquiry.submittedAt),
          status: inquiry.status === 'Answered' ? 'In Progress' : inquiry.status,
        };
      });

      if (completedItems.length === 0 && detail.client.orderStatus === 'Done') {
        const quantity = typeof detail.client.quantity === 'number' && detail.client.quantity > 0 ? detail.client.quantity : 1;
        const lineTotal = typeof detail.client.totalPrice === 'number' && Number.isFinite(detail.client.totalPrice) && detail.client.totalPrice >= 0
          ? detail.client.totalPrice
          : null;
        completedItems.push({
          name: detail.client.fullName || client.fullName,
          orderItem: (detail.client.orderItem || '—').split(/\s+[—–|•]\s+/)[0]!.trim() || '—',
          quantity,
          total: lineTotal,
          orderDate: formatExportOrderDate(detail.client.orderDate || detail.client.statusUpdatedAt || detail.client.createdAt),
          status: 'Completed',
        });
      }

      rows.push(...completedItems);
    }
  }
  return rows;
}

async function fetchAllMatchingWalkInOrders(searchValue: string): Promise<WalkInOrderItem[]> {
  const pageSize = 100;
  const orders: WalkInOrderItem[] = [];
  let total = 0;
  let page = 1;
  do {
    const query = new URLSearchParams({ search: searchValue.trim(), page: String(page), pageSize: String(pageSize) });
    const result = await apiRequest<{ orders: WalkInOrderItem[]; total: number }>(`/api/admin/walk-in-orders?${query.toString()}`, { timeoutMs: 45_000 });
    orders.push(...result.orders);
    total = result.total;
    page += 1;
    if (result.orders.length === 0) break;
  } while (orders.length < total);
  return orders;
}

export function ClientsPage() {
  const [sourceFilter, setSourceFilter] = useState<CustomerSourceFilter>('all');
  const initialRecordsPath = '/api/admin/clients?scope=customer-records&search=&sort=newest&source=all&page=1&pageSize=15';
  const [clients, setClients] = useState<ClientItem[]>(() => getCachedApiResponse<{ clients: ClientItem[]; total: number }>(initialRecordsPath)?.clients ?? []);
  const [total, setTotal] = useState(() => getCachedApiResponse<{ clients: ClientItem[]; total: number }>(initialRecordsPath)?.total ?? 0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(() => !getCachedApiResponse(initialRecordsPath));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedDetail, setSelectedDetail] = useState<{
    client: ClientItem;
    inquiries: InquiryItem[];
    orders?: OrderTransactionItem[];
    profile?: ClientDetailProfile;
  } | null>(null);
  const [detailTab, setDetailTab] = useState<CustomerDetailTab>('overview');
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [recordMenuId, setRecordMenuId] = useState<string | null>(null);
  const [deleteRecordTarget, setDeleteRecordTarget] = useState<{ client: ClientItem; orders: OrderTransactionItem[] } | null>(null);
  const [deleteRecordBusy, setDeleteRecordBusy] = useState(false);
  const [deleteRecordPin, setDeleteRecordPin] = useState('');
  const deleteRecordBusyRef = useRef(false);
  const [deleteOrderTarget, setDeleteOrderTarget] = useState<OrderTransactionItem | null>(null);
  const [deleteOrderBusy, setDeleteOrderBusy] = useState(false);
  const deleteOrderBusyRef = useRef(false);
  const [editingWalkIn, setEditingWalkIn] = useState<WalkInOrderItem | null>(null);
  const [walkInSaving, setWalkInSaving] = useState(false);
  const walkInSavingRef = useRef(false);
  const [walkInEditError, setWalkInEditError] = useState<string | null>(null);

  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<CustomerExportFormat>('excel');
  const [exportAllRecords, setExportAllRecords] = useState(false);
  const [exportStartDate, setExportStartDate] = useState('');
  const [exportEndDate, setExportEndDate] = useState('');
  const [exportingRecords, setExportingRecords] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);


  const customerOrders: OrderTransactionItem[] = selectedDetail?.orders ?? (selectedDetail?.inquiries ?? [])
    .filter((inquiry) => inquiry.serviceId !== 'General Inquiry')
    .map((inquiry) => ({
      id: `online:${inquiry.id}`,
      source: 'online',
      customerId: inquiry.customerId,
      customerName: inquiry.customerNameSnapshot,
      contactInfo: inquiry.customerContactSnapshot,
      customerEmail: inquiry.customerEmail,
      serviceId: inquiry.serviceId,
      referenceCode: inquiry.referenceCode,
      orderItem: inquiry.orderItem || SERVICE_NAMES[inquiry.serviceId] || inquiry.serviceId,
      quantity: inquiry.quantity ?? 1,
      totalAmount: typeof inquiry.totalPrice === 'number' ? inquiry.totalPrice : null,
      paymentStatus: null,
      paidAmount: null,
      status: inquiry.status === 'Answered' ? 'In Progress' : inquiry.status,
      orderDate: inquiry.submittedAt,
      statusUpdatedAt: inquiry.updatedAt,
      completedAt: inquiry.completedAt ?? null,
      createdAt: inquiry.submittedAt,
    }));
  const completedHistory = customerOrders.filter(isCompletedOrder);
  const hasLegacyCompletedOrder = !selectedDetail?.orders && completedHistory.length === 0 && selectedDetail?.client.orderStatus === 'Done';
  const historyCount = customerOrders.length + (hasLegacyCompletedOrder ? 1 : 0);
  const mostRecentOrder = [...customerOrders].sort((first, second) =>
    new Date(second.orderDate).getTime() - new Date(first.orderDate).getTime(),
  )[0];
  const totalSpent = customerOrders.reduce((sum, order) => sum + customerOrderSpend(order), 0)
    + (hasLegacyCompletedOrder && typeof selectedDetail?.client.totalPrice === 'number'
      ? Math.max(0, selectedDetail.client.totalPrice)
      : 0);
  const detailProfile = selectedDetail?.profile;
  const detailStatus = detailLoading && !detailProfile
    ? 'Loading'
    : detailProfile?.accountStatus ?? (detailError ? 'Unavailable' : 'Guest');

  async function prepareDeleteCustomerRecords(client: ClientItem) {
    setError(null);
    setDeleteRecordPin('');
    try {
      const detail = await apiRequest<{ client: ClientItem; orders?: OrderTransactionItem[] }>(`/api/admin/clients/${encodeURIComponent(client.id)}`);
      setDeleteRecordTarget({ client, orders: detail.orders ?? [] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load this customer’s order records.');
    }
  }

  async function confirmDeleteCustomerRecords() {
    if (!deleteRecordTarget || deleteRecordBusyRef.current) return;
    if (!/^\d{6}$/.test(deleteRecordPin)) {
      setError('Enter your 6-digit security PIN to confirm deleting these records.');
      return;
    }
    deleteRecordBusyRef.current = true;
    setDeleteRecordBusy(true);
    const currentId = deleteRecordTarget.client.id;
    try {
      await apiRequest('/api/admin/auth/reauth', {
        method: 'POST',
        body: { pin: deleteRecordPin },
      });
      const result = await apiRequest<{ deletedCount: number; requestedCount: number; partial: boolean }>(
        `/api/admin/clients/${encodeURIComponent(currentId)}/records`, { method: 'DELETE' },
      );
      setDeleteRecordTarget(null);
      setDeleteRecordPin('');
      if (selectedDetail?.client.id === currentId) setSelectedDetail(null);
      setNotice(result.partial
        ? `Deleted ${result.deletedCount} of ${result.requestedCount} order records. Reloading to show the remaining records.`
        : `Deleted ${result.deletedCount} order record${result.deletedCount === 1 ? '' : 's'} for ${deleteRecordTarget.client.fullName}. The online account was not changed.`);
      await loadClients();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete this customer’s order records.');
    } finally {
      deleteRecordBusyRef.current = false;
      setDeleteRecordBusy(false);
      setDeleteRecordPin('');
    }
  }

  async function confirmDeleteOrderRecord() {
    if (!deleteOrderTarget || deleteOrderBusyRef.current) return;
    deleteOrderBusyRef.current = true;
    setDeleteOrderBusy(true);
    const currentId = selectedDetail?.client.id;
    try {
      await apiRequest(`/api/admin/order-transactions/${encodeURIComponent(deleteOrderTarget.id)}`, { method: 'DELETE' });
      setDeleteOrderTarget(null);
      setNotice(`Deleted order ${deleteOrderTarget.referenceCode}.`);
      await loadClients();
      if (currentId) await inspectClient(currentId, 'history');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete this order record.');
    } finally {
      deleteOrderBusyRef.current = false;
      setDeleteOrderBusy(false);
    }
  }

  async function saveWalkInOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingWalkIn || walkInSavingRef.current) return;
    walkInSavingRef.current = true;
    setWalkInSaving(true);
    setWalkInEditError(null);
    const currentId = selectedDetail?.client.id;
    try {
      const result = await apiRequest<{ order: WalkInOrderItem }>(`/api/admin/walk-in-orders/${encodeURIComponent(editingWalkIn.id)}`, {
        method: 'PATCH',
        body: {
          customerName: editingWalkIn.customerName,
          contactNumber: editingWalkIn.contactNumber,
          productService: editingWalkIn.productService,
          quantity: editingWalkIn.quantity,
          totalAmount: editingWalkIn.totalAmount,
          paymentStatus: editingWalkIn.paymentStatus,
          orderDate: editingWalkIn.orderDate,
          completionStatus: editingWalkIn.completionStatus,
        },
      });
      setEditingWalkIn(null);
      setNotice(`Walk-in order ${result.order.referenceCode} updated.`);
      await loadClients();
      if (currentId) await inspectClient(currentId, 'history');
    } catch (err) {
      setWalkInEditError(err instanceof Error ? err.message : 'Unable to update this walk-in order.');
    } finally {
      walkInSavingRef.current = false;
      setWalkInSaving(false);
    }
  }

  function renderCustomerOrder(order: OrderTransactionItem) {
    const serviceName = order.serviceId ? SERVICE_NAMES[order.serviceId] || order.serviceId : order.orderItem;
    const statusText = getRecordStatusLabel(order.status);
    const statusClass = order.status === 'Completed' || order.status === 'Done'
      ? 'border-[#C8DDCB] bg-[#E6F0E5] text-[#356348]'
      : order.status === 'Cancelled'
        ? 'border-[#F2C5B9] bg-[#FFF0EA] text-[#A63A27]'
        : order.status === 'In Progress'
          ? 'border-[#BDD5E9] bg-[#DCEAF5] text-[#3D6788]'
          : 'border-[#F1D89E] bg-[#FCEBC5] text-[#896613]';
    return (
      <li key={order.id} className="rounded-xl border border-[#DCE8ED] bg-white p-3 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-[#667982]">
              {order.referenceCode} · {formatSourceLabel(order.source)}
            </p>
            <p className="mt-1 font-semibold text-[#151515]">{order.orderItem || serviceName}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${statusClass}`}>{statusText}</span>
            <div className="relative">
              <button type="button" aria-label={`Order actions for ${order.referenceCode}`} aria-haspopup="menu" aria-expanded={recordMenuId === order.id} onClick={(event) => { event.stopPropagation(); setRecordMenuId((current) => current === order.id ? null : order.id); }} className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[#536F79] hover:bg-[#F5FAFC]"><MoreVertical className="h-5 w-5" aria-hidden="true" /></button>
              {recordMenuId === order.id && <><button type="button" aria-label="Close order actions" className="fixed inset-0 z-20 cursor-default" onClick={() => setRecordMenuId(null)} /><div role="menu" className="absolute right-0 z-30 mt-1 w-48 rounded-xl border border-[#DCE8ED] bg-white p-1.5 shadow-lg">
                {order.source === 'walk-in' && <button type="button" role="menuitem" onClick={(event) => { event.stopPropagation(); setEditingWalkIn(toEditableWalkInOrder(order)); setWalkInEditError(null); setRecordMenuId(null); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-[#536F79] hover:bg-[#F5FAFC]"><Pencil className="h-4 w-4" />Edit walk-in order</button>}
                <button type="button" role="menuitem" onClick={(event) => { event.stopPropagation(); setDeleteOrderTarget(order); setRecordMenuId(null); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-[#A63A27] hover:bg-[#FFF0EA]"><Trash2 className="h-4 w-4" />Delete Record</button>
              </div></>}
            </div>
          </div>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-[#F0F5F7] pt-3 text-sm sm:grid-cols-4">
          <div><dt className="text-xs text-[#667982]">Order date</dt><dd className="mt-1 font-medium text-[#151515]">{formatRecordDate(order.orderDate)}</dd></div>
          <div><dt className="text-xs text-[#667982]">Service</dt><dd className="mt-1 font-medium text-[#151515]">{serviceName}</dd></div>
          <div><dt className="text-xs text-[#667982]">Quantity</dt><dd className="mt-1 font-medium text-[#151515]">{order.quantity}</dd></div>
          <div><dt className="text-xs text-[#667982]">Amount</dt><dd className="mt-1 font-semibold text-[#087fa1]">{typeof order.totalAmount === 'number' ? formatRecordAmount(order.totalAmount) : 'Unavailable'}</dd></div>
          {(order.paymentStatus || order.source === 'walk-in') && <div><dt className="text-xs text-[#667982]">Payment</dt><dd className="mt-1 font-medium text-[#151515]">{order.paymentStatus ?? 'Unknown'}{typeof order.paidAmount === 'number' ? ` · ${formatRecordAmount(order.paidAmount)} paid` : ''}</dd></div>}
        </dl>
      </li>
    );
  }

  const loadClients = useCallback(async (silent = false) => {
    const qs = new URLSearchParams({
      scope: 'customer-records',
      search: search.trim(),
      sort: 'newest',
      source: sourceFilter,
      page: String(page),
      pageSize: '15',
    });
    const path = `/api/admin/clients?${qs.toString()}`;
    const cached = getCachedApiResponse<{ clients: ClientItem[]; total: number }>(path);
    if (!silent && cached) {
      setClients(cached.clients);
      setTotal(cached.total);
      setLoading(false);
    } else if (!silent) {
      setLoading(true);
    }
    try {
      const data = await apiRequest<{ clients: ClientItem[]; total: number }>(
        path,
      );
      setClients(data.clients);
      setTotal(data.total);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load completed customer records.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [search, page, sourceFilter]);

  useEffect(() => {
    void loadClients();
    return startVisiblePolling(() => loadClients(true), 15_000);
  }, [loadClients]);

  useEffect(() => {
    const clientId = selectedDetail?.client.id;
    if (!clientId) return;
    let active = true;
    const refreshSelectedDetail = async () => {
      const data = await apiRequest<{ client: ClientItem; inquiries: InquiryItem[]; orders?: OrderTransactionItem[]; profile?: ClientDetailProfile }>(
        `/api/admin/clients/${encodeURIComponent(clientId)}`,
      );
      if (active) setSelectedDetail((current) => current?.client.id === clientId ? data : current);
    };
    return startVisiblePolling(() => refreshSelectedDetail().catch(() => undefined), 15_000);
  }, [selectedDetail?.client.id]);

  async function inspectClient(id: string, initialTab: CustomerDetailTab = 'overview') {
    setError(null);
    setDetailError(null);
    setDetailTab(initialTab);
    setDetailLoading(true);
    const rowClient = clients.find((client) => client.id === id);
    if (rowClient) setSelectedDetail({ client: rowClient, inquiries: [], orders: [] });
    try {
      const data = await apiRequest<{ client: ClientItem; inquiries: InquiryItem[]; orders?: OrderTransactionItem[]; profile?: ClientDetailProfile }>(
        `/api/admin/clients/${encodeURIComponent(id)}`,
      );
      setSelectedDetail(data);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Unable to load this customer’s details.');
    } finally {
      setDetailLoading(false);
    }
  }

  async function editLatestWalkInOrder(client: ClientItem) {
    setError(null);
    try {
      const detail = await apiRequest<{ client: ClientItem; orders?: OrderTransactionItem[] }>(
        `/api/admin/clients/${encodeURIComponent(client.id)}`,
      );
      const order = detail.orders?.find((candidate) => candidate.source === 'walk-in');
      if (!order) {
        setError(`No editable walk-in order is available for ${client.fullName}.`);
        return;
      }
      setEditingWalkIn(toEditableWalkInOrder(order));
      setWalkInEditError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load this walk-in order for editing.');
    }
  }

  function openExportDialog(format: CustomerExportFormat) {
    setExportFormat(format);
    setExportAllRecords(false);
    setExportStartDate('');
    setExportEndDate('');
    setExportError(null);
    setExportDialogOpen(true);
  }

  async function handleExportCustomerRecords(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setExportError(null);
    if (!exportAllRecords) {
      if (!isValidDateInput(exportStartDate) || !isValidDateInput(exportEndDate)) {
        setExportError('Choose a valid start date and end date, or select Export all records.');
        return;
      }
      if (exportStartDate > exportEndDate) {
        setExportError('The start date must be on or before the end date.');
        return;
      }
    }

    setExportingRecords(true);
    try {
      const searchNote = search.trim() ? `Search: ${search.trim().slice(0, 80)}` : 'Search: all customers';
      const dateNote = exportAllRecords
        ? 'Date added: all dates'
        : `Date added: ${formatDateInput(exportStartDate)} to ${formatDateInput(exportEndDate)}`;
      const subtitle = `${dateNote} | ${searchNote}`;
      const today = localDateKey(new Date()) || 'today';
      const dateRange = exportAllRecords ? 'all-dates' : `${exportStartDate}_to_${exportEndDate}`;
      const fileName = `customer-records_${dateRange}_${today}.${exportFormat === 'excel' ? 'xlsx' : 'pdf'}`;

      if (exportFormat === 'excel') {
        const [matchingClients, matchingWalkIns] = await Promise.all([
          fetchAllMatchingCustomerRecords(search, 'online'),
          fetchAllMatchingWalkInOrders(search),
        ]);
        const filteredClients = exportAllRecords
          ? matchingClients
          : matchingClients.filter((client) => {
              const addedDate = localDateKey(client.createdAt);
              return addedDate && addedDate >= exportStartDate && addedDate <= exportEndDate;
            });
        const filteredWalkIns = exportAllRecords
          ? matchingWalkIns
          : matchingWalkIns.filter((order) => {
              const addedDate = localDateKey(order.createdAt);
              return addedDate && addedDate >= exportStartDate && addedDate <= exportEndDate;
            });
        const onlineRows = await fetchCustomerExportRows(filteredClients);
        const walkInRows: CustomerRecordExcelRow[] = filteredWalkIns.map((order) => ({
          name: order.customerName,
          orderItem: order.productService,
          quantity: order.quantity,
          total: order.totalAmount,
          orderDate: formatExportOrderDate(order.orderDate),
          status: order.completionStatus,
        }));
        const rows = [...onlineRows, ...walkInRows];
        if (rows.length === 0) {
          setExportError('No customer records match the current search and date range.');
          return;
        }

        exportCustomerRecordsToExcel(rows, subtitle, fileName);
        setExportDialogOpen(false);
        setNotice(`Exported ${rows.length} customer ${rows.length === 1 ? 'record' : 'records'} to Excel.`);
        return;
      }

      const matchingClients = await fetchAllMatchingCustomerRecords(search, 'online');
      const filteredClients = exportAllRecords
        ? matchingClients
        : matchingClients.filter((client) => {
            const addedDate = localDateKey(client.createdAt);
            return addedDate && addedDate >= exportStartDate && addedDate <= exportEndDate;
          });
      if (filteredClients.length === 0) {
        setExportError('No customer records match the current search and date range.');
        return;
      }

      const rows: CustomerRecordExportRow[] = filteredClients.map((client) => ({
        name: client.fullName,
        contact: client.contactInfo || '—',
        completedOrders: client.completedOrderCount ?? 0,
        latestCompletion: client.latestCompletedAt
          ? formatRecordDate(client.latestCompletedAt)
          : client.statusUpdatedAt
            ? formatRecordDate(client.statusUpdatedAt)
            : 'Date unavailable',
        dateAdded: formatRecordDate(client.createdAt),
      }));

      exportCustomerRecordsToPdf(rows, subtitle, fileName);

      setExportDialogOpen(false);
      setNotice(`Exported ${rows.length} customer ${rows.length === 1 ? 'record' : 'records'} to PDF.`);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Unable to export customer records. Please try again.');
    } finally {
      setExportingRecords(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / 15));

  return (
    <div className="w-full space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#151515]">Customer Records</h1>
          <p className="mt-1 max-w-2xl text-sm text-[#667982]">All customers with recorded online, walk-in, and legacy orders appear here. Open a record to review the complete order history.</p>
        </div>
        {sourceFilter === 'online' && <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          <button type="button" onClick={() => openExportDialog('excel')} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#BFEAF4] bg-[#F0FBFD] px-4 text-sm font-semibold text-[#087fa1] hover:bg-[#E4F8FC] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] sm:whitespace-nowrap">
            <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />Export to Excel
          </button>
          <button type="button" onClick={() => openExportDialog('pdf')} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#DCE8ED] bg-white px-4 text-sm font-semibold text-[#536F79] hover:bg-[#F5FAFC] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] sm:whitespace-nowrap">
            <FileText className="h-4 w-4" aria-hidden="true" />Export to PDF
          </button>
        </div>}
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#B91C1C]">
          <span>{error}</span>
          <button type="button" onClick={() => void loadClients()} className="min-h-11 rounded-lg border border-[#FCA5A5] bg-white px-3 font-semibold text-[#991B1B]">Retry</button>
        </div>
      )}
      {notice && <div role="status" className="rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-4 py-3 text-sm text-[#166534]">{notice}</div>}

      <div aria-label="Filter customer records" className="inline-flex flex-wrap gap-1 rounded-xl border border-[#DCE8ED] bg-[#F5FAFC] p-1">
        {([
          ['all', 'All Customers'],
          ['online', 'Online Customers'],
          ['walk-in', 'Walk-in Customers'],
        ] as const).map(([value, label]) => (
          <button key={value} type="button" aria-pressed={sourceFilter === value} onClick={() => { setSourceFilter(value); setPage(1); }} className={`min-h-10 rounded-lg px-3 text-sm font-semibold transition-colors ${sourceFilter === value ? 'bg-white text-[#087fa1] shadow-sm' : 'text-[#667982] hover:bg-white/70'}`}>
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative w-full max-w-md">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#858585]" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search customer or order..."
            aria-label="Search customer records"
            className="h-10 w-full rounded-xl border border-[#DCE8ED] bg-white pl-10 pr-4 text-sm text-[#151515]"
          />
        </div>
        <WalkInOrdersPanel onNotice={(message) => { setNotice(message); void loadClients(); }} />
      </div>

      {/* One row per reliable customer identity, including online, walk-in, and legacy orders. */}
      <div className="w-full overflow-x-auto overscroll-x-contain rounded-2xl border border-[#DCE8ED] bg-white" role="region" aria-label="Customer records table; scroll horizontally on small screens" tabIndex={0}>
        <table className="w-full min-w-[1120px] text-left text-sm">
          <thead className="border-b border-[#F5FAFC] text-xs font-semibold text-[#667982]">
            <tr>
              <th className="px-4 py-3.5">Name</th>
              <th className="px-4 py-3.5">Contact</th>
              <th className="px-4 py-3.5">Service</th>
              <th className="px-4 py-3.5">Quantity</th>
              <th className="px-4 py-3.5">Total Price</th>
              <th className="px-4 py-3.5">Date Requested</th>
              <th className="px-4 py-3.5">Status</th>
              <th className="px-4 py-3.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#F5FAFC]">
            {loading ? (
              <tr><td colSpan={8} className="px-5 py-16 text-center text-base text-[#667982]">Loading customer records…</td></tr>
            ) : error && clients.length === 0 ? (
              <tr><td colSpan={8} className="px-5 py-16 text-center text-base text-[#667982]">Customer records could not be loaded.</td></tr>
            ) : clients.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-5 py-16 text-center text-base text-[#667982]">
                  No customers match this filter and search.
                </td>
              </tr>
            ) : (
              clients.map((client) => {
                return (
                  <tr
                    key={client.id}
                    onClick={() => void inspectClient(client.id)}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
                      event.preventDefault();
                      void inspectClient(client.id);
                    }}
                    tabIndex={0}
                    aria-label={`Open customer details for ${client.fullName}`}
                    className="cursor-pointer hover:bg-[#F5FAFC] focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#0799bf]"
                  >
                    <td className="px-4 py-3.5">
                      <button type="button" onClick={(event) => { event.stopPropagation(); void inspectClient(client.id); }} className="text-left font-semibold text-[#151515] hover:text-[#087fa1] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0799bf]">{client.fullName}</button>
                      <p className="mt-0.5 text-xs text-[#667982]">{customerSourceLabel(client)}</p>
                    </td>
                    <td className="px-4 py-3.5 text-sm text-[#536F79]">{client.contactInfo || '—'}</td>
                    <td className="max-w-64 px-4 py-3.5 text-sm text-[#26383F]">{getRecordServiceName(client)}</td>
                    <td className="px-4 py-3.5 tabular-nums text-[#26383F]">{typeof client.quantity === 'number' ? client.quantity : '—'}</td>
                    <td className="px-4 py-3.5 font-semibold tabular-nums text-[#087fa1]">{typeof client.totalPrice === 'number' ? formatRecordAmount(client.totalPrice) : '—'}</td>
                    <td className="px-4 py-3.5 text-sm text-[#536F79] tabular-nums">{client.orderDate ? formatRecordDate(client.orderDate) : '—'}</td>
                    <td className="px-4 py-3.5">
                      <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${client.orderStatus === 'Done' || client.orderStatus === 'Completed' ? 'border-[#C8DDCB] bg-[#E6F0E5] text-[#356348]' : client.orderStatus === 'Cancelled' || client.orderStatus === 'Rejected' ? 'border-[#F2C5B9] bg-[#FFF0EA] text-[#A63A27]' : client.orderStatus === 'In Progress' ? 'border-[#BDD5E9] bg-[#DCEAF5] text-[#3D6788]' : 'border-[#F1D89E] bg-[#FCEBC5] text-[#896613]'}`}>{getRecordStatusLabel(client.orderStatus)}</span>
                    </td>
                    <td className="relative px-4 py-3.5 text-right" onClick={(event) => event.stopPropagation()}>
                      <button type="button" onClick={() => setRecordMenuId((current) => current === client.id ? null : client.id)} aria-label={`Actions for ${client.fullName}`} aria-haspopup="menu" aria-expanded={recordMenuId === client.id} className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#536F79] hover:bg-[#F5FAFC]"><MoreVertical className="h-5 w-5" aria-hidden="true" /></button>
                      {recordMenuId === client.id && <><button type="button" aria-label="Close customer actions" className="fixed inset-0 z-20 cursor-default" onClick={() => setRecordMenuId(null)} /><div role="menu" className="absolute right-3 z-30 mt-1 w-56 rounded-xl border border-[#DCE8ED] bg-white p-1.5 text-left shadow-lg">
                        <button type="button" role="menuitem" onClick={() => { setRecordMenuId(null); void inspectClient(client.id); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-sm text-[#536F79] hover:bg-[#F5FAFC]">View Customer</button>
                        {(client.sourceTypes?.some((source) => source === 'walk-in' || source === 'historical') || client.sourceType === 'walk-in') && <button type="button" role="menuitem" onClick={() => { setRecordMenuId(null); void editLatestWalkInOrder(client); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-sm text-[#536F79] hover:bg-[#F5FAFC]"><Pencil className="h-4 w-4" aria-hidden="true" />Edit</button>}
                        <button type="button" role="menuitem" onClick={() => { setRecordMenuId(null); void prepareDeleteCustomerRecords(client); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-sm text-[#A63A27] hover:bg-[#FFF0EA]"><Trash2 className="h-4 w-4" />Delete Record</button>
                      </div></>}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>

        {total > 15 && (
          <div className="flex items-center justify-between border-t border-[#F5FAFC] px-5 py-3 text-xs text-[#667982]">
            <span>
              Page {page} of {totalPages}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="btn-admin-green py-1 px-2.5 text-xs"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="btn-admin-green py-1 px-2.5 text-xs"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Customer Record Detail Panel */}
      {selectedDetail && (
        <AdminModal ariaLabelledBy="client-history-title" onBackdropClick={() => setSelectedDetail(null)} className="p-2 sm:p-4">
          <div className="flex max-h-[calc(100dvh-1rem)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#DCE8ED] bg-[#F5FAFC] shadow-xl sm:max-h-[calc(100dvh-2rem)]">
            <header className="flex items-center gap-3 border-b border-[#DCE8ED] bg-white px-4 py-4 sm:px-6">
              <CustomerRecordAvatar fullName={selectedDetail.client.fullName} avatarUrl={detailProfile?.avatarUrl} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 id="client-history-title" className="truncate text-lg font-bold text-[#151515] sm:text-xl">{selectedDetail.client.fullName}</h2>
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${detailStatus === 'Verified' ? 'bg-[#EAF5EC] text-[#356348]' : detailStatus === 'Unverified' ? 'bg-[#FFF7E8] text-[#9A6700]' : detailStatus === 'Walk-in' ? 'bg-[#E4F8FC] text-[#087fa1]' : 'bg-[#EAF2F5] text-[#526B78]'}`}>{detailStatus === 'Walk-in' ? 'Walk-in Customer' : detailStatus}</span>
                </div>
                <p className="mt-0.5 text-xs text-[#667982] sm:text-sm">Customer since {formatRecordDate(detailProfile?.accountCreatedAt ?? selectedDetail.client.createdAt)}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDetail(null)}
                aria-label="Close customer details"
                className="rounded-lg p-2 text-[#667982] hover:bg-[#F5FAFC] hover:text-[#151515] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0799bf]"
              >
                <X className="h-5 w-5" />
              </button>
            </header>

            <div role="tablist" aria-label="Customer details" className="grid grid-cols-2 gap-1 border-b border-[#DCE8ED] bg-white px-4 py-3 sm:px-6">
              <button
                type="button"
                role="tab"
                id="customer-overview-tab"
                aria-selected={detailTab === 'overview'}
                aria-controls="customer-overview-panel"
                onClick={() => setDetailTab('overview')}
                className={`min-h-10 rounded-xl px-3 text-sm font-semibold transition-colors ${detailTab === 'overview' ? 'bg-[#E4F8FC] text-[#087fa1]' : 'text-[#667982] hover:bg-[#F5FAFC]'}`}
              >Overview</button>
              <button
                type="button"
                role="tab"
                id="customer-history-tab"
                aria-selected={detailTab === 'history'}
                aria-controls="customer-history-panel"
                onClick={() => setDetailTab('history')}
                className={`min-h-10 rounded-xl px-3 text-sm font-semibold transition-colors ${detailTab === 'history' ? 'bg-[#E4F8FC] text-[#087fa1]' : 'text-[#667982] hover:bg-[#F5FAFC]'}`}
              >Order History ({historyCount})</button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
              <section
                id="customer-overview-panel"
                role="tabpanel"
                aria-labelledby="customer-overview-tab"
                tabIndex={detailTab === 'overview' ? 0 : -1}
                hidden={detailTab !== 'overview'}
                className="space-y-4"
              >
                <section className="rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5">
                  <h3 className="text-sm font-bold text-[#151515]">Personal details</h3>
                  {detailLoading && !detailProfile ? (
                    <p className="mt-3 rounded-xl bg-[#F5FAFC] px-3 py-3 text-sm text-[#667982]">Loading saved contact details…</p>
                  ) : detailError && !detailProfile ? (
                    <p role="status" className="mt-3 rounded-xl bg-[#F5FAFC] px-3 py-3 text-sm text-[#667982]">Saved contact details could not be loaded.</p>
                  ) : (
                    <>
                      {detailProfile?.email || detailProfile?.phoneNumber ? (
                        <dl className="mt-3 grid gap-2 sm:grid-cols-2">
                          <div className="min-w-0 rounded-xl bg-[#F5FAFC] p-3">
                            <dt className="text-[10px] font-semibold text-[#667982]">Email / Gmail</dt>
                            <dd className="mt-1 break-all text-sm text-[#26383F]">{detailProfile.email || 'Not provided'}</dd>
                          </div>
                          <div className="min-w-0 rounded-xl bg-[#F5FAFC] p-3">
                            <dt className="text-[10px] font-semibold text-[#667982]">Phone number</dt>
                            <dd className="mt-1 break-words text-sm text-[#26383F]">{detailProfile.phoneNumber || 'Not provided'}</dd>
                          </div>
                        </dl>
                      ) : (
                        <p className="mt-3 rounded-xl border border-dashed border-[#DCE8ED] bg-[#F8FBFC] px-3 py-3 text-sm text-[#667982]">No email or phone number is saved for this customer.</p>
                      )}
                      <div className="mt-3">
                        <h4 className="text-xs font-semibold text-[#667982]">Address</h4>
                        {detailProfile?.addresses.length ? (
                          <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                            {detailProfile.addresses.map((address, index) => (
                              <li key={`${address.label}-${index}`} className="rounded-xl bg-[#F5FAFC] p-3">
                                <p className="text-[10px] font-semibold text-[#667982]">{address.label || 'Saved address'}</p>
                                <p className="mt-1 break-words text-sm text-[#26383F]">{address.address}</p>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="mt-2 rounded-xl border border-dashed border-[#DCE8ED] bg-[#F8FBFC] px-3 py-3 text-sm text-[#667982]">No saved address is available.</p>
                        )}
                      </div>
                    </>
                  )}
                </section>

                <section aria-label="Customer order totals" className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5">
                    <p className="text-xs font-semibold text-[#667982]">Total orders</p>
                    <p className="mt-1 text-2xl font-bold tabular-nums text-[#151515]">{detailLoading ? '…' : detailError ? 'Unavailable' : historyCount}</p>
                  </div>
                  <div className="rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5">
                    <p className="text-xs font-semibold text-[#667982]">Total spent</p>
                    <p className="mt-1 text-2xl font-bold tabular-nums text-[#087fa1]">{detailLoading ? '…' : detailError ? 'Unavailable' : formatRecordAmount(totalSpent)}</p>
                  </div>
                </section>

                <section aria-labelledby="client-last-order-heading" className="rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5">
                  <h3 id="client-last-order-heading" className="text-sm font-bold text-[#151515]">Last order</h3>
                  {detailLoading ? (
                    <p className="mt-3 rounded-xl bg-[#F5FAFC] px-3 py-3 text-sm text-[#667982]">Loading order details…</p>
                  ) : detailError ? (
                    <p role="status" className="mt-3 rounded-xl border border-dashed border-[#DCE8ED] bg-[#F8FBFC] px-3 py-3 text-sm text-[#667982]">Order details could not be loaded.</p>
                  ) : mostRecentOrder ? (
                    <ul className="mt-3">{renderCustomerOrder(mostRecentOrder)}</ul>
                  ) : hasLegacyCompletedOrder && selectedDetail ? (
                    <div className="mt-3 rounded-xl border border-[#DCE8ED] bg-[#F8FBFC] p-3 text-sm">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="text-xs font-semibold text-[#667982]">{selectedDetail.client.referenceCode ?? `CL-${selectedDetail.client.id.slice(0, 6).toUpperCase()}`}</p>
                          <p className="mt-1 font-semibold text-[#151515]">{selectedDetail.client.orderItem || 'Completed order'}</p>
                        </div>
                        <span className="inline-flex shrink-0 rounded-full border border-[#C8DDCB] bg-[#E6F0E5] px-2.5 py-1 text-xs font-semibold text-[#356348]">Completed</span>
                      </div>
                      <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-[#DCE8ED] pt-3 text-sm">
                        <div><dt className="text-xs text-[#667982]">Order date</dt><dd className="mt-1 font-medium text-[#151515]">{formatRecordDate(selectedDetail.client.orderDate ?? selectedDetail.client.statusUpdatedAt ?? selectedDetail.client.updatedAt)}</dd></div>
                        {typeof selectedDetail.client.quantity === 'number' && <div><dt className="text-xs text-[#667982]">Quantity</dt><dd className="mt-1 font-medium text-[#151515]">{selectedDetail.client.quantity}</dd></div>}
                        <div><dt className="text-xs text-[#667982]">Amount</dt><dd className="mt-1 font-semibold text-[#087fa1]">{typeof selectedDetail.client.totalPrice === 'number' ? formatRecordAmount(selectedDetail.client.totalPrice) : 'Unavailable'}</dd></div>
                      </dl>
                    </div>
                  ) : (
                    <p className="mt-3 rounded-xl border border-dashed border-[#DCE8ED] bg-[#F8FBFC] px-3 py-3 text-sm text-[#667982]">No order details are available for this customer.</p>
                  )}
                </section>
              </section>

              <section
                id="customer-history-panel"
                role="tabpanel"
                aria-labelledby="customer-history-tab"
                tabIndex={detailTab === 'history' ? 0 : -1}
                hidden={detailTab !== 'history'}
              >
                <h3 className="text-sm font-bold text-[#151515]">Order History ({historyCount})</h3>
                {detailLoading ? (
                  <p className="mt-3 rounded-xl bg-white px-3 py-3 text-sm text-[#667982]">Loading order history…</p>
                ) : detailError ? (
                  <p role="status" className="mt-3 rounded-xl border border-dashed border-[#DCE8ED] bg-white px-3 py-3 text-sm text-[#667982]">Order history could not be loaded.</p>
                ) : historyCount === 0 ? (
                  <p className="mt-3 rounded-xl border border-dashed border-[#DCE8ED] bg-white px-3 py-3 text-sm text-[#667982]">No order details are available for this customer.</p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {hasLegacyCompletedOrder && selectedDetail && (
                      <li className="rounded-xl border border-[#DCE8ED] bg-white p-3 text-sm">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="text-xs font-semibold text-[#667982]">{selectedDetail.client.referenceCode ?? `CL-${selectedDetail.client.id.slice(0, 6).toUpperCase()}`}</p>
                            <p className="mt-1 font-semibold text-[#151515]">{selectedDetail.client.orderItem || 'Completed order'}</p>
                          </div>
                          <span className="inline-flex shrink-0 rounded-full border border-[#C8DDCB] bg-[#E6F0E5] px-2.5 py-1 text-xs font-semibold text-[#356348]">Completed</span>
                        </div>
                        <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-[#F0F5F7] pt-3 text-sm">
                          <div><dt className="text-xs text-[#667982]">Order date</dt><dd className="mt-1 font-medium text-[#151515]">{formatRecordDate(selectedDetail.client.orderDate ?? selectedDetail.client.statusUpdatedAt ?? selectedDetail.client.updatedAt)}</dd></div>
                          {typeof selectedDetail.client.quantity === 'number' && <div><dt className="text-xs text-[#667982]">Quantity</dt><dd className="mt-1 font-medium text-[#151515]">{selectedDetail.client.quantity}</dd></div>}
                          <div><dt className="text-xs text-[#667982]">Amount</dt><dd className="mt-1 font-semibold text-[#087fa1]">{typeof selectedDetail.client.totalPrice === 'number' ? formatRecordAmount(selectedDetail.client.totalPrice) : 'Unavailable'}</dd></div>
                        </dl>
                      </li>
                    )}
                    {customerOrders.map((inquiry) => renderCustomerOrder(inquiry))}
                  </ul>
                )}
              </section>
            </div>

          </div>
        </AdminModal>
      )}

      {deleteRecordTarget && (
        <AdminModal role="alertdialog" ariaLabelledBy="delete-customer-records-title" ariaDescribedBy="delete-customer-records-description" onBackdropClick={() => { if (!deleteRecordBusy) { setDeleteRecordTarget(null); setDeleteRecordPin(''); setError(null); } }} className="p-2 sm:p-4">
          <section className="w-full max-w-lg rounded-2xl border border-[#DCE8ED] bg-white p-5 shadow-xl sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="delete-customer-records-title" className="text-lg font-bold text-[#151515]">Delete customer records?</h2>
                <p id="delete-customer-records-description" className="mt-2 text-sm leading-6 text-[#536F79]">
                  This permanently deletes {deleteRecordTarget.orders.length} transaction record{deleteRecordTarget.orders.length === 1 ? '' : 's'} for <strong>{deleteRecordTarget.client.fullName}</strong>, including online, walk-in, and legacy orders. Their website login account and reviews will remain.
                </p>
              </div>
              <button type="button" aria-label="Close confirmation" disabled={deleteRecordBusy} onClick={() => { setDeleteRecordTarget(null); setDeleteRecordPin(''); setError(null); }} className="rounded-lg p-2 text-[#667982] hover:bg-[#F5FAFC] disabled:opacity-50"><X className="h-5 w-5" /></button>
            </div>
            <label className="mt-4 block text-xs font-semibold text-[#536F79]">
              Confirm with your 6-digit security PIN
              <input
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                pattern="[0-9]{6}"
                maxLength={6}
                value={deleteRecordPin}
                onChange={(event) => { setDeleteRecordPin(event.target.value.replace(/\D/g, '').slice(0, 6)); setError(null); }}
                onKeyDown={(event) => { if (event.key === 'Enter') void confirmDeleteCustomerRecords(); }}
                aria-label="6-digit security PIN"
                className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm font-normal tracking-[0.35em] text-[#151515] focus:border-[#0799bf]"
              />
            </label>
            {error && <p role="alert" className="mt-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-sm text-[#B91C1C]">{error}</p>}
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" disabled={deleteRecordBusy} onClick={() => { setDeleteRecordTarget(null); setDeleteRecordPin(''); setError(null); }} className="min-h-11 rounded-xl border border-[#DCE8ED] px-4 text-sm font-semibold text-[#536F79] hover:bg-[#F5FAFC] disabled:opacity-50">Cancel</button>
              <button type="button" disabled={deleteRecordBusy || deleteRecordPin.length !== 6} onClick={() => void confirmDeleteCustomerRecords()} className="min-h-11 rounded-xl bg-[#B42318] px-4 text-sm font-semibold text-white hover:bg-[#912018] disabled:opacity-60">{deleteRecordBusy ? 'Deleting…' : 'Delete records'}</button>
            </div>
          </section>
        </AdminModal>
      )}

      {deleteOrderTarget && (
        <AdminModal role="alertdialog" ariaLabelledBy="delete-order-title" ariaDescribedBy="delete-order-description" onBackdropClick={() => { if (!deleteOrderBusy) setDeleteOrderTarget(null); }} className="p-2 sm:p-4">
          <section className="w-full max-w-lg rounded-2xl border border-[#DCE8ED] bg-white p-5 shadow-xl sm:p-6">
            <h2 id="delete-order-title" className="text-lg font-bold text-[#151515]">Delete this order record?</h2>
            <p id="delete-order-description" className="mt-2 text-sm leading-6 text-[#536F79]">This permanently removes order <strong>{deleteOrderTarget.referenceCode}</strong> ({formatSourceLabel(deleteOrderTarget.source)}) for {deleteOrderTarget.customerName}. The customer login account is not affected.</p>
            {error && <p role="alert" className="mt-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-sm text-[#B91C1C]">{error}</p>}
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" disabled={deleteOrderBusy} onClick={() => setDeleteOrderTarget(null)} className="min-h-11 rounded-xl border border-[#DCE8ED] px-4 text-sm font-semibold text-[#536F79] hover:bg-[#F5FAFC] disabled:opacity-50">Cancel</button>
              <button type="button" disabled={deleteOrderBusy} onClick={() => void confirmDeleteOrderRecord()} className="min-h-11 rounded-xl bg-[#B42318] px-4 text-sm font-semibold text-white hover:bg-[#912018] disabled:opacity-60">{deleteOrderBusy ? 'Deleting…' : 'Delete order'}</button>
            </div>
          </section>
        </AdminModal>
      )}

      {editingWalkIn && (
        <AdminModal ariaLabelledBy="edit-walk-in-title" onBackdropClick={() => { if (!walkInSaving) setEditingWalkIn(null); }} className="p-2 sm:p-4">
          <form onSubmit={(event) => void saveWalkInOrder(event)} className="max-h-[calc(100dvh-1rem)] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#DCE8ED] bg-white shadow-xl sm:max-h-[calc(100dvh-2rem)]">
            <header className="flex items-start justify-between gap-4 border-b border-[#DCE8ED] px-5 py-4 sm:px-6">
              <div><h2 id="edit-walk-in-title" className="text-lg font-bold text-[#151515]">Edit walk-in order</h2><p className="mt-1 text-sm text-[#667982]">{editingWalkIn.referenceCode} · Walk-in Customer</p></div>
              <button type="button" disabled={walkInSaving} onClick={() => setEditingWalkIn(null)} aria-label="Close editor" className="rounded-lg p-2 text-[#667982] hover:bg-[#F5FAFC] disabled:opacity-50"><X className="h-5 w-5" /></button>
            </header>
            <div className="grid gap-4 p-5 sm:grid-cols-2 sm:p-6">
              {walkInEditError && <p role="alert" className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-sm text-[#B91C1C] sm:col-span-2">{walkInEditError}</p>}
              <label className="text-sm font-semibold text-[#536F79]">Customer name<input required minLength={2} maxLength={100} value={editingWalkIn.customerName} onChange={(event) => setEditingWalkIn((current) => current ? { ...current, customerName: event.target.value } : current)} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm font-normal text-[#151515]" /></label>
              <label className="text-sm font-semibold text-[#536F79]">Contact number{editingWalkIn.sourceHistoricalLogId && <span className="font-normal"> (Optional)</span>}<input required={!editingWalkIn.sourceHistoricalLogId || Boolean(editingWalkIn.contactNumber)} minLength={editingWalkIn.sourceHistoricalLogId && !editingWalkIn.contactNumber ? undefined : 5} maxLength={40} value={editingWalkIn.contactNumber} onChange={(event) => setEditingWalkIn((current) => current ? { ...current, contactNumber: event.target.value } : current)} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm font-normal text-[#151515]" /></label>
              <label className="text-sm font-semibold text-[#536F79] sm:col-span-2">Product or service<input required minLength={2} maxLength={160} value={editingWalkIn.productService} onChange={(event) => setEditingWalkIn((current) => current ? { ...current, productService: event.target.value } : current)} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm font-normal text-[#151515]" /></label>
              <label className="text-sm font-semibold text-[#536F79]">Quantity<input type="number" required min={1} max={100000} step={1} value={editingWalkIn.quantity} onChange={(event) => setEditingWalkIn((current) => current ? { ...current, quantity: Number(event.target.value) } : current)} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm font-normal text-[#151515]" /></label>
              <label className="text-sm font-semibold text-[#536F79]">Total amount (₱)<input type="number" required min={0} max={9999999999.99} step="0.01" value={editingWalkIn.totalAmount} onChange={(event) => setEditingWalkIn((current) => current ? { ...current, totalAmount: Number(event.target.value) } : current)} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm font-normal text-[#151515]" /></label>
              <label className="text-sm font-semibold text-[#536F79]">Payment status<select value={editingWalkIn.paymentStatus ?? 'Unknown'} onChange={(event) => setEditingWalkIn((current) => current ? { ...current, paymentStatus: event.target.value === 'Unknown' ? null : event.target.value as WalkInOrderItem['paymentStatus'] } : current)} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] bg-white px-3 text-sm font-normal text-[#151515]">{editingWalkIn.sourceHistoricalLogId && <option>Unknown</option>}<option>Paid</option><option>Unpaid</option><option>Partially Paid</option></select></label>
              <label className="text-sm font-semibold text-[#536F79]">Order date<input type="date" required value={editingWalkIn.orderDate} onChange={(event) => setEditingWalkIn((current) => current ? { ...current, orderDate: event.target.value } : current)} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm font-normal text-[#151515]" /></label>
              <label className="text-sm font-semibold text-[#536F79] sm:col-span-2">Order status<select value={editingWalkIn.completionStatus} onChange={(event) => setEditingWalkIn((current) => current ? { ...current, completionStatus: event.target.value as WalkInOrderItem['completionStatus'] } : current)} className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] bg-white px-3 text-sm font-normal text-[#151515]"><option>Pending</option><option>In Progress</option><option>Completed</option>{editingWalkIn.sourceHistoricalLogId && <option>Cancelled</option>}</select></label>
            </div>
            <footer className="flex flex-col-reverse gap-2 border-t border-[#DCE8ED] px-5 py-4 sm:flex-row sm:justify-end sm:px-6">
              <button type="button" disabled={walkInSaving} onClick={() => setEditingWalkIn(null)} className="min-h-11 rounded-xl border border-[#DCE8ED] px-4 text-sm font-semibold text-[#536F79] hover:bg-[#F5FAFC] disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={walkInSaving} className="min-h-11 rounded-xl bg-[#0799bf] px-4 text-sm font-semibold text-white hover:bg-[#087fa1] disabled:opacity-60">{walkInSaving ? 'Saving…' : 'Save changes'}</button>
            </footer>
          </form>
        </AdminModal>
      )}

      {exportDialogOpen && (
        <AdminModal ariaLabelledBy="customer-records-export-title" onBackdropClick={() => { if (!exportingRecords) setExportDialogOpen(false); }} className="p-2 sm:p-4">
          <form onSubmit={(event) => void handleExportCustomerRecords(event)} className="max-h-[calc(100dvh-1rem)] w-full max-w-xl overflow-y-auto rounded-2xl border border-[#DCE8ED] bg-white shadow-xl sm:max-h-[calc(100dvh-2rem)]">
            <header className="flex items-start justify-between gap-4 border-b border-[#DCE8ED] px-4 py-4 sm:px-6 sm:py-5">
              <div>
                <h2 id="customer-records-export-title" className="text-lg font-bold text-[#151515] sm:text-xl">Export customer records</h2>
                <p id="customer-records-export-help" className="mt-1 text-sm leading-5 text-[#667982]">Choose a date-added range. Your current customer search will be applied to the export.</p>
              </div>
              <button type="button" onClick={() => setExportDialogOpen(false)} disabled={exportingRecords} aria-label="Close export options" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#667982] hover:bg-[#F5FAFC] hover:text-[#151515] disabled:opacity-50">
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </header>
            <div className="space-y-4 p-4 sm:p-6">
              {exportError && <div role="alert" className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-3 text-sm text-[#B91C1C]">{exportError}</div>}
              <label className="flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border border-[#DCE8ED] bg-[#F8FBFC] p-3.5">
                <input type="checkbox" checked={exportAllRecords} onChange={(event) => { setExportAllRecords(event.target.checked); setExportError(null); }} className="mt-0.5 h-5 w-5 shrink-0 accent-[#087fa1]" />
                <span>
                  <span className="block text-sm font-semibold text-[#151515]">Export all records</span>
                  <span className="mt-0.5 block text-xs leading-5 text-[#667982]">Includes all customers matching the current search.</span>
                </span>
              </label>
              {!exportAllRecords && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label htmlFor="customer-records-export-start" className="block text-xs font-semibold text-[#536F79]">
                    Start date added
                    <input id="customer-records-export-start" type="date" value={exportStartDate} onChange={(event) => { setExportStartDate(event.target.value); setExportError(null); }} aria-describedby="customer-records-export-help" className="mt-1.5 h-12 w-full min-w-0 rounded-xl border border-[#DCE8ED] bg-white px-3 text-sm text-[#151515] focus:border-[#0799bf] focus:outline-none focus:ring-2 focus:ring-[#0799bf]/15" />
                  </label>
                  <label htmlFor="customer-records-export-end" className="block text-xs font-semibold text-[#536F79]">
                    End date added
                    <input id="customer-records-export-end" type="date" value={exportEndDate} onChange={(event) => { setExportEndDate(event.target.value); setExportError(null); }} aria-describedby="customer-records-export-help" className="mt-1.5 h-12 w-full min-w-0 rounded-xl border border-[#DCE8ED] bg-white px-3 text-sm text-[#151515] focus:border-[#0799bf] focus:outline-none focus:ring-2 focus:ring-[#0799bf]/15" />
                  </label>
                </div>
              )}
              <p className="rounded-xl bg-[#F5FAFC] px-3.5 py-3 text-xs leading-5 text-[#667982]">
                File format: <strong className="text-[#26383F]">{exportFormat === 'excel' ? 'Excel workbook (.xlsx)' : 'PDF document (.pdf)'}</strong>.
                {search.trim() && <> Search applied: <strong className="break-all text-[#26383F]">{search.trim()}</strong>.</>}
              </p>
            </div>
            <footer className="flex flex-col-reverse gap-2 border-t border-[#DCE8ED] px-4 py-4 sm:flex-row sm:justify-end sm:px-6">
              <button type="button" onClick={() => setExportDialogOpen(false)} disabled={exportingRecords} className="min-h-11 rounded-xl border border-[#DCE8ED] px-4 text-sm font-semibold text-[#536F79] hover:bg-[#F5FAFC] disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={exportingRecords} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#087fa1] px-4 text-sm font-semibold text-white hover:bg-[#076d89] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] disabled:opacity-60">
                {exportingRecords ? <span className="animate-pulse">Preparing export…</span> : <><Download className="h-4 w-4" aria-hidden="true" />Export to {exportFormat === 'excel' ? 'Excel' : 'PDF'}</>}
              </button>
            </footer>
          </form>
        </AdminModal>
      )}

    </div>
  );
}
