import { useEffect, useState } from 'react';
import { Clock3 } from 'lucide-react';

const TIMEZONE = 'Asia/Manila';
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
type DayName = (typeof WEEKDAYS)[number];
type ShopHour = { day: DayName; isOpen: boolean; openingTime: string; closingTime: string };
type PublicShopHours = { schedule: ShopHour[]; timezone?: string };

const DEFAULT_SCHEDULE: ShopHour[] = WEEKDAYS.map((day) => ({ day, isOpen: true, openingTime: '07:00', closingTime: '20:00' }));

function manilaTimeParts(date: Date): { day: DayName; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE,
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const day = (parts.find((part) => part.type === 'weekday')?.value ?? 'Monday') as DayName;
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0');
  return { day, minutes: hour * 60 + minute };
}

function minutesFromTime(value: string): number {
  const [hours, minutes] = value.split(':').map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

function formatTime(value: string): string {
  const [hours = '0', minutes = '00'] = value.split(':');
  const hour = Number(hours);
  return `${hour % 12 || 12}:${minutes} ${hour >= 12 ? 'PM' : 'AM'}`;
}

function getNextOpening(schedule: ShopHour[], now: Date): string | null {
  const current = manilaTimeParts(now);
  const todayIndex = WEEKDAYS.indexOf(current.day);
  for (let offset = 0; offset < 7; offset += 1) {
    const item = schedule[(todayIndex + offset) % 7];
    if (!item?.isOpen) continue;
    if (offset === 0) {
      const open = minutesFromTime(item.openingTime);
      const close = minutesFromTime(item.closingTime);
      if (current.minutes >= open && current.minutes < close) return null;
      if (current.minutes < open) return `Today at ${formatTime(item.openingTime)}`;
      continue;
    }
    return `${item.day} at ${formatTime(item.openingTime)}`;
  }
  return null;
}

export function ShopHoursCard() {
  const [schedule, setSchedule] = useState<ShopHour[] | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch('/api/shop-hours', { cache: 'no-store', credentials: 'omit' });
        if (!response.ok) throw new Error('Unable to fetch shop hours.');
        const payload = await response.json() as PublicShopHours;
        if (!Array.isArray(payload.schedule) || payload.schedule.length !== 7) throw new Error('Invalid shop schedule.');
        if (active) {
          setSchedule(WEEKDAYS.map((day) => payload.schedule.find((entry) => entry.day === day) ?? DEFAULT_SCHEDULE.find((entry) => entry.day === day)!));
          setFailed(false);
          setNow(new Date());
        }
      } catch {
        if (active) setFailed(true);
      }
    };
    void refresh();
    const fetchTimer = window.setInterval(() => void refresh(), 15_000);
    const clockTimer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => {
      active = false;
      window.clearInterval(fetchTimer);
      window.clearInterval(clockTimer);
    };
  }, []);

  const current = manilaTimeParts(now);
  const today = schedule?.find((entry) => entry.day === current.day);
  const isOpen = Boolean(today?.isOpen
    && current.minutes >= minutesFromTime(today.openingTime)
    && current.minutes < minutesFromTime(today.closingTime));
  const nextOpening = schedule ? getNextOpening(schedule, now) : null;

  return (
    <section aria-labelledby="shop-hours-heading" className="mt-8 rounded-[10px] border border-[var(--line)] bg-[var(--paper)] p-5 sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#DDF5FA] text-[#087fa1]"><Clock3 className="h-5 w-5" aria-hidden="true" /></span>
          <div>
            <h2 id="shop-hours-heading" className="text-lg font-semibold text-[#151515]">Shop Hours</h2>
            <p className="mt-0.5 text-xs text-[#667982]">Philippine Time</p>
          </div>
        </div>
        {today && <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-semibold ${isOpen ? 'bg-[#E7F2E8] text-[#286047]' : 'bg-[#FFF0EA] text-[#A63A27]'}`}>
          <span className={`h-2 w-2 rounded-full ${isOpen ? 'bg-[#33875E]' : 'bg-[#C94435]'}`} aria-hidden="true" />{isOpen ? 'Open' : 'Closed'}
        </span>}
      </div>

      {failed && !schedule ? <p role="status" className="mt-5 text-sm text-[#667982]">Shop hours are temporarily unavailable.</p> : today ? (
        <div className="mt-5 border-t border-[var(--line)] pt-4">
          <p className="text-sm font-medium text-[#536F79]">Today · {today.day}</p>
          <p className="mt-1 text-base font-semibold text-[#151515]">{today.isOpen ? `${formatTime(today.openingTime)} – ${formatTime(today.closingTime)}` : 'Closed today'}</p>
          {!isOpen && nextOpening && <p className="mt-2 text-sm text-[#667982]">Opens next: <span className="font-semibold text-[#087fa1]">{nextOpening}</span></p>}
          {!isOpen && !nextOpening && <p className="mt-2 text-sm text-[#667982]">No upcoming opening time is scheduled.</p>}
        </div>
      ) : <p role="status" className="mt-5 text-sm text-[#667982]">Loading today’s hours…</p>}

      <details className="mt-4 border-t border-[var(--line)] pt-4">
        <summary className="cursor-pointer text-sm font-semibold text-[#087fa1] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf]">View full weekly schedule</summary>
        {schedule ? <dl className="mt-3 space-y-2">
          {schedule.map((item) => (
            <div key={item.day} className="flex items-center justify-between gap-3 text-sm">
              <dt className="text-[#536F79]">{item.day}</dt>
              <dd className={item.isOpen ? 'text-right text-[#151515]' : 'text-right font-medium text-[#A63A27]'}>{item.isOpen ? `${formatTime(item.openingTime)} – ${formatTime(item.closingTime)}` : 'Closed'}</dd>
            </div>
          ))}
        </dl> : <p className="mt-3 text-sm text-[#667982]">Schedule unavailable.</p>}
      </details>
    </section>
  );
}
