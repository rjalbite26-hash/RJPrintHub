import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, Loader2 } from 'lucide-react';
import { ProfileAvatar } from '../../components/ProfileAvatar';
import { StudioModal } from '../../components/StudioModal';
import { useAppStore } from '../../context/AppStoreContext';
import { useLanguage } from '../../context/LanguageContext';
import { LanguageSwitcher } from '../../components/LanguageSwitcher';
import { SERVICES as DEFAULT_SERVICES } from '../../data/services';
import { apiUrl, fetchWithTimeout } from '../../lib/api';
import type { ChatDraftPayload } from '../../types/domain';
import './customer-login.css';

type LegalModalKind = 'terms' | 'privacy' | null;
type CustomerAuthMode = 'login' | 'signup';

interface CustomerAuthAccount {
  fullName: string;
  email: string;
  avatarUrl?: string;
  provider?: 'google' | 'email';
  phoneNumber?: string | null;
  preferredLanguage?: 'en' | 'tl' | null;
  onboardingCompletedAt?: string | null;
}

const AUTH_SHOWCASE_IMAGE_OVERRIDES: Readonly<Record<string, string>> = {
  't-shirt-logo-printing': '/blog/school-prints.jpg',
};

function PasswordVisibilityToggle({ visible, onToggle }: { visible: boolean; onToggle: () => void }) {
  const { t } = useLanguage();

  return (
    <button
      type="button"
      className="auth-password-toggle"
      onClick={onToggle}
      aria-label={t(visible ? 'Hide password' : 'Show password')}
      aria-pressed={visible}
    >
      {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
    </button>
  );
}

const IS_JSDOM = typeof navigator !== 'undefined' && navigator.userAgent?.includes('jsdom');

interface GoogleAccountsOAuth2 {
  initCodeClient: (opts: {
    client_id: string;
    scope: string;
    ux_mode: 'popup';
    select_account?: boolean;
    callback: (res: { code?: string }) => void;
  }) => { requestCode: () => void };
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: GoogleAccountsOAuth2;
      };
    };
  }
}

