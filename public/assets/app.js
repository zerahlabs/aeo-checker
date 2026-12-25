/* AEO Checker — client. No dependencies, no framework, no innerHTML for user data. */

const $ = (sel, root = document) => root.querySelector(sel);

const form = $('#audit-form');
const input = $('#url');
const submitBtn = $('#submit-btn');
const progress = $('#progress');
const progressText = $('#progress-text');
const errorBox = $('#error');
const results = $('#results');

let currentReport = null;
let currentFilter = 'all';
let timers = [];

/* ------------------------------------------------------------------ helpers */

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const pct = (n) => `${Math.round(n)}`;
const bandClass = (score) => (score >= 80 ? '' : score >= 55 ? 'warn' : 'bad');

function bandCaption(score) {
  if (score >= 90) return 'Quotable: strong crawl access, clear answers and evidence an engine can lift.';
  if (score >= 80) return 'Solid. Retrieval-ready, with a few gaps an engine will notice.';
  if (score >= 70) return 'Fair. Findable, but thin on the things generative engines quote.';
  if (score >= 55) return 'Weak. The page can be crawled but rarely worth quoting.';
  return 'Fragile. Fix crawl access and answer structure before anything else.';
}

const PROGRESS_STEPS = [
  'Fetching the page as a generic bot…',
  'Reading robots.txt for 26 crawlers…',
  'Checking llms.txt and the sitemap…',
  'Measuring headings, tables and passages…',
  'Scoring 51 evidence-weighted checks…',
  'Re-scoring for five engines and simulating queries…',
];

function startProgress() {
  let i = 0;
  progress.classList.add('on');
  progressText.textContent = PROGRESS_STEPS[0];
  timers = [
    setInterval(() => {
      i = Math.min(i + 1, PROGRESS_STEPS.length - 1);
      progressText.textContent = PROGRESS_STEPS[i];
    }, 900),
  ];
}

function stopProgress() {
  timers.forEach(clearInterval);
  timers = [];
  progress.classList.remove('on');
}

function showError(message, code) {
  errorBox.classList.remove('hidden');
  errorBox.replaceChildren(
    h('b', { text: code || 'Error' }),
    document.createTextNode(message),
  );
}

function clearError() {
  errorBox.classList.add('hidden');
  errorBox.replaceChildren();
}

/* -------------------------------------------------------------------- audit */

async function runAudit(rawUrl) {
  const target = String(rawUrl || '').trim();
  if (!target) {
    showError('Paste a URL first — for example yourdomain.com/blog/post.', 'Missing URL');
    input.focus();
    return;
  }
  clearError();
  startProgress();
  submitBtn.disabled = true;
  results.hidden = true;

  try {
    const response = await fetch('/api/audit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: target }),
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) {
      stopProgress();
      showError(payload.error || 'The audit failed.', payload.code || `HTTP ${response.status}`);
      return;
    }
    currentReport = payload;
    render(payload);
    const shareUrl = new URL(location.href);
    shareUrl.searchParams.set('url', payload.url);
    history.replaceState({}, '', shareUrl);
  } catch (error) {
    showError(`Network error: ${error.message}. Try again, or set the URL directly: /api/audit?url=https://example.com`, 'Offline');
  } finally {
    stopProgress();
    submitBtn.disabled = false;
  }
}

/* ------------------------------------------------------------------- render */

