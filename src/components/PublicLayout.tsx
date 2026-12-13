import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Check, ChevronDown, ClipboardList, KeyRound, Languages, MapPin, Settings, Trash2, User } from 'lucide-react';
import { useAppStore } from '../context/AppStoreContext';
import { useLanguage } from '../context/LanguageContext';
import { BrandLogo } from './BrandLogo';
import {
  DuotoneBellIcon,
  DuotoneBookIcon,
  DuotoneCheckCheckIcon,
  DuotoneHeartIcon,
  DuotoneHomeIcon,
  DuotoneInfoIcon,
  DuotonePhoneIcon,
  DuotonePrinterIcon,
} from './DuotoneIcons';
import { GlobalClickEffect } from './GlobalClickEffect';
import { CookieConsentBanner } from './CookieConsentBanner';
import { CustomerOnboarding } from './CustomerOnboarding';
import { InquiryChatWidget } from './InquiryChatWidget';
import { ProfileAvatar } from './ProfileAvatar';
import { SignInPromptCard } from './SignInPromptCard';
import { StudioModal } from './StudioModal';

const NAV_LINKS = [
  { to: '/', label: 'Home', Icon: DuotoneHomeIcon },
  { to: '/services', label: 'Services', Icon: DuotonePrinterIcon },
  { to: '/blog', label: 'Blog', Icon: DuotoneBookIcon },
  { to: '/about', label: 'About', Icon: DuotoneInfoIcon },
  { to: '/contact', label: 'Contact', Icon: DuotonePhoneIcon },
] as const;

const ROUTE_TITLES: Record<string, string> = {
  '/': 'Print HUB — Custom printing & personalization',
  '/services': 'Services — Print HUB',
  '/blog': 'Blog — Print HUB',
  '/about': 'About — Print HUB',
  '/contact': 'Contact — Print HUB',
  '/inquiry': 'Inquiry — Print HUB',
  '/request': 'Service request — Print HUB',
  '/requests': 'View requests — Print HUB',
  '/settings': 'Profile settings — Print HUB',
  '/terms': 'Terms of use — Print HUB',
  '/privacy': 'Privacy policy — Print HUB',
  '/faq': 'FAQ — Print HUB',
  '/how-it-works': 'How it works — Print HUB',
};

function notificationSeenKey(email: string) {
  return `rjhub_customer_notifications_seen_v1_${email.trim().toLowerCase()}`;
}

