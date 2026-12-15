import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { PublicLayout } from './components/PublicLayout';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { useAppStore } from './context/AppStoreContext';
import { useNavigate } from 'react-router-dom';

function CustomerAccountRestrictionNotice() {
  const { customerAccountRestriction, closeCustomerAccountRestriction } = useAppStore();
  const navigate = useNavigate();
  if (!customerAccountRestriction) return null;
  const banned = customerAccountRestriction === 'banned';
  return (
    <div className="fixed inset-0 z-[200] grid place-items-center bg-black/55 p-4" role="presentation">
      <section role="alertdialog" aria-modal="true" aria-labelledby="customer-restriction-title" aria-describedby="customer-restriction-description" className="w-full max-w-md rounded-2xl border border-[#DCE8ED] bg-white p-6 shadow-2xl">
        <h2 id="customer-restriction-title" className="text-xl font-bold text-[#151515]">{banned ? 'Account Suspended' : 'Account Removed'}</h2>
        <p id="customer-restriction-description" className="mt-3 text-sm leading-6 text-[#536F79]">
          {banned
            ? 'Your account has been banned by the RJ Print HUB administrator. Please contact the shop for further assistance.'
            : 'Your account has been removed by the RJ Print HUB administrator. You no longer have access to this account.'}
        </p>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          {banned && <button type="button" onClick={() => { closeCustomerAccountRestriction(); navigate('/contact'); }} className="min-h-11 rounded-xl border border-[#DCE8ED] px-4 text-sm font-semibold text-[#536F79] hover:bg-[#F5FAFC]">Contact Support</button>}
          <button type="button" onClick={() => { closeCustomerAccountRestriction(); navigate('/', { replace: true }); }} className="min-h-11 rounded-xl bg-[#0799bf] px-4 text-sm font-semibold text-white hover:bg-[#087fa1]">{banned ? 'Back to Homepage' : 'Back to Homepage'}</button>
        </div>
      </section>
    </div>
  );
}

const NotFoundPage = lazy(() => import('./pages/NotFoundPage').then((module) => ({ default: module.NotFoundPage })));
const AboutPage = lazy(() => import('./pages/public/AboutPage').then((module) => ({ default: module.AboutPage })));
const BlogPage = lazy(() => import('./pages/public/BlogPage').then((module) => ({ default: module.BlogPage })));
const ContactPage = lazy(() => import('./pages/public/ContactPage').then((module) => ({ default: module.ContactPage })));
const InquiryConfirmationPage = lazy(() => import('./pages/public/InquiryConfirmationPage').then((module) => ({ default: module.InquiryConfirmationPage })));
const CustomerLoginPage = lazy(() => import('./pages/public/CustomerLoginPage').then((module) => ({ default: module.CustomerLoginPage })));
const HomePage = lazy(() => import('./pages/public/HomePage').then((module) => ({ default: module.HomePage })));
const MyRequestsPage = lazy(() => import('./pages/public/MyRequestsPage').then((module) => ({ default: module.MyRequestsPage })));
const ProfileSettingsPage = lazy(() => import('./pages/public/ProfileSettingsPage').then((module) => ({ default: module.ProfileSettingsPage })));
const ServicesPage = lazy(() => import('./pages/public/ServicesPage').then((module) => ({ default: module.ServicesPage })));
const ServiceRequestPage = lazy(() => import('./pages/public/ServiceRequestPage').then((module) => ({ default: module.ServiceRequestPage })));
const FaqPage = lazy(() => import('./pages/public/LegalAndInfoPages').then((module) => ({ default: module.FaqPage })));
const HowItWorksPage = lazy(() => import('./pages/public/LegalAndInfoPages').then((module) => ({ default: module.HowItWorksPage })));
const PrivacyPage = lazy(() => import('./pages/public/LegalAndInfoPages').then((module) => ({ default: module.PrivacyPage })));
const TermsPage = lazy(() => import('./pages/public/LegalAndInfoPages').then((module) => ({ default: module.TermsPage })));

function RouteLoading() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 15_000);
    return () => window.clearTimeout(timer);
  }, []);
  if (slow) {
    return (
      <div role="alert" className="mx-auto my-10 flex max-w-xl flex-col items-center gap-3 rounded-2xl border border-[#F2C5B9] bg-white px-5 py-6 text-center text-sm text-[#536F79] shadow-sm">
        <p> This page is taking longer than expected to load. Check your connection and try again.</p>
        <button type="button" onClick={() => window.location.reload()} className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[#0787a8] px-4 font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0787a8]">Retry page load</button>
      </div>
    );
  }
  return <div className="min-h-24 px-6 py-10 text-center text-sm text-[var(--ink-muted)]" role="status" aria-live="polite">Loading page…</div>;
}

function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const location = useLocation();
  return <AppErrorBoundary key={location.pathname}>{children}</AppErrorBoundary>;
}

function loadRoute(element: ReactNode) {
  return (
    <RouteErrorBoundary>
      <Suspense fallback={<RouteLoading />}>{element}</Suspense>
    </RouteErrorBoundary>
  );
}

export function AppRoutes() {
  return (
    <>
    <Routes>
      <Route element={<PublicLayout />}>
        <Route path="/" element={loadRoute(<HomePage />)} />
        <Route path="/about" element={loadRoute(<AboutPage />)} />
        <Route path="/services" element={loadRoute(<ServicesPage />)} />
        <Route path="/services/:serviceSlug" element={loadRoute(<ServiceRequestPage />)} />
        <Route path="/blog" element={loadRoute(<BlogPage />)} />
        <Route path="/inquiry" element={loadRoute(<ContactPage />)} />
        <Route path="/inquiry/confirmation" element={loadRoute(<InquiryConfirmationPage />)} />
        <Route path="/contact" element={loadRoute(<ContactPage />)} />
        <Route path="/request" element={loadRoute(<ServiceRequestPage />)} />
        <Route path="/requests" element={loadRoute(<MyRequestsPage />)} />
        <Route path="/settings" element={loadRoute(<ProfileSettingsPage />)} />
        <Route path="/terms" element={loadRoute(<TermsPage />)} />
        <Route path="/privacy" element={loadRoute(<PrivacyPage />)} />
        <Route path="/faq" element={loadRoute(<FaqPage />)} />
        <Route path="/how-it-works" element={loadRoute(<HowItWorksPage />)} />
      </Route>

      <Route path="/login" element={loadRoute(<CustomerLoginPage />)} />
      <Route path="/admin/*" element={<Navigate to="/" replace />} />
      <Route path="*" element={loadRoute(<NotFoundPage />)} />
    </Routes>
    <CustomerAccountRestrictionNotice />
    </>
  );
}