function render(report) {
  results.hidden = false;
  $('#result-url').textContent = report.url;
  $('#result-meta').replaceChildren(
    h('span', { text: `scanned ${new Date(report.fetchedAt).toLocaleString()}` }),
    h('span', { text: `page type: ${report.pageType}` }),
    h('span', { text: `${report.durationMs} ms` }),
    h('span', { text: `${report.counts.pass} pass · ${report.counts.warn} warn · ${report.counts.fail} fail · ${report.counts.na} n/a` }),
  );

  // gauge
  const circumference = 2 * Math.PI * 52;
  const arc = $('#gauge-arc');
  arc.setAttribute('stroke-dasharray', String(circumference));
  arc.setAttribute('stroke-dashoffset', String(circumference));
  arc.style.stroke = report.scores.overall >= 80 ? 'var(--lime)' : report.scores.overall >= 55 ? 'var(--amber)' : 'var(--red)';
  requestAnimationFrame(() => {
    arc.setAttribute('stroke-dashoffset', String(circumference * (1 - report.scores.overall / 100)));
  });
  $('#score-value').replaceChildren(document.createTextNode(pct(report.scores.overall)), h('small', { text: '/100' }));
  $('#score-grade').textContent = `grade ${report.scores.grade}`;
  $('#score-caption').textContent = bandCaption(report.scores.overall);

  // pillars
  const pillarList = $('#pillar-list');
  pillarList.replaceChildren(
    ...report.pillars.map((p) =>
      h(
        'div',
        { class: 'pillar' },
        h('div', { class: 'name', text: p.label }),
        h('div', { class: 'score', text: `${p.score}  ` }, h('span', { class: 'weight', text: `${Math.round(p.weight * 100)}% of score` })),
        h('div', { class: 'blurb', text: p.blurb }),
        h('div', { class: 'track', role: 'img', 'aria-label': `${p.label}: ${p.score} out of 100` },
          h('i', { class: bandClass(p.score), style: `width:${Math.max(1, p.score)}%` })),
      ),
    ),
  );

  // crawler matrix
  $('#robots-note').textContent = report.robots.exists
    ? `robots.txt · ${report.robots.status} · ${report.robots.groups.length} groups · ${report.robots.sitemaps.length} sitemaps`
    : `robots.txt · ${report.robots.status === 404 ? 'not present (everything allowed)' : `status ${report.robots.status}`}`;
  $('#matrix-body').replaceChildren(
    ...report.crawlerAccess.map((c) =>
      h('tr', { class: c.allowed ? '' : 'blocked' },
        h('td', {}, h('span', { class: `dot ${c.allowed ? 'ok' : 'no'}` }), h('span', { class: 'ua', text: c.label })),
        h('td', { class: 'op' }, `${c.operator} `, h('span', { class: `tag ${c.purpose}`, text: c.purpose })),
        h('td', { class: 'impact', text: c.impact }),
        h('td', { class: 'ua', title: c.honors === 'no' ? 'This fetcher does not consult robots.txt — a firewall rule is the only control.' : null },
          c.honors === 'no' ? h('span', { class: 'tag user', text: 'ignores' }) : c.honors === 'partial' ? h('span', { class: 'tag user', text: 'partial' }) : h('span', { class: 'tag', text: 'honours' })),
        h('td', { class: 'ua', text: c.allowed ? 'allowed' : 'blocked', title: c.reason }),
      ),
    ),
  );

  // fixes
  const fixList = $('#fix-list');
  if (!report.topFixes.length) {
    fixList.replaceChildren(h('div', { class: 'fix' }, '', h('div', {}, h('h4', { text: 'Nothing structural left to fix.' }), h('p', { class: 'small dim', text: 'Every scored check passed. Re-scan after your next content update — citation sets rotate weekly.' }))));
  } else {
    fixList.replaceChildren(
      ...report.topFixes.map((f) =>
        h('div', { class: 'fix' }, '',
          h('div', {},
            h('h4', {}, f.label, h('span', { class: 'pts', text: `−${f.pointsLost} pts` })),
            h('ul', {}, f.evidence.map((e) => h('li', { text: e }))),
            f.fix ? h('div', { class: 'action', text: f.fix }) : null,
            f.sources && f.sources.length ? h('div', { class: 'srcs', text: f.sources.map((s) => s.label).join(' · ') }) : null,
          ),
        ),
      ),
    );
  }

  // passages
  const passageList = $('#passage-list');
  if (!report.passages.length) {
    passageList.replaceChildren(
      h('div', { class: 'passage' },
        h('p', { class: 'q', text: 'No passage on this page is self-contained enough to be quoted safely. That is the single biggest GEO gap a page can have.' }),
        h('div', { class: 'meta' }, h('span', { text: 'fix: one idea per sentence, name the subject, put the number in the sentence' }))),
    );
  } else {
    passageList.replaceChildren(
      ...report.passages.map((p) =>
        h('div', { class: 'passage' },
          h('p', { class: 'q', text: `“${p.text}”` }),
          h('div', { class: 'meta' },
            h('span', { text: `${p.wordCount} words` }),
            p.heading ? h('span', { text: `under “${p.heading}”` }) : null,
            p.hasStat ? h('span', { text: 'contains a number' }) : null,
            p.hasAttribution ? h('span', { text: 'attributes a source' }) : null,
          ),
        ),
      ),
    );
  }

  renderEngines(report);
  renderQueries(report);
  renderControls(report);
  renderChecks(report);
  renderData(report);
  $('#limit-list').replaceChildren(...report.limits.map((l) => h('li', { text: l, style: 'margin-bottom:.5rem' })));

  results.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* -------------------------------------------------- engines, queries, controls */

function renderEngines(report) {
  const engines = report.engines || [];
  const grid = $('#engine-grid');
  if (!engines.length) {
    $('#engine-summary').textContent = '';
    grid.replaceChildren();
    return;
  }
  grid.replaceChildren(
    ...engines.map((e) =>
      h('div', { class: 'engine' },
        h('div', { class: 'top' },
          h('div', { class: 'name', text: e.name }),
          h('div', { class: 'val' }, h('b', { text: String(e.score) }), h('span', { text: '/100' })),
        ),
        h('div', { class: 'track', role: 'img', 'aria-label': `${e.name}: ${e.score} out of 100` },
          h('i', { class: bandClass(e.score), style: `width:${Math.max(1, e.score)}%` })),
        h('div', { class: 'retrieval', text: e.retrieval }),
        e.gate.capped
          ? h('div', { class: 'gate', text: e.gate.capped })
          : h('div', { class: 'gate ok', text: `${e.gate.crawler} allowed · scored on ${e.uses} checks it uses` }),
        e.leverage && e.leverage.length
          ? h('div', { class: 'lever' },
              h('span', { class: 'tiny mono faint', text: 'biggest lever ' }),
              h('span', { text: e.leverage.map((l) => `${l.label} (${l.lost})`).join(' · ') }))
          : h('div', { class: 'lever' }, h('span', { class: 'tiny mono faint', text: 'nothing engine-specific left to fix' })),
      ),
    ),
  );

  const spread = Math.round((Math.max(...engines.map((e) => e.score)) - Math.min(...engines.map((e) => e.score))) * 10) / 10;
  const blocked = engines.filter((e) => e.gate.capped);
  const best = [...engines].sort((a, b) => b.score - a.score)[0];
  const worst = [...engines].sort((a, b) => a.score - b.score)[0];
  $('#engine-note').textContent = `spread ${spread} pts`;
  $('#engine-summary').textContent = blocked.length
    ? `${blocked.map((e) => `${e.short}: ${e.gate.crawler} is blocked`).join('; ')}. Those scores are capped — the page cannot be retrieved by that engine at all, whatever the HTML says.`
    : `Each engine is scored only on the checks it is documented or measured to use, so the scores diverge where the engines actually differ: strongest here is ${best.name} (${best.score}), weakest ${worst.name} (${worst.score}). A spread of ${spread} points is the room engine-specific work has on this page.`;
}

function renderQueries(report) {
  const q = report.queries;
  const list = $('#query-list');
  if (!q || !q.queries.length) {
    list.replaceChildren();
    return;
  }
  list.replaceChildren(
    ...q.queries.map((row) =>
      h('div', { class: 'qrow' },
        h('div', { class: 'q' },
          h('span', { class: 'qt', text: row.query }),
          h('span', { class: `tag ${row.score >= 70 ? 'search' : row.score >= 40 ? 'user' : 'training'}`, text: row.intentLabel })),
        h('div', { class: 'track', role: 'img', 'aria-label': `${row.query}: ${row.score} percent match` },
          h('i', { class: bandClass(row.score), style: `width:${Math.max(2, row.score)}%` })),
        h('div', { class: 'qmeta' },
          h('span', { text: `${row.score}% match` }),
          row.answeredBy ? h('span', { text: `answered under “${row.answeredBy.heading}”` }) : h('span', { text: 'no section answers it' }),
          row.missing.length ? h('span', { text: `missing words: ${row.missing.join(', ')}` }) : null,
        ),
        row.answeredBy && row.answeredBy.excerpt
          ? h('details', {}, h('summary', { text: 'best matching passage' }), h('p', { class: 'small dim', text: row.answeredBy.excerpt }))
          : null,
      ),
    ),
  );

  const signals = $('#query-signals');
  signals.replaceChildren(
    ...(q.signals.length
      ? q.signals.map((x) => h('span', { class: 'chip', text: x }))
      : [h('span', { class: 'chip', text: 'none detected' })]),
  );

  const gaps = $('#query-gaps');
  gaps.replaceChildren(
    ...(q.gaps.length
      ? q.gaps.map((g) =>
          h('div', { class: 'gap' },
            h('b', { text: `${g.label} gap` }),
            h('span', { class: 'small dim', text: ` — “${g.query}” scores ${g.score}%. ` }),
            h('span', { class: 'small', text: g.add })),
        )
      : [h('p', { class: 'small dim', style: 'margin:0', text: 'Every generated intent has the evidence it needs.' })]),
  );
}

function renderControls(report) {
  const c = report.controls || {};
  const on = (v) => (v ? 'set' : 'unset');
  const rows = [
    ['noarchive', on(c.noarchive), 'Bing: prevents the content being used in Copilot answers. Google: keeps a cached copy out of results.'],
    ['nocache', on(c.nocache), 'Bing: citation limited to URL, title and snippet — no quoted passages.'],
    ['nosnippet', on(c.nosnippet), 'Removes the text snippet, and Google also stops using the page as a direct input for AI Overviews.'],
    ['max-snippet', c.maxSnippet === null || c.maxSnippet === undefined ? 'unset' : String(c.maxSnippet), 'Character limit on the snippet an engine may show. 0 is a full stop.'],
    ['Bing ai-grounding', c.aiGrounding || 'unset', 'Page-level only (2026). disallow keeps Copilot/Web IQ out while leaving classic Bing.'],
    ['Bing ai-training', c.aiTraining || 'unset', 'Page-level training preference; robots.txt has a separate __usage_ai-training token.'],
    ['Google-Extended', c.googleExtended === null || c.googleExtended === undefined ? 'unknown' : c.googleExtended ? 'allowed' : 'blocked', 'Gemini training/grounding token in robots.txt. Google states it does not affect Search inclusion.'],
    ['data-snippet', c.dataSnippetMarkup ? `${c.dataSnippetMarkup} element(s)` : 'none', 'Marks the exact text Bing should treat as citable.'],
    ['Search Console AI opt-out', 'not visible from outside', 'Per-property setting. If it is excluded there, no on-page change brings the page back.'],
  ];
  $('#controls-body').replaceChildren(
    ...rows.map(([name, state, meaning]) =>
      h('tr', {},
        h('td', { class: 'ua', text: name }),
        h('td', { class: 'ua' },
          h('span', { class: `tag ${/blocked|set$/.test(state) && name !== 'Google-Extended' ? 'training' : ''}`, text: state })),
        h('td', { class: 'impact', text: meaning }),
      ),
    ),
  );
}

const PILLAR_ORDER = [
  ['crawl', 'Crawl access'],
  ['seo', 'SEO foundation'],
  ['aeo', 'AEO — answer readiness'],
  ['geo', 'GEO — generative visibility'],
];

function statusWord(status) {
  return { pass: 'pass', warn: 'warn', fail: 'fail', na: 'n/a' }[status] || status;
}

function renderChecks(report) {
  const container = $('#check-groups');
  const groups = PILLAR_ORDER.map(([id, label]) => {
    const checks = report.checks.filter((c) => c.pillar === id);
    const failed = checks.filter((c) => c.status === 'fail' || c.status === 'warn').length;

    const rows = checks.map((c) =>
      h('div', { class: `check ${c.status}`, dataset: { status: c.status, pillar: c.pillar } },
        h('div', { class: 'badge', text: statusWord(c.status) }),
        h('div', { class: 'label', text: c.label }),
        h('div', { class: 'pts', text: `${c.earned}/${c.points}` }),
        h('details', {},
          h('summary', { text: c.evidence.length > 1 ? `evidence (${c.evidence.length})` : 'evidence' }),
          h('ul', { class: 'evidence' }, c.evidence.map((e) => h('li', { text: e }))),
          c.fix ? h('div', { class: 'fixline', text: `Fix: ${c.fix}` }) : null,
          h('div', { class: 'meta' },
            h('span', { class: `conf ${c.strength}`, text: `evidence: ${c.strength === 'google-null' ? 'google says it does not matter' : c.strength}` }),
            ...(c.sources || []).map((s) =>
              s.url ? h('a', { class: 'conf', href: s.url, target: '_blank', rel: 'noopener noreferrer', text: shorten(s.label) }) : h('span', { class: 'conf', text: shorten(s.label) }),
            ),
          ),
        ),
      ),
    );

    const node = h('details', { class: 'check-group', open: true },
      h('summary', {}, label, h('span', { class: 'count', text: `${checks.length} checks · ${failed} to fix` })),
      ...rows,
    );
    node.dataset.pillar = id;
    return node;
  });
  container.replaceChildren(...groups);
  applyFilter(currentFilter);
}

function shorten(label) {
  const clean = String(label).replace(/\s*\(.*?\)\s*/g, ' ').trim();
  return clean.length > 62 ? `${clean.slice(0, 60)}…` : clean;
}

function applyFilter(filter) {
  currentFilter = filter;
  document.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.style.color = btn.dataset.filter === filter ? 'var(--lime)' : '';
    btn.style.borderColor = btn.dataset.filter === filter ? 'var(--lime-dim)' : '';
  });
  document.querySelectorAll('.check').forEach((row) => {
    const { status, pillar } = row.dataset;
    let visible = true;
    if (filter === 'fail') visible = status === 'fail';
    else if (filter === 'warn') visible = status === 'warn';
    else if (['crawl', 'seo', 'aeo', 'geo'].includes(filter)) visible = pillar === filter;
    row.classList.toggle('hidden', !visible);
  });
  document.querySelectorAll('.check-group').forEach((group) => {
    const visible = [...group.querySelectorAll('.check')].some((c) => !c.classList.contains('hidden'));
    group.classList.toggle('hidden', !visible);
  });
}

