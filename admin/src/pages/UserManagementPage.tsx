import { useCallback, useEffect, useState } from 'react';
import { Ban, Check, MoreVertical, Search, ShieldCheck, Trash2, UsersRound, X } from 'lucide-react';
import { AdminModal } from '../components/AdminModal';
import { apiRequest, getCachedApiResponse } from '../lib/api';
import { ADMIN_NOTIFICATION_COUNTS_CHANGED } from '../lib/adminNotificationEvents';
import { startVisiblePolling } from '../lib/visiblePolling';
import type { RegisteredUserItem } from '../types';

type UserAction = 'ban' | 'unban' | 'remove';
type PendingAction = { user: RegisteredUserItem; action: UserAction } | null;

function formatUserDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : date.toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' });
}

export function UserManagementPage() {
  const defaultPath = '/api/admin/users?search=&page=1&pageSize=25';
  const [users, setUsers] = useState<RegisteredUserItem[]>(() => getCachedApiResponse<{ users: RegisteredUserItem[]; total: number }>(defaultPath)?.users ?? []);
  const [total, setTotal] = useState(() => getCachedApiResponse<{ users: RegisteredUserItem[]; total: number }>(defaultPath)?.total ?? 0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(() => !getCachedApiResponse(defaultPath));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [banReason, setBanReason] = useState('');
  const [reauthPin, setReauthPin] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadUsers = useCallback(async (silent = false) => {
    const query = new URLSearchParams({ search: search.trim(), page: String(page), pageSize: '25' });
    const path = `/api/admin/users?${query}`;
    const cached = getCachedApiResponse<{ users: RegisteredUserItem[]; total: number }>(path);
    if (!silent && cached) {
      setUsers(cached.users);
      setTotal(cached.total);
      setLoading(false);
    } else if (!silent) setLoading(true);
    try {
      const result = await apiRequest<{ users: RegisteredUserItem[]; total: number }>(path);
      setUsers(result.users);
      setTotal(result.total);
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load registered users.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [page, search]);

  useEffect(() => {
    void apiRequest('/api/admin/users/seen', { method: 'POST' })
      .then(() => window.dispatchEvent(new Event(ADMIN_NOTIFICATION_COUNTS_CHANGED)))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    void loadUsers();
    return startVisiblePolling(() => loadUsers(true), 15_000);
  }, [loadUsers]);

  const totalPages = Math.max(1, Math.ceil(total / 25));

  async function confirmAction() {
    if (!pendingAction || saving) return;
    if (!/^\d{6}$/.test(reauthPin)) {
      setActionError('Enter your 6-digit security PIN to confirm this account change.');
      return;
    }
    setSaving(true);
    setActionError(null);
    try {
      const { user, action } = pendingAction;
      await apiRequest('/api/admin/auth/reauth', {
        method: 'POST',
        body: { pin: reauthPin },
      });
      if (action === 'remove') {
        await apiRequest(`/api/admin/users/${encodeURIComponent(user.id)}`, { method: 'DELETE' });
        setUsers((current) => current.filter((item) => item.id !== user.id));
        setTotal((current) => Math.max(0, current - 1));
        setNotice(`Removed ${user.fullName || user.email}. Their transaction history remains retained.`);
      } else {
        const status = action === 'ban' ? 'banned' : 'active';
        const result = await apiRequest<{ user: Pick<RegisteredUserItem, 'id' | 'accountStatus' | 'statusReason'> }>(
          `/api/admin/users/${encodeURIComponent(user.id)}/status`,
          { method: 'PATCH', body: { status, reason: action === 'ban' ? banReason.trim() || null : null } },
        );
        setUsers((current) => current.map((item) => item.id === user.id ? { ...item, ...result.user } : item));
        setNotice(`${user.fullName || user.email} was ${action === 'ban' ? 'banned' : 'unbanned'}.`);
      }
      setPendingAction(null);
      setBanReason('');
      setReauthPin('');
    } catch (actionError) {
      setActionError(actionError instanceof Error ? actionError.message : 'Unable to update this customer account.');
    } finally {
      setSaving(false);
      setReauthPin('');
    }
  }

  function actionLabel(action: UserAction): string {
    return action === 'ban' ? 'Ban customer' : action === 'unban' ? 'Unban customer' : 'Remove customer login';
  }

  function userActions(user: RegisteredUserItem) {
    return (
      <div className="relative inline-block text-left">
        <button type="button" aria-label={`Actions for ${user.fullName || user.email}`} aria-haspopup="menu" aria-expanded={openMenuId === user.id} onClick={() => setOpenMenuId((current) => current === user.id ? null : user.id)} className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#536F79] hover:bg-[#F5FAFC] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0799bf]">
          <MoreVertical className="h-5 w-5" aria-hidden="true" />
        </button>
        {openMenuId === user.id && <>
          <button type="button" aria-label="Close account actions" className="fixed inset-0 z-20 cursor-default" onClick={() => setOpenMenuId(null)} />
          <div role="menu" className="absolute right-0 z-30 mt-1 w-52 rounded-xl border border-[#DCE8ED] bg-white p-1.5 shadow-lg">
            <button type="button" role="menuitem" onClick={() => { setOpenMenuId(null); setBanReason(user.statusReason ?? ''); setReauthPin(''); setActionError(null); setPendingAction({ user, action: user.accountStatus === 'banned' ? 'unban' : 'ban' }); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-[#26383F] hover:bg-[#F5FAFC]">
              {user.accountStatus === 'banned' ? <ShieldCheck className="h-4 w-4 text-[#087fa1]" aria-hidden="true" /> : <Ban className="h-4 w-4 text-[#A63A27]" aria-hidden="true" />}
              {user.accountStatus === 'banned' ? 'Unban User' : 'Ban User'}
            </button>
            <button type="button" role="menuitem" onClick={() => { setOpenMenuId(null); setReauthPin(''); setActionError(null); setPendingAction({ user, action: 'remove' }); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm text-[#A63A27] hover:bg-[#FFF0EA]">
              <Trash2 className="h-4 w-4" aria-hidden="true" />Remove User
            </button>
          </div>
        </>}
      </div>
    );
  }

  return (
    <div className="w-full space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-2xl text-sm text-[#667982]">Every customer account registered on the website appears here, including users who have not placed an order. Removing a login account keeps its business order history.</p>
        <div className="inline-flex items-center gap-2 rounded-full border border-[#DCE8ED] bg-white px-3.5 py-2 text-sm font-semibold text-[#536F79]"><UsersRound className="h-4 w-4 text-[#0799bf]" aria-hidden="true" /><span>{total.toLocaleString()} {total === 1 ? 'user' : 'users'}</span></div>
      </div>

      {notice && <div role="status" className="flex items-center justify-between gap-3 rounded-xl border border-[#B9E5C8] bg-[#F0FBF4] px-4 py-3 text-sm text-[#176B38]"><span>{notice}</span><button type="button" onClick={() => setNotice(null)} aria-label="Dismiss notice"><X className="h-4 w-4" /></button></div>}
      <div className="relative max-w-md"><Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#858585]" aria-hidden="true" /><input type="search" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Search name, email, or phone…" aria-label="Search registered users" className="h-11 w-full rounded-xl border border-[#DCE8ED] bg-white pl-10 pr-4 text-sm text-[#151515] placeholder:text-[#858585] focus:border-[#0799bf]" /></div>
      {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#B91C1C]"><span>{error}</span><button type="button" onClick={() => void loadUsers()} className="min-h-11 rounded-lg border border-[#FCA5A5] bg-white px-3 font-semibold text-[#991B1B]">Retry</button></div>}

      <div className="overflow-hidden rounded-2xl border border-[#DCE8ED] bg-white">
        <div className="hidden overflow-x-auto md:block"><table className="w-full min-w-[760px] text-left text-sm"><thead className="border-b border-[#DCE8ED] bg-[#F5FAFC] text-xs font-semibold text-[#667982]"><tr><th className="px-4 py-3.5">Customer</th><th className="px-4 py-3.5">Account</th><th className="px-4 py-3.5">Signed up</th><th className="px-4 py-3.5">Last sign-in</th><th className="px-4 py-3.5 text-right">Actions</th></tr></thead><tbody className="divide-y divide-[#EDF4F6]">
          {loading ? <tr><td colSpan={5} className="px-5 py-14 text-center text-[#667982]">Loading registered users…</td></tr> : users.length === 0 ? <tr><td colSpan={5} className="px-5 py-14 text-center text-[#667982]">{search ? 'No users match your search.' : 'No website accounts have signed up yet.'}</td></tr> : users.map((user) => <tr key={user.id} className="hover:bg-[#F5FAFC]"><td className="px-4 py-3.5"><p className="font-semibold text-[#151515]">{user.fullName || 'Name unavailable'}</p><p className="mt-0.5 text-xs text-[#667982]">{user.email}</p>{user.phoneNumber && <p className="mt-0.5 text-xs text-[#667982]">{user.phoneNumber}</p>}</td><td className="px-4 py-3.5"><span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${user.accountStatus === 'banned' ? 'bg-[#FFF0EA] text-[#A63A27]' : user.emailVerified ? 'bg-[#EAF5EC] text-[#356348]' : 'bg-[#FFF7ED] text-[#9A4E0A]'}`}>{user.accountStatus === 'banned' ? 'Banned' : user.emailVerified ? 'Verified' : 'Email unverified'}</span><p className="mt-1.5 text-xs text-[#667982]">{user.signInMethod}</p></td><td className="px-4 py-3.5 text-xs text-[#536F79]">{formatUserDate(user.createdAt)}</td><td className="px-4 py-3.5 text-xs text-[#536F79]">{formatUserDate(user.lastLoginAt)}</td><td className="px-4 py-3.5 text-right">{userActions(user)}</td></tr>)}
        </tbody></table></div>
        <div className="divide-y divide-[#EDF4F6] md:hidden">{loading ? <p className="px-5 py-14 text-center text-sm text-[#667982]">Loading registered users…</p> : users.length === 0 ? <p className="px-5 py-14 text-center text-sm text-[#667982]">{search ? 'No users match your search.' : 'No website accounts have signed up yet.'}</p> : users.map((user) => <article key={user.id} className="space-y-3 p-4"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><h2 className="truncate text-sm font-semibold text-[#151515]">{user.fullName || 'Name unavailable'}</h2><p className="mt-1 break-all text-xs text-[#667982]">{user.email}</p>{user.phoneNumber && <p className="mt-1 text-xs text-[#667982]">{user.phoneNumber}</p>}</div><div className="flex shrink-0 items-center gap-2"><span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${user.accountStatus === 'banned' ? 'bg-[#FFF0EA] text-[#A63A27]' : user.emailVerified ? 'bg-[#EAF5EC] text-[#356348]' : 'bg-[#FFF7ED] text-[#9A4E0A]'}`}>{user.accountStatus === 'banned' ? 'Banned' : user.emailVerified ? 'Verified' : 'Unverified'}</span>{userActions(user)}</div></div><div className="grid grid-cols-2 gap-3 border-t border-[#EDF4F6] pt-3 text-xs"><div><p className="text-[#667982]">Sign-in method</p><p className="mt-1 font-medium text-[#151515]">{user.signInMethod}</p></div><div><p className="text-[#667982]">Signed up</p><p className="mt-1 font-medium text-[#151515]">{formatUserDate(user.createdAt)}</p></div><div><p className="text-[#667982]">Last sign-in</p><p className="mt-1 font-medium text-[#151515]">{formatUserDate(user.lastLoginAt)}</p></div></div></article>)}</div>
        {total > 25 && <div className="flex items-center justify-between border-t border-[#DCE8ED] px-4 py-3 text-xs text-[#667982]"><span>Page {page} of {totalPages}</span><div className="flex gap-2"><button type="button" disabled={page <= 1} onClick={() => setPage((current) => current - 1)} className="min-h-10 rounded-lg border border-[#DCE8ED] bg-white px-3 font-semibold disabled:opacity-50">Previous</button><button type="button" disabled={page >= totalPages} onClick={() => setPage((current) => current + 1)} className="min-h-10 rounded-lg border border-[#DCE8ED] bg-white px-3 font-semibold disabled:opacity-50">Next</button></div></div>}
      </div>

      {pendingAction && (
        <AdminModal
          role="alertdialog"
          ariaLabelledBy="user-account-action-title"
          ariaDescribedBy="user-account-action-description"
          onBackdropClick={() => {
            if (!saving) {
              setPendingAction(null);
              setReauthPin('');
              setActionError(null);
            }
          }}
          className="p-3 sm:p-4"
        >
          <section className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="user-account-action-title" className="text-lg font-bold text-[#151515]">{actionLabel(pendingAction.action)}?</h2>
                <p id="user-account-action-description" className="mt-2 text-sm leading-6 text-[#667982]">
                  {pendingAction.action === 'remove' ? <>
                    Remove the login profile for <strong>{pendingAction.user.fullName || pendingAction.user.email}</strong>? Their saved orders, transaction history, and customer reviews remain retained. The removed account will not be able to sign in again with the same login identity.
                  </> : pendingAction.action === 'ban' ? <>
                    Ban <strong>{pendingAction.user.fullName || pendingAction.user.email}</strong>? Current sessions will be revoked and the backend will block protected account actions. Existing orders remain unchanged.
                  </> : <>
                    Restore sign-in access for <strong>{pendingAction.user.fullName || pendingAction.user.email}</strong>? This does not change existing orders.
                  </>}
                </p>
              </div>
              <button type="button" disabled={saving} onClick={() => { setPendingAction(null); setReauthPin(''); setActionError(null); }} aria-label="Close confirmation" className="rounded-lg p-2 text-[#667982] hover:bg-[#F5FAFC]">
                <X className="h-4 w-4" />
              </button>
            </div>
            {pendingAction.action === 'ban' && (
              <label className="mt-4 block text-xs font-semibold text-[#536F79]">
                Optional reason
                <textarea maxLength={500} rows={3} value={banReason} onChange={(event) => setBanReason(event.target.value)} className="mt-1.5 w-full resize-y rounded-xl border border-[#DCE8ED] p-3 text-sm font-normal text-[#151515]" placeholder="Internal reason for the account restriction" />
              </label>
            )}
            <label className="mt-4 block text-xs font-semibold text-[#536F79]">
              Confirm with your 6-digit security PIN
              <input
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                pattern="[0-9]{6}"
                maxLength={6}
                value={reauthPin}
                onChange={(event) => setReauthPin(event.target.value.replace(/\D/g, '').slice(0, 6))}
                onKeyDown={(event) => { if (event.key === 'Enter') void confirmAction(); }}
                className="mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] px-3 text-sm font-normal tracking-[0.35em] text-[#151515] focus:border-[#0799bf]"
                aria-label="6-digit security PIN"
              />
            </label>
            {actionError && <p role="alert" className="mt-3 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-sm text-[#B91C1C]">{actionError}</p>}
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" disabled={saving} onClick={() => { setPendingAction(null); setReauthPin(''); setActionError(null); }} className="min-h-11 rounded-xl border border-[#DCE8ED] px-4 text-sm font-semibold text-[#536F79]">Cancel</button>
              <button type="button" disabled={saving || reauthPin.length !== 6} onClick={() => void confirmAction()} className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-60 ${pendingAction.action === 'unban' ? 'bg-[#087fa1]' : 'bg-[#B42318]'}`}>
                {saving ? 'Saving…' : pendingAction.action === 'unban' ? <><Check className="h-4 w-4" />Unban user</> : pendingAction.action === 'ban' ? <><Ban className="h-4 w-4" />Ban user</> : 'Remove User'}
              </button>
            </div>
          </section>
        </AdminModal>
      )}
    </div>
  );
}
