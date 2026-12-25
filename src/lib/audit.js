/**
 * Audit orchestration: fetch, measure, score.
 *
 * Runs unchanged in Cloudflare Workers and in Node (see bin/audit.mjs), so the
 * numbers on the site and the numbers in the case study come from one code path.
 */
import { parseHtml } from './html.js';
import { parseRobots, isAllowed, CRAWLERS } from './robots.js';
import { deriveMetrics } from './analysis.js';
import { buildChecks, PILLARS } from './checks.js';
import { scoreEngines } from './engines.js';
import { simulateQueries } from './queries.js';

export const UA = 'Mozilla/5.0 (compatible; AEO-Checker/1.0; +https://github.com/zerahlabs/aeo-checker)';
const MAX_HTML_BYTES = 4 * 1024 * 1024;
const MAX_SIDE_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT = 12000;

export class AuditError extends Error {
  constructor(message, code = 'AUDIT_FAILED', status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function normalizeTarget(input, options = {}) {
  let raw = String(input || '').trim();
  if (!raw) throw new AuditError('Enter a URL to audit.', 'EMPTY_URL', 400);
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new AuditError(`“${input}” is not a valid URL.`, 'INVALID_URL', 400);
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new AuditError('Only http and https URLs can be audited.', 'INVALID_PROTOCOL', 400);
  const host = url.hostname.toLowerCase();
  if (url.username || url.password) throw new AuditError('Credentials in the URL are not accepted.', 'INVALID_URL', 400);
  if (
    !options.allowPrivate &&
    (host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '[::1]' ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === 'metadata.google.internal')
  ) {
    throw new AuditError('That host is private or local and cannot be audited.', 'PRIVATE_HOST', 400);
  }
  if (!options.allowPrivate && !host.includes('.') && !host.startsWith('[')) {
    throw new AuditError('That does not look like a public domain.', 'INVALID_HOST', 400);
  }
  url.hash = '';
  return url;
}

async function readCapped(response, maxBytes) {
  if (!response.body) {
    const text = await response.text();
    return { text: text.slice(0, maxBytes), bytes: text.length, truncated: text.length >= maxBytes };
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      chunks.push(value.slice(0, Math.max(0, maxBytes - (total - value.byteLength))));
      truncated = true;
      break;
    }
    chunks.push(value);
  }
  try {
    await reader.cancel();
  } catch {
    /* already closed */
  }
  const merged = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(merged), bytes: offset, truncated };
}

