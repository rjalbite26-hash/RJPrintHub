import { performance } from 'node:perf_hooks';

const baselineUrl = process.env.BASELINE_URL?.trim().replace(/\/+$/, '');
const gatewayUrl = process.env.GATEWAY_URL?.trim().replace(/\/+$/, '');
const requestPath = process.env.BENCHMARK_PATH?.trim() || '/api/services';
const requestCount = Math.max(2, Math.min(500, Number(process.env.BENCHMARK_REQUESTS) || 30));
const concurrency = Math.max(1, Math.min(20, Number(process.env.BENCHMARK_CONCURRENCY) || 1));

if (!baselineUrl || !gatewayUrl) {
  console.error('Set BASELINE_URL and GATEWAY_URL to two public site or API origins.');
  process.exitCode = 1;
} else if (!requestPath.startsWith('/api/')) {
  console.error('BENCHMARK_PATH must be a public read-only /api/ path.');
  process.exitCode = 1;
} else {
  function percentile(sorted, p) {
    return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
  }

  async function measure(label, origin) {
    const latencies = [];
    const statuses = {};
    const backends = {};
    let cacheHits = 0;
    let cacheMisses = 0;
    let firstRequestMs = null;
    let nextIndex = 0;

    async function worker() {
      while (nextIndex < requestCount) {
        const index = nextIndex;
        nextIndex += 1;
        const started = performance.now();
        try {
          const response = await fetch(`${origin}${requestPath}`, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(20_000),
          });
          await response.arrayBuffer();
          const latency = performance.now() - started;
          latencies[index] = latency;
          statuses[response.status] = (statuses[response.status] ?? 0) + 1;
          const backend = response.headers.get('x-gateway-backend');
          if (backend) backends[backend] = (backends[backend] ?? 0) + 1;
          const cache = response.headers.get('x-gateway-cache');
          if (cache === 'HIT') cacheHits += 1;
          else if (cache === 'MISS') cacheMisses += 1;
          if (index === 0) firstRequestMs = Math.round(latency * 100) / 100;
        } catch {
          statuses.network_error = (statuses.network_error ?? 0) + 1;
          latencies[index] = 20_000;
          if (index === 0) firstRequestMs = 20_000;
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, requestCount) }, () => worker()));
    const sorted = latencies.filter(Number.isFinite).sort((a, b) => a - b);
    const successful = Object.entries(statuses)
      .filter(([status]) => Number(status) >= 200 && Number(status) < 400)
      .reduce((sum, [, count]) => sum + count, 0);
    return {
      label,
      origin,
      path: requestPath,
      requests: requestCount,
      concurrency,
      firstRequestMs,
      medianMs: Math.round(percentile(sorted, 0.5) * 100) / 100,
      p95Ms: Math.round(percentile(sorted, 0.95) * 100) / 100,
      successfulRequests: successful,
      statuses,
      cacheHits,
      cacheMisses,
      backends,
    };
  }

  const before = await measure('before', baselineUrl);
  const after = await measure('after', gatewayUrl);
  console.log(JSON.stringify({ measuredAt: new Date().toISOString(), before, after }, null, 2));
}