function renderData(report) {
  const c = report.content;
  const s = report.signals;
  const cells = [
    ['Words', c.words],
    ['H1 / H2 / H3', `${c.headings.h1} / ${c.headings.h2} / ${c.headings.h3}`],
    ['Stats per 500w', s.statsPer500],
    ['Outbound sources', s.citations],
    ['Quotations', s.quotes],
    ['Tables / lists', `${s.tables} / ${s.lists}`],
    ['Question headings', s.questionHeadings],
    ['Quotable passages', s.citationReadyPassages],
    ['Chunk readability', `${s.chunkScore}%`],
    ['Avg sentence', `${s.avgSentenceWords}w`],
    ['Author', c.author ? c.author.name : '—'],
    ['Published', c.dates.published || '—'],
    ['Modified', c.dates.modified || '—'],
    ['Newest date', c.dates.newest ? `${c.dates.newest.raw} (${c.dates.newest.ageDays}d)` : '—'],
    ['JSON-LD types', c.jsonLdTypes.length ? c.jsonLdTypes.slice(0, 6).join(', ') : '—'],
    ['llms.txt', report.llmsTxt.status === 200 ? `${report.llmsTxt.links} links` : String(report.llmsTxt.status)],
    ['Sitemap', report.sitemap.status === 200 ? `${report.sitemap.urlCount ?? '?'} urls` : String(report.sitemap.status)],
    ['Page weight', (report.checks.find((x) => x.id === 'page-experience') || { evidence: [] }).evidence[0] || '—'],
  ];
  $('#data-grid').replaceChildren(
    ...cells.map(([k, v]) => h('div', { class: 'cell' }, h('div', { class: 'k', text: k }), h('div', { class: 'v', text: String(v) }))),
  );
}

