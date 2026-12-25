/**
 * DOM smoke test: load public/index.html in jsdom, feed app.js a real audit report,
 * submit the form, and assert the interface renders without throwing.
 *
 *   node test/dom.mjs
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const reportPath = path.join(here, '..', 'research', 'scans', 'fixture-strong.json');
const report = JSON.parse(await readFile(reportPath, 'utf8'));
const html = await readFile(path.join(here, '..', 'public', 'index.html'), 'utf8');

const dom = new JSDOM(html, { url: 'https://aeo-checker.workers.dev/', pretendToBeVisual: true });
const { window } = dom;

// jsdom gaps that app.js legitimately relies on in a browser.
window.Element.prototype.scrollIntoView = () => {};
window.HTMLElement.prototype.scrollIntoView = () => {};

globalThis.window = window;
globalThis.document = window.document;
globalThis.location = window.location;
globalThis.history = window.history;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
globalThis.requestAnimationFrame = (cb) => cb();
globalThis.Node = window.Node;
globalThis.HTMLElement = window.HTMLElement;
globalThis.Blob = window.Blob || globalThis.Blob;
globalThis.fetch = async () => ({
  ok: true,
  status: 200,
  json: async () => report,
  text: async () => '# markdown report',
});

let failures = 0;
const check = (name, condition, detail = '') => {
  if (condition) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
};

console.log('\nclient rendering');
await import('../public/assets/app.js');

const form = document.getElementById('audit-form');
const input = document.getElementById('url');
input.value = 'https://northline.test/strong';
form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await new Promise((resolve) => setTimeout(resolve, 120));

const results = document.getElementById('results');
check('results section revealed', results.hidden === false);
check('score rendered (rounded to an integer)', /9[0-9]/.test(document.getElementById('score-value').textContent), document.getElementById('score-value').textContent);
check('grade rendered', /A/.test(document.getElementById('score-grade').textContent));
check('four pillars rendered', document.querySelectorAll('#pillar-list .pillar').length === 4, String(document.querySelectorAll('#pillar-list .pillar').length));
check('crawler matrix populated', document.querySelectorAll('#matrix-body tr').length >= 10, String(document.querySelectorAll('#matrix-body tr').length));
check('fixes rendered', document.querySelectorAll('#fix-list .fix').length >= 1);
check('passages rendered', document.querySelectorAll('#passage-list .passage').length >= 1);
check('all check groups rendered', document.querySelectorAll('.check-group').length === 4);
check('all checks rendered', document.querySelectorAll('.check').length === report.checks.length, `${document.querySelectorAll('.check').length} vs ${report.checks.length}`);
check('data grid rendered', document.querySelectorAll('#data-grid .cell').length >= 10);
check('limits listed', document.querySelectorAll('#limit-list li').length === report.limits.length);
check('five engine cards rendered', document.querySelectorAll('#engine-grid .engine').length === 5, String(document.querySelectorAll('#engine-grid .engine').length));
check('engine gate explained in the summary', document.getElementById('engine-summary').textContent.length > 40);
check('query rows rendered', document.querySelectorAll('#query-list .qrow').length >= 3, String(document.querySelectorAll('#query-list .qrow').length));
check('query signals listed', document.querySelectorAll('#query-signals .chip').length >= 1);
check('query gap section rendered', document.getElementById('query-gaps').textContent.trim().length > 10);
check('permission surface rendered', document.querySelectorAll('#controls-body tr').length >= 8, String(document.querySelectorAll('#controls-body tr').length));
check('crawler matrix shows robots.txt behaviour', document.querySelectorAll('#matrix-body tr td:nth-child(4)').length >= 10);
check('url written to history', window.location.search.includes('url='), window.location.search);
check('result URL rendered as text', document.getElementById('result-url').textContent.includes('localhost'));

console.log('\nfilters');
document.querySelector('[data-filter="fail"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const visibleAfterFail = [...document.querySelectorAll('.check')].filter((row) => !row.classList.contains('hidden'));
check('fail filter shows only failures', visibleAfterFail.every((row) => row.dataset.status === 'fail'), `${visibleAfterFail.length} rows`);
document.querySelector('[data-filter="all"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
check('all filter restores rows', [...document.querySelectorAll('.check')].every((row) => !row.classList.contains('hidden')));

console.log('\nerror handling');
globalThis.fetch = async () => ({
  ok: false,
  status: 422,
  json: async () => ({ ok: false, error: 'That URL returns application/json, not an HTML page.', code: 'NOT_HTML' }),
});
input.value = 'https://example.com/api.json';
form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await new Promise((resolve) => setTimeout(resolve, 120));
const error = document.getElementById('error');
check('error box shown', !error.classList.contains('hidden'));
check('error text rendered', error.textContent.includes('application/json'), error.textContent);

console.log(`\n${failures === 0 ? '✓' : '✗'} dom smoke test: ${failures === 0 ? 'all assertions passed' : `${failures} failed`}\n`);
process.exit(failures === 0 ? 0 : 1);
