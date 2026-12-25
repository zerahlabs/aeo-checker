/**
 * Content lint for the site itself — practice what the audit preaches.
 * Checks titles, descriptions, one H1, canonical, JSON-LD validity, duplicate ids
 * and that every internal link resolves to a file in public/.
 *
 *   node test/pages.mjs
 */
import { readFile, readdir, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');

let failures = 0;
const check = (page, name, condition, detail = '') => {
  if (condition) return;
  failures += 1;
  console.log(`  ✗ ${page}: ${name}${detail ? ` — ${detail}` : ''}`);
};

const files = (await readdir(publicDir)).filter((f) => f.endsWith('.html')).sort();
console.log(`\ncontent lint — ${files.length} pages`);

for (const file of files) {
  const html = await readFile(path.join(publicDir, file), 'utf8');
  const { window } = new JSDOM(html, { url: 'https://aeo-checker.workers.dev/' });
  const { document } = window;
  const is404 = file === '404.html';

  const title = document.querySelector('title')?.textContent?.trim() || '';
  check(file, 'has a title', title.length > 0);
  if (!is404) {
    check(file, 'title length 20–70', title.length >= 20 && title.length <= 70, `${title.length} chars`);
    check(file, 'has a meta description', (document.querySelector('meta[name="description"]')?.content || '').length > 60);
    check(file, 'has a canonical', Boolean(document.querySelector('link[rel="canonical"]')?.href));
    check(file, 'canonical is https', (document.querySelector('link[rel="canonical"]')?.href || '').startsWith('https://'));
    check(file, 'has og:title', Boolean(document.querySelector('meta[property="og:title"]')?.content));
  }

  const h1s = document.querySelectorAll('h1');
  check(file, 'exactly one H1', h1s.length === 1, `${h1s.length} found`);
  check(file, 'lang declared', Boolean(document.documentElement.getAttribute('lang')));

  const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  check(file, 'no duplicate ids', dupes.length === 0, [...new Set(dupes)].join(', '));

  const scripts = [...document.querySelectorAll('script[type="application/ld+json"]')];
  for (const [i, script] of scripts.entries()) {
    let parsed = null;
    try {
      parsed = JSON.parse(script.textContent);
    } catch (error) {
      check(file, `JSON-LD block ${i + 1} parses`, false, error.message);
      continue;
    }
    const nodes = Array.isArray(parsed) ? parsed : [parsed];
    const hasType = nodes.some((n) => n['@type'] || (n['@graph'] || []).length);
    check(file, `JSON-LD block ${i + 1} declares @type`, hasType);
    for (const node of nodes) {
      if (node['@graph']) {
        for (const child of node['@graph']) check(file, `JSON-LD graph child has @type`, Boolean(child['@type']));
      }
    }
  }

  // Internal links must resolve to a real asset.
  const hrefs = [...document.querySelectorAll('a[href^="/"]')].map((a) => a.getAttribute('href').split('#')[0]).filter(Boolean);
  for (const href of [...new Set(hrefs)]) {
    if (href.startsWith('/api/')) continue;
    const clean = href.replace(/\/$/, '');
    const candidates = [clean, `${clean}.html`, path.join(clean, 'index.html'), clean.replace(/^\//, '')];
    let ok = false;
    for (const candidate of candidates) {
      try {
        await access(path.join(publicDir, candidate === '' ? 'index.html' : candidate));
        ok = true;
        break;
      } catch {
        /* try next */
      }
    }
    check(file, `internal link resolves: ${href}`, ok);
  }

  // Every page should carry the shared nav.
  check(file, 'has site header', Boolean(document.querySelector('header.site-header')));
  check(file, 'has footer', Boolean(document.querySelector('footer.site-footer')) || is404);
}

// Required files for the deployment itself.
for (const required of ['robots.txt', 'llms.txt', 'sitemap.xml', 'assets/app.css', 'assets/app.js', 'assets/favicon.svg']) {
  let ok = true;
  try {
    await access(path.join(publicDir, required));
  } catch {
    ok = false;
  }
  check('public/', `required file present: ${required}`, ok);
}

console.log(failures === 0 ? '✓ content lint clean\n' : `✗ ${failures} content-lint failures\n`);
process.exit(failures === 0 ? 0 : 1);