async function timedFetch(url, { timeout = DEFAULT_TIMEOUT, redirect = 'manual', headers = {}, ua = UA } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const started = Date.now();
  try {
    const response = await fetch(url, {
      redirect,
      signal: controller.signal,
      headers: {
        'user-agent': ua,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
        'accept-encoding': 'gzip, deflate, br',
        ...headers,
      },
    });
    return { response, elapsedMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPage(url) {
  const chain = [];
  let current = url.toString();
  for (let hop = 0; hop < 5; hop += 1) {
    const { response, elapsedMs } = await timedFetch(current);
    const status = response.status;
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = response.headers.get('location');
      chain.push({ status, location: location ? new URL(location, current).toString() : null, from: current });
      if (!location) return { response, finalUrl: current, chain, elapsedMs };
      current = new URL(location, current).toString();
      continue;
    }
    const { text, bytes, truncated } = await readCapped(response, MAX_HTML_BYTES);
    return { response, finalUrl: current, chain, elapsedMs, html: text, bytes, truncated };
  }
  throw new AuditError('Too many redirects (5).', 'REDIRECT_LOOP', 422);
}

function headersToObject(headers) {
  const out = {};
  for (const [k, v] of headers.entries()) out[k.toLowerCase()] = v;
  return out;
}

function detectCharset(headers, html) {
  const fromHeader = /charset=([\w-]+)/i.exec(headers['content-type'] || '');
  if (fromHeader) return fromHeader[1].toLowerCase();
  const fromMeta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(html.slice(0, 4096));
  return fromMeta ? fromMeta[1].toLowerCase() : null;
}

function looksLikeChallenge(html, status) {
  if (status === 403 || status === 429 || status === 503) return true;
  const head = html.slice(0, 4000).toLowerCase();
  return (
    /just a moment\.\.\./.test(head) &&
    (/cf-chl|challenge-platform|cf_chl_opt/.test(head) || /enable javascript and cookies/.test(head))
  );
}

async function fetchText(url, { maxBytes = MAX_SIDE_BYTES, timeout = 8000 } = {}) {
  try {
    const { response } = await timedFetch(url, { timeout, redirect: 'follow' });
    if (!response.ok) return { status: response.status, text: '', bytes: 0, url: url.toString(), headers: headersToObject(response.headers) };
    const { text, bytes } = await readCapped(response, maxBytes);
    return { status: response.status, text, bytes, url: url.toString(), headers: headersToObject(response.headers) };
  } catch (error) {
    return { status: 0, text: '', bytes: 0, url: url.toString(), error: String(error && error.message ? error.message : error) };
  }
}

function sitemapInfo(xml) {
  if (!xml) return { urlCount: null, lastmod: null, isIndex: false };
  const urlCount = (xml.match(/<url>/g) || []).length || (xml.match(/<sitemap>/g) || []).length;
  const lastmods = [...xml.matchAll(/<lastmod>\s*([^<\s]+)/g)].map((m) => m[1]).sort();
  return { urlCount, lastmod: lastmods.length ? lastmods[lastmods.length - 1] : null, isIndex: /<sitemapindex/.test(xml) };
}

function llmsInfo(text) {
  const lines = text.split(/\r?\n/);
  const title = lines.find((l) => /^#\s+\S/.test(l));
  const links = lines.filter((l) => /\[[^\]]+\]\([^)]+\)/.test(l)).length;
  const sections = lines.filter((l) => /^##\s+\S/.test(l)).length;
  return { hasTitle: Boolean(title), title: title ? title.replace(/^#\s+/, '').trim() : null, linkCount: links, sections, bytes: text.length };
}

export async function audit(input, options = {}) {
  const started = Date.now();
  const target = normalizeTarget(input, { allowPrivate: Boolean(options.allowPrivate || (typeof process !== 'undefined' && process.env && process.env.AEO_ALLOW_PRIVATE === '1')) });
  const origin = target.origin;

  const [page, robotsRes, llmsRes] = await Promise.all([
    fetchPage(target).catch((error) => {
      if (error instanceof AuditError) throw error;
      throw new AuditError(`Could not fetch ${target.hostname}: ${error && error.message ? error.message : 'network error'}. The site may block bots, be offline, or require JavaScript.`, 'FETCH_FAILED', 502);
    }),
    fetchText(`${origin}/robots.txt`),
    fetchText(`${origin}/llms.txt`, { maxBytes: 512 * 1024 }),
  ]);

  const headers = headersToObject(page.response.headers);
  const contentType = (headers['content-type'] || '').toLowerCase();
  if (contentType && !/html|xml/.test(contentType) && page.response.status < 400) {
    throw new AuditError(
      `That URL returns ${contentType.split(';')[0]}, not an HTML page. Audit a page, not an API endpoint or file.`,
      'NOT_HTML',
      422,
    );
  }
  const html = page.html || '';
  const doc = parseHtml(html, page.finalUrl || target.toString());
  const metrics = deriveMetrics(doc);

  // Sitemap: declared in robots.txt, otherwise probe the default location.
  const robotsParsed = robotsRes.status === 200 ? parseRobots(robotsRes.text) : parseRobots('');
  const declaredSitemap = robotsParsed.sitemaps[0] || null;
  let sitemap = { status: 0, url: declaredSitemap || `${origin}/sitemap.xml`, declared: Boolean(declaredSitemap), urlCount: null, lastmod: null };
  if (declaredSitemap || true) {
    const sitemapRes = await fetchText(sitemap.url, { maxBytes: MAX_SIDE_BYTES, timeout: 6000 });
    const info = sitemapInfo(sitemapRes.text);
    sitemap = { status: sitemapRes.status, url: sitemapRes.url, declared: Boolean(declaredSitemap), ...info };
  }

  const targetPath = `${target.pathname}${target.search}`;
  const crawlerAccess = CRAWLERS.map((c) => {
    const verdict = isAllowed(robotsParsed, c.ua, targetPath || '/');
    return {
      ua: c.ua,
      label: c.label,
      operator: c.operator,
      purpose: c.purpose,
      honors: c.honors || 'yes',
      impact: c.impact,
      allowed: verdict.allowed,
      reason: verdict.reason,
    };
  });

  const pathPrefixCheck = ['/blog/', '/news/', '/docs/'].map((prefix) => ({
    prefix,
    allowed: isAllowed(robotsParsed, 'OAI-SearchBot', prefix).allowed,
  }));

  const crawl = {
    page: {
      status: page.response.status,
      finalUrl: page.finalUrl,
      redirects: page.chain,
      elapsedMs: page.elapsedMs,
      bytes: page.bytes,
      truncated: page.truncated,
    },
    headers,
    charset: detectCharset(headers, html),
    challengeDetected: looksLikeChallenge(html, page.response.status),
    robots: {
      status: robotsRes.status,
      exists: robotsRes.status === 200 && robotsRes.text.trim().length > 0,
      bytes: robotsRes.bytes,
      parsed: robotsParsed,
      url: `${origin}/robots.txt`,
    },
    llms: {
      status: llmsRes.status,
      bytes: llmsRes.bytes,
      ...llmsInfo(llmsRes.text || ''),
      url: `${origin}/llms.txt`,
    },
    sitemap,
    crawlerAccess,
    pathPrefixCheck,
  };

  const pageType = detectPageType(doc, metrics, page.finalUrl || target.toString());
  const checks = applyApplicability(
    buildChecks({ doc, metrics, crawl, url: page.finalUrl || target.toString() }),
    pageType,
  );
  const pillars = scorePillars(checks);
  const overall = Math.round(pillars.reduce((acc, p) => acc + p.score * p.weight, 0) * 10) / 10;

  const pageIndexable = !checks.some((c) => c.id === 'indexable' && c.score < 0.5);
  const engines = scoreEngines({ checks, crawlerAccess, pageIndexable });
  const queries = simulateQueries(doc, metrics);

  const failed = checks.filter((c) => c.status === 'fail' || c.status === 'warn');
  const ranked = [...failed].sort((a, b) => b.points * (1 - b.score) - a.points * (1 - a.score));

  return {
    ok: true,
    input: String(input),
    url: page.finalUrl || target.toString(),
    host: new URL(page.finalUrl || target.toString()).hostname,
    fetchedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    scores: {
      overall,
      grade: grade(overall),
      ...Object.fromEntries(pillars.map((p) => [p.id, p.score])),
    },
    pillars,
    checks,
    topFixes: ranked.slice(0, 6).map((c) => ({
      id: c.id,
      pillar: c.pillar,
      label: c.label,
      status: c.status,
      pointsLost: Math.round((c.points * (1 - c.score)) * 10) / 10,
      fix: c.fix,
      evidence: c.evidence.slice(0, 2),
      sources: c.sources,
    })),
    counts: {
      pass: checks.filter((c) => c.status === 'pass').length,
      warn: checks.filter((c) => c.status === 'warn').length,
      fail: checks.filter((c) => c.status === 'fail').length,
      na: checks.filter((c) => c.status === 'na').length,
    },
    crawlerAccess,
    engines,
    queries,
    controls: {
      ...doc.aiControls,
      googleExtended: crawl.crawlerAccess.find((c) => c.ua === 'Google-Extended')?.allowed ?? null,
      searchConsoleOptOut: 'unknown',
      note: 'Page-level AI preferences as the HTML declares them. Search Console’s generative-AI opt-out and CDN firewall rules are per-property and invisible from outside.',
    },
    robots: {
      status: crawl.robots.status,
      exists: crawl.robots.exists,
      sitemaps: robotsParsed.sitemaps,
      contentSignals: robotsParsed.contentSignals,
      groups: robotsParsed.groups.map((g) => ({ agents: g.agents, rules: g.rules })),
    },
    llmsTxt: { status: crawl.llms.status, bytes: crawl.llms.bytes, title: crawl.llms.title, links: crawl.llms.linkCount },
    sitemap,
    pageType,
    content: {
      title: doc.title,
      description: doc.metaByName('description'),
      lang: doc.lang,
      words: doc.wordCount,
      mainWords: doc.mainWordCount,
      headings: {
        h1: doc.headings.filter((h) => h.level === 1).length,
        h2: doc.headings.filter((h) => h.level === 2).length,
        h3: doc.headings.filter((h) => h.level === 3).length,
        total: doc.headings.length,
      },
      structure: doc.structure,
      jsonLdTypes: doc.jsonLd.types,
      author: metrics.author,
      dates: {
        published: metrics.published ? metrics.published.raw : null,
        modified: metrics.modified ? metrics.modified.raw : null,
        newest: metrics.latestDate ? { raw: metrics.latestDate.raw, ageDays: metrics.latestDate.ageDays } : null,
      },
    },
    signals: {
      stats: metrics.stats,
      statsPer500: Math.round(metrics.statsPer500 * 10) / 10,
      citations: metrics.externalLinks.length,
      authoritativeCitations: metrics.authoritativeCitations.length,
      quotes: metrics.quotes,
      questionHeadings: metrics.questionHeadings.length,
      tables: doc.structure.tables,
      lists: doc.structure.listItems,
      citationReadyPassages: metrics.citationReady.length,
      chunkScore: Math.round(metrics.chunkScore * 100),
      avgSentenceWords: Math.round(metrics.avgSentence),
      firstHandSignals: metrics.firstHandSignals,
    },
    passages: metrics.citationReady.slice(0, 4).map((p) => ({
      text: p.text.length > 320 ? `${p.text.slice(0, 317)}…` : p.text,
      wordCount: p.wordCount,
      heading: p.heading,
      hasStat: p.hasStat,
      hasAttribution: p.hasAttribution,
    })),
    limits: [
      'Engine scores re-weight the same measurements; they are relative emphasis, not a claim that any vendor published its ranking function.',
      'Query simulation is lexical: it measures whether the page uses and proves the words an intent needs, not whether an engine ranks it.',
      'One page, one snapshot. Citation sets rotate: in a 2026 study only 14–29% of citations were still there ten weeks later.',
      'We fetch as an honest generic bot. We cannot verify what Googlebot or GPTBot receive from your CDN without Search Console or server logs.',
      'Google’s Search Console “Search generative AI” setting is per-property and not publicly visible — if a site opted out, no on-page fix helps.',
      'No model is called anywhere in this audit. Scores are deterministic and reproducible from the same HTML.',
    ],
  };
}

const PAGE_TYPE_LABEL = {
  article: 'article or guide',
  product: 'product or service page',
  docs: 'documentation page',
  homepage: 'homepage',
  page: 'page',
};

// Checks that ask a question the page type cannot answer. A homepage has no byline;
// scoring it down for that says nothing useful about the site.
const NOT_APPLICABLE = {
  homepage: ['author', 'tables', 'quotations', 'freshness', 'extractable-passages', 'faq-block', 'original-data'],
  product: ['author', 'quotations'],
  docs: ['author', 'quotations'],
};

export function detectPageType(doc, metrics, url) {
  let path = '/';
  try {
    path = new URL(url).pathname;
  } catch {
    /* keep default */
  }
  const types = doc.jsonLd.types || [];
  if (types.some((t) => ['article', 'newsarticle', 'blogposting', 'techarticle', 'liveblogposting', 'report'].includes(t))) return 'article';
  if (types.some((t) => ['product', 'offer', 'service', 'softwareapplication'].includes(t))) return 'product';
  if (/\/(docs|documentation|reference|api|manual|guide|learn)\//i.test(path)) return 'docs';
  if (path === '/' || path === '') return metrics.words > 1800 && doc.h1s.length === 1 ? 'page' : 'homepage';
  if (metrics.words >= 500 && metrics.latestDate) return 'article';
  return 'page';
}

export function applyApplicability(checks, pageType) {
  const skip = NOT_APPLICABLE[pageType] || [];
  return checks.map((check) => {
    if (!skip.includes(check.id)) return check;
    return {
      ...check,
      applicable: false,
      status: 'na',
      earned: 0,
      evidence: [...check.evidence, `Not scored: this page looks like a ${PAGE_TYPE_LABEL[pageType] || pageType}.`],
    };
  });
}

export function scorePillars(checks) {
  return Object.values(PILLARS).map((p) => {
    const relevant = checks.filter((c) => c.pillar === p.id && c.applicable !== false);
    const max = relevant.reduce((acc, c) => acc + c.points, 0);
    const earned = relevant.reduce((acc, c) => acc + c.earned, 0);
    const score = max > 0 ? earned / max : 0;
    return {
      id: p.id,
      label: p.label,
      blurb: p.blurb,
      weight: p.weight,
      score: Math.round(score * 1000) / 10,
      earned: Math.round(earned * 10) / 10,
      max,
      checks: relevant.length,
      fails: relevant.filter((c) => c.status === 'fail').length,
      warns: relevant.filter((c) => c.status === 'warn').length,
    };
  });
}

export function grade(score) {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 55) return 'D';
  return 'E';
}

export function toMarkdown(report) {
  const lines = [];
  lines.push(`# AEO / SEO audit — ${report.url}`);
  lines.push('');
  lines.push(`Scanned ${report.fetchedAt} · overall **${report.scores.overall}/100 (${report.scores.grade})**`);
  lines.push('');
  lines.push('| Pillar | Score | Weight | Failed checks |');
  lines.push('| --- | --- | --- | --- |');
  for (const p of report.pillars) lines.push(`| ${p.label} | ${p.score} | ${Math.round(p.weight * 100)}% | ${p.fails} |`);
  lines.push('');
  if (report.engines && report.engines.length) {
    lines.push('## Engine readiness');
    lines.push('');
    lines.push('| Engine | Score | Gate | Biggest lever |');
    lines.push('| --- | --- | --- | --- |');
    for (const e of report.engines) {
      const gate = e.gate.capped ? `**capped:** ${e.gate.crawler} blocked` : `${e.gate.crawler} allowed`;
      const lever = e.leverage[0] ? `${e.leverage[0].label} (${e.leverage[0].lost})` : 'nothing left';
      lines.push(`| ${e.name} | ${e.score} | ${gate} | ${lever} |`);
    }
    lines.push('');
  }
  if (report.queries && report.queries.queries.length) {
    lines.push(`## Queries this page can win (${report.queries.subject})`);
    lines.push('');
    lines.push('| Query | Intent | Match | Answered by |');
    lines.push('| --- | --- | --- | --- |');
    for (const q of report.queries.queries) {
      lines.push(`| ${q.query} | ${q.intentLabel} | ${q.score}% | ${q.answeredBy ? q.answeredBy.heading : '—'} |`);
    }
    lines.push('');
    for (const gap of report.queries.gaps) {
      lines.push(`- **${gap.label} gap** (${gap.query}, ${gap.score}%): ${gap.add}`);
    }
    lines.push('');
  }
  lines.push('## Crawler access');
  lines.push('');
  lines.push('| Crawler | Operator | Purpose | robots.txt honoured | Verdict |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const c of report.crawlerAccess) {
    lines.push(`| ${c.label} | ${c.operator} | ${c.purpose} | ${c.honors === 'no' ? 'no — firewall only' : c.honors || 'yes'} | ${c.allowed ? 'allowed' : 'blocked'} |`);
  }
  lines.push('');
  if (report.controls) {
    lines.push('## AI permission surface');
    lines.push('');
    const ctl = report.controls;
    lines.push(`- robots meta: noarchive ${ctl.noarchive ? 'set' : 'unset'} · nocache ${ctl.nocache ? 'set' : 'unset'} · nosnippet ${ctl.nosnippet ? 'set' : 'unset'}${ctl.maxSnippet !== null ? ` · max-snippet ${ctl.maxSnippet}` : ''}`);
    lines.push(`- Microsoft page-level preference: grounding ${ctl.aiGrounding} · training ${ctl.aiTraining}`);
    lines.push(`- Google-Extended in robots.txt: ${ctl.googleExtended === null ? 'unknown' : ctl.googleExtended ? 'allowed' : 'blocked'}`);
    lines.push(`- data-snippet markup: ${ctl.dataSnippetMarkup} element(s)`);
    lines.push('');
  }
  lines.push('## Fix in this order');
  lines.push('');
  for (const f of report.topFixes) {
    lines.push(`### ${f.label} — ${f.pointsLost} points on the table`);
    for (const e of f.evidence) lines.push(`- ${e}`);
    if (f.fix) lines.push(`- **Fix:** ${f.fix}`);
    if (f.sources && f.sources.length) lines.push(`- Evidence: ${f.sources.map((s) => s.label).join('; ')}`);
    lines.push('');
  }
  lines.push('## All checks');
  lines.push('');
  lines.push('| Check | Pillar | Status | Points |');
  lines.push('| --- | --- | --- | --- |');
  for (const c of report.checks) lines.push(`| ${c.label} | ${c.pillar} | ${c.status} | ${c.earned}/${c.points} |`);
  lines.push('');
  lines.push('_Generated by AEO Checker. Scores are deterministic: same HTML in, same numbers out._');
  return lines.join('\n');
}
