import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Clock3, Copy, Save } from 'lucide-react';
import { apiRequest, getCachedApiResponse } from '../lib/api';
import { startVisiblePolling } from '../lib/visiblePolling';
import type { ShopHourDay, ShopHourItem, ShopHoursItem } from '../types';

const WEEKDAYS: ShopHourDay[] = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DEFAULT_SCHEDULE: ShopHourItem[] = WEEKDAYS.map((day) => ({ day, isOpen: true, openingTime: '07:00', closingTime: '20:00' }));
const ENDPOINT = '/api/admin/shop-hours';

function isValidSchedule(schedule: ShopHourItem[]): string | null {
  for (const day of schedule) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(day.openingTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(day.closingTime)) {
      return `${day.day}: enter a valid opening and closing time.`;
    }
    if (day.isOpen && day.openingTime >= day.closingTime) {
      return `${day.day}: closing time must be later than opening time.`;
    }
  }
  return null;
}

export function ShopHoursPanel({ active }: { active: boolean }) {
  const cached = getCachedApiResponse<ShopHoursItem>(ENDPOINT);
  const [schedule, setSchedule] = useState<ShopHourItem[]>(cached?.schedule ?? DEFAULT_SCHEDULE);
  const [loaded, setLoaded] = useState(Boolean(cached?.schedule?.length));
  const [loading, setLoading] = useState(!cached);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  const initialLoadStartedRef = useRef(false);
  const [applyOpeningTime, setApplyOpeningTime] = useState('07:00');
  const [applyClosingTime, setApplyClosingTime] = useState('20:00');

  const load = useCallback(async (silent = false) => {
    if (silent && dirtyRef.current) return;
    if (!silent) setLoading(true);
    try {
      const result = await apiRequest<ShopHoursItem>(ENDPOINT);
      const sorted = WEEKDAYS.map((day) => result.schedule.find((entry) => entry.day === day) ?? DEFAULT_SCHEDULE.find((entry) => entry.day === day)!);
      setSchedule(sorted);
      setApplyOpeningTime(sorted[0]!.openingTime);
      setApplyClosingTime(sorted[0]!.closingTime);
      setLoaded(true);
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load shop hours.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    if (!initialLoadStartedRef.current) {
      initialLoadStartedRef.current = true;
      void load();
    }
    return startVisiblePolling(() => load(true), 30_000);
  }, [active, load]);

  function updateDay(day: ShopHourDay, patch: Partial<ShopHourItem>) {
    dirtyRef.current = true;
    setSchedule((current) => current.map((entry) => entry.day === day ? { ...entry, ...patch } : entry));
    setNotice(null);
    setError(null);
  }

  function applyTimesToAllDays() {
    const proposed = schedule.map((entry) => ({ ...entry, openingTime: applyOpeningTime, closingTime: applyClosingTime }));
    const validation = isValidSchedule(proposed);
    if (validation) {
      setError(validation);
      return;
    }
    setSchedule(proposed);
    dirtyRef.current = true;
    setError(null);
    setNotice('These times are applied to every day. Save to publish the schedule.');
  }

  async function saveChanges() {
    if (savingRef.current) return;
    const validation = isValidSchedule(schedule);
    if (validation) {
      setError(validation);
      setNotice(null);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await apiRequest<ShopHoursItem>(ENDPOINT, { method: 'PUT', body: { schedule } });
      setSchedule(saved.schedule);
      dirtyRef.current = false;
      setNotice('Shop hours saved. The customer website will update automatically.');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save shop hours.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="shop-hours-title" className="space-y-5 rounded-[22px] border border-[#DCE8ED] bg-[#FFFFFF]/90 p-5 shadow-[0_4px_18px_rgba(75,56,35,0.04)] sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-[#087fa1]"><Clock3 className="h-5 w-5" aria-hidden="true" /><h2 id="shop-hours-title" className="text-lg font-bold text-[#151515]">Shop Hours</h2></div>
          <p className="mt-1 text-sm text-[#667982]">Set the physical shop schedule. Times use Philippine Time (Asia/Manila).</p>
        </div>
        {loading && <span role="status" className="text-xs text-[#667982]">Loading schedule…</span>}
      </div>

      {error && <p role="alert" className="rounded-xl border border-[#F2C5B9] bg-[#FFF0EA] px-4 py-3 text-sm text-[#A63A27]">{error}</p>}
      {notice && <p role="status" className="rounded-xl border border-[#CBE2D1] bg-[#EFF7F0] px-4 py-3 text-sm text-[#286047]">{notice}</p>}

      <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-[#DCE8ED] bg-[#F7FBFC] p-4">
        <div className="mr-auto min-w-[12rem]">
          <p className="text-sm font-semibold text-[#151515]">Apply to All Days</p>
          <p className="mt-1 text-xs text-[#667982]">Copy these times to the full week; each day’s Open/Closed setting stays as-is.</p>
        </div>
        <label className="grid gap-1 text-xs font-medium text-[#536F79]">Opening
          <input type="time" value={applyOpeningTime} onChange={(event) => { setApplyOpeningTime(event.target.value); setError(null); }} className="h-10 rounded-lg border border-[#DCE8ED] bg-white px-2 text-sm text-[#151515]" />
        </label>
        <label className="grid gap-1 text-xs font-medium text-[#536F79]">Closing
          <input type="time" value={applyClosingTime} onChange={(event) => { setApplyClosingTime(event.target.value); setError(null); }} className="h-10 rounded-lg border border-[#DCE8ED] bg-white px-2 text-sm text-[#151515]" />
        </label>
        <button type="button" onClick={applyTimesToAllDays} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-[#B9DFE9] bg-white px-3 text-sm font-semibold text-[#087fa1] hover:bg-[#EFFAFF]">
          <Copy className="h-4 w-4" aria-hidden="true" /> Apply
        </button>
      </div>

      <div className="space-y-2">
        <div className="hidden grid-cols-[minmax(8rem,1.1fr)_minmax(9rem,1fr)_minmax(9rem,1fr)_8rem] gap-3 px-4 text-xs font-semibold uppercase tracking-wide text-[#667982] md:grid">
          <span>Day</span><span>Opening Time</span><span>Closing Time</span><span>Status</span>
        </div>
        {schedule.map((entry) => (
          <div key={entry.day} className="grid grid-cols-2 items-center gap-x-3 gap-y-2 rounded-xl border border-[#E4EDF0] bg-white p-3 md:grid-cols-[minmax(8rem,1.1fr)_minmax(9rem,1fr)_minmax(9rem,1fr)_8rem] md:gap-3 md:px-4">
            <span className="row-span-2 font-semibold text-[#151515] md:row-span-1">{entry.day}</span>
            <label className="grid gap-1 text-[11px] text-[#667982] md:block md:text-sm">
              <span className="md:sr-only">{entry.day} opening time</span>
              <input aria-label={`${entry.day} opening time`} type="time" value={entry.openingTime} disabled={!entry.isOpen} onChange={(event) => updateDay(entry.day, { openingTime: event.target.value })} className="h-10 min-w-0 rounded-lg border border-[#DCE8ED] bg-white px-2 text-sm text-[#151515] disabled:cursor-not-allowed disabled:bg-[#F3F6F7] disabled:text-[#9AA7AB]" />
            </label>
            <label className="grid gap-1 text-[11px] text-[#667982] md:block md:text-sm">
              <span className="md:sr-only">{entry.day} closing time</span>
              <input aria-label={`${entry.day} closing time`} type="time" value={entry.closingTime} disabled={!entry.isOpen} onChange={(event) => updateDay(entry.day, { closingTime: event.target.value })} className="h-10 min-w-0 rounded-lg border border-[#DCE8ED] bg-white px-2 text-sm text-[#151515] disabled:cursor-not-allowed disabled:bg-[#F3F6F7] disabled:text-[#9AA7AB]" />
            </label>
            <button type="button" role="switch" aria-checked={entry.isOpen} aria-label={`${entry.day} ${entry.isOpen ? 'open' : 'closed'}`} onClick={() => updateDay(entry.day, { isOpen: !entry.isOpen })} className={`col-span-2 inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold transition-colors md:col-span-1 ${entry.isOpen ? 'bg-[#E7F2E8] text-[#286047]' : 'bg-[#F2EDE6] text-[#796E63]'}`}>
              <span className={`h-2 w-2 rounded-full ${entry.isOpen ? 'bg-[#33875E]' : 'bg-[#8F8174]'}`} aria-hidden="true" />{entry.isOpen ? 'Open' : 'Closed'}
            </button>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[#E4EDF0] pt-4">
        <button type="button" onClick={() => void load()} disabled={loading || saving} className="min-h-11 rounded-xl border border-[#DCE8ED] bg-white px-4 text-sm font-semibold text-[#536F79] disabled:opacity-50">Reload</button>
        <button type="button" onClick={() => void saveChanges()} disabled={!loaded || loading || saving} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#0799bf] px-5 text-sm font-semibold text-white hover:bg-[#087fa1] disabled:cursor-not-allowed disabled:opacity-50">
          {saving ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/50 border-t-white" aria-hidden="true" /> : notice?.startsWith('Shop hours saved') ? <Check className="h-4 w-4" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
          {saving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>
    </section>
  );
}
