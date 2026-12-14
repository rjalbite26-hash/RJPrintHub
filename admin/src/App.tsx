import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AdminShell } from './components/AdminShell';
import { AdminAuthProvider } from './context/AdminAuthContext';
import { AppErrorBoundary } from '../../src/components/AppErrorBoundary';

const ClientsPage = lazy(() => import('./pages/ClientsPage').then((module) => ({ default: module.ClientsPage })));
const DashboardPage = lazy(() => import('./pages/DashboardPage').then((module) => ({ default: module.DashboardPage })));
const BlogPhotosPage = lazy(() => import('./pages/BlogPhotosPage').then((module) => ({ default: module.BlogPhotosPage })));
const LoginPage = lazy(() => import('./pages/LoginPage').then((module) => ({ default: module.LoginPage })));
const LogsPage = lazy(() => import('./pages/LogsPage').then((module) => ({ default: module.LogsPage })));
const MessagesPage = lazy(() => import('./pages/MessagesPage').then((module) => ({ default: module.MessagesPage })));
const OrderRequestPage = lazy(() => import('./pages/OrderRequestPage').then((module) => ({ default: module.OrderRequestPage })));
const ServicesSetupPage = lazy(() => import('./pages/ServicesSetupPage').then((module) => ({ default: module.ServicesSetupPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((module) => ({ default: module.SettingsPage })));
const UserManagementPage = lazy(() => import('./pages/UserManagementPage').then((module) => ({ default: module.UserManagementPage })));

function RouteLoading() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 15_000);
    return () => window.clearTimeout(timer);
  }, []);
  if (slow) {
    return (
      <div role="alert" className="mx-auto my-10 flex max-w-xl flex-col items-center gap-3 rounded-2xl border border-[#FECACA] bg-white px-5 py-6 text-center text-sm text-[#536F79] shadow-sm">
        <p>This admin page is taking longer than expected to load. Check your connection and try again.</p>
        <button type="button" onClick={() => window.location.reload()} className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[#087fa1] px-4 font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#087fa1]">Retry page load</button>
      </div>
    );
  }
  return <div className="px-6 py-10 text-center text-sm text-[var(--ink-muted)]" role="status" aria-live="polite">Loading admin page…</div>;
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

export function App() {
  return (
    <AdminAuthProvider>
      <Routes>
        <Route path="/login" element={loadRoute(<LoginPage />)} />
        <Route element={<AdminShell />}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard" element={loadRoute(<DashboardPage />)} />
          <Route path="/messages" element={loadRoute(<MessagesPage />)} />
          <Route path="/order-request" element={loadRoute(<OrderRequestPage />)} />
          <Route path="/clients" element={loadRoute(<ClientsPage />)} />
          <Route path="/logs" element={loadRoute(<LogsPage />)} />
          <Route path="/users" element={loadRoute(<UserManagementPage />)} />
          <Route path="/sessions" element={<Navigate to="/settings?tab=sessions" replace />} />
          <Route path="/settings" element={loadRoute(<SettingsPage />)} />
          <Route path="/services-setup" element={loadRoute(<ServicesSetupPage />)} />
          <Route path="/blog-photos" element={loadRoute(<BlogPhotosPage />)} />
        </Route>
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </AdminAuthProvider>
  );
}

export default App;
