#!/usr/bin/env node
/**
 * Regenerates every number on /case-study.
 *
 *   node research/run-case-study.mjs            # fixtures + live URLs
 *   node research/run-case-study.mjs --fixtures # offline only
 *
 * Writes research/scans/*.json (full reports) and research/scans/summary.json
 * (the compact table the page quotes). The fixture server is a throwaway
 * localhost: the weak/strong pair differs only in the page itself, which is what
 * makes it a controlled comparison.
 *
 * The sandbox this was built in intercepts TLS, so live runs there need
 * NODE_TLS_REJECT_UNAUTHORIZED=0. That is a sandbox quirk, not a requirement.
 */
import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { audit } from '../src/lib/audit.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'scans');
await mkdir(outDir, { recursive: true });

const LIVE = ['https://github.com/', 'https://pypi.org/project/requests/', 'https://github.com/pricing'];
const offline = process.argv.includes('--fixtures');

function serveFixtures() {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const port = server.address().port;
      const route = new URL(req.url, `http://localhost:${port}`).pathname;
      const load = async (file) =>
        (await readFile(path.join(here, '..', 'test', 'fixtures', file), 'utf8')).replaceAll('PORT', String(port));
      const send = (status, type, body) => {
        res.writeHead(status, { 'content-type': type });
        res.end(body);
      };
      if (route === '/robots.txt') {
        return send(200, 'text/plain', `User-agent: *\nAllow: /\nSitemap: http://localhost:${port}/sitemap.xml\n`);
      }
      if (route === '/llms.txt') {
        return send(200, 'text/markdown', `# Northline Heating\n\n> Measured heat-pump pricing.\n\n- [Pricing report](http://localhost:${port}/strong)\n- [Team](http://localhost:${port}/team)\n`);
      }
      if (route === '/sitemap.xml') {
        return send(200, 'application/xml', `<?xml version="1.0"?><urlset><url><loc>http://localhost:${port}/strong</loc><lastmod>2026-12-02</lastmod></url><url><loc>http://localhost:${port}/weak</loc><lastmod>2019-04-01</lastmod></url></urlset>`);
      }
      if (route === '/strong') return send(200, 'text/html; charset=utf-8', await load('strong.html'));
      if (route === '/weak') return send(200, 'text/html; charset=utf-8', await load('weak.html'));
      return send(404, 'text/plain', 'not found');
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const summary = { generatedAt: new Date().toISOString(), scans: [] };

function compact(name, report, extra = {}) {
  return {
    name,
    url: report.url,
    scannedAt: report.fetchedAt,
    pageType: report.pageType,
    scores: report.scores,
    pillars: report.pillars.map((p) => ({ id: p.id, label: p.label, score: p.score, weight: p.weight, fails: p.fails })),
    counts: report.counts,
    engines: (report.engines || []).map((e) => ({ id: e.id, short: e.short, score: e.score, gated: Boolean(e.gate.capped) })),
    queries: {
      subject: report.queries ? report.queries.subject : null,
      top: report.queries ? report.queries.queries.slice(0, 3).map((q) => ({ q: q.query, score: q.score })) : [],
      gaps: report.queries ? report.queries.gaps.map((g) => g.label) : [],
    },
    controls: report.controls
      ? {
          noarchive: report.controls.noarchive,
          nocache: report.controls.nocache,
          nosnippet: report.controls.nosnippet,
          aiGrounding: report.controls.aiGrounding,
          dataSnippetMarkup: report.controls.dataSnippetMarkup,
        }
      : null,
    blockedCrawlers: report.crawlerAccess.filter((c) => !c.allowed).map((c) => c.label),
    signals: report.signals,
    content: {
      words: report.content.words,
      headings: report.content.headings,
      author: report.content.author ? report.content.author.name : null,
      dates: report.content.dates,
      jsonLdTypes: report.content.jsonLdTypes,
    },
    topFixes: report.topFixes.slice(0, 4).map((f) => ({ id: f.id, label: f.label, pointsLost: f.pointsLost, fix: f.fix })),
    ...extra,
  };
}

const server = await serveFixtures();
const base = `http://localhost:${server.address().port}`;
try {
  for (const [name, slug] of [['weak fixture', 'weak'], ['strong fixture', 'strong']]) {
    const report = await audit(`${base}/${slug}`, { allowPrivate: true });
    const file = `fixture-${slug}`;
    await writeFile(path.join(outDir, `${file}.json`), JSON.stringify(report, null, 2));
    summary.scans.push(compact(name, report, { file }));
    console.log(`${name}: ${report.scores.overall} (${report.scores.grade})`);
  }
} finally {
  server.close();
}

if (!offline) {
  for (const url of LIVE) {
    try {
      const report = await audit(url);
      const file = url.replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '-').replace(/-+$/, '');
      await writeFile(path.join(outDir, `${file}.json`), JSON.stringify(report, null, 2));
      summary.scans.push(compact(url, report, { file }));
      console.log(`${url}: ${report.scores.overall} (${report.scores.grade})`);
    } catch (error) {
      console.log(`${url}: skipped (${error.code || error.message})`);
    }
  }
}

await writeFile(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(`\nwrote ${summary.scans.length} scans to research/scans/`);
