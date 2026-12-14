import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Banknote, Clock3, Layers, MessageSquare, Users } from 'lucide-react';
import { apiRequest, getCachedApiResponse, SERVICE_NAMES } from '../lib/api';
import { startVisiblePolling } from '../lib/visiblePolling';
import type { DashboardPayload } from '../types';

type ChartPeriod = 'daily' | 'weekly' | 'monthly';
type ChartMetric = 'orders' | 'revenue';

const STATUS_COLORS = {
  Completed: '#80B99A',
  Answered: '#F0A078',
  Pending: '#EBC65F',
  Cancelled: '#D88A8A',
} as const;

function formatPhpAmount(amount: number): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  return `₱${safeAmount.toLocaleString('en-PH', { maximumFractionDigits: 2 })}`;
}

export function DashboardPage() {
  const [data, setData] = useState<DashboardPayload | null>(() => getCachedApiResponse<DashboardPayload>('/api/admin/dashboard') ?? null);
  const [period, setPeriod] = useState<ChartPeriod>('daily');
  const [chartMetric, setChartMetric] = useState<ChartMetric>('orders');
  const [loading, setLoading] = useState(() => !getCachedApiResponse<DashboardPayload>('/api/admin/dashboard'));
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const payload = await apiRequest<DashboardPayload>('/api/admin/dashboard');
      setData(payload);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard(Boolean(getCachedApiResponse<DashboardPayload>('/api/admin/dashboard')));
    return startVisiblePolling(() => loadDashboard(true), 15_000);
  }, [loadDashboard]);

  if (loading && !data) {
    return <p className="py-16 text-center text-base text-[#667982]">Loading live dashboard...</p>;
  }

  if (error && !data) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#F2C5B9] bg-[#FFF0EA] p-5 text-sm text-[#B42318]">
        <span>{error}</span>
        <button type="button" onClick={() => void loadDashboard(false)} className="min-h-10 rounded-xl border border-[#E7B4A9] bg-white px-4 font-semibold">Retry</button>
      </div>
    );
  }

  const counts = data?.counts ?? { total: 0, pending: 0, answered: 0, completed: 0, totalRevenuePhp: 0, cancelled: 0, clients: 0 };
  const fallbackDaily: NonNullable<DashboardPayload['chartSeries']>['daily'] =
    (data?.dailyVolume ?? []).map((d) => ({ label: d.label, incoming: 0, resolved: 0, completed: d.count, revenue: 0 }));
  const activeSeries = data?.chartSeries?.[period] ?? fallbackDaily;
  const metricValues = activeSeries.map((point) => chartMetric === 'revenue' ? point.revenue ?? 0 : point.completed ?? 0);
  const totalForPeriod = metricValues.reduce((sum, value) => sum + value, 0);
  const maxBar = Math.max(1, ...metricValues);

  const chartW = 700;
  const chartH = 286;
  const padX = 42;
  const padTop = 22;
  const padBottom = 36;
  const plotW = chartW - padX * 2;
  const plotH = chartH - padTop - padBottom;
  const chartPoints = activeSeries.map((pt, idx) => ({
    label: pt.label,
    value: metricValues[idx] ?? 0,
    x: activeSeries.length === 1 ? padX + plotW / 2 : padX + (idx / Math.max(1, activeSeries.length - 1)) * plotW,
    y: padTop + plotH * (1 - (metricValues[idx] ?? 0) / maxBar),
  }));
  const linePath = chartPoints.map((point, idx) => `${idx === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ');
  const baseline = chartH - padBottom;
  const areaPath = chartPoints.length
    ? `${linePath} L ${chartPoints[chartPoints.length - 1]!.x} ${baseline} L ${chartPoints[0]!.x} ${baseline} Z`
    : '';

  const statusRows = [
    { label: 'Order Complete', count: counts.completed, color: STATUS_COLORS.Completed },
    { label: 'Cancelled', count: counts.cancelled, color: STATUS_COLORS.Cancelled },
    { label: 'Processing', count: counts.answered, color: STATUS_COLORS.Answered },
    { label: 'Pending', count: counts.pending, color: STATUS_COLORS.Pending },
  ];
  const statusTotal = Math.max(1, statusRows.reduce((sum, row) => sum + row.count, 0));
  const ringRadius = 46;
  const ringLength = 2 * Math.PI * ringRadius;
  let ringOffset = 0;
  const ringSegments = statusRows.map((row) => {
    const length = (row.count / statusTotal) * ringLength;
    const segment = { ...row, length, offset: ringOffset };
    ringOffset += length;
    return segment;
  });

  const kpiItems = [
    { label: 'Total Order Requests', value: counts.total, note: 'All customer orders', icon: Layers, to: '/order-request', card: 'border-[#DCE8ED] bg-white', iconColor: 'text-[#0799bf]', valueClass: 'text-[34px]' },
    { label: 'Pending', value: counts.pending, note: 'Awaiting a reply', icon: Clock3, to: '/order-request?status=Pending', card: 'border-[#DCE8ED] bg-white', iconColor: 'text-[#0799bf]', valueClass: 'text-[34px]' },
    { label: 'Processing', value: counts.answered, note: 'Orders being prepared', icon: MessageSquare, to: '/order-request?status=Answered', card: 'border-[#DCE8ED] bg-white', iconColor: 'text-[#0799bf]', valueClass: 'text-[34px]' },
    { label: 'Total Revenue', value: formatPhpAmount(counts.totalRevenuePhp), note: 'Paid orders and settled imported history', icon: Banknote, to: '/order-request?status=Completed', card: 'border-[#DCE8ED] bg-white', iconColor: 'text-[#0799bf]', valueClass: 'text-2xl sm:text-[34px]' },
    { label: 'Total Customers', value: counts.clients, note: 'Unique customer identities', icon: Users, to: '/clients', card: 'border-[#DCE8ED] bg-white', iconColor: 'text-[#0799bf]', valueClass: 'text-[34px]' },
  ] as const;

  return (
    <div className="w-full min-w-0 space-y-6 pb-2 pt-3">
      {error && data && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F2D7B8] bg-[#FFF8ED] px-4 py-3 text-sm text-[#8A5B1D]">
          <span>Dashboard refresh failed: {error}. Showing the last successfully loaded data.</span>
          <button type="button" onClick={() => void loadDashboard(true)} className="min-h-9 rounded-lg border border-[#E9D4B6] bg-white px-3 font-semibold">Retry</button>
        </div>
      )}

      <section aria-label="Order and customer summary" className="grid min-w-0 grid-cols-2 gap-3.5 xl:grid-cols-5">
        {kpiItems.map((card) => {
          const Icon = card.icon;
          return (
            <Link
              key={card.label}
              to={card.to}
              className={`group min-h-[126px] min-w-0 rounded-[23px] border p-4 shadow-[0_4px_14px_rgba(21,33,39,0.04)] transition duration-200 hover:-translate-y-0.5 hover:border-[#BFEAF4] hover:shadow-[0_8px_18px_rgba(21,33,39,0.08)] sm:p-5 ${card.card}`}
            >
              <div className="flex items-center gap-2.5">
                <Icon className={`h-[19px] w-[19px] stroke-[1.8] ${card.iconColor}`} aria-hidden="true" />
                <p className="text-[13px] font-medium text-[#536F79]">{card.label}</p>
              </div>
              <div className="mt-2 flex items-end justify-between gap-2">
                <p className={`${card.valueClass} font-bold leading-none tracking-tight text-[#151515] tabular-nums`}>{card.value}</p>
                <span className="mb-0.5 text-[11px] font-medium text-[#667982]">View details <span aria-hidden="true">↗</span></span>
              </div>
              <p className="mt-2.5 text-xs text-[#667982]">{card.note}</p>
            </Link>
          );
        })}
      </section>

      <section className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="min-w-0 rounded-[24px] border border-[#DCE8ED] bg-white p-5 shadow-[0_4px_18px_rgba(21,33,39,0.04)] sm:p-6 xl:col-span-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-[20px] font-bold tracking-tight text-[#151515]">{chartMetric === 'revenue' ? 'Revenue' : 'Completed Orders'}</h2>
                <span className="rounded-full bg-[#E4F8FC] px-3 py-1 text-xs font-semibold text-[#087fa1] tabular-nums">{chartMetric === 'revenue' ? formatPhpAmount(totalForPeriod) : `${totalForPeriod} completed ${totalForPeriod === 1 ? 'order' : 'orders'}`}</span>
              </div>
              <p className="mt-1 text-sm text-[#667982]">{chartMetric === 'revenue' ? 'Net paid revenue by order date' : 'Completed customer orders over time'}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-full border border-[#DCE8ED] bg-[#F5FAFC] p-1" role="group" aria-label="Chart metric">
              {(['orders', 'revenue'] as const).map((metric) => (
                <button
                  key={metric}
                  type="button"
                  onClick={() => setChartMetric(metric)}
                  aria-pressed={chartMetric === metric}
                  className={`min-h-11 rounded-full px-3 py-1.5 text-xs capitalize transition-colors ${chartMetric === metric ? 'bg-[#0799bf] font-semibold text-white shadow-sm' : 'text-[#667982] hover:bg-white'}`}
                >
                  {metric}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 rounded-full border border-[#DCE8ED] bg-[#F5FAFC] p-1" role="group" aria-label="Chart period">
              {(['daily', 'weekly', 'monthly'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPeriod(key)}
                  aria-pressed={period === key}
                  className={`min-h-11 min-w-11 rounded-full px-3 py-1.5 text-xs capitalize transition-colors ${period === key ? 'bg-[#0799bf] font-semibold text-white shadow-sm' : 'text-[#667982] hover:bg-white'}`}
                >
                  {key}
                </button>
              ))}
            </div>
            </div>
          </div>

          <div className="mt-5 min-w-0 max-w-full overflow-x-auto overscroll-x-contain" role="region" aria-label={`${chartMetric === 'revenue' ? 'Revenue' : 'Completed orders'} chart; scroll horizontally on small screens`}>
            <svg viewBox={`0 0 ${chartW} ${chartH}`} className="h-auto min-w-[520px] w-full overflow-visible sm:min-w-0" role="img" aria-label={`${period} ${chartMetric === 'revenue' ? 'revenue' : 'completed orders'} line chart`}>
              <defs>
                <linearGradient id="inquiry-area-fill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.28" />
                  <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.035" />
                </linearGradient>
              </defs>
              {[0, 0.5, 1].map((fraction) => {
                const y = padTop + plotH * fraction;
                return <line key={fraction} x1={padX} y1={y} x2={chartW - padX} y2={y} stroke="#DCE8ED" strokeWidth="1" />;
              })}
              {areaPath && <path d={areaPath} fill="url(#inquiry-area-fill)" />}
              {linePath && <path d={linePath} fill="none" stroke="#0799bf" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />}
              {chartPoints.map((point) => (
                <g key={point.label}>
                  <circle cx={point.x} cy={point.y} r="5" fill="#FFFFFF" stroke="#0799bf" strokeWidth="3" />
                  <text x={point.x} y={chartH - 9} textAnchor="middle" fontSize="12" fontWeight="500" fill="#667982">{point.label}</text>
                  <title>{chartMetric === 'revenue' ? `${point.label}: ${formatPhpAmount(point.value)} net paid revenue` : `${point.label}: ${point.value} completed ${point.value === 1 ? 'order' : 'orders'}`}</title>
                </g>
              ))}
              {chartPoints.length > 0 && chartMetric === 'revenue' && chartPoints.every((point) => point.value === 0) && <text x={chartW / 2} y={chartH / 2} textAnchor="middle" fontSize="14" fill="#858585">No paid revenue for this period</text>}
              {chartPoints.length === 0 && <text x={chartW / 2} y={chartH / 2} textAnchor="middle" fontSize="14" fill="#858585">No completed orders for this period</text>}
            </svg>
          </div>
        </div>

        <div className="min-w-0 rounded-[24px] border border-[#DCE8ED] bg-white p-5 shadow-[0_4px_18px_rgba(21,33,39,0.04)] sm:p-6 xl:col-span-4">
          <div>
            <h2 className="text-[20px] font-bold tracking-tight text-[#151515]">Inquiry Status</h2>
            <p className="mt-1 text-sm text-[#667982]">Current request breakdown</p>
          </div>
          <div className="mt-4 flex items-center justify-center">
            <div className="relative h-[154px] w-[154px]">
              <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90" role="img" aria-label="Inquiry status distribution">
              <circle cx="60" cy="60" r={ringRadius} fill="none" stroke="#EDF4F6" strokeWidth="13" />
                {ringSegments.filter((segment) => segment.count > 0).map((segment) => (
                  <circle
                    key={segment.label}
                    cx="60" cy="60" r={ringRadius} fill="none" stroke={segment.color} strokeWidth="13"
                    strokeDasharray={`${segment.length} ${ringLength - segment.length}`}
                    strokeDashoffset={-segment.offset}
                    strokeLinecap="butt"
                  />
                ))}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                <span className="text-[25px] font-bold leading-none tracking-tight text-[#151515] tabular-nums">{counts.total}</span>
                <span className="mt-1 text-[11px] text-[#667982]">Total Inquiries</span>
              </div>
            </div>
          </div>
          <div className="mt-3 space-y-3">
            {statusRows.map((row) => {
              const pct = Math.round((row.count / statusTotal) * 100);
              return (
                <div key={row.label} className="flex items-center justify-between gap-3 text-sm">
                  <span className="flex items-center gap-2.5 text-[#536F79]">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: row.color }} />{row.label}
                  </span>
                  <span className="font-semibold text-[#536F79] tabular-nums">{row.count} <span className="font-normal text-[#858585]">({pct}%)</span></span>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="rounded-[24px] border border-[#DCE8ED] bg-white p-5 shadow-[0_4px_18px_rgba(21,33,39,0.04)] sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[19px] font-bold tracking-tight text-[#151515]">Recent Transactions</h2>
            <p className="mt-1 text-sm text-[#667982]">Latest online, walk-in, and historical orders</p>
          </div>
          <Link to="/clients" className="shrink-0 text-sm font-semibold text-[#087fa1] hover:underline">Customer records <span aria-hidden="true">↗</span></Link>
        </div>
        {(data?.recentTransactions?.length ?? 0) === 0 ? (
          <p className="py-8 text-sm text-[#667982]">No transactions have been recorded yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-[#DCE8ED]">
            {data!.recentTransactions!.map((order) => (
              <li key={order.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[#151515]">{order.customerName} <span className="font-normal text-[#667982]">· {order.referenceCode}</span></p>
                  <p className="mt-1 truncate text-sm text-[#667982]">{order.orderItem} · {order.quantity} {order.quantity === 1 ? 'item' : 'items'} · {order.source === 'walk-in' ? 'Walk-in' : order.source === 'historical' || order.source === 'legacy' ? 'Historical' : 'Online'}</p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="text-right text-xs tabular-nums text-[#667982]">Revenue<br /><strong className="text-sm font-semibold text-[#087fa1]">{formatPhpAmount(order.revenueAmount)}</strong></span>
                  <span className="text-right text-xs tabular-nums text-[#667982]">Order total<br /><strong className="text-sm font-semibold text-[#151515]">{order.totalAmount === null ? '—' : formatPhpAmount(order.totalAmount)}</strong></span>
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${order.status === 'Completed' ? 'bg-[#EAF5EC] text-[#356348]' : order.status === 'Cancelled' ? 'bg-[#FFF0EA] text-[#A63A27]' : order.status === 'In Progress' ? 'bg-[#DCEAF5] text-[#3D6788]' : 'bg-[#FCEBC5] text-[#896613]'}`}>{order.status}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-[24px] border border-[#DCE8ED] bg-white p-5 shadow-[0_4px_18px_rgba(21,33,39,0.04)] sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[19px] font-bold tracking-tight text-[#151515]">Recent Customer Messages</h2>
            <p className="mt-1 text-sm text-[#667982]">Latest inquiries that may need your attention</p>
          </div>
          <Link to="/messages" className="shrink-0 text-sm font-semibold text-[#087fa1] hover:underline">Open inbox <span aria-hidden="true">↗</span></Link>
        </div>

        {(data?.recentInquiries.length ?? 0) === 0 ? (
          <p className="py-8 text-sm text-[#667982]">All customer messages have been seen or replied to.</p>
        ) : (
          <ul className="mt-3 divide-y divide-[#DCE8ED]">
            {data!.recentInquiries.map((inq) => (
              <li key={inq.id} className="flex items-center justify-between gap-4 py-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[#151515]">{inq.customerNameSnapshot}</p>
                  <p className="mt-1 truncate text-sm text-[#667982]">{inq.orderItem || SERVICE_NAMES[inq.serviceId] || inq.serviceId} · {inq.message}</p>
                </div>
                <Link to={`/messages?id=${inq.id}`} className="shrink-0 rounded-full border border-[#BFEAF4] bg-[#E4F8FC] px-4 py-2 text-xs font-semibold text-[#087fa1] transition-colors hover:bg-[#D3F3F9]">
                  Open message
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
