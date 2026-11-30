import crypto from 'node:crypto';
import type express from 'express';
import type { Pool } from 'pg';

/**
 * G11 in-app monitoring: Prometheus text exposition (no extra dependency) and
 * structured JSON request logs.
 *
 * Privacy rules:
 *  - labels use the matched route TEMPLATE (e.g. /api/v1/ivr/flows/:id), never raw
 *    paths, so no ids, emails or tokens reach the metrics store;
 *  - error labels are the API's fixed error codes only;
 *  - request logs contain no cookies, headers, bodies or query strings.
 *
 * /metrics is disabled unless METRICS_TOKEN is set (>= 24 chars) and then requires
 * `Authorization: Bearer <METRICS_TOKEN>`.
 */
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];
type Labels = Record<string, string>;
const key = (l: Labels) => Object.keys(l).sort().map(k => `${k}="${String(l[k]).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')}"`).join(',');

class Counter {
  values = new Map<string, number>();
  constructor(public name: string, public help: string) {}
  inc(labels: Labels = {}, by = 1) { const k = key(labels); this.values.set(k, (this.values.get(k) || 0) + by); }
  render() {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
    for (const [k, v] of this.values) lines.push(`${this.name}${k ? `{${k}}` : ''} ${v}`);
    return lines.join('\n');
  }
}
class Histogram {
  series = new Map<string, { counts: number[]; sum: number; count: number; labels: Labels }>();
  constructor(public name: string, public help: string) {}
  observe(labels: Labels, seconds: number) {
    const k = key(labels);
    let s = this.series.get(k);
    if (!s) { s = { counts: BUCKETS.map(() => 0), sum: 0, count: 0, labels }; this.series.set(k, s); }
    BUCKETS.forEach((b, i) => { if (seconds <= b) s!.counts[i]++; });
    s.sum += seconds; s.count++;
  }
  render() {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const s of this.series.values()) {
      const base = key(s.labels);
      BUCKETS.forEach((b, i) => lines.push(`${this.name}_bucket{${base},le="${b}"} ${s.counts[i]}`));
      lines.push(`${this.name}_bucket{${base},le="+Inf"} ${s.count}`);
      lines.push(`${this.name}_sum{${base}} ${s.sum.toFixed(6)}`);
      lines.push(`${this.name}_count{${base}} ${s.count}`);
    }
    return lines.join('\n');
  }
}

export const httpRequests = new Counter('ucp_http_requests_total', 'HTTP requests by method, route template and status code.');
export const httpDuration = new Histogram('ucp_http_request_duration_seconds', 'HTTP request duration by method and route template.');
export const apiErrors = new Counter('ucp_api_errors_total', 'API error responses by fixed error code and status.');
const startedAt = Date.now();

const routeTemplate = (req: express.Request) => {
  const r = (req as any).route?.path;
  if (typeof r === 'string') return (req.baseUrl || '') + r;
  if (req.path === '/health' || req.path === '/ready' || req.path === '/metrics') return req.path;
  return req.path.startsWith('/api/') ? 'unmatched_api' : 'static_or_unmatched';
};

export function metricsMiddleware(): express.RequestHandler {
  const logRequests = process.env.LOG_REQUESTS === 'true' || (process.env.LOG_REQUESTS !== 'false' && ['production', 'staging'].includes(process.env.NODE_ENV || ''));
  return (req, res, next) => {
    const start = process.hrtime.bigint();
    const originalJson = res.json.bind(res);
    res.json = (body: any) => {
      if (res.statusCode >= 400 && body && typeof body.error === 'string' && /^[a-z0-9_]{2,64}$/.test(body.error)) (res.locals as any).errorCode = body.error;
      return originalJson(body);
    };
    res.on('finish', () => {
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      const route = routeTemplate(req); const status = String(res.statusCode);
      httpRequests.inc({ method: req.method, route, status });
      httpDuration.observe({ method: req.method, route }, seconds);
      const code = (res.locals as any).errorCode;
      if (code) apiErrors.inc({ code, status });
      if (logRequests && route !== '/health' && route !== '/metrics') {
        process.stdout.write(JSON.stringify({
          ts: new Date().toISOString(), level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
          msg: 'http_request', requestId: (req as any).requestId, method: req.method, route, status: res.statusCode,
          durationMs: Math.round(seconds * 1000), ...(code ? { errorCode: code } : {}),
        }) + '\n');
      }
    });
    next();
  };
}

export function metricsRoute(db: Pool): express.RequestHandler {
  return async (req, res) => {
    const token = process.env.METRICS_TOKEN || '';
    if (token.length < 24) { res.status(404).json({ error: 'not_found', message: 'The requested endpoint does not exist.' }); return; }
    const supplied = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const a = crypto.createHash('sha256').update(supplied).digest(); const b = crypto.createHash('sha256').update(token).digest();
    if (!crypto.timingSafeEqual(a, b)) { res.status(401).json({ error: 'unauthorized', message: 'Metrics token required.' }); return; }

    let dbUp = 0; let emailFailures = -1; let dbLatency = -1;
    try {
      const t = Date.now(); await db.query('SELECT 1'); dbLatency = (Date.now() - t) / 1000; dbUp = 1;
      emailFailures = Number((await db.query(`SELECT count(*)::int n FROM email_outbox WHERE error IS NOT NULL AND created_at > now() - interval '1 hour'`)).rows[0].n);
    } catch { /* reported as ucp_db_up 0 */ }
    const p: any = db;
    const gauges = [
      ['ucp_up', 'Process is running.', 1],
      ['ucp_db_up', 'Database reachable from this instance (1/0).', dbUp],
      ['ucp_db_probe_seconds', 'Latency of a trivial database query (-1 if unreachable).', dbLatency],
      ['ucp_db_pool_total_connections', 'Connections in the pool.', p.totalCount ?? 0],
      ['ucp_db_pool_idle_connections', 'Idle connections in the pool.', p.idleCount ?? 0],
      ['ucp_db_pool_waiting_requests', 'Queries waiting for a pool connection.', p.waitingCount ?? 0],
      ['ucp_email_delivery_failures_last_hour', 'Emails that failed to send in the last hour (-1 if unknown).', emailFailures],
      ['ucp_process_uptime_seconds', 'Seconds since the process started.', Math.round((Date.now() - startedAt) / 1000)],
      ['ucp_process_resident_memory_bytes', 'Resident memory.', process.memoryUsage().rss],
    ] as const;
    const out = [
      ...gauges.map(([n, h, v]) => `# HELP ${n} ${h}\n# TYPE ${n} gauge\n${n} ${v}`),
      httpRequests.render(), httpDuration.render(), apiErrors.render(),
    ].join('\n') + '\n';
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(out);
  };
}
