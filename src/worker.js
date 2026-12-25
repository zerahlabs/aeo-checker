/**
 * AEO Checker — Cloudflare Worker entry point.
 *
 * One Worker, two jobs: serve the static site (via the assets binding) and answer
 * /api/audit. No bindings beyond ASSETS, no secrets, so `wrangler deploy` works on a
 * free account with nothing to configure.
 */
import { audit, AuditError, toMarkdown } from './lib/audit.js';

const SECURITY_HEADERS = [
  ['x-content-type-options', 'nosniff'],
  ['referrer-policy', 'strict-origin-when-cross-origin'],
  ['x-frame-options', 'SAMEORIGIN'],
  ['permissions-policy', 'geolocation=(), microphone=(), camera=()'],
  [
    'content-security-policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'self'",
  ],
];

// Tiny in-isolate cache so a refresh does not re-hammer the target site.
const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map();

function withSecurityHeaders(response) {
  const type = response.headers.get('content-type') || '';
  if (!/text\/html/i.test(type)) return response;
  const headers = new Headers(response.headers);
  for (const [k, v] of SECURITY_HEADERS) headers.set(k, v);
  headers.set('cache-control', 'public, max-age=0, must-revalidate');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extra,
    },
  });
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400',
};

async function handleAudit(request, env, ctx) {
  const started = Date.now();
  let target = null;
  let format = 'json';
  let refresh = false;

  if (request.method === 'POST') {
    const contentType = request.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ ok: false, error: 'Send JSON like {"url":"https://example.com"}.' }, 400, CORS);
      }
      target = body && (body.url || body.target);
      format = (body && body.format) || 'json';
      refresh = Boolean(body && body.refresh);
    } else {
      const form = await request.formData().catch(() => null);
      target = form ? form.get('url') : null;
    }
  } else {
    const url = new URL(request.url);
    target = url.searchParams.get('url') || url.searchParams.get('u');
    format = url.searchParams.get('format') || 'json';
    refresh = url.searchParams.get('refresh') === '1';
  }

  const key = String(target || '').trim().toLowerCase();
  if (!refresh && cache.has(key)) {
    const hit = cache.get(key);
    if (Date.now() - hit.at < CACHE_TTL_MS) {
      return respond(hit.report, format, true);
    }
    cache.delete(key);
  }

  try {
    const report = await audit(target);
    cache.set(key, { at: Date.now(), report });
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return respond(report, format, false);
  } catch (error) {
    const status = error instanceof AuditError ? error.status : 500;
    const body = {
      ok: false,
      error: error instanceof AuditError ? error.message : 'The audit crashed before it could finish.',
      code: error instanceof AuditError ? error.code : 'INTERNAL',
      durationMs: Date.now() - started,
    };
    if (status >= 500) console.error('audit failed', error && error.stack ? error.stack : error);
    return json(body, status, CORS);
  }
}

function respond(report, format, cached) {
  if (format === 'md' || format === 'markdown') {
    return new Response(toMarkdown(report), {
      headers: {
        'content-type': 'text/markdown; charset=utf-8',
        'x-cache': cached ? 'hit' : 'miss',
        'cache-control': 'no-store',
        ...CORS,
      },
    });
  }
  return json(report, 200, { ...CORS, 'x-cache': cached ? 'hit' : 'miss' });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/audit' || url.pathname === '/api/audit/') {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      if (!['GET', 'POST'].includes(request.method)) {
        return json({ ok: false, error: 'Use GET or POST.' }, 405, { ...CORS, allow: 'GET, POST, OPTIONS' });
      }
      return handleAudit(request, env, ctx);
    }

    if (url.pathname === '/api/health') {
      return json({ ok: true, service: 'aeo-checker', time: new Date().toISOString() }, 200, CORS);
    }

    if (url.pathname.startsWith('/api/')) {
      return json({ ok: false, error: 'Unknown endpoint. Try /api/audit?url=https://example.com' }, 404, CORS);
    }

    const asset = await env.ASSETS.fetch(request);
    return withSecurityHeaders(asset);
  },
};