/* ------------------------------------------------------------------ actions */

form.addEventListener('submit', (event) => {
  event.preventDefault();
  runAudit(input.value);
});

document.querySelectorAll('[data-fill]').forEach((btn) => {
  btn.addEventListener('click', () => {
    input.value = btn.dataset.fill;
    runAudit(btn.dataset.fill);
  });
});

document.addEventListener('click', (event) => {
  const filterBtn = event.target.closest('[data-filter]');
  if (filterBtn) applyFilter(filterBtn.dataset.filter);
});

$('#rescan').addEventListener('click', () => {
  if (currentReport) runAudit(currentReport.url);
});

$('#download-json').addEventListener('click', () => {
  if (!currentReport) return;
  const blob = new Blob([JSON.stringify(currentReport, null, 2)], { type: 'application/json' });
  const link = h('a', { href: URL.createObjectURL(blob), download: `aeo-audit-${currentReport.host.replace(/[^a-z0-9.-]/gi, '')}.json` });
  document.body.append(link);
  link.click();
  link.remove();
});

$('#copy-md').addEventListener('click', async (event) => {
  if (!currentReport) return;
  const button = event.currentTarget;
  const original = button.textContent;
  try {
    const response = await fetch(`/api/audit?url=${encodeURIComponent(currentReport.url)}&format=md`);
    const markdown = await response.text();
    await navigator.clipboard.writeText(markdown);
    button.textContent = 'Copied ✓';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => {
    button.textContent = original;
  }, 1800);
});

/* boot: shareable URL */
const initial = new URL(location.href).searchParams.get('url');
if (initial) {
  input.value = initial;
  runAudit(initial);
}
