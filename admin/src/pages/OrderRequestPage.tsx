import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChatImageAttachment } from '../components/ChatImageAttachment';
import { AdminModal } from '../components/AdminModal';
import { Archive, ArrowRight, Check, ClipboardCheck, Clock3, Download, FileText, LoaderCircle, MessageSquare, Search, ShoppingBag, X } from 'lucide-react';
import { apiRequest, getCachedApiResponse, formatDateTime, SERVICE_NAMES } from '../lib/api';
import { notifyAdminNotificationCountsChanged } from '../lib/adminNotificationEvents';
import { startVisiblePolling } from '../lib/visiblePolling';
import type { InquiryItem, InquiryStatus } from '../types';

type RequestFilter = 'All' | InquiryStatus;

function initialRequestFilter(status: string | null): RequestFilter {
  if (status === 'All') return 'All';
  return ['Pending', 'Answered', 'Completed', 'Cancelled'].includes(status ?? '')
    ? status as InquiryStatus
    : 'Pending';
}

const STATUS_STYLE: Record<InquiryStatus, string> = {
  Pending: 'border-[#F1D89E] bg-[#FCEBC5] text-[#896613]',
  Answered: 'border-[#BDD5E9] bg-[#DCEAF5] text-[#3D6788]',
  Completed: 'border-[#C8DDCB] bg-[#E6F0E5] text-[#356348]',
  Cancelled: 'border-[#F2C5B9] bg-[#FFF0EA] text-[#A63A27]',
};

function serviceLabel(request: InquiryItem): string {
  return request.orderItem || SERVICE_NAMES[request.serviceId] || request.serviceId;
}

function phoneContactLabel(request: InquiryItem): string {
  const accountPhone = request.customerPhoneNumber?.trim();
  if (accountPhone && !accountPhone.includes('@')) return accountPhone;

  const contactParts = request.customerContactSnapshot.split(/[·,;|]/).map((part) => part.trim()).filter(Boolean);
  const phonePart = contactParts.find((part) => {
    if (part.includes('@')) return false;
    const digits = part.replace(/\D/g, '');
    return /^09\d{9}$/.test(digits) || /^639\d{9}$/.test(digits) || (digits.length >= 7 && digits.length <= 15);
  });
  if (phonePart) return phonePart;

  const contact = request.customerContactSnapshot.trim();
  return contact && !contact.includes('@') ? contact : 'Not provided';
}

function RequestCustomerAvatar({ name, avatarUrl }: { name: string; avatarUrl?: string }) {
  const [imageFailed, setImageFailed] = useState(false);
  const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] ?? '').join('').toUpperCase() || 'CU';
  if (avatarUrl && !imageFailed) {
    return <img src={avatarUrl} alt="" onError={() => setImageFailed(true)} className="h-11 w-11 shrink-0 rounded-full border border-[#DCE8ED] object-cover" />;
  }
  return <div aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#E4F8FC] text-sm font-bold text-[#087fa1]">{initials}</div>;
}

function statusLabel(status: RequestFilter): string {
  if (status === 'Answered') return 'Processing';
  if (status === 'Cancelled') return 'Canceled';
  return status;
}

function getAttachmentMimeType(dataUrl: string): string | undefined {
  return dataUrl.match(/^data:([^;,]+)/i)?.[1]?.toLowerCase();
}

function getAttachmentExtension(mimeType: string | undefined): string | undefined {
  if (!mimeType) return undefined;
  const extensions: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
    'image/bmp': 'bmp',
    'application/pdf': 'pdf',
    'application/msword': 'doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'text/plain': 'txt',
  };
  return extensions[mimeType];
}