export function PublicLayout() {
  const { language, setLanguage, t } = useLanguage();
  const [headerHidden, setHeaderHidden] = useState(false);
  const [mobileNavFocused, setMobileNavFocused] = useState(false);
  const [favoritesOpen, setFavoritesOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const notificationButtonRef = useRef<HTMLButtonElement>(null);
  const [notificationsSeenAt, setNotificationsSeenAt] = useState(0);
  const [isMobileLayout, setIsMobileLayout] = useState(() =>
    typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(max-width: 1023px)').matches,
  );
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const [languageMenuOpen, setLanguageMenuOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(max-width: 1023px)');
    const updateLayout = () => setIsMobileLayout(media.matches);
    updateLayout();
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', updateLayout);
      return () => media.removeEventListener('change', updateLayout);
    }
    media.addListener(updateLayout);
    return () => media.removeListener(updateLayout);
  }, []);
  const isProductRequestPage = location.pathname === '/request'
    || /^\/services\/[^/]+$/.test(location.pathname);
  const isProfileUtilityTab = location.pathname === '/settings'
    && ['addresses', 'password'].includes(new URLSearchParams(location.search).get('tab') ?? '');
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  useEffect(() => {
    setHeaderHidden(false);
    const matchedTitle =
      ROUTE_TITLES[location.pathname] ??
      (location.pathname.startsWith('/services/') ? 'Service details — Print HUB' : 'Print HUB');
    document.title = matchedTitle;
    if (
      typeof window !== 'undefined' &&
      typeof window.scrollTo === 'function' &&
      !navigator.userAgent?.includes('jsdom')
    ) {
      window.scrollTo(0, 0);
    }
  }, [location.pathname, location.key]);
  useEffect(() => {
    let previousScrollY = window.scrollY;
    let lastDirection = 0;
    let accumulatedScroll = 0;

    const handleScroll = () => {
      const currentScrollY = window.scrollY;
      const delta = currentScrollY - previousScrollY;
      previousScrollY = currentScrollY;

      if (currentScrollY <= 72) {
        accumulatedScroll = 0;
        setHeaderHidden(false);
        return;
      }

      const direction = Math.sign(delta);
      if (direction === 0) return;
      if (direction !== lastDirection) accumulatedScroll = 0;
      accumulatedScroll += delta;
      lastDirection = direction;

      if (accumulatedScroll >= 12) setHeaderHidden(true);
      if (accumulatedScroll <= -12) {
        setHeaderHidden(false);
        accumulatedScroll = 0;
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);
  useEffect(() => {
    if (!notificationsOpen) return;

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setNotificationsOpen(false);
      notificationButtonRef.current?.focus();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [notificationsOpen]);

  useEffect(() => {
    if (!notificationsOpen) return;

    let previousScrollY = window.scrollY;
    const closeOnScrollDown = () => {
      const currentScrollY = window.scrollY;
      if (currentScrollY > previousScrollY) setNotificationsOpen(false);
      previousScrollY = currentScrollY;
    };

    window.addEventListener('scroll', closeOnScrollDown, { passive: true });
    return () => window.removeEventListener('scroll', closeOnScrollDown);
  }, [notificationsOpen]);
  useEffect(() => {
    if (!profileMenuOpen) return;

    let previousScrollY = window.scrollY;
    const closeOnScrollDown = () => {
      const currentScrollY = window.scrollY;
      if (currentScrollY > previousScrollY) {
        setProfileMenuOpen(false);
        setSettingsMenuOpen(false);
        setLanguageMenuOpen(false);
      }
      previousScrollY = currentScrollY;
    };

    window.addEventListener('scroll', closeOnScrollDown, { passive: true });
    return () => window.removeEventListener('scroll', closeOnScrollDown);
  }, [profileMenuOpen]);
  const {
    services,
    inquiries,
    favoriteServiceIds,
    toggleFavoriteService,
    customerSession,
    session,
    signOutCustomer,
    signOut,
    openInquiryChat,
    isAuthenticated,
    openSignInPrompt,
  } = useAppStore();

  useEffect(() => {
    if (customerSession?.preferredLanguage) {
      setLanguage(customerSession.preferredLanguage);
    }
  }, [customerSession?.preferredLanguage, setLanguage]);

  useEffect(() => {
    if (!customerSession?.email) {
      setNotificationsSeenAt(0);
      setNotificationsOpen(false);
      return;
    }
    try {
      const saved = Number(window.localStorage.getItem(notificationSeenKey(customerSession.email)) ?? 0);
      setNotificationsSeenAt(Number.isFinite(saved) ? saved : 0);
    } catch {
      setNotificationsSeenAt(0);
    }
  }, [customerSession?.email]);

  const favoriteServices = services.filter((service) => favoriteServiceIds.includes(service.id));

  const notifications = useMemo(() => {
    if (!customerSession?.email) return [];
    const email = customerSession.email.trim().toLowerCase();
    return inquiries
      .filter((inquiry) => {
        if (!inquiry || inquiry.isSample || inquiry.isCustomerArchived) return false;
        const contactSnapshot = typeof inquiry.customerContactSnapshot === 'string'
          ? inquiry.customerContactSnapshot
          : '';
        return contactSnapshot
          .split('·')
          .some((part) => part.trim().toLowerCase() === email);
      })
      .flatMap((inquiry) => {
        const responses = Array.isArray(inquiry.responses) ? inquiry.responses : [];
        const status = typeof inquiry.status === 'string' ? inquiry.status : 'Pending';
        const latestShopReply = responses
          .filter((response) => response && response.senderRole !== 'customer')
          .sort((first, second) => new Date(second.respondedAt).getTime() - new Date(first.respondedAt).getTime())[0];
        if (!latestShopReply && status === 'Pending') return [];
        const activityAt = Math.max(
          latestShopReply ? new Date(latestShopReply.respondedAt).getTime() : 0,
          status !== 'Pending' ? new Date(inquiry.updatedAt).getTime() : 0,
        );
        const serviceName = services.find((service) => service.id === inquiry.serviceId)?.serviceName ?? inquiry.serviceId;
        return [{
          id: inquiry.id,
          serviceName,
          referenceCode: inquiry.referenceCode,
          status,
          message: latestShopReply?.responseText || `Your request is now ${status.toLowerCase()}.`,
          timestamp: activityAt,
        }];
      })
      .sort((first, second) => second.timestamp - first.timestamp);
  }, [customerSession?.email, inquiries, services]);

  const unreadNotifications = notifications.filter((notification) => notification.timestamp > notificationsSeenAt).length;

  const notificationPanelContent = (
    <>
      <div className="flex shrink-0 items-center justify-between border-b border-[#edf1f3] px-4 py-3.5">
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-[#17242b]">{t('Notifications')}</h2>
          <p className="mt-0.5 text-xs text-[#71838b]">{t('Updates on your service requests')}</p>
        </div>
        <DuotoneCheckCheckIcon className="h-5 w-5 shrink-0 text-[#1683a2]" aria-hidden="true" />
      </div>
      {notifications.length ? (
        <ul className="notification-dropdown__list max-h-80 divide-y divide-[#edf1f3] overflow-y-auto">
          {notifications.slice(0, 8).map((notification) => (
            <li key={notification.id}>
              <Link
                to="/requests"
                onClick={() => setNotificationsOpen(false)}
                className="block break-words px-4 py-3.5 transition-colors hover:bg-[#f6fafb] focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#159ac0]"
              >
                <span className="flex min-w-0 items-start gap-3">
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${notification.timestamp > notificationsSeenAt ? 'bg-[#ec4899]' : 'bg-[#cbd5d9]'}`} />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <span className="block break-words text-sm font-semibold text-[#263942]">{notification.serviceName}</span>
                    <span className="mt-0.5 block break-words text-xs font-medium text-[#1683a2]">{t('Request')} {notification.referenceCode} · {t(notification.status)}</span>
                    <span className="mt-1 line-clamp-2 block break-words text-xs leading-5 text-[#71838b]">{notification.message || t('The shop updated your request.')}</span>
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="shrink-0 px-5 py-8 text-center">
          <DuotoneBellIcon className="mx-auto h-6 w-6 text-[#9aabb2]" aria-hidden="true" />
          <p className="mt-2 text-sm font-semibold text-[#344952]">{t('You’re all caught up')}</p>
          <p className="mt-1 text-xs text-[#71838b]">{t('Shop updates on your requests will appear here.')}</p>
        </div>
      )}
      <Link
        to="/requests"
        onClick={() => setNotificationsOpen(false)}
        className="block shrink-0 border-t border-[#edf1f3] px-4 py-3 text-center text-sm font-semibold text-[#117d9b] transition-colors hover:bg-[#f6fafb]"
      >
        {t('View all requests')}
      </Link>
    </>
  );

  const notificationPanel = notificationsOpen && customerSession && (
    isMobileLayout && typeof document !== 'undefined'
      ? createPortal(
          <div id="customer-notification-dropdown" role="region" aria-label={t('Notifications')} className="notification-dropdown notification-dropdown--mobile rounded-2xl border border-[var(--line)] bg-white shadow-[0_18px_48px_rgba(24,55,69,0.16)]">
            {notificationPanelContent}
          </div>,
          document.body,
        )
      : (
          <div id="customer-notification-dropdown" role="region" aria-label={t('Notifications')} className="notification-dropdown absolute right-0 top-full z-50 mt-2 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-[var(--line)] bg-white shadow-[0_18px_48px_rgba(24,55,69,0.16)]">
            {notificationPanelContent}
          </div>
        )
  );

  const openNotifications = () => {
    setFavoritesOpen(false);
    setProfileMenuOpen(false);
    if (!customerSession) {
      openSignInPrompt();
      return;
    }
    const next = !notificationsOpen;
    if (next) {
      const seenAt = Date.now();
      setNotificationsSeenAt(seenAt);
      try {
        window.localStorage.setItem(notificationSeenKey(customerSession.email), String(seenAt));
      } catch {
        // Notifications still work for this session when storage is unavailable.
      }
    }
    setNotificationsOpen(next);
  };

  const handleStartFavoritesChat = () => {
    const primary = favoriteServices.find((s) => Boolean(s.imageSrc)) ?? favoriteServices[0];
    if (!primary) return;

    const lines = favoriteServices.map((item) => `• ${item.serviceName} (${item.pricePhp})`);
    const text = `Favorites inquiry:\n${lines.join('\n')}`;

    setFavoritesOpen(false);
    openInquiryChat(primary.id, { text, imageDataUrl: primary.imageSrc });
  };
  const isSignedIn = Boolean(customerSession || session);
  const activeName = customerSession?.fullName ?? session?.admin.displayName;
  const activeEmail = customerSession?.email ?? session?.admin.email ?? '';
  const activeAvatar = customerSession?.avatarDataUrl ?? session?.admin.avatarDataUrl;

  const confirmSignOut = () => {
    signOutCustomer();
    signOut();
    setLogoutConfirmOpen(false);
    setProfileMenuOpen(false);
    navigate('/login', { replace: true });
  };

  return (
    <div className={`min-h-screen flex min-w-0 flex-col bg-[var(--paper)] pb-[calc(5rem+env(safe-area-inset-bottom))] text-[var(--ink)] lg:pb-0 ${location.pathname === '/' ? 'home-ambient-shell' : ''}`}>
      <GlobalClickEffect />
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[100] focus:rounded-lg focus:bg-black focus:px-4 focus:py-3 focus:text-sm focus:font-semibold focus:text-white focus:shadow-lg">
        {t('Skip to content')}
      </a>
      <header className={`sticky top-0 z-40 bg-transparent py-3.5 transition-transform duration-300 ease-out motion-reduce:transition-none focus-within:translate-y-0 ${headerHidden ? '-translate-y-full' : 'translate-y-0'}`}>
        <div className="public-header-content relative mx-auto flex max-w-[90rem] items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex shrink-0 items-center">
            <Link to="/" className="flex items-center rounded-md" aria-label="Print HUB Home">
              <BrandLogo size="md" className="public-header-brand" />
            </Link>
          </div>

          <nav aria-label="Primary navigation" className="absolute left-1/2 top-1/2 hidden h-14 -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-xl border border-white/70 bg-white/75 px-4 shadow-[0_8px_28px_rgba(15,23,42,0.08)] backdrop-blur-xl lg:flex">
            {NAV_LINKS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  `public-primary-link rounded-lg px-3 py-1.5 text-[15px] font-medium transition-colors hover:bg-[#F3F4F6] hover:text-black ${
                    isActive ? 'font-semibold text-black' : 'text-[#525252]'
                  }`
                }
              >
                {t(item.label)}
              </NavLink>
            ))}
          </nav>

          {/* Right floating glassmorphic pill: Notifications + profile OR plain Log In + black Sign Up */}
          <div className="flex h-14 shrink-0 items-center gap-2 rounded-xl border border-white/70 bg-white/75 px-3 shadow-[0_8px_28px_rgba(15,23,42,0.08)] backdrop-blur-xl">
            {isSignedIn ? (
              <>
            <div className="relative max-[360px]:hidden">
              <button
                type="button"
                ref={notificationButtonRef}
                onClick={openNotifications}
                aria-expanded={notificationsOpen}
                aria-controls="customer-notification-dropdown"
                aria-label={unreadNotifications ? `${t('Notifications')}, ${unreadNotifications} ${t('unread')}` : t('Notifications')}
                title={t('Notifications')}
                className={`relative inline-flex h-11 w-11 items-center justify-center rounded-lg text-[var(--ink-strong)] transition-colors hover:bg-[#dde9e4] cursor-pointer ${notificationsOpen ? 'bg-[#dde9e4]' : ''}`}
              >
                <DuotoneBellIcon className="h-6 w-6" aria-hidden="true" />
                {unreadNotifications > 0 && customerSession && (
                  <span className="absolute right-1.5 top-1.5 inline-flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-[#ec4899] px-1 text-[10px] font-bold leading-none text-white tabular-nums">
                    {unreadNotifications > 9 ? '9+' : unreadNotifications}
                  </span>
                )}
              </button>

              {notificationPanel}
            </div>

            {/* Click Profile Avatar Trigger & Menu Card */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  if (!isSignedIn) {
                    navigate('/login');
                    return;
                  }
                  setProfileMenuOpen((prev) => !prev);
                  setSettingsMenuOpen(false);
                  setLanguageMenuOpen(false);
                  setFavoritesOpen(false);
                }}
                aria-expanded={profileMenuOpen}
                aria-label={t('Open profile')}
                title={t('Open profile')}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full cursor-pointer"
              >
                <ProfileAvatar
                  name={isSignedIn ? activeName : undefined}
                  avatarUrl={activeAvatar}
                  size="sm"
                  showOnline={isSignedIn}
                />
              </button>

              {profileMenuOpen && (
                <div className="absolute right-0 top-full z-50 pt-2">
                  <div
                    role="menu"
                    aria-label={t('Profile menu')}
                    className="profile-menu-scroll dropdown-glide-enter max-h-[min(80dvh,42rem)] w-64 overflow-y-auto rounded-2xl border border-[var(--line)] bg-[#FEFEFE] p-5 press-shadow"
                  >
                    <div className="flex flex-col items-center text-center">
                      <ProfileAvatar
                        name={isSignedIn ? activeName : undefined}
                        avatarUrl={activeAvatar}
                        size="md"
                        showOnline={isSignedIn}
                      />
                      {isSignedIn && (
                        <>
                          <p className="mt-3 text-base font-semibold text-black">{activeName}</p>
                          <p className="mt-0.5 text-xs text-[var(--ink-muted)] truncate max-w-full">
                            {activeEmail}
                          </p>
                        </>
                      )}
                    </div>

                    {isSignedIn ? (
                    <div className="mt-5 space-y-1">
                      <Link
                        to="/settings"
                        role="menuitem"
                        onClick={() => setProfileMenuOpen(false)}
                        className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-[var(--ink-strong)] hover:bg-[var(--surface-soft)] hover:text-black"
                      >
                        <User className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                        {t('My Account')}
                      </Link>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          if (!isAuthenticated) {
                            openSignInPrompt();
                            return;
                          }
                          setFavoritesOpen(true);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-medium text-[var(--ink-strong)] hover:bg-[var(--surface-soft)] hover:text-black cursor-pointer"
                      >
                        <span className="flex items-center gap-3">
                          <DuotoneHeartIcon className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                          <span>{t('Favorite Services')}</span>
                        </span>
                        <span className="font-mono-code text-xs text-[var(--ink-muted)]">
                          {favoriteServices.length}
                        </span>
                      </button>

                      <Link
                        to="/requests"
                        role="menuitem"
                        onClick={() => setProfileMenuOpen(false)}
                        className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-[var(--ink-strong)] hover:bg-[var(--surface-soft)] hover:text-black"
                      >
                        <ClipboardList className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                        {t('View Request')}
                      </Link>

                      <button
                        type="button"
                        role="menuitem"
                        aria-haspopup="menu"
                        aria-expanded={settingsMenuOpen}
                        onClick={() => {
                          setSettingsMenuOpen((open) => !open);
                          setLanguageMenuOpen(false);
                        }}
                        className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium text-[var(--ink-strong)] hover:bg-[var(--surface-soft)] hover:text-black cursor-pointer"
                      >
                        <Settings className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                        <span className="flex-1">{t('Settings')}</span>
                        <ChevronDown className={`h-4 w-4 shrink-0 text-[var(--ink-muted)] transition-transform ${settingsMenuOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                      </button>
                      {settingsMenuOpen && (
                        <div role="group" aria-label={t('Settings')} className="ml-5 space-y-1 border-l border-[var(--line)] pl-3">
                          <Link
                            to="/settings?tab=addresses"
                            role="menuitem"
                            onClick={() => {
                              setProfileMenuOpen(false);
                              setSettingsMenuOpen(false);
                              setLanguageMenuOpen(false);
                            }}
                            className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-[var(--ink-strong)] hover:bg-[var(--surface-soft)] hover:text-black"
                          >
                            <MapPin className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                            {t('Addresses')}
                          </Link>
                          <Link
                            to="/settings?tab=password"
                            role="menuitem"
                            onClick={() => {
                              setProfileMenuOpen(false);
                              setSettingsMenuOpen(false);
                              setLanguageMenuOpen(false);
                            }}
                            className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-[var(--ink-strong)] hover:bg-[var(--surface-soft)] hover:text-black"
                          >
                            <KeyRound className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                            {t('Change Password')}
                          </Link>
                          <button
                            type="button"
                            role="menuitem"
                            aria-haspopup="menu"
                            aria-expanded={languageMenuOpen}
                            onClick={() => setLanguageMenuOpen((open) => !open)}
                            className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium text-[var(--ink-strong)] hover:bg-[var(--surface-soft)] hover:text-black cursor-pointer"
                          >
                            <Languages className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                            <span className="flex-1">{t('Language')}</span>
                            <span className="text-xs text-[var(--ink-muted)]">{t(language === 'en' ? 'English' : 'Tagalog')}</span>
                            <ChevronDown className={`h-4 w-4 shrink-0 text-[var(--ink-muted)] transition-transform ${languageMenuOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                          </button>
                          {languageMenuOpen && (
                            <div role="menu" aria-label={t('Choose language')} className="ml-5 border-l border-[var(--line)] pl-3">
                              {(['en', 'tl'] as const).map((option) => {
                                const selected = language === option;
                                const label = option === 'en' ? 'English' : 'Tagalog';
                                return (
                                  <button
                                    key={option}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={selected}
                                    lang={option === 'tl' ? 'tl-PH' : 'en'}
                                    onClick={() => {
                                      setLanguage(option);
                                      setLanguageMenuOpen(false);
                                    }}
                                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm text-[var(--ink-strong)] hover:bg-[var(--surface-soft)] hover:text-black cursor-pointer"
                                  >
                                    {t(label)}
                                    {selected && <Check className="h-4 w-4 text-[#1683a2]" aria-hidden="true" />}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                    ) : null}

                    {isSignedIn && (
                      <div className="mt-3 border-t border-[var(--line)] pt-3 space-y-1">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setProfileMenuOpen(false);
                            setLogoutConfirmOpen(true);
                          }}
                          className="block w-full rounded-lg px-3 py-2 text-left text-sm font-medium text-[#A3003D] hover:bg-[#FFF5F8] cursor-pointer"
                        >
                          {t('Sign Out')}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

              </>
            ) : (
              <div className="flex items-center gap-3">
                <Link
                  to="/login"
                  className="inline-flex h-10 items-center px-3 text-[15px] font-medium text-[#525252] transition-colors hover:text-black whitespace-nowrap"
                >
                  {t('Log In')}
                </Link>
                <Link
                  to="/login?mode=signup"
                  className="hidden h-10 items-center justify-center rounded-xl bg-[#0F172A] px-4 text-[15px] font-semibold text-white transition-colors hover:bg-black whitespace-nowrap sm:inline-flex"
                >
                  {t('Sign Up')}
                </Link>
              </div>
            )}
          </div>

          {/* Favorites Modal (Large legible typography: thumbnail, name, category, remove, primary CTA) */}
          <StudioModal
            open={favoritesOpen}
            onClose={() => setFavoritesOpen(false)}
            title={`${t('Favorites')} (${favoriteServices.length})`}
            variant="drawer"
            widthClass="max-w-[32rem]"
            ariaLabel={t('Saved favorite services')}
            footer={
              favoriteServices.length > 0 ? (
                <button
                  type="button"
                  onClick={handleStartFavoritesChat}
                  className="btn-lime-clean w-full text-base font-semibold"
                >
                  {t('Start inquiry chat')}
                </button>
              ) : (
                <Link
                  to="/services"
                  onClick={() => setFavoritesOpen(false)}
                  className="btn-lime-clean w-full text-base font-semibold"
                >
                  {t('Browse services')}
                </Link>
              )
            }
          >
            {favoriteServices.length === 0 ? (
              <div className="py-12 text-center">
                <p className="text-base text-[var(--ink-muted)]">
                  {t('No favorite services saved yet.')}
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-[#EAEAEA]">
                {favoriteServices.map((service) => (
                  <li
                    key={service.id}
                    className="flex items-center gap-4 py-4 first:pt-0 last:pb-0"
                  >
                    <div className="h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-[#EAEAEA] bg-[#FAFAFA]">
                      {service.imageSrc ? (
                        <img
                          src={service.imageSrc}
                          alt={t(service.serviceName)}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span className="flex h-full w-full items-center justify-center text-xs font-medium text-[var(--ink-muted)]">
                          Print
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xl font-semibold leading-snug text-black">
                        {t(service.serviceName)}
                      </p>
                      <p className="mt-0.5 text-base text-[var(--ink-muted)]">
                        {t(service.categoryLabel)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleFavoriteService(service.id)}
                      aria-label={`${t('Remove')} ${t(service.serviceName)} ${t('from favorites')}`}
                      className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl px-3 text-base font-medium text-[var(--ink-muted)] transition-colors hover:bg-[#FEF2F2] hover:text-[#DC2626] cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      {t('Remove')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </StudioModal>
        </div>

      </header>

      <nav
        aria-label={t('Primary navigation')}
        className={`mobile-bottom-nav lg:hidden${headerHidden ? ' is-hidden' : ''}`}
        onFocusCapture={(event) => {
          if (event.target instanceof HTMLElement && event.target.matches(':focus-visible')) setMobileNavFocused(true);
        }}
        onBlurCapture={(event) => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
            setMobileNavFocused(false);
          }
        }}
        onPointerDownCapture={() => setMobileNavFocused(false)}
      >
        {NAV_LINKS.map((item) => {
          const Icon = item.Icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              aria-label={t(item.label)}
              title={t(item.label)}
              className={({ isActive }) => `mobile-bottom-nav-link${isActive ? ' is-active' : ''}`}
            >
              <Icon className="h-5 w-5" aria-hidden="true" />
              <span className="sr-only">{t(item.label)}</span>
            </NavLink>
          );
        })}
      </nav>

      <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 scroll-mt-24">
        <div key={`${location.pathname}-${location.key}`} className="page-enter min-w-0">
          <Outlet />
        </div>
      </main>

      <InquiryChatWidget mobileNavHidden={headerHidden && !mobileNavFocused} />
      <CustomerOnboarding />
      <SignInPromptCard />
      <CookieConsentBanner />

      {location.pathname !== '/requests' && !isProductRequestPage && !isProfileUtilityTab && (
      <footer className="border-t border-[var(--line)] bg-[var(--paper)]">
        <div className="mx-auto max-w-[75rem] px-4 py-12 sm:px-6 space-y-10">
          <div className="grid gap-8 md:grid-cols-12">
            <div className="md:col-span-4">
              <BrandLogo size="md" />
              <p className="mt-3 max-w-xs text-sm leading-6 text-[var(--ink-muted)]">
                {t('Custom printing and personalization.')}
              </p>
            </div>

            <div className="md:col-span-2">
              <p className="text-sm font-semibold text-black">{t('Explore')}</p>
              <ul className="mt-3 space-y-2.5 text-sm text-[var(--ink-muted)]">
                <li>
                  <Link to="/services" className="hover:text-black">
                    {t('Services')}
                  </Link>
                </li>
                <li>
                  <Link to="/blog" className="hover:text-black">
                    {t('Blog')}
                  </Link>
                </li>
                <li>
                  <Link to="/how-it-works" className="hover:text-black">
                    {t('How it works')}
                  </Link>
                </li>
                <li>
                  <Link to="/faq" className="hover:text-black">
                    {t('FAQ')}
                  </Link>
                </li>
              </ul>
            </div>

            <div className="md:col-span-3">
              <p className="text-sm font-semibold text-black">{t('Direct Access')}</p>
              <ul className="mt-3 space-y-2.5 text-sm text-[var(--ink-muted)]">
                <li>
                  <button
                    type="button"
                    onClick={() => openInquiryChat()}
                    className="hover:text-black cursor-pointer"
                  >
                    {t('Inquiry chat')}
                  </button>
                </li>
                <li>
                  <Link to="/settings" className="hover:text-black">
                    {t('Profile settings')}
                  </Link>
                </li>
                <li>
                  <Link to="/login" className="hover:text-black">
                    {t('Account sign in')}
                  </Link>
                </li>
              </ul>
            </div>

            <div className="md:col-span-3">
              <p className="text-sm font-semibold text-black">{t('Contact')}</p>
              <ul className="mt-3 space-y-2.5 text-sm text-[var(--ink-muted)]">
                <li>
                  <a href="mailto:rjprinthub05@gmail.com" className="hover:text-black">
                    rjprinthub05@gmail.com
                  </a>
                </li>
                <li>{t('For questions and support')}</li>
                <li>
                  <button
                    type="button"
                    onClick={() => openInquiryChat()}
                    className="hover:text-black cursor-pointer"
                  >
                    {t('Message us in chat')}
                  </button>
                </li>
              </ul>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--line)] pt-6 text-xs text-[var(--ink-subtle)]">
            <span>© 2026 Print HUB</span>
            <div className="flex items-center gap-5">
              <Link to="/terms" className="hover:text-black">
                {t('Terms of Use')}
              </Link>
              <Link to="/privacy" className="hover:text-black">
                {t('Privacy Policy')}
              </Link>
            </div>
          </div>
        </div>
      </footer>
      )}

      <StudioModal
        open={logoutConfirmOpen}
        onClose={() => setLogoutConfirmOpen(false)}
        title={t('Confirm sign out')}
        variant="dialog"
        ariaLabel={t('Confirm sign out')}
        footer={
          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setLogoutConfirmOpen(false)}
              className="rounded-xl border border-[var(--line)] bg-white px-4 py-2.5 text-sm font-medium text-[var(--ink-strong)] transition-colors hover:bg-[var(--surface-soft)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1683a2]"
            >
              {t('Cancel')}
            </button>
            <button
              type="button"
              onClick={confirmSignOut}
              className="rounded-xl bg-[#A3003D] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#830031] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A3003D]"
            >
              {t('Sign Out')}
            </button>
          </div>
        }
      >
        <p className="text-sm leading-relaxed text-[var(--ink-muted)]">
          {t('Are you sure you want to sign out? You will need to log in again to use your account.')}
        </p>
      </StudioModal>
    </div>
  );
}