export function CustomerLoginPage() {
  const { t } = useLanguage();
  const { services, customerSession, signInCustomerWithGoogle, signInCustomerWithEmail, signOutCustomer, showCustomerAccountRestriction } = useAppStore();
  const navigate = useNavigate();
  const location = useLocation();
  const [authMode, setAuthMode] = useState<CustomerAuthMode>(() =>
    new URLSearchParams(location.search).get('mode') === 'signup' ? 'signup' : 'login',
  );
  const isSignUp = authMode === 'signup';
  const loginLocationState = location.state as { returnTo?: unknown; returnState?: unknown } | null;
  const requestedReturnTo = loginLocationState?.returnTo ?? new URLSearchParams(location.search).get('returnTo');
  const requestedReturnState = loginLocationState?.returnState;
  const returnState = requestedReturnState && typeof requestedReturnState === 'object'
    ? requestedReturnState as { serviceId?: string; draft?: ChatDraftPayload }
    : undefined;
  const returnTo = typeof requestedReturnTo === 'string'
    && requestedReturnTo.startsWith('/')
    && !requestedReturnTo.startsWith('//')
    && !requestedReturnTo.startsWith('/login')
    ? requestedReturnTo
    : '/';
  const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '';
  const authShowcaseServices = services.flatMap((service) => {
    const defaultImageSrc = DEFAULT_SERVICES.find((item) => item.id === service.id)?.imageSrc;
    const legacyShowcaseImage = AUTH_SHOWCASE_IMAGE_OVERRIDES[service.id];
    const imageSrc = legacyShowcaseImage && service.imageSrc === defaultImageSrc
      ? legacyShowcaseImage
      : service.imageSrc;
    return imageSrc ? [{ ...service, imageSrc }] : [];
  });

  const [legalModal, setLegalModal] = useState<LegalModalKind>(null);
  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);
  const verificationLinkClicked = new URLSearchParams(location.search).get('verification') === 'complete';
  const [authStep, setAuthStep] = useState<'form' | 'forgot-email' | 'reset-code' | 'verify-email'>(
    verificationLinkClicked ? 'verify-email' : 'form',
  );
  const [emailInput, setEmailInput] = useState('');
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState('');
  const [firstNameInput, setFirstNameInput] = useState('');
  const [middleNameInput, setMiddleNameInput] = useState('');
  const [lastNameInput, setLastNameInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [confirmPasswordVisible, setConfirmPasswordVisible] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [pendingResetEmail, setPendingResetEmail] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [confirmResetPassword, setConfirmResetPassword] = useState('');
  const [resetPasswordVisible, setResetPasswordVisible] = useState(false);
  const [confirmResetPasswordVisible, setConfirmResetPasswordVisible] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Load Google Identity Services for the custom button shown below the form.
  useEffect(() => {
    if (!googleClientId || customerSession || window.google?.accounts?.oauth2) return;
    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]',
    );
    if (existingScript) return;

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    document.head.appendChild(script);
  }, [googleClientId, customerSession]);

  useEffect(() => {
    if (!verificationLinkClicked || IS_JSDOM) return;
    setSubmitting(true);
    void fetchWithTimeout(apiUrl('/api/auth/email/verification/status'), { credentials: 'include' })
      .then(async (response) => {
        const data = await response.json() as {
          verified?: boolean;
          email?: string;
          customer?: CustomerAuthAccount;
          error?: string;
        };
        if (!response.ok) throw new Error(data.error || 'Unable to check your verification status.');
        if (data.email) setPendingVerificationEmail(data.email);
        if (data.verified && data.customer) {
          signInCustomerWithEmail(data.customer.fullName, data.customer.email, data.customer.avatarUrl, data.customer);
          navigate(returnTo, { replace: true, state: returnState });
          return;
        }
        setAuthNotice('Your email is not verified yet. Open the verification link in your email, then check again.');
      })
      .catch((error: unknown) => {
        setAuthError(error instanceof Error ? error.message : 'Unable to check your verification status.');
      })
      .finally(() => setSubmitting(false));
  }, [verificationLinkClicked]);

  async function checkEmailVerificationStatus() {
    setSubmitting(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const response = await fetchWithTimeout(apiUrl('/api/auth/email/verification/status'), { credentials: 'include' });
      const data = await response.json() as {
        verified?: boolean;
        email?: string;
        customer?: CustomerAuthAccount;
        error?: string;
      };
      if (!response.ok) throw new Error(data.error || 'Unable to check your verification status.');
      if (data.email) setPendingVerificationEmail(data.email);
      if (data.verified && data.customer) {
        signInCustomerWithEmail(data.customer.fullName, data.customer.email, data.customer.avatarUrl, data.customer);
        navigate(returnTo, { replace: true, state: returnState });
        return;
      }
      setAuthNotice('Your email is not verified yet. Open the link in your inbox, then check again.');
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Unable to check your verification status.');
    } finally {
      setSubmitting(false);
    }
  }

  async function resendCustomerVerificationEmail() {
    setSubmitting(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const response = await fetchWithTimeout(apiUrl('/api/auth/email/verification/resend'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ returnTo }),
      });
      const data = await response.json() as { verified?: boolean; message?: string; error?: string };
      if (!response.ok) throw new Error(data.error || 'Unable to resend the verification email.');
      if (data.verified) {
        await checkEmailVerificationStatus();
        return;
      }
      setAuthNotice(data.message || 'A new verification link has been sent. Check your inbox.');
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Unable to resend the verification email.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCredentialSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = emailInput.trim().toLowerCase();
    const fullName = [firstNameInput.trim(), middleNameInput.trim(), lastNameInput.trim()].filter(Boolean).join(' ');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setAuthError('Enter a valid email address.');
      return;
    }
    if (passwordInput.length < 8 || passwordInput.length > 128) {
      setAuthError('Password must be between 8 and 128 characters.');
      return;
    }
    if (isSignUp) {
      if (!firstNameInput.trim() || !lastNameInput.trim()) {
        setAuthError('Enter your first and last name.');
        return;
      }
      if (!/^09\d{9}$/.test(phoneInput.replace(/\D/g, ''))) {
        setAuthError('Enter an 11-digit Philippine mobile number starting with 09.');
        return;
      }
      if (passwordInput !== confirmPasswordInput) {
        setAuthError('Passwords do not match.');
        return;
      }
      if (!termsAccepted) {
        setAuthError('Accept the Terms of Service and Privacy Policy to create an account.');
        return;
      }
    }
    if (IS_JSDOM) {
      signInCustomerWithEmail(
        isSignUp ? fullName : email.split('@')[0],
        email,
        undefined,
        isSignUp ? { phoneNumber: phoneInput.replace(/\D/g, ''), onboardingCompletedAt: null } : undefined,
      );
      navigate(returnTo, { replace: true, state: returnState });
      return;
    }
    setSubmitting(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const apiRes = await fetchWithTimeout(apiUrl(isSignUp ? '/api/auth/email/signup' : '/api/auth/email/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(isSignUp
          ? {
              email,
              firstName: firstNameInput.trim(),
              middleName: middleNameInput.trim() || undefined,
              lastName: lastNameInput.trim(),
              phoneNumber: phoneInput.replace(/\D/g, ''),
              password: passwordInput,
              termsAccepted,
              returnTo,
            }
          : { email, password: passwordInput }),
      });
      const data = (await apiRes.json()) as {
        customer?: CustomerAuthAccount;
        verificationRequired?: boolean;
        emailSent?: boolean;
        message?: string;
        error?: string;
        code?: string;
      };
      if (!apiRes.ok || !data.customer) {
        if (data.code === 'ACCOUNT_BANNED' || data.code === 'ACCOUNT_REMOVED') {
          showCustomerAccountRestriction(data.code === 'ACCOUNT_BANNED' ? 'banned' : 'removed');
        }
        throw new Error(data.error || (isSignUp ? 'Unable to create your account.' : 'Unable to log in.'));
      }
      if (data.verificationRequired) {
        setPendingVerificationEmail(data.customer.email);
        setAuthStep('verify-email');
        if (data.emailSent === false) {
          setAuthError(data.message || 'Your account was created, but the verification email could not be sent.');
        } else {
          setAuthNotice(data.message || 'Check your email for a verification link before continuing.');
        }
        return;
      }
      signInCustomerWithEmail(data.customer.fullName, data.customer.email, data.customer.avatarUrl, data.customer);
      navigate(returnTo, { replace: true, state: returnState });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to continue. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForgotPasswordSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = emailInput.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setAuthError('Enter a valid email address.');
      return;
    }
    setSubmitting(true);
    setAuthError(null);
    try {
      const apiRes = await fetchWithTimeout(apiUrl('/api/auth/password/forgot'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = (await apiRes.json()) as { error?: string; message?: string };
      if (!apiRes.ok) {
        throw new Error(data.error || 'Unable to send reset instructions.');
      }
      setPendingResetEmail(email);
      setResetCode('');
      setAuthNotice(data.message || 'If an account exists for that email, password reset instructions have been sent.');
      setAuthStep('reset-code');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to send reset instructions.');
    } finally {
      setSubmitting(false);
    }
  }

  async function resendPasswordResetCode() {
    setSubmitting(true);
    setAuthError(null);
    try {
      const apiRes = await fetchWithTimeout(apiUrl('/api/auth/password/forgot'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: pendingResetEmail }),
      });
      const data = (await apiRes.json()) as { error?: string; message?: string };
      if (!apiRes.ok) throw new Error(data.error || 'Unable to send another reset code.');
      setResetCode('');
      setAuthNotice(data.message || 'If an account exists for that email, password reset instructions have been sent.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to send another reset code.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResetPasswordSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^\d{4}$/.test(resetCode)) {
      setAuthError('Enter the four-digit code sent to your email.');
      return;
    }
    if (resetPassword.length < 8 || resetPassword.length > 128) {
      setAuthError('Password must be between 8 and 128 characters.');
      return;
    }
    if (resetPassword !== confirmResetPassword) {
      setAuthError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    setAuthError(null);
    try {
      const apiRes = await fetchWithTimeout(apiUrl('/api/auth/password/reset'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: pendingResetEmail, code: resetCode, password: resetPassword }),
      });
      const data = (await apiRes.json()) as { message?: string; error?: string };
      if (!apiRes.ok) throw new Error(data.error || 'Unable to reset password.');
      setEmailInput(pendingResetEmail);
      setPasswordInput('');
      setConfirmPasswordInput('');
      setResetPassword('');
      setConfirmResetPassword('');
      setAuthMode('login');
      setAuthStep('form');
      setAuthNotice(data.message || 'Password updated. You can now log in with your new password.');
      navigate('/login', { replace: true, state: location.state });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleGooglePopupContinue() {
    if (IS_JSDOM) {
      signInCustomerWithGoogle('Google Customer', undefined, undefined, { onboardingCompletedAt: null });
      navigate(returnTo, { replace: true, state: returnState });
      return;
    }
    if (!googleClientId) {
      setAuthError('Google Sign-In is not configured. Add VITE_GOOGLE_CLIENT_ID to enable Google account selection.');
      return;
    }

    const oauth2 = window.google?.accounts?.oauth2;
    if (!oauth2) {
      setAuthError('Google Sign-In is still loading. Please try again.');
      return;
    }
    const client = oauth2.initCodeClient({
      client_id: googleClientId,
      scope: 'openid email profile',
      ux_mode: 'popup',
      select_account: true,
      callback: async (res) => {
        if (!res.code) return;
        setSubmitting(true);
        setAuthError(null);
        try {
          const apiRes = await fetchWithTimeout(apiUrl('/api/auth/google'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ code: res.code, redirectUri: window.location.origin }),
          });
          const data = (await apiRes.json()) as {
            customer?: CustomerAuthAccount;
            error?: string;
            code?: string;
          };
          if (!apiRes.ok || !data.customer) {
            if (data.code === 'ACCOUNT_BANNED' || data.code === 'ACCOUNT_REMOVED') {
              showCustomerAccountRestriction(data.code === 'ACCOUNT_BANNED' ? 'banned' : 'removed');
            }
            throw new Error(data.error || 'Google authentication failed.');
          }
          signInCustomerWithGoogle(
            data.customer.fullName,
            data.customer.email,
            data.customer.avatarUrl,
            data.customer,
          );
          navigate(returnTo, { replace: true, state: returnState });
        } catch (err) {
          setAuthError(err instanceof Error ? err.message : 'Unable to sign in with Google.');
        } finally {
          setSubmitting(false);
        }
      },
    });
    client.requestCode();
  }

  const handleAuthModeChange = (mode: CustomerAuthMode) => {
    setAuthMode(mode);
    setAuthError(null);
    setAuthNotice(null);
    setEmailInput('');
    setFirstNameInput('');
    setMiddleNameInput('');
    setLastNameInput('');
    setPhoneInput('');
    setPasswordInput('');
    setConfirmPasswordInput('');
    setTermsAccepted(false);
    setAuthStep('form');
    navigate(mode === 'signup' ? '/login?mode=signup' : '/login', {
      replace: true,
      state: location.state,
    });
  };

  const googleAuthOption = (
    <button
      type="button"
      disabled={submitting}
      onClick={handleGooglePopupContinue}
      className="flex h-11 w-full items-center justify-center gap-2.5 rounded-full border border-[#DCDCDC] bg-white px-4 text-sm font-medium text-black transition-colors hover:bg-[#FAFAFA] cursor-pointer disabled:opacity-60"
    >
      <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="#4285F4" d="M23.745 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-8.97z" />
        <path fill="#34A853" d="M12 24c3.3 0 6.08-1.09 8.1-2.96l-3.88-3.05c-1.1.74-2.5 1.18-4.22 1.18-3.24 0-5.99-2.19-6.97-5.13H1.05v3.14C3.06 21.17 7.21 24 12 24z" />
        <path fill="#FBBC05" d="M5.03 14.04c-.25-.74-.39-1.53-.39-2.34s.14-1.6.39-2.34V6.22H1.05C.38 7.56 0 9.08 0 10.7s.38 3.14 1.05 4.48l3.98-1.14z" />
        <path fill="#EA4335" d="M12 4.75c1.79 0 3.41.62 4.68 1.83l3.51-3.51C18.07 1.08 15.29 0 12 0 7.21 0 3.06 2.83 1.05 6.96l3.98 3.14C6.01 7.16 8.76 4.75 12 4.75z" />
      </svg>
      {t('Continue with Google')}
    </button>
  );

  if (Boolean(customerSession)) {
    return <Navigate to={returnTo} replace state={returnState} />;
  }

  return (
    <div className="page-enter min-h-screen grid bg-[var(--paper)] text-black xl:grid-cols-12">
      <div className="flex flex-col justify-between bg-[var(--paper)] px-6 py-8 sm:px-12 xl:col-span-6 xl:px-16 xl:py-12">
        <div className="flex items-center justify-between gap-4">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--ink-muted)] transition-colors hover:text-black"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            {t('Back')}
          </Link>
          <LanguageSwitcher />
        </div>

        <div className="mx-auto my-8 w-full max-w-[24rem]">
          <div className="mb-5 flex justify-center">
            <img
              src="/rj-print-hub-logo.png"
              alt="RJ Print HUB"
              className="h-11 w-auto rounded-lg object-contain mix-blend-multiply"
            />
          </div>

          <h1 className="heading-style-h3 text-center">
            {authStep === 'verify-email'
              ? t('Verify your email')
              : authStep === 'forgot-email'
              ? t('Forgot password?')
              : authStep === 'reset-code'
                ? t('Reset your password')
                : t(customerSession ? 'Your account' : isSignUp ? 'Create your account' : 'Welcome back')}
          </h1>

          {authError && (
            <div
              role="alert"
              className="mt-4 rounded-[10px] border border-[#C8004B] bg-[#FFF5F8] px-4 py-2.5 text-sm font-medium text-[#A3003D]"
            >
              {authError}
            </div>
          )}

          {authNotice && (
            <div role="status" className="mt-4 rounded-[10px] border border-[#B9E5C8] bg-[#F0FBF4] px-4 py-2.5 text-sm font-medium text-[#176B38]">
              {authNotice}
            </div>
          )}

          {customerSession ? (
            <div className="mt-6 space-y-5 rounded-2xl border border-[#EAEAEA] bg-[#FAFAFA] p-6">
              <div className="flex items-center gap-3.5">
                <ProfileAvatar
                  name={customerSession.fullName}
                  avatarUrl={customerSession.avatarDataUrl}
                  size="sm"
                  showOnline
                />
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 truncate text-sm font-semibold text-black">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-[#0284C7]" aria-hidden="true" />
                    {customerSession.fullName}
                  </p>
                  <p className="truncate text-xs text-[var(--ink-muted)]">
                    {customerSession.email}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2.5 pt-1">
                <Link to="/" className="btn-lime-clean flex-1">
                  {t('Continue')}
                </Link>
                <Link to="/settings" className="btn-printula-soft">
                  {t('Settings')}
                </Link>
                <button
                  type="button"
                  onClick={() => setSignOutConfirmOpen(true)}
                  className="inline-flex items-center justify-center rounded-lg border border-[#EAEAEA] bg-white px-3.5 py-2 text-xs font-medium text-[#A3003D] hover:border-[#A3003D] cursor-pointer"
                >
                  {t('Sign Out')}
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-6">
              {authStep === 'verify-email' ? (
                <div className="space-y-4 text-center">
                  <div className="rounded-2xl border border-[#EAEAEA] bg-[#FAFAFA] p-5 sm:p-6">
                    <CheckCircle2 className="mx-auto mb-3 h-9 w-9 text-[#1683a2]" aria-hidden="true" />
                    <p className="text-sm leading-6 text-[var(--ink-muted)]">
                      {t('Verify the email address')} <span className="font-semibold text-black">{pendingVerificationEmail || emailInput}</span>.
                      {' '}{t('Open the link in your inbox. If you need a new link, choose Resend verification email, then return here to finish signing in.')}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void checkEmailVerificationStatus()}
                    className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#0D0C22] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#1E1D33] disabled:opacity-60"
                  >
                    {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                    {t('I’ve verified my email')}
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void resendCustomerVerificationEmail()}
                    className="w-full text-sm font-semibold text-[#1683a2] underline underline-offset-4 hover:text-[#0D0C22] disabled:opacity-60"
                  >
                    {t('Resend verification email')}
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleAuthModeChange('login')}
                    className="w-full text-sm font-medium text-[var(--ink-muted)] underline underline-offset-4 hover:text-black"
                  >
                    {t('Back to log in')}
                  </button>
                </div>
              ) : authStep === 'form' ? (
                <>
                  <div role="tablist" aria-label={t('Account access')} className="mb-5 grid grid-cols-2 rounded-full bg-[#F1F3F5] p-1">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!isSignUp}
                      onClick={() => handleAuthModeChange('login')}
                      className={`rounded-full px-4 py-2.5 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1683a2] ${!isSignUp ? 'bg-white text-[#0D0C22] shadow-sm' : 'text-[#6E6D7A] hover:text-[#0D0C22]'}`}
                    >
                      {t('Log In')}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isSignUp}
                      onClick={() => handleAuthModeChange('signup')}
                      className={`rounded-full px-4 py-2.5 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1683a2] ${isSignUp ? 'bg-white text-[#0D0C22] shadow-sm' : 'text-[#6E6D7A] hover:text-[#0D0C22]'}`}
                    >
                      {t('Sign Up')}
                    </button>
                  </div>

                  <form onSubmit={handleCredentialSubmit} className="space-y-3.5">
                    {isSignUp && (
                      <>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="auth-floating-field">
                            <label htmlFor="customer-first-name" className="auth-floating-label">{t('First name')}</label>
                            <input
                              id="customer-first-name"
                              type="text"
                              autoComplete="given-name"
                              maxLength={60}
                              required
                              value={firstNameInput}
                              onChange={(event) => { setFirstNameInput(event.target.value); setAuthError(null); }}
                              placeholder=" "
                              className="h-12 w-full rounded-[12px] border border-[#DCDCDC] bg-[#FEFEFE] px-4 text-sm text-black placeholder:text-[#9CA3AF] focus:border-[#0D0C22]"
                            />
                          </div>
                          <div className="auth-floating-field">
                            <label htmlFor="customer-middle-name" className="auth-floating-label">{t('Middle name (optional)')}</label>
                            <input
                              id="customer-middle-name"
                              type="text"
                              autoComplete="additional-name"
                              maxLength={60}
                              value={middleNameInput}
                              onChange={(event) => { setMiddleNameInput(event.target.value); setAuthError(null); }}
                              placeholder=" "
                              className="h-12 w-full rounded-[12px] border border-[#DCDCDC] bg-[#FEFEFE] px-4 text-sm text-black placeholder:text-[#9CA3AF] focus:border-[#0D0C22]"
                            />
                          </div>
                        </div>
                        <div className="auth-floating-field">
                          <label htmlFor="customer-last-name" className="auth-floating-label">{t('Last name')}</label>
                          <input
                            id="customer-last-name"
                            type="text"
                            autoComplete="family-name"
                            maxLength={60}
                            required
                            value={lastNameInput}
                            onChange={(event) => { setLastNameInput(event.target.value); setAuthError(null); }}
                            placeholder=" "
                            className="h-12 w-full rounded-[12px] border border-[#DCDCDC] bg-[#FEFEFE] px-4 text-sm text-black placeholder:text-[#9CA3AF] focus:border-[#0D0C22]"
                          />
                        </div>
                        <div className="auth-floating-field">
                          <label htmlFor="customer-phone" className="auth-floating-label">{t('Phone number')}</label>
                          <input
                            id="customer-phone"
                            type="tel"
                            autoComplete="tel"
                            inputMode="numeric"
                            maxLength={11}
                            pattern="09[0-9]{9}"
                            required
                            value={phoneInput}
                            onKeyDown={(event) => {
                              if (event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
                              if (!/^[0-9]$/.test(event.key)) {
                                event.preventDefault();
                                return;
                              }
                              const input = event.currentTarget;
                              const hasSelection = input.selectionStart !== input.selectionEnd;
                              if (input.value.length >= 11 && !hasSelection) event.preventDefault();
                            }}
                            onChange={(event) => { setPhoneInput(event.target.value.replace(/\D/g, '').slice(0, 11)); setAuthError(null); }}
                            placeholder=" "
                            className="h-12 w-full rounded-[12px] border border-[#DCDCDC] bg-[#FEFEFE] px-4 text-sm text-black placeholder:text-[#9CA3AF] focus:border-[#0D0C22]"
                          />
                        </div>
                      </>
                    )}

                    <div className="auth-floating-field">
                      <label htmlFor="customer-email" className="auth-floating-label">{t('Gmail address')}</label>
                      <input
                        id="customer-email"
                        type="email"
                        autoComplete="email"
                        maxLength={120}
                        required
                        inputMode="email"
                        value={emailInput}
                        onChange={(event) => { setEmailInput(event.target.value); setAuthError(null); }}
                        placeholder=" "
                        className="h-12 w-full rounded-[12px] border border-[#DCDCDC] bg-[#FEFEFE] px-4 text-sm text-black placeholder:text-[#9CA3AF] focus:border-[#0D0C22]"
                      />
                    </div>
                    <div className="auth-floating-field">
                      <label htmlFor="customer-password" className="auth-floating-label">{t('Password')}</label>
                      <input
                        id="customer-password"
                        type={passwordVisible ? 'text' : 'password'}
                        autoComplete={isSignUp ? 'new-password' : 'current-password'}
                        minLength={8}
                        maxLength={128}
                        required
                        value={passwordInput}
                        onChange={(event) => { setPasswordInput(event.target.value); setAuthError(null); }}
                        placeholder=" "
                        className="h-12 w-full rounded-[12px] border border-[#DCDCDC] bg-[#FEFEFE] px-4 pr-12 text-sm text-black placeholder:text-[#9CA3AF] focus:border-[#0D0C22]"
                      />
                      <PasswordVisibilityToggle visible={passwordVisible} onToggle={() => setPasswordVisible((visible) => !visible)} />
                    </div>
                    {isSignUp ? (
                      <>
                        <div className="auth-floating-field">
                          <label htmlFor="customer-confirm-password" className="auth-floating-label">{t('Confirm password')}</label>
                          <input
                            id="customer-confirm-password"
                            type={confirmPasswordVisible ? 'text' : 'password'}
                            autoComplete="new-password"
                            minLength={8}
                            maxLength={128}
                            required
                            value={confirmPasswordInput}
                            onChange={(event) => { setConfirmPasswordInput(event.target.value); setAuthError(null); }}
                            placeholder=" "
                            className="h-12 w-full rounded-[12px] border border-[#DCDCDC] bg-[#FEFEFE] px-4 pr-12 text-sm text-black placeholder:text-[#9CA3AF] focus:border-[#0D0C22]"
                          />
                          <PasswordVisibilityToggle visible={confirmPasswordVisible} onToggle={() => setConfirmPasswordVisible((visible) => !visible)} />
                        </div>
                        <div className="flex items-start gap-2.5 text-xs leading-5 text-[var(--ink-muted)]">
                          <input
                            id="customer-terms-accepted"
                            type="checkbox"
                            required
                            checked={termsAccepted}
                            onChange={(event) => { setTermsAccepted(event.target.checked); setAuthError(null); }}
                            className="mt-1 h-4 w-4 shrink-0 accent-[#0D0C22]"
                          />
                          <p>
                            <label htmlFor="customer-terms-accepted">{t('I agree to the')}{' '}</label>
                            <Link to="/terms" className="font-medium text-black underline underline-offset-2">{t('Terms of Service')}</Link>
                            {' '}{t('and')}{' '}
                            <Link to="/privacy" className="font-medium text-black underline underline-offset-2">{t('Privacy Policy')}</Link>.
                          </p>
                        </div>
                      </>
                    ) : (
                      <div className="-mt-1 flex justify-end">
                        <button type="button" onClick={() => { setAuthStep('forgot-email'); setAuthError(null); setAuthNotice(null); }} className="text-xs font-medium text-[#1683a2] underline underline-offset-2 hover:text-[#0D0C22]">
                          {t('Forgot password?')}
                        </button>
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={submitting}
                      className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#0D0C22] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#1E1D33] cursor-pointer disabled:opacity-60"
                    >
                      {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {t(isSignUp ? 'Create account' : 'Log In')}
                    </button>
                  </form>

                  <div className="my-5 flex items-center gap-3 text-xs text-[var(--ink-subtle)]">
                    <span className="h-px flex-1 bg-[#EAEAEA]" />
                    <span>{t('or')}</span>
                    <span className="h-px flex-1 bg-[#EAEAEA]" />
                  </div>
                  {googleAuthOption}
                </>
              ) : authStep === 'forgot-email' ? (
                <div>
                  <p className="text-center text-sm leading-6 text-[var(--ink-muted)]">{t('Enter the email address linked to your account. We’ll send a password reset code if the account exists.')}</p>
                  <form onSubmit={handleForgotPasswordSubmit} className="mt-5 space-y-4">
                    <div className="auth-floating-field">
                      <label htmlFor="forgot-email" className="auth-floating-label">{t('Gmail address')}</label>
                      <input
                        id="forgot-email"
                        type="email"
                        autoComplete="email"
                        required
                        maxLength={120}
                        value={emailInput}
                        onChange={(event) => { setEmailInput(event.target.value); setAuthError(null); }}
                        placeholder=" "
                        className="h-12 w-full rounded-[12px] border border-[#DCDCDC] bg-[#FEFEFE] px-4 text-sm text-black placeholder:text-[#9CA3AF] focus:border-[#0D0C22]"
                      />
                    </div>
                    <button type="submit" disabled={submitting} className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#0D0C22] px-6 text-sm font-semibold text-white hover:bg-[#1E1D33] disabled:opacity-60">
                      {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {t('Send reset code')}
                    </button>
                  </form>
                  <button type="button" onClick={() => { setAuthStep('form'); setAuthError(null); }} className="mt-4 w-full text-center text-sm font-medium text-[var(--ink-muted)] underline underline-offset-4 hover:text-black">{t('Back to log in')}</button>
                </div>
              ) : (
                <div>
                  <p className="text-center text-sm leading-6 text-[var(--ink-muted)]">
                    {t('Enter the four-digit reset code sent to')} <span className="font-semibold text-[var(--ink-strong)]">{pendingResetEmail}</span>.
                  </p>
                  <form onSubmit={handleResetPasswordSubmit} className="mt-5 space-y-3.5">
                    <label htmlFor="customer-reset-code" className="sr-only">{t('Four-digit reset code')}</label>
                    <input
                      id="customer-reset-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="[0-9]{4}"
                      maxLength={4}
                      required
                      value={resetCode}
                      onChange={(event) => { setResetCode(event.target.value.replace(/\D/g, '').slice(0, 4)); setAuthError(null); }}
                      placeholder="0000"
                      className="h-14 w-full rounded-[12px] border border-[#DCDCDC] bg-[#FEFEFE] px-4 text-center text-xl font-semibold tracking-[0.6em] text-black placeholder:text-[#9CA3AF] focus:border-[#0D0C22]"
                    />
                    <div className="auth-floating-field">
                      <label htmlFor="customer-new-password" className="auth-floating-label">{t('New password')}</label>
                      <input id="customer-new-password" type={resetPasswordVisible ? 'text' : 'password'} autoComplete="new-password" minLength={8} maxLength={128} required value={resetPassword} onChange={(event) => { setResetPassword(event.target.value); setAuthError(null); }} placeholder=" " className="h-12 w-full rounded-[12px] border border-[#DCDCDC] bg-[#FEFEFE] px-4 pr-12 text-sm text-black placeholder:text-[#9CA3AF] focus:border-[#0D0C22]" />
                      <PasswordVisibilityToggle visible={resetPasswordVisible} onToggle={() => setResetPasswordVisible((visible) => !visible)} />
                    </div>
                    <div className="auth-floating-field">
                      <label htmlFor="customer-confirm-reset-password" className="auth-floating-label">{t('Confirm new password')}</label>
                      <input id="customer-confirm-reset-password" type={confirmResetPasswordVisible ? 'text' : 'password'} autoComplete="new-password" minLength={8} maxLength={128} required value={confirmResetPassword} onChange={(event) => { setConfirmResetPassword(event.target.value); setAuthError(null); }} placeholder=" " className="h-12 w-full rounded-[12px] border border-[#DCDCDC] bg-[#FEFEFE] px-4 pr-12 text-sm text-black placeholder:text-[#9CA3AF] focus:border-[#0D0C22]" />
                      <PasswordVisibilityToggle visible={confirmResetPasswordVisible} onToggle={() => setConfirmResetPasswordVisible((visible) => !visible)} />
                    </div>
                    <button type="submit" disabled={submitting} className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#0D0C22] px-6 text-sm font-semibold text-white hover:bg-[#1E1D33] disabled:opacity-60">
                      {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {t('Reset password')}
                    </button>
                  </form>
                  <div className="mt-4 flex items-center justify-between gap-3 text-sm">
                    <button type="button" onClick={() => { setEmailInput(pendingResetEmail); setAuthStep('forgot-email'); setAuthError(null); }} className="font-medium text-[var(--ink-muted)] underline underline-offset-4 hover:text-black">{t('Change email')}</button>
                    <button type="button" disabled={submitting} onClick={() => void resendPasswordResetCode()} className="font-semibold text-[#1683a2] hover:underline disabled:opacity-60">{t('Send another code')}</button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div />
      </div>

      {/* Right Column: Tilted showcase of real service photos */}
      <div className="hidden xl:col-span-6 xl:flex relative items-center justify-center overflow-hidden bg-[#FAFAFA] border-l border-[#EAEAEA]">
        <div
          aria-hidden="true"
          className="grid grid-cols-3 gap-4 -rotate-12 scale-105 printula-spotlight-float w-[120%] max-w-none px-4"
        >
          {authShowcaseServices.map((service, idx) => (
            <div
              key={service.id}
              style={{ animationDelay: `${idx * 100}ms` }}
              className="flex flex-col justify-between rounded-2xl border border-[#EAEAEA] bg-white p-4 shadow-[0_6px_24px_rgba(0,0,0,0.04)]"
            >
              <div>
                <p className="text-xs font-semibold text-black truncate">{service.serviceName}</p>
                <p className="mt-0.5 text-[11px] text-[var(--ink-muted)] tabular-nums">
                  {service.pricePhp}
                </p>
              </div>
              <img
                src={service.imageSrc}
                alt=""
                loading="lazy"
                decoding="async"
                className="my-2 h-24 w-full rounded-xl object-cover"
              />
            </div>
          ))}
        </div>

        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 w-24 bg-gradient-to-r from-[#FEFEFE] via-[#FEFEFE]/75 to-transparent"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 w-16 bg-gradient-to-l from-[#FEFEFE] via-[#FEFEFE]/60 to-transparent"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-[#FEFEFE] via-[#FEFEFE]/70 to-transparent"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#FEFEFE] via-[#FEFEFE]/70 to-transparent"
        />
      </div>

      <StudioModal
        open={Boolean(legalModal)}
        onClose={() => setLegalModal(null)}
        title={t(legalModal === 'terms' ? 'Terms of Service' : 'Privacy Policy')}
        variant="dialog"
      >
        <p className="text-sm leading-6 text-[var(--ink-muted)]">
          {t(legalModal === 'terms'
            ? 'Order requests submitted on RJ Print HUB are reviewed by our shop team in Mawab before production begins.'
            : 'Your name, mobile number, email, and uploaded files are used solely to review and fulfill your printing order requests.')}
        </p>
      </StudioModal>

      <StudioModal
        open={signOutConfirmOpen}
        onClose={() => setSignOutConfirmOpen(false)}
        title={t('Confirm sign out')}
        variant="dialog"
        ariaLabel={t('Confirm sign out')}
        footer={
          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setSignOutConfirmOpen(false)}
              className="rounded-xl border border-[var(--line)] bg-white px-4 py-2.5 text-sm font-medium text-[var(--ink-strong)] transition-colors hover:bg-[var(--surface-soft)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1683a2]"
            >
              {t('Cancel')}
            </button>
            <button
              type="button"
              onClick={() => {
                signOutCustomer();
                setSignOutConfirmOpen(false);
                navigate('/login', { replace: true });
              }}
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
