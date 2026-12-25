/**
 * Test harness: no framework, no dependencies. Serves the fixtures from a throwaway
 * local HTTP server and asserts that the audit separates a deliberate bad page from a
 * deliberate good one, plus unit tests for the parsers.
 *
 *   npm test
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { audit, normalizeTarget, toMarkdown, AuditError } from '../src/lib/audit.js';
import { parseRobots, isAllowed } from '../src/lib/robots.js';
import { parseHtml, countWordsMixed } from '../src/lib/html.js';

const here = path.dirname(fileURLToPath(import.meta.url));
let failures = 0;
let passes = 0;

function assert(name, condition, detail = '') {
  if (condition) {
    passes += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failures += 1;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function assertEqual(name, actual, expected) {
  assert(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const ROBOTS = (port) => `# fixture robots.txt
User-agent: *
Allow: /
Disallow: /blocked
Disallow: /*.pdf$

User-agent: OAI-SearchBot
Disallow: /strong

User-agent: PerplexityBot
Disallow: /private/

User-agent: Bytespider
Disallow: /

Sitemap: http://localhost:${port}/sitemap.xml
`;

const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>http://localhost:PORT/strong</loc><lastmod>2026-12-02</lastmod></url>
  <url><loc>http://localhost:PORT/weak</loc><lastmod>2026-12-01</lastmod></url>
</urlset>`;

const LLMS = `# Northline Heating

> Heat pump pricing measured from our own install dataset.

- [Pricing report](http://localhost:PORT/strong): quarterly install costs
- [Team](http://localhost:PORT/team): engineers and credentials
`;

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const port = server.address().port;
      const url = new URL(req.url, `http://localhost:${port}`);
      const route = url.pathname;
      const send = (status, type, body) => {
        res.writeHead(status, { 'content-type': type });
        res.end(body);
      };
      const load = async (file) => (await readFile(path.join(here, 'fixtures', file), 'utf8')).replaceAll('PORT', String(port));

      if (route === '/robots.txt') return send(200, 'text/plain', ROBOTS(port));
      if (route === '/llms.txt') return send(200, 'text/markdown', LLMS.replaceAll('PORT', String(port)));
      if (route === '/sitemap.xml') return send(200, 'application/xml', SITEMAP.replaceAll('PORT', String(port)));
      if (route === '/strong') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'strict-transport-security': 'max-age=3600' });
        return res.end(await load('strong.html'));
      }
      if (route === '/weak') return send(200, 'text/html; charset=utf-8', await load('weak.html'));
      if (route === '/blocked') return send(200, 'text/html; charset=utf-8', await load('strong.html'));
      if (route === '/noindex') {
        res.writeHead(200, { 'content-type': 'text/html', 'x-robots-tag': 'noindex, nosnippet' });
        return res.end(await load('strong.html'));
      }
      if (route === '/data.json') return send(200, 'application/json', '{"ok":true}');
      return send(404, 'text/plain', 'not found');
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

console.log('\nrobots.txt parser');
{
  const parsed = parseRobots(`User-agent: *
Disallow: /private
Allow: /private/public

User-agent: GPTBot
Disallow: /

Sitemap: https://example.com/sitemap.xml`);
  assertEqual('collects groups', parsed.groups.length, 2);
  assertEqual('collects sitemap', parsed.sitemaps[0], 'https://example.com/sitemap.xml');
  assertEqual('longest match wins (allow)', isAllowed(parsed, 'Googlebot', '/private/public/x').allowed, true);
  assertEqual('longest match wins (disallow)', isAllowed(parsed, 'Googlebot', '/private/x').allowed, false);
  assertEqual('specific agent group wins', isAllowed(parsed, 'GPTBot', '/').allowed, false);
  assertEqual('unlisted agent falls back to *', isAllowed(parsed, 'SomeNewBot', '/blog').allowed, true);
  assertEqual('wildcard + anchor', isAllowed(parseRobots('User-agent: *\nDisallow: /*.pdf$'), 'Googlebot', '/a/b.pdf').allowed, false);
  assertEqual('anchor respected', isAllowed(parseRobots('User-agent: *\nDisallow: /*.pdf$'), 'Googlebot', '/a/b.pdf?x=1').allowed, true);
  assertEqual('empty disallow means allow', isAllowed(parseRobots('User-agent: *\nDisallow:'), 'Googlebot', '/').allowed, true);
  const signals = parseRobots('User-agent: *\nDisallow:\nContent-Signal: search=yes, ai-train=no');
  assertEqual('content-signal is reported, not obeyed', signals.contentSignals.length, 1);
  assertEqual('content-signal does not block', isAllowed(signals, 'GPTBot', '/').allowed, true);
}

console.log('\nHTML extractor');
{
  const doc = parseHtml(
    `<html lang="en-GB"><head><title>A &amp; B</title><meta name="description" content="d">
     <script type="application/ld+json">{"@type":"Article","headline":"A & B"}</script></head>
     <body><h1>One</h1><h3>Skip</h3><p>Hello <b>world</b> number 42.</p><table><tr><th>x</th></tr></table></body></html>`,
    'https://example.com/x',
  );
  assertEqual('title decoded', doc.title, 'A & B');
  assertEqual('lang', doc.lang, 'en-GB');
  assertEqual('json-ld type', doc.jsonLd.types.includes('article'), true);
  assertEqual('headings captured', doc.headings.length, 2);
  assertEqual('table detected', doc.structure.tables, 1);
  assertEqual('header cells counted', doc.structure.thCells, 1);
  assert('word count reasonable', countWordsMixed(doc.text) >= 5 && countWordsMixed(doc.text) <= 12, String(countWordsMixed(doc.text)));
  assertEqual('entities decoded in text', doc.text.includes('&amp;'), false);
}

console.log('\nURL guard');
{
  const cases = [
    ['example.com', 'https://example.com/'],
    ['  https://Example.com/a?b=1#frag  ', 'https://example.com/a?b=1'],
  ];
  for (const [input, expected] of cases) {
    assertEqual(`normalises ${input.trim()}`, normalizeTarget(input).toString(), expected);
  }
  for (const bad of ['http://127.0.0.1/', 'http://10.0.0.4/', 'http://localhost:3000/', 'ftp://example.com/x', '']) {
    let threw = false;
    try {
      normalizeTarget(bad);
    } catch (error) {
      threw = error instanceof AuditError;
    }
    assert(`rejects ${bad || '(empty)'}`, threw);
  }
}

const server = await startServer();
const base = `http://localhost:${server.address().port}`;

try {
  console.log('\nlive audit — weak page');
  const weak = await audit(`${base}/weak`, { allowPrivate: true });
  assert('overall score is low', weak.scores.overall < 55, String(weak.scores.overall));
  assert('AEO is poor', weak.scores.aeo < 45, String(weak.scores.aeo));
  assert('keyword stuffing detected', weak.checks.find((c) => c.id === 'keyword-stuffing').score < 1);
  assert('no table reported', weak.checks.find((c) => c.id === 'tables').status === 'fail');
  assert('no author reported', weak.checks.find((c) => c.id === 'author').status === 'fail');
  assert('freshness fails', weak.checks.find((c) => c.id === 'freshness').score < 0.5);
  assert('question headings fail', weak.checks.find((c) => c.id === 'question-headings').status === 'fail');
  assert('every check has evidence', weak.checks.every((c) => c.evidence.length > 0));

  console.log('\nlive audit — strong page');
  const strong = await audit(`${base}/strong`, { allowPrivate: true });
  assert('overall score is high', strong.scores.overall > 75, String(strong.scores.overall));
  assert('beats the weak page by 25+ points', strong.scores.overall - weak.scores.overall > 25, `${weak.scores.overall} → ${strong.scores.overall}`);
  assert('GEO beats the weak page', strong.scores.geo > weak.scores.geo + 20, `${weak.scores.geo} → ${strong.scores.geo}`);
  assert('AEO beats the weak page', strong.scores.aeo > weak.scores.aeo + 20, `${weak.scores.aeo} → ${strong.scores.aeo}`);
  assert('table detected', strong.checks.find((c) => c.id === 'tables').status === 'pass');
  assert('author detected', strong.checks.find((c) => c.id === 'author').status === 'pass');
  assert('freshness passes', strong.checks.find((c) => c.id === 'freshness').status === 'pass');
  assert('question headings pass', strong.checks.find((c) => c.id === 'question-headings').status === 'pass');
  assert('json-ld types include FAQPage', strong.content.jsonLdTypes.includes('faqpage'));
  assert('citation-ready passages found', strong.signals.citationReadyPassages >= 3, String(strong.signals.citationReadyPassages));
  assert('OAI-SearchBot block detected', strong.crawlerAccess.find((c) => c.ua === 'OAI-SearchBot').allowed === false);
  assert('Googlebot allowed on /strong', strong.crawlerAccess.find((c) => c.ua === 'Googlebot').allowed === true);
  assert('llms.txt detected', strong.llmsTxt.status === 200 && strong.llmsTxt.title !== null, JSON.stringify(strong.llmsTxt));
  assert('sitemap found and declared', strong.sitemap.status === 200 && strong.sitemap.declared === true);
  assert('noindex check passes', strong.checks.find((c) => c.id === 'indexable').status === 'pass');

  console.log('\nlive audit — blocked path');
  const blocked = await audit(`${base}/blocked`, { allowPrivate: true });
  assert('Googlebot block detected', blocked.crawlerAccess.find((c) => c.ua === 'Googlebot').allowed === false);
  assert('search access check fails', blocked.checks.find((c) => c.id === 'search-crawler-access').score < 0.5);

  console.log('\nlive audit — noindex header');
  const noindexed = await audit(`${base}/noindex`, { allowPrivate: true });
  assert('x-robots-tag noindex detected', noindexed.checks.find((c) => c.id === 'indexable').status === 'fail');
  assert('nosnippet detected', noindexed.checks.find((c) => c.id === 'snippet-eligible').status === 'fail');

  console.log('\nerrors');
  let notHtml = null;
  try {
    await audit(`${base}/data.json`, { allowPrivate: true });
  } catch (error) {
    notHtml = error;
  }
  assert('non-HTML response rejected', notHtml && notHtml.code === 'NOT_HTML');

  let missing = null;
  try {
    await audit(`${base}/missing-page-xyz`, { allowPrivate: true });
  } catch (error) {
    missing = error;
  }
  assert('404 still produces a report or a clear error', missing === null || missing.code === 'FETCH_FAILED' || missing.code === 'NOT_HTML');

  console.log('\nmarkdown export');
  const md = toMarkdown(strong);
  assert('contains URL', md.includes(strong.url));
  assert('contains crawler table', md.includes('| Googlebot |'));
  assert('contains pillar table', md.includes('AEO — answer readiness'));

  console.log('\ndeterminism');
  const again = await audit(`${base}/strong`, { allowPrivate: true });
  assertEqual('same HTML, same score', again.scores.overall, strong.scores.overall);
} finally {
  server.close();
}

console.log(`\n${failures === 0 ? '✓' : '✗'} ${passes} passed, ${failures} failed\n`);
process.exit(failures === 0 ? 0 : 1);