function getAttachmentName(dataUrl: string, suppliedName?: string): string {
  const extension = getAttachmentExtension(getAttachmentMimeType(dataUrl));
  const pathlessName = suppliedName?.replace(/\\/g, '/').split('/').pop() ?? '';
  const safeName = pathlessName.replace(/[<>:"|?*\u0000-\u001f\u007f]/g, '_').trim().slice(0, 120);
  const stem = safeName.replace(/\.[^.]*$/, '').replace(/[. ]+$/g, '') || 'customer-upload';
  return extension ? `${stem}.${extension}` : safeName || 'customer-upload';
}

function getAttachmentType(dataUrl: string): string {
  const mimeType = getAttachmentMimeType(dataUrl);
  const labels: Record<string, string> = {
    'image/png': 'PNG image',
    'image/jpeg': 'JPEG image',
    'image/jpg': 'JPEG image',
    'image/webp': 'WebP image',
    'image/gif': 'GIF image',
    'image/avif': 'AVIF image',
    'image/bmp': 'BMP image',
    'application/pdf': 'PDF document',
    'application/msword': 'Word document (.doc)',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word document (.docx)',
    'text/plain': 'Text file (.txt)',
  };
  return mimeType ? labels[mimeType] ?? 'Unsupported file type' : 'File type unavailable';
}

function isSupportedAttachment(dataUrl: string): boolean {
  return Boolean(getAttachmentExtension(getAttachmentMimeType(dataUrl)));
}

function isImageAttachment(dataUrl: string): boolean {
  return getAttachmentMimeType(dataUrl)?.startsWith('image/') ?? false;
}

function getArtworkUploadName(request: InquiryItem): string | undefined {
  const answers = Object.values(request.orderFieldAnswers ?? {}).flat();
  const uploadAnswer = answers.find((answer) =>
    /upload|attachment|file/i.test(`${answer.key} ${answer.label}`) && Boolean(answer.value.trim()),
  );
  if (uploadAnswer) return uploadAnswer.value.trim();
  return /(?:Attached print file|Uploaded file):\s*([^\n]+)/i.exec(request.message)?.[1]?.trim();
}

function RequestAttachment({ src, fileName }: { src: string; fileName: string }) {
  const image = isImageAttachment(src);
  const supported = isSupportedAttachment(src);
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-[#EDF4F6] bg-[#FBFDFE] p-3 sm:flex-row sm:items-center">
      {image ? (
        <ChatImageAttachment src={src} alt={`Customer upload: ${fileName}`} downloadName={fileName} />
      ) : (
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-[#E4F8FC] text-[#087fa1]">
          <FileText className="h-6 w-6" aria-hidden="true" />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p className="break-all text-sm font-semibold text-[#152127]">{fileName}</p>
        <p className="mt-1 text-xs text-[#667982]">{getAttachmentType(src)}</p>
      </div>
      {supported ? (
        <a href={src} download={fileName} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-[#BFEAF4] bg-[#F0FBFD] px-4 py-2 text-sm font-semibold text-[#087fa1] transition-colors hover:bg-[#E4F8FC]">
          <Download className="h-4 w-4" aria-hidden="true" /> Download
        </a>
      ) : (
        <span className="text-xs text-[#667982]">This file type can’t be downloaded here.</span>
      )}
    </div>
  );
}

function isUnreadForAdmin(inquiry: InquiryItem): boolean {
  const lastAdminReply = [...inquiry.responses].reverse().find((response) => response.senderRole === 'admin');
  const lastCustomerMessage = [...inquiry.responses].reverse().find((response) => response.senderRole === 'customer');
  const latestCustomerAt = new Date(lastCustomerMessage?.respondedAt ?? inquiry.submittedAt).getTime();
  if (lastAdminReply && new Date(lastAdminReply.respondedAt).getTime() >= latestCustomerAt) return false;
  if (inquiry.adminSeenAt && new Date(inquiry.adminSeenAt).getTime() >= latestCustomerAt) return false;
  return true;
}

export function OrderRequestPage() {
  const requestListPath = '/api/admin/inquiries?folder=order-requests&status=All';
  const [searchParams, setSearchParams] = useSearchParams();
  const detailId = searchParams.get('id') ?? '';
  const [requests, setRequests] = useState<InquiryItem[]>(() => getCachedApiResponse<{ inquiries: InquiryItem[] }>(requestListPath)?.inquiries ?? []);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<RequestFilter>(() => initialRequestFilter(searchParams.get('status')));
  const [loading, setLoading] = useState(() => !getCachedApiResponse(requestListPath));
  const [error, setError] = useState<string | null>(null);
  const [selectedRequest, setSelectedRequest] = useState<InquiryItem | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [pendingDecision, setPendingDecision] = useState<{ request: InquiryItem; action: 'approve' | 'decline' | 'complete' | 'cancel' } | null>(null);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [decisionReason, setDecisionReason] = useState('');
  const [decisionResponseId, setDecisionResponseId] = useState('');
  const [page, setPage] = useState(1);
  const prefetchedRequestRef = useRef<InquiryItem | null>(null);
  const selectedRequestRef = useRef<InquiryItem | null>(selectedRequest);
  selectedRequestRef.current = selectedRequest;

  useEffect(() => {
    setFilter(initialRequestFilter(searchParams.get('status')));
  }, [searchParams]);

  const loadRequests = useCallback(async (silent = false) => {
    const cached = getCachedApiResponse<{ inquiries: InquiryItem[] }>(requestListPath);
    if (!silent && cached) {
      setRequests(cached.inquiries);
      setLoading(false);
    } else if (!silent) setLoading(true);
    try {
      const result = await apiRequest<{ inquiries: InquiryItem[] }>(requestListPath);
      setRequests(result.inquiries);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load customer requests.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRequests();
    return startVisiblePolling(() => loadRequests(true), 10_000);
  }, [loadRequests]);

  const loadRequestDetail = useCallback(async (id: string, silent = false, lightweight = silent) => {
    if (!id) {
      setSelectedRequest(null);
      setDetailError(null);
      return;
    }
    if (!silent) setDetailLoading(true);
    try {
      const detailPath = `/api/admin/inquiries/${encodeURIComponent(id)}`;
      const data = await apiRequest<{ inquiry: InquiryItem }>(lightweight ? `${detailPath}?includeAttachments=false` : detailPath);
      if (data.inquiry.serviceId === 'General Inquiry') {
        setSelectedRequest(null);
        setDetailError('This is a customer message. Open it from the Messages page.');
        return;
      }
      const current = selectedRequestRef.current?.id === id ? selectedRequestRef.current : null;
      let inquiry = current
        ? {
            ...current,
            ...data.inquiry,
            responses: data.inquiry.responses.map((response) => {
              const old = current.responses.find((candidate) => candidate.id === response.id);
              return old?.imageDataUrl ? { ...response, imageDataUrl: old.imageDataUrl } : response;
            }),
          }
        : data.inquiry;
      setSelectedRequest(inquiry);
      setDetailError(null);
      if (isUnreadForAdmin(inquiry)) {
        const seen = await apiRequest<{ inquiry: Pick<InquiryItem, 'id' | 'adminSeenAt' | 'updatedAt'> }>(`/api/admin/inquiries/${encodeURIComponent(id)}/seen`, { method: 'POST' });
        inquiry = { ...inquiry, ...seen.inquiry };
        setSelectedRequest(inquiry);
        notifyAdminNotificationCountsChanged();
      }
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Unable to load this request.');
    } finally {
      if (!silent) setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    const prefetchedRequest = prefetchedRequestRef.current?.id === detailId ? prefetchedRequestRef.current : null;
    prefetchedRequestRef.current = null;
    const cachedDetail = detailId ? getCachedApiResponse<{ inquiry: InquiryItem }>(`/api/admin/inquiries/${encodeURIComponent(detailId)}`) : undefined;
    if (cachedDetail?.inquiry) setSelectedRequest(cachedDetail.inquiry);
    else if (!prefetchedRequest) setSelectedRequest(null);
    setDetailError(null);
    if (!detailId) {
      setSelectedRequest(null);
      setDetailLoading(false);
      return;
    }
    void loadRequestDetail(detailId, Boolean(cachedDetail), false);
    return startVisiblePolling(() => loadRequestDetail(detailId, true, true), 5000);
  }, [detailId, loadRequestDetail]);

  useEffect(() => {
    if (!detailId) return;
    const previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSearchParams((previous) => {
          const next = new URLSearchParams(previous);
          next.delete('id');
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousBodyOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [detailId, setSearchParams]);

  function closeRequestDetail() {
    const next = new URLSearchParams(searchParams);
    next.delete('id');
    setSearchParams(next);
  }

  async function confirmListDecision() {
    if (!pendingDecision || decisionBusy) return;
    const { request, action } = pendingDecision;
    const reason = decisionReason.trim();
    if ((action === 'decline' || action === 'cancel') && !reason) {
      setDecisionError('Enter a reason before canceling this request.');
      return;
    }
    setDecisionBusy(true);
    setDecisionError(null);
    try {
      if (action === 'approve') {
        await apiRequest(`/api/admin/inquiries/${encodeURIComponent(request.id)}/accept`, { method: 'POST' });
      } else if (action === 'complete') {
        await apiRequest(`/api/admin/inquiries/${encodeURIComponent(request.id)}/status`, {
          method: 'PATCH',
          body: { status: 'Completed' },
        });
      } else if (action === 'decline' || action === 'cancel') {
        await apiRequest(`/api/admin/inquiries/${encodeURIComponent(request.id)}/responses`, {
          method: 'POST',
          body: {
            responseText: `Your order request was canceled. Reason: ${reason}`,
            nextStatus: 'Cancelled',
            clientMessageId: decisionResponseId || crypto.randomUUID(),
          },
        });
      } else {
        return;
      }
      setPendingDecision(null);
      setDecisionReason('');
      setDecisionResponseId('');
      await loadRequests(true);
      notifyAdminNotificationCountsChanged();
      if (selectedRequest?.id === request.id) await loadRequestDetail(request.id, true);
    } catch (err) {
      setDecisionError(err instanceof Error ? err.message : `Unable to ${action} this request.`);
    } finally {
      setDecisionBusy(false);
    }
  }

  function openRequestDecision(request: InquiryItem, action: 'approve' | 'decline' | 'complete' | 'cancel') {
    setDecisionError(null);
    setDecisionReason('');
    setDecisionResponseId(action === 'decline' || action === 'cancel' ? crypto.randomUUID() : '');
    setPendingDecision({ request, action });
  }

  const counts = useMemo(() => ({
    All: requests.length,
    Pending: requests.filter((request) => request.status === 'Pending').length,
    Answered: requests.filter((request) => request.status === 'Answered').length,
    Completed: requests.filter((request) => request.status === 'Completed').length,
    Cancelled: requests.filter((request) => request.status === 'Cancelled').length,
  }), [requests]);

  const visibleRequests = useMemo(() => {
    const query = search.trim().toLowerCase();
    return requests.filter((request) => {
      if (filter !== 'All' && request.status !== filter) return false;
      if (!query) return true;
      const searchable = [
        request.referenceCode,
        request.customerNameSnapshot,
        request.customerContactSnapshot,
        request.serviceId,
        serviceLabel(request),
        request.message,
      ].join(' ').toLowerCase();
      return searchable.includes(query);
    }).sort((a, b) => {
      const aSubmitted = Date.parse(a.submittedAt);
      const bSubmitted = Date.parse(b.submittedAt);
      const aTime = Number.isFinite(aSubmitted) ? aSubmitted : Number.MAX_SAFE_INTEGER;
      const bTime = Number.isFinite(bSubmitted) ? bSubmitted : Number.MAX_SAFE_INTEGER;
      return aTime - bTime || a.referenceCode.localeCompare(b.referenceCode);
    });
  }, [filter, requests, search]);

  const pageSize = 15;
  const totalPages = Math.max(1, Math.ceil(visibleRequests.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedRequests = useMemo(
    () => visibleRequests.slice((safePage - 1) * pageSize, safePage * pageSize),
    [visibleRequests, safePage],
  );

  const attachmentResponses = selectedRequest?.responses.filter((response) =>
    Boolean(response.imageDataUrl) && (response.senderRole === 'customer' || response.adminId === null),
  ) ?? [];
  const fallbackUploadName = selectedRequest ? getArtworkUploadName(selectedRequest) : undefined;
  const customerAttachments = attachmentResponses.flatMap((response, index) => {
    if (!response.imageDataUrl) return [];
    const suppliedName = response.attachmentFileName ?? (index === attachmentResponses.length - 1 ? fallbackUploadName : undefined);
    return [{ src: response.imageDataUrl, fileName: getAttachmentName(response.imageDataUrl, suppliedName) }];
  });
  const submittedOrderFields = selectedRequest
    ? Object.entries(selectedRequest.orderFieldAnswers ?? {}).map(([serviceId, answers]) => ({
        serviceId,
        answers: answers.filter((answer) => answer.value?.trim()),
      })).filter((group) => group.answers.length > 0)
    : [];
  const preferredDateAnswers = submittedOrderFields.flatMap((group) => group.answers).filter((answer) =>
    /preferred\s*date|date\s*(needed|requested|wanted)|pickup\s*date|delivery\s*date/i.test(`${answer.key} ${answer.label}`),
  );

  const statusCards = [
    { status: 'Pending' as const, value: counts.Pending, badgeCount: counts.Pending, icon: Clock3, color: 'text-[#A27A18]' },
    { status: 'Answered' as const, label: 'Processing', value: counts.Answered, badgeCount: counts.Answered, icon: LoaderCircle, color: 'text-[#477497]' },
    { status: 'Completed' as const, value: counts.Completed, icon: ClipboardCheck, color: 'text-[#467052]' },
    { status: 'Cancelled' as const, label: 'Canceled', value: counts.Cancelled, icon: Archive, color: 'text-[#A63A27]' },
  ];

  return (
    <div className="w-full space-y-6 pb-4">
      <section className="flex justify-end">
        <h1 className="sr-only">Order Requests</h1>
        <div className="rounded-2xl border border-[#DCE8ED] bg-[#FFFFFF]/85 px-4 py-3 text-sm text-[#667982]">
          <span className="font-semibold text-[#151515]">{requests.length}</span> total requests
        </div>
      </section>

      <section aria-label="Filter by order status" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {statusCards.map((card) => {
          const Icon = card.icon;
          const active = filter === card.status;
          return (
            <button
              key={card.status}
              type="button"
              onClick={() => {
                setFilter(card.status);
                setPage(1);
                setSearchParams({ status: card.status });
              }}
              aria-pressed={active}
              className={`group relative cursor-pointer rounded-[20px] border p-4 text-left shadow-[0_4px_14px_rgba(75,56,35,0.035)] transition-all duration-200 hover:-translate-y-0.5 hover:border-[#9BDCE9] hover:bg-[#F8FDFF] hover:shadow-[0_10px_24px_rgba(7,153,191,0.12)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] active:translate-y-0 ${active ? 'border-[#0799bf] bg-[#E4F8FC]/70 ring-1 ring-[#0799bf]/20' : 'border-[#DCE8ED] bg-[#FFFFFF]/85'}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-xs font-medium text-[#667982]">
                  {'label' in card ? card.label : statusLabel(card.status)}
                  {'badgeCount' in card && typeof card.badgeCount === 'number' && card.badgeCount > 0 && (
                    <span aria-label={`${card.badgeCount} ${statusLabel(card.status)} requests`} className="inline-flex min-h-5 min-w-5 items-center justify-center rounded-full bg-[#D95C48] px-1.5 text-[11px] font-bold leading-none text-white tabular-nums">
                      {card.badgeCount > 99 ? '99+' : card.badgeCount}
                    </span>
                  )}
                </span>
                <Icon className={`h-4 w-4 ${card.color}`} aria-hidden="true" />
              </div>
              <p className="mt-2 pr-7 text-2xl font-bold tracking-tight text-[#151515] tabular-nums">{card.value}</p>
              <ArrowRight className="absolute bottom-4 right-4 h-4 w-4 text-[#9BAEB5] transition-transform duration-200 group-hover:-rotate-45 group-focus-visible:-rotate-45" aria-hidden="true" />
            </button>
          );
        })}
      </section>

      <section className="overflow-hidden rounded-[24px] border border-[#DCE8ED] bg-[#FFFFFF]/90 shadow-[0_4px_18px_rgba(75,56,35,0.04)]">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#DCE8ED] px-5 py-4 sm:px-6">
          <div>
            <h2 className="text-lg font-bold text-[#151515]">Customer requests</h2>
            <p className="mt-0.5 text-xs text-[#667982]">Showing {visibleRequests.length} of {requests.length} requests</p>
          </div>
          <div className="relative w-full max-w-sm">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#858585]" aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
              placeholder="Search customer, service, or request..."
              aria-label="Search customer requests"
              className="h-10 w-full rounded-full border border-[#DCE8ED] bg-white pl-10 pr-4 text-sm text-[#151515] placeholder:text-[#858585] focus:border-[#0799bf]"
            />
          </div>
        </div>

        {error && requests.length === 0 ? (
          <div role="alert" className="m-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#F2C5B9] bg-[#FFF0EA] px-4 py-3 text-sm text-[#A63A27]">
            <span>{error}</span>
            <button type="button" onClick={() => void loadRequests()} className="min-h-10 rounded-xl border border-[#E7B4A9] bg-white px-3 font-semibold">Retry</button>
          </div>
        ) : loading ? (
          <p className="px-5 py-12 text-center text-sm text-[#667982]">Loading customer requests...</p>
        ) : (
          <>
          {error && <div role="status" className="mx-5 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F2D7B8] bg-[#FFF8ED] px-4 py-3 text-sm text-[#8A5B1D]"><span>Refresh failed: {error}. Showing the last loaded requests.</span><button type="button" onClick={() => void loadRequests()} className="min-h-9 rounded-lg border border-[#E9D4B6] bg-white px-3 font-semibold">Retry</button></div>}
          {visibleRequests.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-5 py-14 text-center">
            <ShoppingBag className="h-7 w-7 text-[#A99C8D]" strokeWidth={1.5} aria-hidden="true" />
            <p className="mt-3 text-sm font-semibold text-[#151515]">{requests.length ? 'No requests match these filters' : 'No customer requests yet'}</p>
            <p className="mt-1 text-xs text-[#667982]">New customer inquiries will appear here automatically.</p>
          </div>
          ) : (
          <div className="overflow-x-auto overscroll-x-contain" role="region" aria-label="Customer requests table; scroll horizontally on small screens" tabIndex={0}>
            <table className="w-full min-w-[1120px] text-left text-sm">
              <thead className="border-b border-[#DCE8ED] bg-[#F5FAFC] text-[11px] font-semibold text-[#667982]">
                <tr>
                  <th className="w-20 px-4 py-3.5">Queue #</th>
                  <th className="px-5 py-3.5">Request</th>
                  <th className="px-4 py-3.5">Customer</th>
                  <th className="px-4 py-3.5">Qty</th>
                  <th className="px-4 py-3.5">Total</th>
                  <th className="px-4 py-3.5">Submitted</th>
                  <th className="px-5 py-3.5 text-right">Request details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0E6DA]">
                {pagedRequests.map((request, index) => (
                  <tr key={request.id} className={`transition-colors ${index === 0 && safePage === 1 ? 'bg-[#E4F8FC] hover:bg-[#D9F2F8]' : 'hover:bg-[#F5FAFC]'}`}>
                    <td className="px-4 py-4">
                      <span aria-label={`Queue position ${(safePage - 1) * pageSize + index + 1}`} className="inline-flex h-9 min-w-9 items-center justify-center rounded-full border border-[#BFEAF4] bg-[#E4F8FC] px-2 text-xs font-bold text-[#087fa1] tabular-nums">{(safePage - 1) * pageSize + index + 1}</span>
                    </td>
                    <td className="max-w-[330px] px-5 py-4">
                      <p className="font-semibold text-[#151515]">{serviceLabel(request)}</p>
                      <p className="mt-0.5 truncate text-xs text-[#667982]">{request.message}</p>
                      <span className="mt-1 inline-flex items-center gap-1 text-[10px] font-medium text-[#858585]">{request.referenceCode}{request.archivedToHistory && <><span aria-hidden="true">·</span><Archive className="h-3 w-3" aria-hidden="true" /> In history</>}</span>
                    </td>
                    <td className="px-4 py-4">
                      <p className="font-medium text-[#152127]">{request.customerNameSnapshot}</p>
                      <p className="mt-0.5 max-w-[180px] truncate text-xs text-[#667982]">{request.customerContactSnapshot}</p>
                    </td>
                    <td className="px-4 py-4 text-[#536F79] tabular-nums">{request.quantity ?? 1}</td>
                    <td className="px-4 py-4 font-medium text-[#152127] tabular-nums">{typeof request.totalPrice === 'number' ? `₱${request.totalPrice.toLocaleString()}` : '—'}</td>
                    <td className="whitespace-nowrap px-4 py-4 text-xs text-[#667982]">{formatDateTime(request.submittedAt)}</td>
                    <td className="px-5 py-4 text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        {request.status === 'Pending' && <>
                          <button type="button" onClick={() => openRequestDecision(request, 'approve')} className="inline-flex min-h-10 items-center gap-1 rounded-full border border-[#BDDCC6] bg-[#F0F7EF] px-3 py-2 text-xs font-semibold text-[#356348] transition-colors hover:bg-[#E5F1E3] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#356348]"><Check className="h-3.5 w-3.5" aria-hidden="true" />Approve</button>
                          <button type="button" onClick={() => openRequestDecision(request, 'decline')} className="inline-flex min-h-10 items-center gap-1 rounded-full border border-[#F2C5B9] bg-[#FFF0EA] px-3 py-2 text-xs font-semibold text-[#A63A27] transition-colors hover:bg-[#FFE5DB] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A63A27]"><X className="h-3.5 w-3.5" aria-hidden="true" />Decline</button>
                        </>}
                        {request.status === 'Answered' && <>
                          <button type="button" onClick={() => openRequestDecision(request, 'complete')} className="inline-flex min-h-10 items-center gap-1 rounded-full border border-[#BDDCC6] bg-[#F0F7EF] px-3 py-2 text-xs font-semibold text-[#356348] transition-colors hover:bg-[#E5F1E3] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#356348]"><ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />Complete</button>
                          <button type="button" onClick={() => openRequestDecision(request, 'cancel')} className="inline-flex min-h-10 items-center gap-1 rounded-full border border-[#F2C5B9] bg-[#FFF0EA] px-3 py-2 text-xs font-semibold text-[#A63A27] transition-colors hover:bg-[#FFE5DB] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A63A27]"><X className="h-3.5 w-3.5" aria-hidden="true" />Cancel</button>
                        </>}
                        <button type="button" onClick={() => {
                          prefetchedRequestRef.current = request;
                          setSelectedRequest(request);
                          setDetailLoading(false);
                          setDetailError(null);
                          setSearchParams((previous) => {
                            const next = new URLSearchParams(previous);
                            next.set('id', request.id);
                            return next;
                          });
                        }} className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-[#BFEAF4] bg-[#E4F8FC] px-3.5 py-2 text-xs font-semibold text-[#087fa1] transition-colors hover:bg-[#D3F3F9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf]"><MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />View request</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
          {visibleRequests.length > pageSize && (
            <div className="flex items-center justify-between border-t border-[#DCE8ED] px-5 py-3 text-xs text-[#667982]">
              <span>Page {safePage} of {totalPages}</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="min-h-9 rounded-lg border border-[#DCE8ED] bg-white px-3 font-semibold text-[#151515] hover:bg-[#F5FAFC] disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="min-h-9 rounded-lg border border-[#DCE8ED] bg-white px-3 font-semibold text-[#151515] hover:bg-[#F5FAFC] disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          )}
          </>
        )}
      </section>

      {detailId && (
        <AdminModal ariaLabelledBy="order-request-detail-title" onBackdropClick={closeRequestDetail} className="p-2 sm:p-5">
          <section className="flex max-h-[92dvh] w-full max-w-5xl flex-col overflow-hidden rounded-[24px] border border-[#DCE8ED] bg-white shadow-[0_24px_80px_rgba(21,33,39,0.22)]">
            <header className="flex items-start justify-between gap-4 border-b border-[#DCE8ED] bg-white px-4 py-4 sm:px-7">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-xs font-semibold text-[#667982]">Order details</p>
                  {selectedRequest && <span className={`inline-flex rounded-full border px-2.5 py-1 text-[11px] font-semibold ${STATUS_STYLE[selectedRequest.status]}`}>{statusLabel(selectedRequest.status)}</span>}
                </div>
                <h2 id="order-request-detail-title" className="mt-1 truncate text-xl font-bold text-[#151515] sm:text-2xl">{selectedRequest ? serviceLabel(selectedRequest) : detailLoading ? 'Loading request…' : 'Request details'}</h2>
                {selectedRequest && <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#667982]"><span className="font-semibold text-[#087fa1]">{selectedRequest.referenceCode}</span><span>·</span><span>{selectedRequest.customerNameSnapshot}</span></div>}
              </div>
              <button type="button" onClick={closeRequestDetail} aria-label="Close request details" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[#DCE8ED] text-[#536F79] transition-colors hover:bg-[#F5FAFC] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf]"><X className="h-5 w-5" aria-hidden="true" /></button>
            </header>

            {detailError && <div role="alert" className="mx-4 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F2C5B9] bg-[#FFF0EA] px-4 py-3 text-sm text-[#A63A27] sm:mx-7"><span>{detailError}</span>{detailId && <button type="button" onClick={() => void loadRequestDetail(detailId)} className="min-h-9 rounded-lg border border-[#E7B4A9] bg-white px-3 font-semibold">Retry</button>}</div>}
            {!selectedRequest && !detailError ? <p className="px-6 py-14 text-center text-sm text-[#667982]" role="status">Loading request details…</p> : selectedRequest ? (
              <div className="scrollbar-hidden min-h-0 flex-1 overflow-y-auto bg-[#F8FBFC] p-3 sm:p-5">
                <div className="mx-auto grid w-full max-w-5xl gap-4 lg:grid-cols-[minmax(0,1fr)_270px] lg:items-start">
                  <div className="min-w-0 space-y-4 lg:col-start-1 lg:row-start-1">
                    <section className="rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div><h3 className="text-sm font-bold text-[#151515]">Order summary</h3><p className="mt-1 text-xs text-[#667982]">{selectedRequest.referenceCode} · Submitted {formatDateTime(selectedRequest.submittedAt)}</p></div>
                        <span className={`inline-flex rounded-full border px-3 py-1.5 text-xs font-semibold ${STATUS_STYLE[selectedRequest.status]}`}>{statusLabel(selectedRequest.status)}</span>
                      </div>
                      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <div className="rounded-xl bg-[#F5FAFC] p-3"><p className="text-[10px] font-semibold text-[#667982]">Service</p><p className="mt-1 break-words text-sm font-semibold text-[#151515]">{serviceLabel(selectedRequest)}</p></div>
                        <div className="rounded-xl bg-[#F5FAFC] p-3"><p className="text-[10px] font-semibold text-[#667982]">Quantity</p><p className="mt-1 text-sm font-semibold text-[#151515]">{selectedRequest.quantity ?? 1}</p></div>
                        <div className="rounded-xl bg-[#E4F8FC] p-3"><p className="text-[10px] font-semibold text-[#536F79]">Order total</p><p className="mt-1 text-sm font-bold text-[#087fa1]">{typeof selectedRequest.totalPrice === 'number' ? `₱${selectedRequest.totalPrice.toLocaleString()}` : 'Price to be confirmed'}</p></div>
                        <div className="rounded-xl bg-[#F5FAFC] p-3"><p className="text-[10px] font-semibold text-[#667982]">Reservation</p><p className="mt-1 text-sm font-semibold text-[#151515]">{typeof selectedRequest.reservationFee === 'number' ? `₱${selectedRequest.reservationFee.toLocaleString()}` : 'Not specified'}</p></div>
                      </div>
                      {preferredDateAnswers.length > 0 && <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-[#DCE8ED] bg-[#FBFDFE] px-3 py-2.5"><span className="text-xs font-semibold text-[#667982]">Requested date</span>{preferredDateAnswers.map((answer) => <span key={answer.key} className="text-sm font-semibold text-[#151515]">{answer.value}</span>)}</div>}
                    </section>

                    <section className="rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5">
                      <h3 className="text-sm font-bold text-[#151515]">Status timeline</h3>
                      <ol className="mt-4 grid gap-3 sm:grid-cols-3">
                        <li className="relative flex gap-3 sm:block sm:pr-3">
                          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#E4F8FC] text-[#087fa1]"><Check className="h-4 w-4" aria-hidden="true" /></span>
                          <span className="min-w-0"><span className="block text-xs font-semibold text-[#151515]">Request submitted</span><span className="mt-1 block text-[11px] text-[#667982]">{formatDateTime(selectedRequest.submittedAt)}</span></span>
                        </li>
                        <li className="relative flex gap-3 sm:block sm:pr-3">
                          <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${selectedRequest.acceptedAt || selectedRequest.status === 'Answered' || selectedRequest.status === 'Completed' ? 'bg-[#DCEAF5] text-[#3D6788]' : selectedRequest.status === 'Pending' ? 'bg-[#FCEBC5] text-[#896613]' : 'bg-[#F5FAFC] text-[#9BAEB5]'}`}>{selectedRequest.acceptedAt || selectedRequest.status === 'Answered' || selectedRequest.status === 'Completed' ? <Check className="h-4 w-4" aria-hidden="true" /> : <Clock3 className="h-4 w-4" aria-hidden="true" />}</span>
                          <span className="min-w-0"><span className="block text-xs font-semibold text-[#151515]">Processing</span><span className="mt-1 block text-[11px] text-[#667982]">{selectedRequest.acceptedAt ? formatDateTime(selectedRequest.acceptedAt) : selectedRequest.status === 'Pending' ? 'Awaiting review' : selectedRequest.status === 'Answered' || selectedRequest.status === 'Completed' ? 'In progress' : 'Not started'}</span></span>
                        </li>
                        <li className="relative flex gap-3 sm:block">
                          <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${selectedRequest.status === 'Completed' ? 'bg-[#E6F0E5] text-[#356348]' : selectedRequest.status === 'Cancelled' ? 'bg-[#FFF0EA] text-[#A63A27]' : 'bg-[#F5FAFC] text-[#9BAEB5]'}`}>{selectedRequest.status === 'Completed' ? <Check className="h-4 w-4" aria-hidden="true" /> : selectedRequest.status === 'Cancelled' ? <X className="h-4 w-4" aria-hidden="true" /> : <Clock3 className="h-4 w-4" aria-hidden="true" />}</span>
                          <span className="min-w-0"><span className="block text-xs font-semibold text-[#151515]">{selectedRequest.status === 'Cancelled' ? 'Canceled' : 'Completed'}</span><span className="mt-1 block text-[11px] text-[#667982]">{selectedRequest.completedAt ? formatDateTime(selectedRequest.completedAt) : selectedRequest.status === 'Cancelled' ? formatDateTime(selectedRequest.updatedAt) : 'Up next'}</span></span>
                        </li>
                      </ol>
                    </section>

                    <section className="rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5">
                      <h3 className="text-sm font-bold text-[#151515]">Customer</h3>
                      <div className="mt-2 flex min-w-0 items-center gap-3">
                        <RequestCustomerAvatar name={selectedRequest.customerNameSnapshot} avatarUrl={selectedRequest.customerAvatarUrl} />
                        <p className="min-w-0 break-words text-lg font-semibold text-[#151515]">{selectedRequest.customerNameSnapshot}</p>
                      </div>
                      <dl className="mt-3 grid gap-2 sm:grid-cols-2">
                        <div className="min-w-0 rounded-xl bg-[#F5FAFC] p-3"><dt className="text-[10px] font-semibold text-[#667982]">Email</dt><dd className="mt-1 break-all text-sm text-[#26383F]">{selectedRequest.customerEmail || 'Not provided'}</dd></div>
                        <div className="min-w-0 rounded-xl bg-[#F5FAFC] p-3"><dt className="text-[10px] font-semibold text-[#667982]">Phone / contact</dt><dd className="mt-1 break-words text-sm text-[#26383F]">{phoneContactLabel(selectedRequest)}</dd></div>
                      </dl>
                      {selectedRequest.customerAddresses && selectedRequest.customerAddresses.length > 0 && <div className="mt-3 rounded-xl bg-[#F5FAFC] p-3">
                        <h4 className="text-[10px] font-semibold text-[#667982]">Saved addresses</h4>
                        <ul className="mt-2 space-y-2">
                          {selectedRequest.customerAddresses.map((address, index) => <li key={`${address.label}-${index}`} className="break-words text-sm text-[#26383F]">
                            {address.label && <span className="font-semibold">{address.label}: </span>}{address.address}
                          </li>)}
                        </ul>
                      </div>}
                    </section>

                    {submittedOrderFields.map(({ serviceId, answers }) => (
                      <section key={serviceId} className="rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5">
                        <div><h3 className="text-sm font-bold text-[#151515]">Customization details</h3><p className="mt-1 text-xs text-[#667982]">Submitted for {SERVICE_NAMES[serviceId] ?? serviceLabel(selectedRequest)}</p></div>
                        <dl className="mt-3 grid gap-2 sm:grid-cols-2">
                          {answers.map((answer) => <div key={answer.key} className="min-w-0 rounded-xl bg-[#F5FAFC] p-3"><dt className="text-xs font-medium text-[#667982]">{answer.label}</dt><dd className="mt-1 break-words whitespace-pre-wrap text-sm text-[#151515]">{answer.value === 'true' ? 'Yes' : answer.value === 'false' ? 'No' : answer.value}</dd></div>)}
                        </dl>
                      </section>
                    ))}

                    <section className="rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5">
                      <h3 className="text-sm font-bold text-[#151515]">Customer’s request</h3>
                      <p className="mt-1 whitespace-pre-wrap break-words rounded-xl bg-[#F5FAFC] p-3 text-sm leading-6 text-[#536F79]">{selectedRequest.message || 'No additional message provided.'}</p>
                      {(customerAttachments.length > 0 || fallbackUploadName) && <div className="mt-4 space-y-3 border-t border-[#EDF4F6] pt-4">
                        <h4 className="text-xs font-semibold text-[#667982]">Customer uploads</h4>
                        {customerAttachments.map((attachment, index) => <RequestAttachment key={`${selectedRequest.id}-attachment-${index}`} src={attachment.src} fileName={attachment.fileName} />)}
                        {customerAttachments.length === 0 && fallbackUploadName && <div className="flex items-center gap-3 rounded-xl border border-[#F1D89E] bg-[#FFFBF0] p-3 text-sm text-[#896613]"><FileText className="h-5 w-5 shrink-0" aria-hidden="true" /><span className="min-w-0"><strong className="break-all">{fallbackUploadName}</strong><span className="mt-0.5 block text-xs">File preview is unavailable for this request.</span></span></div>}
                      </div>}
                    </section>
                  </div>

                  <aside className="order-first space-y-4 lg:order-last lg:col-start-2 lg:row-start-1 lg:sticky lg:top-0">
                    <section className="rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5">
                      <h3 className="text-sm font-bold text-[#151515]">Order actions</h3>
                      <p className="mt-1 text-xs leading-5 text-[#667982]">{selectedRequest.status === 'Pending' ? 'Review this request and choose the next step.' : selectedRequest.status === 'Answered' ? 'Update the order when production is complete.' : 'This request has no pending actions.'}</p>
                      <div className="mt-4 grid gap-2">
                        {selectedRequest.status === 'Pending' && <>
                          <button type="button" onClick={() => openRequestDecision(selectedRequest, 'approve')} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#356348] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#294f39] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#356348]"><Check className="h-4 w-4" aria-hidden="true" />Approve request</button>
                          <button type="button" onClick={() => openRequestDecision(selectedRequest, 'decline')} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#F2C5B9] bg-[#FFF0EA] px-4 py-2 text-sm font-semibold text-[#A63A27] transition-colors hover:bg-[#FFE5DB]"><X className="h-4 w-4" aria-hidden="true" />Decline request</button>
                        </>}
                        {selectedRequest.status === 'Answered' && <>
                          <button type="button" onClick={() => openRequestDecision(selectedRequest, 'complete')} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#356348] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#294f39]"><ClipboardCheck className="h-4 w-4" aria-hidden="true" />Mark completed</button>
                          <button type="button" onClick={() => openRequestDecision(selectedRequest, 'cancel')} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#F2C5B9] bg-[#FFF0EA] px-4 py-2 text-sm font-semibold text-[#A63A27] transition-colors hover:bg-[#FFE5DB]"><X className="h-4 w-4" aria-hidden="true" />Cancel order</button>
                        </>}
                        {(selectedRequest.status === 'Completed' || selectedRequest.status === 'Cancelled') && <p className="rounded-xl bg-[#F5FAFC] px-3 py-3 text-center text-xs text-[#667982]">No action is available for this status.</p>}
                      </div>
                    </section>
                    <section className="rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5">
                      <h3 className="text-sm font-bold text-[#151515]">Order dates</h3>
                      <dl className="mt-3 space-y-3">
                        <div><dt className="text-[10px] font-semibold text-[#667982]">Submitted</dt><dd className="mt-1 text-sm text-[#151515]">{formatDateTime(selectedRequest.submittedAt)}</dd></div>
                        {selectedRequest.acceptedAt && <div><dt className="text-[10px] font-semibold text-[#667982]">Processing started</dt><dd className="mt-1 text-sm text-[#151515]">{formatDateTime(selectedRequest.acceptedAt)}</dd></div>}
                        {selectedRequest.completedAt && <div><dt className="text-[10px] font-semibold text-[#667982]">Completed</dt><dd className="mt-1 text-sm text-[#151515]">{formatDateTime(selectedRequest.completedAt)}</dd></div>}
                      </dl>
                    </section>
                  </aside>
                </div>
              </div>
            ) : !detailLoading && !detailError ? <p className="px-6 py-14 text-center text-sm text-[#667982]">This request is unavailable.</p> : null}
          </section>
        </AdminModal>
      )}

      {pendingDecision && (
        <AdminModal role="alertdialog" ariaLabelledBy="request-decision-title" ariaDescribedBy="request-decision-description" onBackdropClick={() => { if (!decisionBusy) setPendingDecision(null); }} zIndex={160}>
          <section className="w-full max-w-md rounded-2xl border border-[#DCE8ED] bg-white p-5 shadow-[0_24px_80px_rgba(21,33,39,0.22)] sm:p-6">
            <h2 id="request-decision-title" className="text-lg font-bold text-[#151515]">
              {pendingDecision.action === 'approve' ? 'Approve this request?' : pendingDecision.action === 'complete' ? 'Complete this request?' : pendingDecision.action === 'decline' ? 'Decline this request?' : 'Cancel this order?'}
            </h2>
            <p id="request-decision-description" className="mt-2 text-sm leading-6 text-[#536F79]">
              {pendingDecision.action === 'approve'
                ? <>Approve <strong>{pendingDecision.request.referenceCode}</strong> for <strong>{serviceLabel(pendingDecision.request)}</strong>? It will move to <strong>Processing</strong>.</>
                : pendingDecision.action === 'complete'
                  ? <>Mark <strong>{pendingDecision.request.referenceCode}</strong> for <strong>{serviceLabel(pendingDecision.request)}</strong> as completed? It will move to <strong>Completed</strong> and be added to Customer Records.</>
                  : pendingDecision.action === 'decline'
                    ? <>Decline <strong>{pendingDecision.request.referenceCode}</strong> for <strong>{serviceLabel(pendingDecision.request)}</strong>? It will be marked <strong>Canceled</strong>, and your reason will be shared with the customer.</>
                    : <>Cancel <strong>{pendingDecision.request.referenceCode}</strong> for <strong>{serviceLabel(pendingDecision.request)}</strong>? The reason will be saved in the request updates and shared with the customer.</>}
            </p>
            {(pendingDecision.action === 'decline' || pendingDecision.action === 'cancel') && <div className="mt-4">
              <label htmlFor="request-cancellation-reason" className="mb-1.5 block text-sm font-semibold text-[#152127]">{pendingDecision.action === 'decline' ? 'Reason for declining' : 'Reason for cancellation'} <span className="text-[#A63A27]">*</span></label>
              <textarea id="request-cancellation-reason" required maxLength={1000} rows={3} value={decisionReason} onChange={(event) => { setDecisionReason(event.target.value); if (event.target.value.trim()) setDecisionError(null); }} placeholder={pendingDecision.action === 'decline' ? 'Explain why you are declining this request…' : 'Explain why this request is being canceled…'} className="w-full resize-y rounded-xl border border-[#DCE8ED] bg-[#F5FAFC] p-3 text-sm text-[#151515] placeholder:text-[#858585] focus:border-[#0799bf]" />
              <p className="mt-1 text-xs text-[#667982]">Required. The customer will see this explanation in the request updates.</p>
            </div>}
            {decisionError && <p role="alert" className="mt-4 rounded-xl border border-[#F2C5B9] bg-[#FFF0EA] px-3 py-2.5 text-sm text-[#A63A27]">{decisionError}</p>}
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" disabled={decisionBusy} onClick={() => { setPendingDecision(null); setDecisionReason(''); setDecisionResponseId(''); }} className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[#DCE8ED] bg-white px-4 py-2 text-sm font-semibold text-[#536F79] transition-colors hover:bg-[#F5FAFC] disabled:cursor-not-allowed disabled:opacity-60">Back</button>
              <button type="button" disabled={decisionBusy || ((pendingDecision.action === 'decline' || pendingDecision.action === 'cancel') && !decisionReason.trim())} onClick={() => void confirmListDecision()} className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${pendingDecision.action === 'approve' || pendingDecision.action === 'complete' ? 'bg-[#356348] hover:bg-[#294f39]' : 'bg-[#A63A27] hover:bg-[#8f3020]'}`}>
                {decisionBusy ? 'Saving…' : pendingDecision.action === 'approve' ? <><Check className="h-4 w-4" aria-hidden="true" />Approve request</> : pendingDecision.action === 'complete' ? <><ClipboardCheck className="h-4 w-4" aria-hidden="true" />Mark completed</> : pendingDecision.action === 'decline' ? <><X className="h-4 w-4" aria-hidden="true" />Decline request</> : <><X className="h-4 w-4" aria-hidden="true" />Cancel order</>}
              </button>
            </div>
          </section>
        </AdminModal>
      )}
    </div>
  );
}
