import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { startVisiblePolling } from '../lib/visiblePolling';
import { apiUrl, fetchWithTimeout } from '../lib/api';
import {
  ArrowLeft,
  Ban,
  BellOff,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Info,
  Loader2,
  MessageSquare,
  MoreVertical,
  Paperclip,
  Send,
  Smile,
  X,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { useAppStore } from '../context/AppStoreContext';
import { useLanguage } from '../context/LanguageContext';
import { formatDateTime } from '../lib/format';
import { createClientMessageId } from '../lib/clientMessageId';
import { DuotoneBellIcon } from './DuotoneIcons';
import { validateReplyText } from '../lib/validation';
import type { InquiryResponse, ServiceItem } from '../types/domain';
import { StatusBadge } from './StatusBadge';

type ChatViewMode = 'home' | 'chat';
type ChatLauncherDrag = {
  pointerId: number;
  startY: number;
  startTop: number;
  moved: boolean;
};

const CHAT_LAUNCHER_POSITION_KEY = 'rj-chat-launcher-vertical-position-v1';

function readChatLauncherTopRatio() {
  try {
    const storedPosition = window.localStorage.getItem(CHAT_LAUNCHER_POSITION_KEY);
    if (storedPosition === null) return 1;
    const saved = Number(storedPosition);
    if (Number.isFinite(saved) && saved >= 0 && saved <= 1) return saved;
  } catch {
    // Ignore unavailable storage or invalid saved positions.
  }
  return 1;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function hasPhotoAttachment(source?: string): boolean {
  return Boolean(source && !source.startsWith('data:application/') && !source.startsWith('data:text/plain;'));
}

interface IntakeMessage {
  id: string;
  sender: 'studio' | 'customer';
  text: string;
  imageDataUrl?: string;
  isBot?: boolean;
}

interface PendingCustomerMessage {
  inquiryId: string;
  serviceId: string;
  response: InquiryResponse;
  delivery: 'sending' | 'failed' | 'sent';
}

const CHAT_PREFS_KEY = 'rjhub_chat_prefs_v1';
const CHAT_SEEN_COUNT_KEY = 'rjhub_chat_seen_count_v1';
const IS_JSDOM = typeof navigator !== 'undefined' && navigator.userAgent?.includes('jsdom');
const BOT_TYPING_DELAY_MS = IS_JSDOM ? 45 : 520;

const SUPPORT_QUICK_REPLIES = [
  'What products and services do you offer?',
  'What are your prices?',
  'Where is the shop located?',
  'What are your shop hours?',
  'Do you offer delivery or pickup?',
] as const;

const CHAT_EMOJIS = [0x1f44d, 0x1f60a, 0x1f64f, 0x2728, 0x1f3a8, 0x1f4e6].map((cp) =>
  String.fromCodePoint(cp),
);

function readChatPrefs(): { muted: boolean; blocked: boolean } {
  try {
    const raw = window.localStorage.getItem(CHAT_PREFS_KEY);
    if (!raw) return { muted: false, blocked: false };
    const parsed = JSON.parse(raw) as Partial<{ muted: boolean; blocked: boolean }>;
    return { muted: Boolean(parsed.muted), blocked: Boolean(parsed.blocked) };
  } catch {
    return { muted: false, blocked: false };
  }
}

function saveChatPrefs(prefs: { muted: boolean; blocked: boolean }) {
  try {
    window.localStorage.setItem(CHAT_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

function buildInitialGreeting(service?: ServiceItem): {
  selectedId: string | null;
  messages: IntakeMessage[];
} {
  if (service) {
    return {
      selectedId: service.id,
      messages: [
        {
          id: `studio-hi-${service.id}`,
          sender: 'studio',
          isBot: true,
          text: 'Hello! Welcome to RJ Print HUB. What can we help you with today?',
        },
        {
          id: `studio-rate-${service.id}`,
          sender: 'studio',
          isBot: true,
          text: `${service.serviceName} is listed at ${service.pricePhp}. Ask us about its features, customization options, or availability. This chat is for questions; to order, use Request Now on the product page.`,
        },
      ],
    };
  }

  return {
    selectedId: null,
    messages: [
      {
        id: 'studio-hi-default',
        sender: 'studio',
        isBot: true,
        text: 'Hello! Welcome to RJ Print HUB. What can we help you with today?',
      },
      {
        id: 'studio-ask-default',
        sender: 'studio',
        isBot: true,
        text: 'Ask us about our products, prices, shop location, hours, delivery or pickup, or how to use this website. This chat is for questions; to order, use Request Now on the product page.',
      },
    ],
  };
}

function buildQuickAutoReply(
  prompt: string,
  services: readonly ServiceItem[],
  selectedServiceId?: string | null,
): string {
  switch (prompt) {
    case 'What products and services do you offer?':
      return `We offer these services:\n${services.map((item) => `• ${item.serviceName} — ${item.pricePhp}`).join('\n')}`;
    case 'What are your prices?':
      return `Here are our current rates:\n${services.map((item) => `• ${item.serviceName}: ${item.pricePhp}`).join('\n')}`;
    case 'Where is the shop located?':
      return 'RJ Print HUB is at Purok 4, Andili, Mawab, Davao de Oro.';
    case 'What are your shop hours?':
      return 'The shop is open Monday–Sunday, 7:00 AM–8:00 PM.';
    case 'Do you offer delivery or pickup?':
      return 'Pickup is available at the shop. Delivery is available within Andili, Mawab; addresses outside Andili are pickup only.';
    case 'What image files can I share?':
      return 'You can attach a JPG, JPEG, PNG, or WEBP image in this chat (up to 2 MB). Product request forms may support additional formats and larger files.';
    case 'Tell me more about this product': {
      const service = services.find((item) => item.id === selectedServiceId);
      return service
        ? `${service.serviceName}\n${service.description}\nListed price: ${service.pricePhp}`
        : 'Open a product in Services to ask us about its details and options.';
    }
    default:
      return '';
  }
}

function StudioAvatar() {
  return (
    <img
      src="/rj-print-hub-logo.png"
      alt="RJ Print HUB"
      className="h-7 w-7 shrink-0 rounded-full border border-[#EAEAEA] bg-white object-contain p-0.5"
    />
  );
}

function DeliveryReceipt({ seen, sending }: { seen: boolean; sending?: boolean }) {
  const { t } = useLanguage();
  if (sending) {
    return (
      <span className="inline-flex items-center gap-1 text-[#5B5B5B]">
        <Loader2 className="h-3 w-3 animate-spin text-[#151515]" aria-hidden="true" />
        <span>{t('Sending...')}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[#5B5B5B]">
      {seen ? (
        <CheckCheck className="h-3.5 w-3.5 text-[#0284C7]" />
      ) : (
        <Check className="h-3.5 w-3.5 text-[#6B6B6B]" />
      )}
      <span>{t(seen ? 'Seen' : 'Delivered')}</span>
    </span>
  );
}

function AttachmentImageFrame({ src, alt }: { src: string; alt: string }) {
  const { t } = useLanguage();
  const [viewerOpen, setViewerOpen] = useState(false);
  const mimeType = src.match(/^data:([^;,]+)/i)?.[1]?.toLowerCase();
  useEffect(() => {
    if (!viewerOpen) return;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setViewerOpen(false);
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [viewerOpen]);
  const fileName = mimeType === 'application/pdf'
    ? 'print-document.pdf'
    : mimeType === 'application/msword'
      ? 'print-document.doc'
      : mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        ? 'print-document.docx'
        : mimeType === 'text/plain'
          ? 'print-document.txt'
          : 'print-attachment';
  if (src.startsWith('data:application/') || src.startsWith('data:text/plain;')) {
    return (
      <a
        href={src}
        download={fileName}
        className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[#DCE8ED] bg-white px-4 py-2 text-sm font-semibold text-[#087fa1] shadow-[0_2px_10px_rgba(21,21,21,0.08)] hover:bg-[#F0FAFC]"
      >
        <FileText size={18} aria-hidden="true" />
        {t('Download attached file')}
      </a>
    );
  }
  const imageExtension = mimeType?.startsWith('image/')
    ? mimeType.slice('image/'.length).replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '')
    : 'jpg';
  const imageFileName = `rj-print-hub-chat-image.${imageExtension || 'jpg'}`;
  return (
    <>
      <button
        type="button"
        onClick={() => setViewerOpen(true)}
        aria-label={t('View image full size')}
        title={t('View image full size')}
        className="block max-w-[82%] cursor-zoom-in overflow-hidden rounded-[16px] border border-[#EAEAEA] bg-white text-left shadow-[0_2px_10px_rgba(21,21,21,0.08)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0799bf]"
      >
        <img src={src} alt={alt} className="max-h-52 w-full object-cover" />
      </button>
      {viewerOpen && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('Image preview')}
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={() => setViewerOpen(false)}
        >
          <div
            className="flex max-h-full w-full max-w-5xl flex-col items-center gap-3"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex w-full justify-end gap-2">
              <a
                href={src}
                download={imageFileName}
                className="inline-flex min-h-11 items-center gap-2 rounded-full bg-white px-4 text-sm font-semibold text-[#151515] shadow-lg hover:bg-[#F0FAFC]"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                {t('Save image')}
              </a>
              <button
                type="button"
                onClick={() => setViewerOpen(false)}
                aria-label={t('Close image preview')}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-white text-[#151515] shadow-lg hover:bg-[#F0FAFC]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <img
              src={src}
              alt={alt}
              className="max-h-[calc(100dvh-6rem)] max-w-full rounded-xl object-contain shadow-2xl"
            />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

export function InquiryChatWidget({
  mobileNavHidden = false,
}: {
  mobileNavHidden?: boolean;
}) {
  const { t } = useLanguage();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const {
    services,
    session,
    customerSession,
    isAuthenticated,
    isChatOpen,
    chatServiceId,
    activeChatInquiryId,
    pendingChatDraft,
    setActiveChatInquiryId,
    openInquiryChat,
    clearPendingChatDraft,
    closeInquiryChat,
    getInquiryById,
    createInquiry,
    addCustomerMessage,
    syncActiveInquiryFromBackend,
  } = useAppStore();

  const initialService = useMemo(
    () => (chatServiceId ? services.find((item) => item.id === chatServiceId) : undefined),
    [chatServiceId, services],
  );

  const [viewMode, setViewMode] = useState<ChatViewMode>('home');

  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(
    () => initialService?.id ?? null,
  );
  const [adminOnline, setAdminOnline] = useState(false);
  const [intakeMessages, setIntakeMessages] = useState<IntakeMessage[]>(
    () => buildInitialGreeting(initialService).messages,
  );

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [showDetailsCard, setShowDetailsCard] = useState(false);
  const [isMuted, setIsMuted] = useState(() => readChatPrefs().muted);
  const [isBlocked, setIsBlocked] = useState(() => readChatPrefs().blocked);
  const [botRepliesByResponseId, setBotRepliesByResponseId] = useState<Record<string, string>>({});
  const [isBotTyping, setIsBotTyping] = useState(false);
  const [hasUsedQuickReply, setHasUsedQuickReply] = useState(false);
  const [sendingIds, setSendingIds] = useState<Record<string, boolean>>({});
  const [pendingCustomerMessages, setPendingCustomerMessages] = useState<PendingCustomerMessage[]>([]);
  const [chatLauncherTopRatio, setChatLauncherTopRatio] = useState(readChatLauncherTopRatio);
  const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight);
  const [isChatLauncherDragging, setIsChatLauncherDragging] = useState(false);
  const [seenMessageCount, setSeenMessageCount] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem(CHAT_SEEN_COUNT_KEY) ?? '0');
      return Number.isFinite(n) && n >= 0 ? n : 0;
    } catch {
      return 0;
    }
  });

  const [isEmojiOpen, setIsEmojiOpen] = useState(false);
  const [isComposerFocused, setIsComposerFocused] = useState(false);
  const [messageText, setMessageText] = useState('');
  const [attachmentDataUrl, setAttachmentDataUrl] = useState<string | undefined>(undefined);
  const [composerError, setComposerError] = useState<string | undefined>(undefined);
  const showCompactLandscapeLauncher = window.innerWidth >= 820
    && window.innerWidth <= 1023
    && window.innerHeight <= 520;
  const mobileNavVisible = window.innerWidth < 1024 && !mobileNavHidden && !showCompactLandscapeLauncher;

  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const chatLauncherDragRef = useRef<ChatLauncherDrag | null>(null);
  const suppressLauncherClickRef = useRef(false);
  const outgoingMessageIdsRef = useRef(new Set<string>());
  const initialInquirySendRef = useRef(false);
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    const updateViewportHeight = () => setViewportHeight(window.innerHeight);
    window.addEventListener('resize', updateViewportHeight);
    return () => window.removeEventListener('resize', updateViewportHeight);
  }, []);

  const scheduleTimer = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id);
      fn();
    }, ms);
    timersRef.current.push(id);
  }, []);

  const clearAllTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  useEffect(() => clearAllTimers, [clearAllTimers]);

  const preselectedServiceId = searchParams.get('service') ?? undefined;
  const hideCollapsedButton = !isChatOpen && location.pathname.startsWith('/settings');

  useEffect(() => {
    if (
      (location.pathname.startsWith('/inquiry') || preselectedServiceId) &&
      isAuthenticated
    ) {
      openInquiryChat(preselectedServiceId);
      setViewMode('chat');
    }
  }, [location.pathname, preselectedServiceId, isAuthenticated, openInquiryChat]);

  useEffect(() => {
    if (!isChatOpen || IS_JSDOM || typeof fetch !== 'function') return;
    let active = true;
    const pollHealth = async () => {
      try {
        const res = await fetchWithTimeout(apiUrl('/api/health'), { credentials: 'include' });
        if (!res.ok) return;
        const data = (await res.json()) as { adminOnline?: boolean };
        if (active && typeof data.adminOnline === 'boolean') {
          setAdminOnline(data.adminOnline);
        }
      } catch {
        // Ignore transient offline health checks
      }
    };
    void pollHealth();
    const stopPolling = startVisiblePolling(pollHealth, 30_000);
    return () => {
      active = false;
      stopPolling();
    };
  }, [isChatOpen]);

  const selectedChatInquiry = activeChatInquiryId ? getInquiryById(activeChatInquiryId) : undefined;
  const activeInquiry = selectedChatInquiry?.serviceId === 'General Inquiry'
    ? selectedChatInquiry
    : undefined;

  useEffect(() => {
    if (
      !isChatOpen ||
      !activeInquiry?.referenceCode ||
      (typeof navigator !== 'undefined' && navigator.userAgent?.includes('jsdom'))
    ) {
      return;
    }
    const refCode = activeInquiry.referenceCode;
    void syncActiveInquiryFromBackend(refCode);
    return startVisiblePolling(() => syncActiveInquiryFromBackend(refCode), 3000);
  }, [isChatOpen, activeInquiry?.referenceCode, syncActiveInquiryFromBackend]);

  useEffect(() => {
    if (!activeInquiry) return;
    const savedIds = new Set(activeInquiry.responses.map((response) => response.id));
    setPendingCustomerMessages((pending) => {
      const next = pending.filter((message) =>
        message.inquiryId !== activeInquiry.id || !savedIds.has(message.response.id),
      );
      return next.length === pending.length ? pending : next;
    });
  }, [activeInquiry?.id, activeInquiry?.responses]);

  const resetIntakeState = useCallback(() => {
    const fresh = buildInitialGreeting(undefined);
    setSelectedServiceId(null);
    setIntakeMessages(fresh.messages);
  }, []);

  // Reset conversation back to normal cleanly whenever signed out
  useEffect(() => {
    if (isAuthenticated) return;
    clearAllTimers();
    setActiveChatInquiryId(null);
    setBotRepliesByResponseId({});
    setSendingIds({});
    setIsBotTyping(false);
    setHasUsedQuickReply(false);
    setMessageText('');
    setAttachmentDataUrl(undefined);
    setSeenMessageCount(0);
    try {
      window.localStorage.removeItem(CHAT_SEEN_COUNT_KEY);
    } catch {
      // Ignore storage errors
    }
    setViewMode('home');
    resetIntakeState();
  }, [isAuthenticated, clearAllTimers, setActiveChatInquiryId, resetIntakeState]);

  useEffect(() => {
    if (activeInquiry || !chatServiceId) return;
    const matched = services.find((item) => item.id === chatServiceId);
    if (!matched) return;
    const seeded = buildInitialGreeting(matched);
    setSelectedServiceId(seeded.selectedId);
    setIntakeMessages(seeded.messages);
  }, [chatServiceId, activeInquiry, services]);

  // Pre-fill a pending inquiry draft and enter conversation view
  useEffect(() => {
    if (!pendingChatDraft) return;
    const incomingText = pendingChatDraft.text.trim();
    setMessageText((currentText) => {
      if (!incomingText || !currentText.trim()) return incomingText || currentText;
      if (currentText.includes(incomingText)) return currentText;
      return `${currentText.trimEnd()}\n\n${incomingText}`;
    });
    if (pendingChatDraft.imageDataUrl) {
      setAttachmentDataUrl((currentImage) => currentImage ?? pendingChatDraft.imageDataUrl);
    }
    if (!selectedServiceId && chatServiceId) {
      setSelectedServiceId(chatServiceId);
    }
    setViewMode('chat');
    clearPendingChatDraft();
  }, [pendingChatDraft, activeInquiry, selectedServiceId, chatServiceId, clearPendingChatDraft]);

  useEffect(() => {
    if (!isChatOpen) {
      setIsSettingsOpen(false);
      setIsEmojiOpen(false);
      return;
    }

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isSettingsOpen) {
          setIsSettingsOpen(false);
        } else {
          closeInquiryChat();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isChatOpen, isSettingsOpen, closeInquiryChat]);

  useEffect(() => {
    if (!isChatOpen || viewMode !== 'chat') return;
    threadEndRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
  }, [
    isChatOpen,
    viewMode,
    activeInquiry?.id,
    activeInquiry?.responses.length,
    pendingCustomerMessages.length,
    intakeMessages.length,
    isBotTyping,
  ]);

  const handleToggleMute = () => {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    saveChatPrefs({ muted: nextMuted, blocked: isBlocked });
    setIsSettingsOpen(false);
  };

  const handleToggleBlocked = () => {
    const nextBlocked = !isBlocked;
    setIsBlocked(nextBlocked);
    saveChatPrefs({ muted: isMuted, blocked: nextBlocked });
    setIsSettingsOpen(false);
    setIsEmojiOpen(false);
  };

  const handleIntakeSend = async (textToSend: string, imageToSend?: string, triggerQuickReply?: string) => {
    if (isBlocked || !isAuthenticated || initialInquirySendRef.current) return;
    const trimmed = textToSend.trim();
    const err = validateReplyText(trimmed, Boolean(imageToSend));
    if (err) {
      setComposerError(err);
      return;
    }

    const question = trimmed || 'Please tell me more about this image.';
    const selectedService = selectedServiceId
      ? services.find((service) => service.id === selectedServiceId)
      : undefined;
    const message = selectedService && !question.toLowerCase().includes(selectedService.serviceName.toLowerCase())
      ? `Question about ${selectedService.serviceName}: ${question}`
      : question;
    const contactName = customerSession?.fullName || session?.admin.displayName || '';
    const contactEmail = customerSession?.email || session?.admin.email || '';
    const contactInfo = customerSession?.phoneNumber || contactEmail;

    if (!contactName || !contactInfo) {
      setComposerError('Your account needs a name and email address to send a question.');
      return;
    }

    initialInquirySendRef.current = true;
    const optimisticId = `intake-${createClientMessageId()}`;
    const optimisticMessage: IntakeMessage = {
      id: optimisticId,
      sender: 'customer',
      text: message,
      ...(imageToSend ? { imageDataUrl: imageToSend } : {}),
    };
    setIntakeMessages((items) => [...items, optimisticMessage]);
    setSendingIds((items) => ({ ...items, [optimisticId]: true }));
    setMessageText('');
    setAttachmentDataUrl(undefined);
    setComposerError(undefined);
    setIsEmojiOpen(false);
    setViewMode('chat');

    try {
      const created = await createInquiry({
        serviceId: 'General Inquiry',
        customerName: contactName,
        contactInfo,
        email: contactEmail || undefined,
        message,
        quantity: 0,
        imageDataUrl: imageToSend,
      });
      setSendingIds((items) => {
        const next = { ...items };
        delete next[optimisticId];
        return next;
      });
      setComposerError(undefined);
      setActiveChatInquiryId(created.id);
      setViewMode('chat');
      if (triggerQuickReply) {
        const autoReply = buildQuickAutoReply(triggerQuickReply, services, selectedServiceId);
        if (autoReply) {
          setIsBotTyping(true);
          scheduleTimer(() => {
            setIsBotTyping(false);
            setBotRepliesByResponseId((previous) => ({
              ...previous,
              [created.id]: autoReply,
            }));
          }, BOT_TYPING_DELAY_MS);
        }
      }
    } catch (error) {
      setIntakeMessages((items) => items.filter((item) => item.id !== optimisticId));
      setSendingIds((items) => {
        const next = { ...items };
        delete next[optimisticId];
        return next;
      });
      setMessageText(trimmed);
      setAttachmentDataUrl(imageToSend);
      setViewMode('home');
      setComposerError(error instanceof Error ? error.message : 'Unable to send your question. Please try again.');
    } finally {
      initialInquirySendRef.current = false;
    }
  };

  const handleQuickSupportChoice = (prompt: string) => {
    setHasUsedQuickReply(true);
    setIsComposerFocused(false);
    setComposerError(undefined);
    void sendMessage(prompt, undefined, prompt);
  };

  const persistCustomerMessage = async (pending: PendingCustomerMessage, triggerQuickReply?: string) => {
    if (outgoingMessageIdsRef.current.has(pending.response.id)) return;
    outgoingMessageIdsRef.current.add(pending.response.id);
    setPendingCustomerMessages((items) => items.map((item) =>
      item.response.id === pending.response.id ? { ...item, delivery: 'sending' } : item,
    ));
    setComposerError(undefined);
    try {
      await addCustomerMessage(
        pending.inquiryId,
        pending.response.responseText,
        pending.response.adminDisplayName,
        pending.response.imageDataUrl,
        pending.response.id,
      );
      setPendingCustomerMessages((items) => items.map((item) =>
        item.response.id === pending.response.id ? { ...item, delivery: 'sent' } : item,
      ));
      const autoReply = triggerQuickReply
        ? buildQuickAutoReply(triggerQuickReply, services, pending.serviceId)
        : '';
      if (autoReply) {
        setIsBotTyping(true);
        scheduleTimer(() => {
          setIsBotTyping(false);
          setBotRepliesByResponseId((previous) => ({
            ...previous,
            [pending.response.id]: autoReply,
          }));
        }, BOT_TYPING_DELAY_MS);
      }
    } catch (error) {
      setPendingCustomerMessages((items) => items.map((item) =>
        item.response.id === pending.response.id ? { ...item, delivery: 'failed' } : item,
      ));
      setComposerError(error instanceof Error ? error.message : 'Unable to send your message. Please try again.');
    } finally {
      outgoingMessageIdsRef.current.delete(pending.response.id);
    }
  };

  const retryCustomerMessage = (pending: PendingCustomerMessage) => {
    void persistCustomerMessage(pending);
  };

  const sendMessage = async (textToSend: string, imageToSend?: string, triggerQuickReply?: string) => {
    if (isBlocked || !isAuthenticated) return;
    if (!activeInquiry) {
      await handleIntakeSend(textToSend, imageToSend, triggerQuickReply);
      return;
    }

    const err = validateReplyText(textToSend, Boolean(imageToSend));
    if (err) {
      setComposerError(err);
      return;
    }
    const trimmedText = textToSend.trim();
    const senderName = customerSession?.fullName || session?.admin.displayName || activeInquiry.customerNameSnapshot;
    const response: InquiryResponse = {
      id: createClientMessageId(),
      inquiryId: activeInquiry.id,
      adminId: customerSession?.id ?? 'customer',
      adminDisplayName: senderName,
      senderRole: 'customer',
      responseText: trimmedText,
      respondedAt: new Date().toISOString(),
      ...(imageToSend ? { imageDataUrl: imageToSend } : {}),
    };
    const pending: PendingCustomerMessage = {
      inquiryId: activeInquiry.id,
      serviceId: activeInquiry.serviceId,
      response,
      delivery: 'sending',
    };
    setPendingCustomerMessages((items) => [...items, pending]);
    setMessageText('');
    setAttachmentDataUrl(undefined);
    setComposerError(undefined);
    setIsEmojiOpen(false);
    void persistCustomerMessage(pending, triggerQuickReply);
  };

  const handleComposerSubmit = (event: FormEvent) => {
    event.preventDefault();
    sendMessage(messageText, attachmentDataUrl);
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage(messageText, attachmentDataUrl);
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setComposerError('Please choose an image under 2 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAttachmentDataUrl(reader.result);
        setComposerError(undefined);
      } else {
        setComposerError('This image could not be read. Choose another image and try again.');
      }
    };
    reader.onerror = () => setComposerError('This image could not be read. Choose another image and try again.');
    reader.onabort = () => setComposerError('Image reading was interrupted. Choose the image again when you’re ready.');
    reader.readAsDataURL(file);
  };

  const chatMessageCount = activeInquiry
    ? 1 + activeInquiry.responses.length + Object.keys(botRepliesByResponseId).length + pendingCustomerMessages.length
    : intakeMessages.length + (messageText.trim() || attachmentDataUrl ? 1 : 0);

  const displayedResponses = useMemo(() => {
    if (!activeInquiry) return [];
    const byId = new Map(activeInquiry.responses.map((response) => [response.id, response]));
    for (const pending of pendingCustomerMessages) {
      if (pending.inquiryId === activeInquiry.id && !byId.has(pending.response.id)) {
        byId.set(pending.response.id, pending.response);
      }
    }
    return [...byId.values()].sort(
      (first, second) => new Date(first.respondedAt).getTime() - new Date(second.respondedAt).getTime(),
    );
  }, [activeInquiry, pendingCustomerMessages]);

  useEffect(() => {
    if (!isChatOpen) return;
    if (seenMessageCount !== chatMessageCount) {
      setSeenMessageCount(chatMessageCount);
      try {
        window.localStorage.setItem(CHAT_SEEN_COUNT_KEY, String(chatMessageCount));
      } catch {
        // Ignore storage errors
      }
    }
  }, [isChatOpen, chatMessageCount, seenMessageCount]);

  const unreadChatCount = Math.max(0, chatMessageCount - seenMessageCount);
  const activeServicesLabel = activeInquiry
    ? activeInquiry.serviceId === 'General Inquiry'
      ? 'Product & shop question'
      : activeInquiry.orderItem ||
        services.find((service) => service.id === activeInquiry.serviceId)?.serviceName ||
        activeInquiry.serviceId
    : '';

  function getMaxLauncherTop() {
    // Keep the floating launcher above the mobile navigation dock.
    const safeAreaBottom = Number.parseFloat(
      window.getComputedStyle(document.documentElement).getPropertyValue('--safe-area-bottom'),
    ) || 0;
    const mobileNavClearance = mobileNavVisible ? 88 : 24;
    const bottomClearance = window.innerWidth < 1024 ? mobileNavClearance + safeAreaBottom : 24;
    return Math.max(0, viewportHeight - 56 - bottomClearance);
  }

  function handleLauncherPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const maxTop = getMaxLauncherTop();
    chatLauncherDragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startTop: chatLauncherTopRatio * maxTop,
      moved: false,
    };
    suppressLauncherClickRef.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handleLauncherPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = chatLauncherDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaY = event.clientY - drag.startY;
    if (!drag.moved && Math.abs(deltaY) < 5) return;
    drag.moved = true;
    const maxTop = getMaxLauncherTop();
    setIsChatLauncherDragging(true);
    setChatLauncherTopRatio(maxTop === 0 ? 1 : clamp(drag.startTop + deltaY, 0, maxTop) / maxTop);
  }

  function finishLauncherDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = chatLauncherDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    chatLauncherDragRef.current = null;
    setIsChatLauncherDragging(false);

    if (drag.moved) {
      const maxTop = getMaxLauncherTop();
      const topRatio = maxTop === 0
        ? 1
        : clamp(drag.startTop + event.clientY - drag.startY, 0, maxTop) / maxTop;
      setChatLauncherTopRatio(topRatio);
      try {
        window.localStorage.setItem(CHAT_LAUNCHER_POSITION_KEY, String(topRatio));
      } catch {
        // Keep the position for this session even when storage is unavailable.
      }
      suppressLauncherClickRef.current = true;
    }

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function cancelLauncherDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = chatLauncherDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    chatLauncherDragRef.current = null;
    setIsChatLauncherDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleLauncherClick() {
    if (suppressLauncherClickRef.current) {
      suppressLauncherClickRef.current = false;
      return;
    }
    setViewMode('home');
    openInquiryChat();
  }

  const maxLauncherTop = getMaxLauncherTop();
  const launcherStyle = chatLauncherTopRatio >= 1
    ? {
        top: 'auto' as const,
        bottom: window.innerWidth < 1024
          ? mobileNavVisible
            ? 'calc(5.5rem + env(safe-area-inset-bottom))'
            : 'calc(1rem + env(safe-area-inset-bottom))'
          : 24,
      }
    : { top: chatLauncherTopRatio * maxLauncherTop, bottom: 'auto' as const };
  if (hideCollapsedButton && window.innerWidth >= 1024) {
    return null;
  }

  if (!isChatOpen) {
    return createPortal((
      <>
      <div
        role="group"
        aria-label={t('Chat launcher. Drag up or down to move.')}
        style={launcherStyle}
        className={`public-mobile-chat-launcher fixed right-6 z-50 flex touch-none select-none items-center ${isChatLauncherDragging ? 'cursor-grabbing' : 'cursor-grab chat-launcher-bounce chat-launcher-position-transition'}`}
        onPointerDown={handleLauncherPointerDown}
        onPointerMove={handleLauncherPointerMove}
        onPointerUp={finishLauncherDrag}
        onPointerCancel={cancelLauncherDrag}
        onClick={handleLauncherClick}
      >
        <button
          type="button"
          aria-label={t('Open inquiry chat')}
          className={`relative flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#38BDF8] text-[#151515] shadow-[0_14px_30px_rgba(21,21,21,0.18)] transition-colors hover:bg-[#7DD3FC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3898EC] ${isChatLauncherDragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        >
          <MessageSquare className="h-6 w-6 stroke-[2]" />
          {isAuthenticated && (window.innerWidth < 1024 || !isMuted) && unreadChatCount > 0 && (
            <span
              aria-label={`${unreadChatCount} chat messages`}
              className="absolute -right-1 -top-1 inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full border border-white bg-[#38BDF8] px-1 text-[11px] font-bold leading-none text-black tabular-nums"
            >
              {unreadChatCount}
            </span>
          )}
        </button>
      </div>
      </>
    ), document.body);
  }

  // Pacdora Help Center Home View
  if (viewMode === 'home') {
    return (
      <section
        role="dialog"
        aria-modal="false"
        aria-label={t('RJ Print HUB Help Center')}
        className="fixed bottom-4 right-4 left-4 sm:left-auto sm:bottom-6 sm:right-6 z-50 flex max-h-[min(41rem,calc(100dvh-2.5rem))] w-auto sm:w-[25rem] flex-col overflow-hidden rounded-[24px] border border-[#EAEAEA] bg-[#FAFAFA] shadow-[0_24px_60px_rgba(21,21,21,0.2)] modal-drawer-enter"
      >
        <header className="shrink-0 bg-[#151515] px-5 pt-5 pb-12 text-white">
          <div className="flex items-center justify-between gap-3">
            <img
              src="/rj-print-hub-logo.png"
              alt="RJ Print HUB"
              className="h-9 w-9 shrink-0 rounded-full bg-white object-contain p-0.5 ring-2 ring-white/25"
            />
            <button
              type="button"
              onClick={closeInquiryChat}
              aria-label={t('Close inquiry chat')}
              className="flex h-11 w-11 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <h2 className="mt-4 text-[1.375rem] font-bold tracking-tight text-white">
            {t('RJ Print HUB Help Center')}
          </h2>
          <p className="mt-1 flex items-center gap-2 text-[13px] text-white/85">
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${adminOnline ? 'bg-[#4ADE80]' : 'bg-[#94A3B8]'}`}
            />
            <span>{t('How can we help you today?')}</span>
          </p>
        </header>

        <div className="-mt-7 flex-1 space-y-3.5 overflow-y-auto px-4 pb-5">
          {/* Card 1: Chat With Us */}
          <div className="overflow-hidden rounded-[16px] border border-[#EAEAEA] bg-white shadow-[0_6px_20px_rgba(21,21,21,0.08)]">
            <div className="border-b border-[#EAEAEA] px-4 py-2.5 text-[13px] font-semibold text-[#151515]">
              {t('Chat With Us')}
            </div>
            <button
              type="button"
              onClick={() => setViewMode('chat')}
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#FAFAFA] cursor-pointer"
            >
              <img
                src="/rj-print-hub-logo.png"
                alt="RJ Print HUB"
                className="h-10 w-10 shrink-0 rounded-full border border-[#EAEAEA] bg-white object-contain p-0.5"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[13.5px] font-semibold text-[#151515]">{t('Send us a message')}</p>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#525252]">
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full ${adminOnline ? 'bg-[#4ADE80]' : 'bg-[#94A3B8]'}`}
                    />
                    {t(adminOnline ? 'Online' : 'Offline')}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[12px] text-[#525252]">
                  {activeInquiry
                    ? `${activeServicesLabel} · ${activeInquiry.status}`
                    : t('What would you like help with?')}
                </p>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-[#676767]" aria-hidden="true" />
            </button>
          </div>

        </div>
      </section>
    );
  }

  const isSeenByAdmin = (isoTs: string): boolean => {
    if (!activeInquiry?.adminSeenAt) return false;
    const seenMs = new Date(activeInquiry.adminSeenAt).getTime();
    const msgMs = new Date(isoTs).getTime();
    return Number.isFinite(seenMs) && Number.isFinite(msgMs) && seenMs >= msgMs;
  };
  const hasAnyAdminReply = Boolean(
    activeInquiry?.responses.some((response) => response.senderRole !== 'customer'),
  );
  const initialSeen = activeInquiry ? isSeenByAdmin(activeInquiry.submittedAt) : false;
  const hasCustomerStartedIntake = intakeMessages.some((message) => message.sender === 'customer');
  const canShowSuggestedQuestions = !activeInquiry && !activeChatInquiryId && !hasCustomerStartedIntake;

  const detailsServiceId = activeInquiry?.serviceId ?? selectedServiceId;
  const detailsService = detailsServiceId ? services.find((service) => service.id === detailsServiceId) : undefined;
  const detailsServiceName = detailsService?.serviceName ?? (
    detailsServiceId === 'General Inquiry'
      ? 'Product & shop question'
      : detailsServiceId ?? 'Not selected yet'
  );

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-label={t('Chat with RJ Print HUB')}
      className="fixed bottom-4 right-4 left-4 sm:left-auto sm:bottom-6 sm:right-6 z-50 flex max-h-[min(41rem,calc(100dvh-2.5rem))] w-auto sm:w-[25rem] flex-col overflow-hidden rounded-[24px] border border-[#EAEAEA] bg-white shadow-[0_24px_60px_rgba(21,21,21,0.18)] modal-drawer-enter"
    >
      {/* Conversation Header */}
      <header className="relative shrink-0 bg-[#151515] px-4 pt-4 pb-7 text-white">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setViewMode('home')}
              aria-label={t('Back to help center')}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <img
              src="/rj-print-hub-logo.png"
              alt="RJ Print HUB"
              className="h-10 w-10 shrink-0 rounded-full bg-white object-contain p-0.5 ring-2 ring-white/25"
            />
            <div className="min-w-0">
              <p className="text-[11px] font-medium tracking-wide text-white/70">{t('Chat with')}</p>
              <h2 className="truncate text-[1.0625rem] font-semibold tracking-tight text-white">
                RJ Print HUB
              </h2>
            </div>
          </div>

          <div className="relative flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setIsSettingsOpen((prev) => !prev)}
              aria-label={t('Chat settings')}
              aria-expanded={isSettingsOpen}
              className="flex h-11 w-11 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <MoreVertical className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={closeInquiryChat}
              aria-label={t('Close inquiry chat')}
              className="flex h-11 w-11 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <ChevronDown className="h-5 w-5" />
            </button>

            {isSettingsOpen && (
              <div
                role="menu"
                aria-label={t('Chat settings')}
                className="absolute right-0 top-10 z-30 w-52 rounded-[14px] border border-[#EAEAEA] bg-white py-1.5 text-left text-[13px] text-[#151515] shadow-[0_12px_28px_rgba(21,21,21,0.18)]"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setShowDetailsCard((prev) => !prev);
                    setIsSettingsOpen(false);
                  }}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2 font-medium text-[#151515] hover:bg-[#F4F5F6] cursor-pointer"
                >
                  <Info className="h-4 w-4 text-[#525252]" aria-hidden="true" />
                  <span>{t('Inquiry details')}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleToggleMute}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2 font-medium text-[#151515] hover:bg-[#F4F5F6] cursor-pointer"
                >
                  {isMuted ? (
                    <DuotoneBellIcon className="h-4 w-4 text-[#525252]" aria-hidden="true" />
                  ) : (
                    <BellOff className="h-4 w-4 text-[#525252]" aria-hidden="true" />
                  )}
                  <span>{t(isMuted ? 'Unmute' : 'Mute')}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleToggleBlocked}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2 font-medium text-[#DC2626] hover:bg-[#FEF2F2] cursor-pointer"
                >
                  <Ban className="h-4 w-4 text-[#DC2626]" aria-hidden="true" />
                  <span>{t(isBlocked ? 'Unblock' : 'Block')}</span>
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="mt-2.5 flex items-center gap-2 pl-2 text-[12px] font-medium text-white/90">
          <span
            aria-hidden="true"
            className={`h-2 w-2 rounded-full ${adminOnline ? 'bg-[#4ADE80]' : 'bg-[#94A3B8]'}`}
          />
          <span>{adminOnline ? "We're online" : 'Offline'}</span>
          {isMuted && <span className="text-white/70">· {t('Muted')}</span>}
        </div>

        <svg
          aria-hidden="true"
          viewBox="0 0 400 24"
          preserveAspectRatio="none"
          className="pointer-events-none absolute -bottom-px left-0 h-5 w-full text-white"
        >
          <path d="M0,12 C110,26 275,-4 400,14 L400,24 L0,24 Z" fill="currentColor" />
        </svg>
      </header>

      {showDetailsCard && (
        <div
          role="region"
          aria-label={t('Inquiry details')}
          className="shrink-0 border-b border-[#EAEAEA] bg-[#FAFAFA] px-4 py-3 text-[12.5px] text-[#151515]"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-[#151515]">
              <Info className="h-4 w-4 text-[#525252]" aria-hidden="true" />
              <span>{t('Inquiry details')}</span>
            </div>
            <button
              type="button"
              onClick={() => setShowDetailsCard(false)}
              aria-label={t('Close inquiry details')}
              className="flex h-6 w-6 items-center justify-center rounded-full text-[#525252] hover:bg-[#EAEAEA] hover:text-[#151515] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <dl className="mt-2 space-y-1.5 text-[#525252]">
            {customerSession && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <dt>{t('Name')}</dt>
                  <dd className="truncate font-medium text-[#151515]">{customerSession.fullName}</dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt>{t('Email')}</dt>
                  <dd className="truncate font-medium text-[#151515]">{customerSession.email}</dd>
                </div>
              </>
            )}
            <div className="flex items-center justify-between gap-2">
              <dt>{t('Service(s)')}</dt>
              <dd className="truncate font-medium text-[#151515]">
                {activeInquiry ? t(activeServicesLabel) : t(detailsServiceName)}
              </dd>
            </div>
            {detailsService && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <dt>{t('Rate')}</dt>
                  <dd className="font-medium text-[#151515]">{detailsService.pricePhp}</dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt>{t('Reservation')}</dt>
                  <dd className="font-medium text-[#151515]">{detailsService.reservationFeePhp}</dd>
                </div>
              </>
            )}
            <div className="flex items-center justify-between gap-2">
              <dt>{t('Status')}</dt>
              <dd>
                {activeInquiry ? (
                  <StatusBadge status={activeInquiry.status} />
                ) : (
                  <span className="font-medium text-[#151515]">{t('In progress')}</span>
                )}
              </dd>
            </div>
            {activeInquiry && (
              <div className="flex items-center justify-between gap-2">
                <dt>{t('Submitted')}</dt>
                <dd className="font-medium text-[#151515]">
                  {formatDateTime(activeInquiry.submittedAt)}
                </dd>
              </div>
            )}
          </dl>
        </div>
      )}

      {/* Scrollable conversation area */}
      <div className="flex-1 overflow-y-auto bg-white px-4 py-3.5">
        {!activeInquiry ? (
          <div className="space-y-3">
            {intakeMessages.map((msg) => {
              const isCustomer = msg.sender === 'customer';
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col gap-1 ${isCustomer ? 'items-end' : 'items-start'}`}
                >
                  {isCustomer ? (
                    <>
                      {msg.imageDataUrl && (
                        <AttachmentImageFrame src={msg.imageDataUrl} alt="Attached sample" />
                      )}
                      {msg.text && (
                        <div className="max-w-[85%] rounded-[18px] rounded-tr-[6px] bg-[#38BDF8] px-4 py-2.5 text-[13.5px] leading-relaxed text-[#151515] shadow-[0_2px_8px_rgba(21,21,21,0.06)]">
                          <p className="whitespace-pre-wrap break-words">{t(msg.text)}</p>
                        </div>
                      )}
                      <div className="pr-1 text-[11px]">
                        <DeliveryReceipt seen={false} sending={sendingIds[msg.id]} />
                      </div>
                    </>
                  ) : (
                    <div className="flex items-end gap-2 max-w-[92%]">
                      <StudioAvatar />
                      <div className="space-y-1">
                        {msg.imageDataUrl && (
                          <AttachmentImageFrame src={msg.imageDataUrl} alt="Attached sample" />
                        )}
                        {msg.text && (
                          <div className="rounded-[18px] rounded-tl-[6px] border border-[#ECECEC] bg-white px-4 py-2.5 text-[13.5px] leading-relaxed text-[#151515] shadow-[0_3px_12px_rgba(21,21,21,0.06)]">
                            <p className="whitespace-pre-wrap break-words">{t(msg.text)}</p>
                          </div>
                        )}
                        {msg.isBot && (
                          <span className="block px-1 text-[11px] text-[#6B6B6B]">
                            {t('RJ Print HUB Bot Auto Reply')}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {isBotTyping && (
              <div className="flex items-end gap-2">
                <StudioAvatar />
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-1 rounded-[18px] rounded-tl-[6px] border border-[#ECECEC] bg-white px-4 py-2.5 shadow-[0_3px_12px_rgba(21,21,21,0.06)]">
                    <span className="h-2 w-2 rounded-full bg-[#151515] animate-bounce" />
                    <span className="h-2 w-2 rounded-full bg-[#151515] animate-bounce [animation-delay:120ms]" />
                    <span className="h-2 w-2 rounded-full bg-[#151515] animate-bounce [animation-delay:240ms]" />
                  </div>
                  <span className="block px-1 text-[11px] text-[#6B6B6B]">
                    {t('RJ Print HUB Bot Auto Reply · Typing...')}
                  </span>
                </div>
              </div>
            )}

            <div ref={threadEndRef} />
          </div>
        ) : (
          <div className="space-y-3">
            {/* Initial customer inquiry bubble */}
            <div className="flex flex-col items-end gap-1">
              <div className="max-w-[85%] rounded-[18px] rounded-tr-[6px] bg-[#38BDF8] px-4 py-2.5 text-[13.5px] leading-relaxed text-[#151515] shadow-[0_2px_8px_rgba(21,21,21,0.06)]">
                <p className="whitespace-pre-wrap break-words">{activeInquiry.message}</p>
              </div>
              <div className="flex items-center gap-1.5 pr-1 text-[11px] text-[#6B6B6B]">
                <span>{formatDateTime(activeInquiry.submittedAt)}</span>
                <span aria-hidden="true">·</span>
                <DeliveryReceipt seen={initialSeen} sending={sendingIds[activeInquiry.id]} />
              </div>
            </div>

            {botRepliesByResponseId[activeInquiry.id] ? (
              <div className="flex items-end gap-2">
                <StudioAvatar />
                <div className="flex flex-col items-start gap-1 max-w-[88%]">
                  <div className="rounded-[18px] rounded-tl-[6px] border border-[#ECECEC] bg-white px-4 py-2.5 text-[13px] leading-relaxed text-[#151515] shadow-[0_3px_12px_rgba(21,21,21,0.06)]">
                    <p className="whitespace-pre-wrap break-words">{botRepliesByResponseId[activeInquiry.id]}</p>
                  </div>
                  <span className="block px-1 text-[11px] text-[#6B6B6B]">
                    {t('RJ Print HUB Bot Auto Reply')}
                  </span>
                </div>
              </div>
            ) : !hasAnyAdminReply && (
              <div className="flex items-end gap-2">
                <StudioAvatar />
                <div className="max-w-[85%] rounded-[18px] rounded-tl-[6px] border border-[#ECECEC] bg-white px-4 py-2.5 text-[13px] leading-relaxed text-[#151515] shadow-[0_3px_12px_rgba(21,21,21,0.06)]">
                  {t('Thanks for contacting RJ Print HUB. Our team will reply here. Ask about products, prices, shop location, hours, delivery or pickup, or using this website. To place an order, use Request Now on the product page.')}
                </div>
              </div>
            )}

            {displayedResponses.map((response) => {
              const isCustomer = response.senderRole === 'customer';
              const hidePhotoCaption = hasPhotoAttachment(response.imageDataUrl)
                && response.responseText?.trim().toLocaleLowerCase() === 'sent attachment';
              const visibleResponseText = hidePhotoCaption ? '' : response.responseText;
              const isSeen = isCustomer && isSeenByAdmin(response.respondedAt);
              const autoReply = botRepliesByResponseId[response.id];
              const pending = pendingCustomerMessages.find((item) => item.response.id === response.id);

              return (
                <div key={response.id} className="space-y-2.5">
                  {isCustomer ? (
                    <div className="flex flex-col items-end gap-1.5">
                      {response.imageDataUrl && (
                        <AttachmentImageFrame src={response.imageDataUrl} alt="Chat attachment" />
                      )}
                      {visibleResponseText && (
                        <div className="max-w-[85%] rounded-[18px] rounded-tr-[6px] bg-[#38BDF8] px-4 py-2.5 text-[13.5px] leading-relaxed text-[#151515] shadow-[0_2px_8px_rgba(21,21,21,0.06)]">
                          <p className="whitespace-pre-wrap break-words">{visibleResponseText}</p>
                        </div>
                      )}
                      <div className="flex items-center gap-1.5 px-1 text-[11px] text-[#6B6B6B]">
                        <span>{formatDateTime(response.respondedAt)}</span>
                        <span aria-hidden="true">·</span>
                        <DeliveryReceipt
                          seen={isSeen}
                          sending={pending?.delivery === 'sending' || sendingIds[response.id]}
                        />
                        {pending?.delivery === 'failed' && (
                          <button
                            type="button"
                            onClick={() => retryCustomerMessage(pending)}
                            className="min-h-11 px-2 font-semibold text-red-600 underline underline-offset-2"
                          >
                            {t('Not sent · Retry')}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-end gap-2">
                      <StudioAvatar />
                      <div className="flex flex-col items-start gap-1 max-w-[88%]">
                        {response.imageDataUrl && (
                          <AttachmentImageFrame src={response.imageDataUrl} alt="Chat attachment" />
                        )}
                        {visibleResponseText && (
                          <div className="rounded-[18px] rounded-tl-[6px] border border-[#ECECEC] bg-white px-4 py-2.5 text-[13.5px] leading-relaxed text-[#151515] shadow-[0_3px_12px_rgba(21,21,21,0.06)]">
                            <p className="whitespace-pre-wrap break-words">{visibleResponseText}</p>
                          </div>
                        )}
                        <div className="flex items-center gap-1.5 px-1 text-[11px] text-[#6B6B6B]">
                          <span>{formatDateTime(response.respondedAt)}</span>
                        </div>
                      </div>
                    </div>
                  )}

                  {autoReply && (
                    <div className="flex items-end gap-2">
                      <StudioAvatar />
                      <div className="flex flex-col items-start gap-1 max-w-[88%]">
                        <div className="rounded-[18px] rounded-tl-[6px] border border-[#ECECEC] bg-white px-4 py-2.5 text-[13px] leading-relaxed text-[#151515] shadow-[0_3px_12px_rgba(21,21,21,0.06)]">
                          <p className="whitespace-pre-wrap break-words">{autoReply}</p>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {isBotTyping && (
              <div className="flex items-end gap-2">
                <StudioAvatar />
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-1 rounded-[18px] rounded-tl-[6px] border border-[#ECECEC] bg-white px-4 py-2.5 shadow-[0_3px_12px_rgba(21,21,21,0.06)]">
                    <span className="h-2 w-2 rounded-full bg-[#151515] animate-bounce" />
                    <span className="h-2 w-2 rounded-full bg-[#151515] animate-bounce [animation-delay:120ms]" />
                    <span className="h-2 w-2 rounded-full bg-[#151515] animate-bounce [animation-delay:240ms]" />
                  </div>
                  <span className="block px-1 text-[11px] text-[#6B6B6B]">
                  {t('RJ Print HUB Bot Auto Reply · Typing...')}
                  </span>
                </div>
              </div>
            )}

            <div ref={threadEndRef} />
          </div>
        )}
      </div>

      {/* Docked message composer footer */}
      <div className="relative z-20 shrink-0">
      {canShowSuggestedQuestions && !isBlocked && !hasUsedQuickReply && isComposerFocused && !messageText.trim() && (
        <div
          className="absolute bottom-full right-3 z-30 mb-2 flex max-h-[min(45dvh,18rem)] max-w-[calc(100%-1.5rem)] flex-col items-end gap-1.5 overflow-y-auto bg-transparent p-0"
          role="group"
          aria-label={t('Questions about the shop')}
          data-chat-quick-replies
          onBlur={(event) => {
            const nextTarget = event.relatedTarget;
            if (nextTarget instanceof HTMLElement && (
              nextTarget.closest('[data-chat-quick-replies]')
              || nextTarget.closest('[data-chat-composer]')
            )) return;
            setIsComposerFocused(false);
          }}
        >
          {(!activeInquiry && selectedServiceId
            ? ['Tell me more about this product', ...SUPPORT_QUICK_REPLIES]
            : [...SUPPORT_QUICK_REPLIES]
          ).slice(0, 5).map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => handleQuickSupportChoice(prompt)}
              className="max-w-full rounded-full border border-[#38BDF8] bg-white px-4 py-1.5 text-right text-[12.5px] font-medium text-[#151515] shadow-[0_2px_8px_rgba(21,21,21,0.05)] transition-colors hover:bg-[#E0F2FE] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0799bf] cursor-pointer"
            >
              {t(prompt)}
            </button>
          ))}
        </div>
      )}
      <form
        onSubmit={handleComposerSubmit}
        className="shrink-0 border-t border-[#EAEAEA] bg-white px-4 pt-2.5 pb-3"
      >
        {isBlocked && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[12px] text-[#991B1B]">
          <span>{t('Chat is blocked. Unblock in Settings to send messages.')}</span>
            <button
              type="button"
              onClick={handleToggleBlocked}
              className="shrink-0 font-semibold text-[#B91C1C] underline hover:text-[#7F1D1D] cursor-pointer"
            >
              {t('Unblock')}
            </button>
          </div>
        )}

        {attachmentDataUrl && (
          <div className="mb-2 inline-flex items-center gap-2 rounded-[10px] border border-[#EAEAEA] bg-[#FAFAFA] p-1.5">
            <img
              src={attachmentDataUrl}
              alt={t('Pending upload')}
              className="h-10 w-10 rounded-[6px] object-cover"
            />
            <button
              type="button"
              onClick={() => setAttachmentDataUrl(undefined)}
              aria-label={t('Remove picture')}
              className="flex h-6 w-6 items-center justify-center rounded-full text-[#555555] hover:bg-[#EAEAEA] hover:text-[#151515] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {isEmojiOpen && !isBlocked && (
          <div className="mb-2 flex items-center gap-1 rounded-[12px] border border-[#EAEAEA] bg-[#FAFAFA] px-2 py-1.5">
            {CHAT_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => setMessageText((prev) => `${prev}${emoji}`)}
                className="flex h-11 min-w-11 items-center justify-center rounded-md text-[15px] hover:bg-white cursor-pointer"
              >
                {emoji}
              </button>
            ))}
          </div>
        )}

        {composerError && <p className="mb-1 text-[12px] text-[#B91C1C]">{composerError}</p>}

        <textarea
          ref={composerRef}
          rows={2}
          disabled={isBlocked}
          value={messageText}
          data-chat-composer
          onFocus={() => setIsComposerFocused(true)}
          onBlur={(event) => {
            const nextTarget = event.relatedTarget;
            if (nextTarget instanceof HTMLElement && nextTarget.closest('[data-chat-quick-replies]')) return;
            setIsComposerFocused(false);
          }}
          onChange={(event) => {
            setMessageText(event.target.value);
            if (composerError) setComposerError(undefined);
          }}
          onKeyDown={handleComposerKeyDown}
          placeholder={t(activeInquiry ? 'Ask about a product or the shop...' : 'Ask about products, prices, location, or the website...')}
          aria-label={t('Enter your message')}
          className="w-full resize-none border-0 bg-transparent px-0 py-1 text-[13.5px] text-[#151515] placeholder:text-[#767676] focus:border-0 focus:outline-none focus:ring-0 disabled:cursor-not-allowed disabled:opacity-50"
        />

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleFileChange}
          className="sr-only"
          tabIndex={-1}
        />

        <div className="mt-1 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={isBlocked}
              onClick={(e) => {
                e.stopPropagation();
                fileInputRef.current?.click();
              }}
              aria-label={t('Attach picture')}
              className="flex h-11 w-11 items-center justify-center rounded-full text-[#5A5A5A] transition-colors hover:bg-[#F4F5F6] hover:text-[#151515] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
            >
              <Paperclip className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={isBlocked}
              onClick={() => setIsEmojiOpen((prev) => !prev)}
              aria-label={t('Insert emoji')}
              aria-expanded={isEmojiOpen}
              className="flex h-11 w-11 items-center justify-center rounded-full text-[#5A5A5A] transition-colors hover:bg-[#F4F5F6] hover:text-[#151515] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
            >
              <Smile className="h-4 w-4" />
            </button>
          </div>

          <span className="select-none text-[10.5px] font-medium tracking-wide text-[#737373]">
            RJ Print HUB
          </span>

          <button
            type="submit"
            disabled={isBlocked}
            aria-label={t('Send message')}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-[#38BDF8] text-[#151515] shadow-[0_6px_16px_rgba(56,189,248,0.35)] transition-transform duration-150 hover:scale-105 hover:bg-[#7DD3FC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3898EC] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:scale-100 cursor-pointer"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </form>
      </div>
    </section>
  );
}
