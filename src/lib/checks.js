/**
 * The check catalogue.
 *
 * Every check carries: a pillar, a point value, the measured evidence, the fix,
 * an evidence-strength badge, and the sources behind it. Point values are not
 * arbitrary: checks with replicated or Google-documented evidence carry the weight,
 * contested ones carry little, and the ones Google explicitly calls unnecessary
 * carry almost none (they are still reported, because readers ask about them).
 */
import { countWordsMixed } from './html.js';
import { agentIsNamed, CRAWLERS, DEPRECATED_AGENTS } from './robots.js';

export const SOURCES = {
  googleAI: {
    label: 'Google Search Central — Optimizing your website for generative AI features (first published 2026-05-15, updated 2026-07-10)',
    url: 'https://developers.google.com/search/docs/appearance/ai-features',
  },
  googleSnippet: {
    label: 'Google Search Central — Meta robots / nosnippet, data-nosnippet, max-snippet',
    url: 'https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag',
  },
  googleRobots: {
    label: 'Google Search Central — robots.txt specifications',
    url: 'https://developers.google.com/search/docs/crawling-indexing/robots/intro',
  },
  geoPaper: {
    label: 'Aggarwal et al., GEO: Generative Engine Optimization (KDD 2024, arXiv 2311.09735)',
    url: 'https://arxiv.org/abs/2311.09735',
  },
  stanford: {
    label: 'Liu, Zhang & Liang, Evaluating Verifiability in Generative Search Engines (EMNLP 2023 Findings)',
    url: 'https://arxiv.org/abs/2304.09848',
  },
  geo16: {
    label: 'Kumar et al., GEO-16: audit framework for AI citation (arXiv 2509.10762)',
    url: 'https://arxiv.org/abs/2509.10762',
  },
  toronto: {
    label: 'Chen & Koudas, What Drives AI Citations? (University of Toronto, 2026)',
    url: 'https://arxiv.org/abs/2610.15033',
  },
  sistrix: { label: 'SISTRIX matched-pair study, 96,418 URLs / 17,380 domains (Q2 2026)' },
  airops: { label: 'AirOps, From Retrieved to Cited — 7,500 prompts / 217,508 pages (2026)' },
  ahrefsDates: { label: 'Ahrefs — 17M citation dates, freshness analysis (2026)' },
  ahrefsSchema: { label: 'Ahrefs — schema markup A/B, 1,885 pages vs 4,000 controls (2026)' },
  ahrefsLlms: { label: 'Ahrefs — 137,210 domains, llms.txt request data (2026)' },
  tj: { label: 'TJ Digital — 193,507 AI answers / 943,673 citations (Aug–Oct 2026)' },
  pew: {
    label: 'Pew Research Center — 900 US adults, 68,879 Google searches, March 2025',
    url: 'https://www.pewresearch.org/short-reads/2025/07/22/google-users-are-less-likely-to-click-on-links-when-an-ai-summary-appears-in-the-results/',
  },
  cloudflare: {
    label: 'Cloudflare — crawl-to-refer ratios for AI crawlers',
    url: 'https://blog.cloudflare.com/crawlers-click-ai-bots-training',
  },
  llmsSpec: { label: 'llmstxt.org — the llms.txt proposal (Jeremy Howard, Sept 2024)', url: 'https://llmstxt.org/' },
  rfc9309: { label: 'RFC 9309 — Robots Exclusion Protocol', url: 'https://www.rfc-editor.org/rfc/rfc9309' },
  bingGuidelines: {
    label: 'Bing Webmaster Guidelines, rewritten February 2026 (covers Bing search, Copilot and the grounding API)',
    url: 'https://www.bing.com/webmasters/help/webmasters-guidelines-30fba23a',
  },
  bingAI: {
    label: 'Bing Webmaster tools — AI Performance report and the 2026 AI preference controls (grounding vs training)',
    url: 'https://blogs.bing.com/webmaster',
  },
  lostMiddle: {
    label: 'Liu, Zhang & Liang, Lost in the Middle: How Language Models Use Long Contexts (TACL 2024, arXiv 2307.03172)',
    url: 'https://arxiv.org/abs/2307.03172',
  },
  openaiBots: { label: 'OpenAI — Overview of OpenAI crawlers (2026)', url: 'https://platform.openai.com/docs/bots' },
  anthropicBots: {
    label: 'Anthropic — Crawler documentation and bots.json (2026)',
    url: 'https://support.claude.com/en/articles/8896518',
  },
};

export const PILLARS = {
  crawl: { id: 'crawl', label: 'Crawl access', weight: 0.2, blurb: 'Can search and AI crawlers fetch, index and quote the page at all?' },
  seo: { id: 'seo', label: 'SEO foundation', weight: 0.3, blurb: 'Classic ranking signals. Retrieval still gates every AI citation.' },
  aeo: { id: 'aeo', label: 'AEO — answer readiness', weight: 0.22, blurb: 'Can a machine lift one clean, correct answer out of the page?' },
  geo: { id: 'geo', label: 'GEO — generative visibility', weight: 0.28, blurb: 'Evidence density, attribution and freshness: the things engines quote.' },
};

const clamp = (n) => Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0));
const r3 = (n) => Math.round(n * 1000) / 1000;

function statusFor(score, override) {
  if (override) return override;
  if (score >= 0.85) return 'pass';
  if (score >= 0.45) return 'warn';
  return 'fail';
}

function mk(spec) {
  const score = clamp(spec.score);
  return {
    id: spec.id,
    pillar: spec.pillar,
    label: spec.label,
    points: spec.points,
    earned: r3(spec.points * score),
    score: r3(score),
    status: statusFor(score, spec.status),
    weight: spec.weight || spec.points,
    evidence: (spec.evidence || []).filter(Boolean),
    fix: spec.fix || null,
    strength: spec.strength || 'strong',
    sources: spec.sources || [],
    measured: spec.measured || null,
  };
}

export function buildChecks({ doc, metrics, crawl, url }) {
  const checks = [];
  const h = crawl.headers || {};
  const robotsText = crawl.robots.exists ? (crawl.robots.parsed.raw || '') : '';
  const noindexMeta = findRobotsDirective(doc, 'noindex');
  const noindexHeader = /noindex|none/i.test(h['x-robots-tag'] || '');
  const nosnippet = [...findRobotsDirective(doc, 'nosnippet'), ...(/(?:^|,)\s*(nosnippet)/i.test(h['x-robots-tag'] || '') ? ['X-Robots-Tag: nosnippet'] : [])];
  const maxSnippetZero = /max-snippet\s*:\s*0\b/i.test(`${h['x-robots-tag'] || ''} ${(doc.metaByName('robots') || '')}`);

  // ---------------------------------------------------------------- crawl access
  checks.push(mk({
    id: 'http-status',
    pillar: 'crawl',
    label: 'Page returns a usable HTTP status',
    points: 8,
    score: crawl.page.status === 200 ? 1 : crawl.page.status >= 200 && crawl.page.status < 300 ? 0.8 : crawl.page.status === 403 || crawl.page.status === 429 ? 0.15 : 0,
    evidence: [
      `HTTP ${crawl.page.status}`,
      crawl.page.redirects.length ? `Redirect chain: ${crawl.page.redirects.map((r) => `${r.status} → ${r.location || ''}`).join(' | ')}` : 'No redirects',
      `Fetched in ${crawl.page.elapsedMs} ms, ${Math.round((crawl.page.bytes || 0) / 1024)} KB of HTML`,
    ],
    fix: crawl.page.status === 200 ? null : 'A crawler can only quote a page it can load. Fix the status code, then verify with Google Search Console → URL Inspection.',
    sources: [SOURCES.googleAI],
  }));

  const searchAccess = crawl.crawlerAccess.filter((c) => ['Googlebot', 'Bingbot', 'Applebot'].includes(c.ua));
  const searchAllowed = searchAccess.filter((c) => c.allowed).length;
  checks.push(mk({
    id: 'search-crawler-access',
    pillar: 'crawl',
    label: 'Search crawlers are allowed in robots.txt',
    points: 10,
    score: searchAccess.length ? searchAllowScore(searchAccess) : 1,
    evidence: searchAccess.map((c) => `${c.ua}: ${c.allowed ? 'allowed' : 'blocked'} — ${c.reason}`),
    fix: searchAllowed === searchAccess.length ? null : 'Unblock Googlebot/Bingbot. Google states robots.txt for Googlebot is the only control for Search, and AI Overviews and AI Mode are part of Search.',
    sources: [SOURCES.googleAI, SOURCES.googleRobots],
  }));

  const retrieval = crawl.crawlerAccess.filter((c) => ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot'].includes(c.ua));
  const retrievalAllowed = retrieval.filter((c) => c.allowed).length;
  checks.push(mk({
    id: 'ai-retrieval-access',
    pillar: 'crawl',
    label: 'AI retrieval crawlers are allowed (ChatGPT, Claude, Perplexity search)',
    points: 9,
    score: retrieval.length ? retrievalAllowed / retrieval.length : 1,
    evidence: retrieval.map((c) => `${c.ua}: ${c.allowed ? 'allowed' : 'blocked'} — ${c.reason}`),
    fix: retrievalAllowed === retrieval.length
      ? null
      : 'These are the crawlers that surface and cite you in AI answers. Training crawlers (GPTBot, ClaudeBot, CCBot, Google-Extended) are a separate business decision; blocking them costs you nothing in search visibility.',
    sources: [SOURCES.googleAI, SOURCES.cloudflare],
    strength: 'strong',
  }));

  checks.push(mk({
    id: 'indexable',
    pillar: 'crawl',
    label: 'Page is indexable',
    points: 10,
    score: noindexMeta.length || noindexHeader ? 0 : 1,
    evidence: [
      noindexMeta.length || noindexHeader ? `noindex found: ${[...noindexMeta, noindexHeader ? 'X-Robots-Tag' : null].filter(Boolean).join(', ')}` : 'No noindex in meta robots or X-Robots-Tag',
      doc.metaByName('robots') || (h['x-robots-tag'] ? `X-Robots-Tag: ${h['x-robots-tag']}` : 'No robot directives at all'),
    ],
    fix: noindexMeta.length || noindexHeader ? 'Remove the noindex directive. An unindexed page cannot appear in AI Overviews or AI Mode, let alone be cited.' : null,
    sources: [SOURCES.googleAI],
  }));

  checks.push(mk({
    id: 'snippet-eligible',
    pillar: 'crawl',
    label: 'Snippet-eligible (AI features can use the text)',
    points: 7,
    score: nosnippet.length || maxSnippetZero ? 0.1 : 1,
    evidence: [
      nosnippet.length || maxSnippetZero ? `Restriction found: ${[...nosnippet, maxSnippetZero ? 'max-snippet:0' : null].filter(Boolean).join(', ')}` : 'No nosnippet, data-nosnippet or max-snippet limits',
      'Google: a page must be “eligible to be shown in Google Search with a snippet” to appear in AI Overviews or AI Mode',
    ],
    fix: nosnippet.length || maxSnippetZero ? 'Lift the snippet restriction. Google’s docs say nosnippet also prevents the content being used as a direct input for AI Overviews and AI Mode.' : null,
    sources: [SOURCES.googleAI, SOURCES.googleSnippet],
  }));

  // Bing/Copilot permission surface. Microsoft's February 2026 guidelines make this the
  // difference between "eligible for Copilot answers" and "eligible to be a blue link".
  const ac = doc.aiControls || {};
  const xRobots = String(h['x-robots-tag'] || '');
  const hardBingBlocks = [
    ac.noarchive || /noarchive/i.test(xRobots) ? 'noarchive' : null,
    ac.aiGrounding === 'disallow' ? 'Bingbot ai-grounding: disallow' : null,
  ].filter(Boolean);
  const softBingLimits = [
    ac.nocache || /nocache/i.test(xRobots) ? 'nocache' : null,
    ac.nosnippet ? 'nosnippet' : null,
    ac.unavailableAfter ? 'unavailable_after' : null,
    ac.maxSnippet === 0 ? 'max-snippet: 0' : null,
  ].filter(Boolean);
  checks.push(mk({
    id: 'copilot-controls',
    pillar: 'crawl',
    label: 'Copilot / grounding permissions are open',
    points: 6,
    score: hardBingBlocks.length ? 0 : softBingLimits.length ? 0.45 : 1,
    evidence: [
      hardBingBlocks.length
        ? `Hard block found: ${hardBingBlocks.join(', ')} — Bing documents NOARCHIVE as preventing content being used in Copilot answers`
        : 'No NOARCHIVE and no ai-grounding: disallow',
      softBingLimits.length ? `Soft limit found: ${softBingLimits.join(', ')} — citation is limited to URL, title and snippet` : 'No NOCACHE, NOSNIPPET or unavailable_after',
      ac.aiGrounding === 'unset' && ac.aiTraining === 'unset'
        ? 'No page-level AI preference set — Microsoft’s default is to allow both grounding and training'
        : `Page-level AI preference: grounding ${ac.aiGrounding}, training ${ac.aiTraining}`,
      ac.dataSnippetMarkup ? `${ac.dataSnippetMarkup} data-snippet attribute(s) mark citable text` : 'No data-snippet markup (Bing supports it since 2025-10-15; it marks the passage Copilot should quote)',
    ],
    fix: hardBingBlocks.length
      ? 'Remove NOARCHIVE (and any ai-grounding: disallow) if you want the page quoted in Copilot. Keep them if you genuinely want out — but then stop paying for GEO work on this URL.'
      : softBingLimits.length
        ? 'NOCACHE/NOSNIPPET still allow a citation, just a thin one. If you want richer quotes, drop them — and note Microsoft retires them as AI preferences after 2027-03-01.'
        : null,
    sources: [SOURCES.bingGuidelines, SOURCES.bingAI, SOURCES.googleSnippet],
    strength: 'strong',
  }));

  // Whether the operator actually made a decision about the retrieval crawlers, or whether
  // everything falls through to a wildcard that may or may not be what they think it is.
  const searchBotNames = CRAWLERS.filter((c) => c.purpose === 'search').map((c) => c.ua);
  const namedBots = searchBotNames.filter((ua) => agentIsNamed(crawl.robots.parsed, ua));
  const deprecatedInUse = DEPRECATED_AGENTS.filter((d) => agentIsNamed(crawl.robots.parsed, d.token));
  checks.push(mk({
    id: 'crawler-policy-explicit',
    pillar: 'crawl',
    label: 'robots.txt names the retrieval crawlers explicitly',
    points: 4,
    score: !crawl.robots.exists ? 0.7 : deprecatedInUse.length ? 0.4 : namedBots.length >= 2 ? 1 : namedBots.length === 1 ? 0.8 : 0.5,
    evidence: [
      namedBots.length ? `Named: ${namedBots.join(', ')}` : 'No retrieval crawler named; only wildcard rules or none',
      deprecatedInUse.length ? `Retired token(s) in use: ${deprecatedInUse.map((d) => `${d.token} → ${d.replaced}`).join(', ')}` : null,
      `${searchBotNames.length} retrieval tokens checked: ${searchBotNames.slice(0, 8).join(', ')}…`,
    ],
    fix: deprecatedInUse.length
      ? `${deprecatedInUse.map((d) => d.note).join(' ')} Replace the retired token with ${deprecatedInUse.map((d) => d.replaced).join('/')}.`
      : namedBots.length >= 2
        ? null
        : 'Name the crawlers you actually mean (OAI-SearchBot, Claude-SearchBot, PerplexityBot, Bingbot) instead of relying on a wildcard. A wildcard is a decision you did not make.',
    sources: [SOURCES.openaiBots, SOURCES.anthropicBots, SOURCES.rfc9309],
    strength: 'strong',
  }));

  const canonical = doc.canonical;
  const canonicalHost = safeHost(canonical);
  const pageHost = safeHost(url);
  const canonicalOk = canonical && canonicalHost && canonicalHost === pageHost;
  checks.push(mk({
    id: 'canonical',
    pillar: 'crawl',
    label: 'Canonical points at this page',
    points: 6,
    score: !canonical ? 0.5 : canonicalOk ? 1 : 0.25,
    evidence: [
      canonical ? `rel=canonical → ${canonical}` : 'No rel=canonical',
      canonical && !canonicalOk ? `Canonical host (${canonicalHost}) differs from the audited host (${pageHost})` : null,
    ],
    fix: !canonical
      ? 'Add a self-referencing <link rel="canonical">. Without it, parameterised and print URLs can dilute the page that engines cite.'
      : canonicalOk ? null : 'Point the canonical at the URL you actually want cited, or remove it.',
    sources: [SOURCES.googleAI],
    strength: 'mixed',
  }));

  const textAvailable = metrics.words;
  const jsHeavy = doc.perf.scripts > 8 || doc.perf.inlineScriptBytes > 60000;
  checks.push(mk({
    id: 'text-in-html',
    pillar: 'crawl',
    label: 'Content is in the HTML, not only in JavaScript',
    points: 11,
    score: textAvailable >= 300 ? 1 : textAvailable >= 150 ? 0.6 : textAvailable >= 60 ? 0.3 : jsHeavy ? 0.05 : 0.2,
    evidence: [
      `${textAvailable} readable words in the fetched HTML`,
      `${doc.perf.scripts} script tags, ${Math.round(doc.perf.inlineScriptBytes / 1024)} KB inline JS`,
      crawl.challengeDetected ? 'The response looks like a bot challenge, not the page' : null,
    ],
    fix: textAvailable >= 300
      ? null
      : 'Google can process JavaScript, but retrieval for AI answers is far more reliable on server-rendered text. If the body of this page is client-rendered, ship it as HTML.',
    sources: [SOURCES.googleAI, SOURCES.geo16],
  }));

  const broadBlock = /^disallow:\s*\/\s*$/im.test(robotsText) && !/^user-agent:\s*(googlebot|bingbot)/im.test(robotsText);
  checks.push(mk({
    id: 'robots-txt',
    pillar: 'crawl',
    label: 'robots.txt exists and is not a blanket block',
    points: 5,
    score: !crawl.robots.exists ? 0.6 : broadBlock ? 0.1 : 1,
    evidence: [
      crawl.robots.exists ? `robots.txt: ${crawl.robots.status}, ${crawl.robots.bytes} bytes, ${crawl.robots.parsed.groups.length} user-agent groups` : `robots.txt: ${crawl.robots.status === 404 ? 'not found (all crawlers allowed)' : `status ${crawl.robots.status}`}`,
      crawl.robots.parsed.contentSignals.length ? `Content-Signal header lines found: ${crawl.robots.parsed.contentSignals.join(' / ')} — no crawler has confirmed reading this; it does not block anything` : null,
      crawl.robots.parsed.unknown.length ? `Unrecognised directives ignored by crawlers: ${crawl.robots.parsed.unknown.join(', ')}` : null,
    ],
    fix: broadBlock ? 'A site-wide Disallow: / removes the whole site from search and from AI answers.' : null,
    sources: [SOURCES.rfc9309, SOURCES.googleRobots],
    strength: 'strong',
  }));

  checks.push(mk({
    id: 'sitemap',
    pillar: 'crawl',
    label: 'XML sitemap declared and reachable',
    points: 5,
    score: crawl.sitemap.status === 200 ? (crawl.sitemap.declared ? 1 : 0.8) : crawl.sitemap.declared ? 0.4 : 0.3,
    evidence: [
      crawl.sitemap.declared ? `Declared in robots.txt: ${crawl.sitemap.url}` : crawl.sitemap.url ? `Probed ${crawl.sitemap.url}: ${crawl.sitemap.status}` : 'No sitemap found',
      crawl.sitemap.urlCount !== null ? `${crawl.sitemap.urlCount} URLs listed` : null,
      crawl.sitemap.lastmod ? `Newest lastmod: ${crawl.sitemap.lastmod}` : null,
    ],
    fix: crawl.sitemap.status === 200 ? null : 'Publish /sitemap.xml and declare it in robots.txt. It is how new URLs get discovered without waiting for a link.',
    sources: [SOURCES.googleRobots],
  }));

  checks.push(mk({
    id: 'https-hsts',
    pillar: 'crawl',
    label: 'HTTPS with HSTS',
    points: 4,
    score: url.startsWith('https://') ? (h['strict-transport-security'] ? 1 : 0.65) : 0,
    evidence: [
      url.startsWith('https://') ? 'Served over HTTPS' : 'Not HTTPS',
      h['strict-transport-security'] ? `Strict-Transport-Security: ${String(h['strict-transport-security']).slice(0, 60)}` : 'No Strict-Transport-Security header',
      h.server ? `Server: ${h.server}` : null,
      h['cf-ray'] ? 'Served through Cloudflare' : null,
    ],
    fix: !url.startsWith('https://') ? 'Serve over HTTPS.' : h['strict-transport-security'] ? null : 'Add a Strict-Transport-Security header (start with a short max-age).',
    sources: [SOURCES.googleAI],
    strength: 'mixed',
  }));

  // ------------------------------------------------------------------- SEO
  const title = doc.title || '';
  const titleWords = countWordsMixed(title);
  checks.push(mk({
    id: 'title',
    pillar: 'seo',
    label: 'Title tag is present, specific and the right length',
    points: 12,
    score: !title ? 0 : title.length < 15 ? 0.35 : title.length <= 65 && titleWords >= 3 ? 1 : title.length <= 75 ? 0.75 : 0.5,
    evidence: [
      title ? `“${title}”` : 'No <title>',
      `${title.length} characters, ${titleWords} words`,
      /[|\u2013\u2014-]/.test(title) ? 'Uses a separator (brand or qualifier present)' : null,
    ],
    fix: !title || title.length > 65 || titleWords < 3
      ? 'Write a title that names the thing and the qualifier a person would type — 50–60 characters. Cited pages’ titles match the prompt far more closely than uncited ones (Ahrefs: 0.602 vs 0.484 similarity).'
      : null,
    sources: [SOURCES.googleAI, SOURCES.airops],
    measured: { length: title.length },
  }));

  const description = doc.metaByName('description') || '';
  checks.push(mk({
    id: 'meta-description',
    pillar: 'seo',
    label: 'Meta description exists and is sized for a snippet',
    points: 9,
    score: !description ? 0.1 : description.length < 60 ? 0.5 : description.length <= 165 ? 1 : 0.6,
    evidence: [description ? `${description.length} characters` : 'No meta description', description.slice(0, 180) || null],
    fix: !description || description.length < 60 || description.length > 165
      ? 'Write a 120–158 character description that states the answer, not a teaser. Google rewrites it often, but it is also what most chat surfaces show as the one-line summary.'
      : null,
    sources: [SOURCES.googleAI],
    strength: 'mixed',
  }));

  const h1Count = doc.h1s.length;
  checks.push(mk({
    id: 'h1',
    pillar: 'seo',
    label: 'Exactly one H1 that names the topic',
    points: 9,
    score: h1Count === 1 ? (countWordsMixed(doc.h1s[0].text) >= 2 ? 1 : 0.7) : h1Count === 0 ? 0.15 : 0.55,
    evidence: [`${h1Count} H1 element(s)`, doc.h1s.slice(0, 3).map((x) => `“${x.text}”`).join(' · ') || null],
    fix: h1Count === 1 ? null : 'Use a single H1 that states the subject in plain words. Multiple H1s are not fatal, but they blur what the document is about.',
    sources: [SOURCES.geo16],
    strength: 'mixed',
  }));

  const h2s = doc.headings.filter((x) => x.level === 2);
  const skips = headingSkips(doc.headings);
  checks.push(mk({
    id: 'heading-structure',
    pillar: 'seo',
    label: 'Heading hierarchy is complete',
    points: 9,
    score: h2s.length >= 4 && skips === 0 ? 1 : h2s.length >= 2 && skips <= 1 ? 0.65 : h2s.length >= 1 ? 0.4 : 0.1,
    evidence: [
      `${doc.headings.length} headings: ${['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((t, i) => `${t}:${doc.headings.filter((x) => x.level === i + 1).length}`).join(' ')}`,
      skips ? `${skips} level skip(s) (e.g. H2 → H4)` : 'No level skips',
    ],
    fix: h2s.length >= 4 && skips === 0 ? null : 'Give each sub-question its own H2 and nest supporting detail as H3. Matched-pair data: pages with five or more H2s are cited about 1.6× more often.',
    sources: [SOURCES.sistrix, SOURCES.geo16],
  }));

  const mainWords = doc.mainWordCount || metrics.words;
  checks.push(mk({
    id: 'content-depth',
    pillar: 'seo',
    label: 'Enough substance to answer the question',
    points: 7,
    score: mainWords >= 700 ? 1 : mainWords >= 400 ? 0.8 : mainWords >= 250 ? 0.55 : mainWords >= 120 ? 0.3 : 0.1,
    evidence: [`~${mainWords} words of main content`, `${metrics.paragraphs} text blocks`],
    fix: mainWords >= 400 ? null : 'Length is not a ranking factor by itself (Ahrefs measured a 0.04 correlation between word count and AI Overview citation), but an answer with nothing in it cannot be quoted. Add the specifics a person would need.',
    sources: [SOURCES.ahrefsDates, SOURCES.googleAI],
    strength: 'mixed',
  }));

  const internal = doc.anchors.filter((a) => !a.external && a.url && !/^#/.test(a.href));
  const descriptiveAnchors = internal.filter((a) => a.text && countWordsMixed(a.text) >= 2);
  checks.push(mk({
    id: 'internal-links',
    pillar: 'seo',
    label: 'Internal links with descriptive anchors',
    points: 8,
    score: internal.length >= 10 && descriptiveAnchors.length >= 5 ? 1 : internal.length >= 4 ? 0.6 : internal.length >= 1 ? 0.35 : 0.1,
    evidence: [`${internal.length} internal links`, `${descriptiveAnchors.length} with 2+ word anchors`],
    fix: internal.length >= 10 ? null : 'Link related pages by name (“pricing”, “the 2026 benchmark”), not “click here”. Internal links are how both crawlers and query fan-out find the rest of the topic.',
    sources: [SOURCES.googleAI],
  }));

  const decorativeOrDescribed = doc.images.filter(
    (i) => (typeof i.alt === 'string' && i.alt.trim().length > 0) || i.alt === '' || /presentation|aria-hidden/i.test(JSON.stringify(i)),
  ).length;
  const imgAlt = doc.images.length ? decorativeOrDescribed / doc.images.length : 1;
  checks.push(mk({
    id: 'image-alt',
    pillar: 'seo',
    label: 'Images carry alt text',
    points: 5,
    score: doc.images.length === 0 ? 1 : imgAlt >= 0.9 ? 1 : imgAlt >= 0.6 ? 0.6 : 0.25,
    evidence: [
      doc.images.length ? `${doc.images.length} images, ${doc.images.length - decorativeOrDescribed} with no alt attribute at all` : 'No <img> elements',
      doc.structure.figures ? `${doc.structure.figures} figure/figcaption pairs` : null,
    ],
    fix: imgAlt >= 0.9 ? null : 'Alt text is how a text-only reader (crawler or model) knows what the image showed. Describe the content, not the filename.',
    sources: [SOURCES.googleAI],
    strength: 'mixed',
  }));

  const jsonLdTypes = doc.jsonLd.types;
  const hasCoreSchema = jsonLdTypes.some((t) => ['article', 'newsarticle', 'blogposting', 'techarticle', 'product', 'faqpage', 'howto', 'website', 'organization', 'localbusiness', 'person', 'service'].includes(t));
  checks.push(mk({
    id: 'structured-data',
    pillar: 'seo',
    label: 'Structured data describes the page',
    points: 9,
    score: doc.jsonLd.blocks === 0 ? 0.05 : hasCoreSchema ? 1 : 0.6,
    evidence: [
      `${doc.jsonLd.blocks} JSON-LD block(s)`,
      jsonLdTypes.length ? `Types: ${jsonLdTypes.slice(0, 12).join(', ')}` : 'No recognised @type',
    ],
    fix: hasCoreSchema ? null : 'Add Article (or Product/Service) plus Person for the author and Organization for the publisher. Google says there is no AI-specific schema — this one earns rich results and disambiguates the entity.',
    sources: [SOURCES.googleAI, SOURCES.ahrefsSchema, SOURCES.geo16],
    strength: 'mixed',
  }));

  const mismatch = schemaMismatch(doc);
  checks.push(mk({
    id: 'schema-matches-text',
    pillar: 'seo',
    label: 'Structured data matches the visible text',
    points: 6,
    score: doc.jsonLd.blocks === 0 ? 0.5 : mismatch.length === 0 ? 1 : 0.4,
    evidence: [
      mismatch.length ? `Declared but not visible: ${mismatch.join(' · ')}` : 'Headline and author in markup appear in the page text',
      'Google lists this explicitly as a best practice for AI features',
    ],
    fix: mismatch.length ? 'Make the markup say what the page says. Google’s guidance is “make sure your structured data matches the visible text on the page”.' : null,
    sources: [SOURCES.googleAI],
  }));

  const technical = [
    doc.lang ? `lang="${doc.lang}"` : 'No lang attribute',
    doc.metaByName('viewport') ? 'viewport present' : 'No viewport meta',
    crawl.charset ? `charset: ${crawl.charset}` : 'No charset declaration',
  ];
  checks.push(mk({
    id: 'document-basics',
    pillar: 'seo',
    label: 'Language, viewport and encoding declared',
    points: 5,
    score: (doc.lang ? 0.4 : 0) + (doc.metaByName('viewport') ? 0.35 : 0) + (crawl.charset ? 0.25 : 0),
    evidence: technical,
    fix: doc.lang && doc.metaByName('viewport') ? null : 'Add lang="en" (or the correct code) to <html> and a viewport meta tag. Cheap, and it stops engines guessing at language.',
    sources: [SOURCES.geo16],
    strength: 'strong',
  }));

  const ogScore = (doc.openGraph.title ? 0.25 : 0) + (doc.openGraph.description ? 0.25 : 0) + (doc.openGraph.image ? 0.3 : 0) + (doc.twitter.card ? 0.2 : 0);
  checks.push(mk({
    id: 'social-cards',
    pillar: 'seo',
    label: 'Open Graph / Twitter card metadata',
    points: 5,
    score: ogScore,
    evidence: [
      doc.openGraph.title ? `og:title present` : 'No og:title',
      doc.openGraph.image ? 'og:image present' : 'No og:image',
      doc.twitter.card ? `twitter:card=${doc.twitter.card}` : 'No twitter:card',
    ],
    fix: ogScore >= 0.85 ? null : 'Add og:title, og:description, og:image and twitter:card. Many answer surfaces (and every chat app preview) fall back to these.',
    sources: [SOURCES.googleAI],
    strength: 'mixed',
  }));

  const perfScore = makePerf(doc);
  checks.push(mk({
    id: 'page-experience',
    pillar: 'seo',
    label: 'Page-weight and loading proxies',
    points: 8,
    score: perfScore.score,
    evidence: perfScore.evidence,
    fix: perfScore.score >= 0.85 ? null : 'Cut render-blocking scripts, lazy-load below-fold images and keep the HTML small. Page experience stays on Google’s list of fundamentals for AI features.',
    sources: [SOURCES.googleAI, SOURCES.geo16],
    strength: 'mixed',
  }));

  // Cloaking and prompt injection: text served to the crawler that a reader never sees.
  // Google has always treated hidden text as spam; from 2026 the same payload can also be
  // an attempt to steer the model that summarises the page.
  const hidden = doc.hidden || { elements: 0, words: 0, samples: [], injectionPhrases: [] };
  checks.push(mk({
    id: 'hidden-text',
    pillar: 'seo',
    label: 'No hidden text and no prompt injection',
    points: 6,
    score: hidden.injectionPhrases.length
      ? 0
      : (hidden.cssWords || 0) >= 60
        ? 0.2
        : hidden.words >= 300
          ? 0.55
          : hidden.words >= 120
            ? 0.75
            : 1,
    evidence: [
      hidden.elements
        ? `${hidden.elements} hidden prose block(s), ${hidden.words} words a reader cannot see (${hidden.samples.map((s) => s.reason).join(', ')})${(hidden.cssWords || 0) >= 60 ? ` — ${hidden.cssWords} words in CSS-hidden containers, which is the cloaking signature` : ''}`
        : 'No display:none / visibility:hidden / aria-hidden text blocks found',
      hidden.injectionPhrases.length ? `Instruction-like phrases: ${hidden.injectionPhrases.map((p) => `“${p}”`).join(', ')}` : 'No instruction-like phrases aimed at a model',
      hidden.samples[0] ? `Example: “${hidden.samples[0].text}”` : null,
    ],
    fix: hidden.injectionPhrases.length
      ? 'Remove the injected instructions. Bing’s 2026 guidelines list prompt injection among generative-answer penalties, next to cloaking and scaled content.'
      : hidden.words >= 40 || (hidden.cssWords || 0) >= 60
        ? 'Delete text that is hidden from readers. Either it is cloaking, or it is content you were not confident enough to show — both are worse than nothing.'
        : null,
    sources: [SOURCES.bingGuidelines, SOURCES.googleSnippet],
    strength: 'strong',
  }));

  const slug = slugCheck(url);
  checks.push(mk({
    id: 'url-quality',
    pillar: 'seo',
    label: 'URL is readable and stable',
    points: 4,
    score: slug.score,
    evidence: slug.evidence,
    fix: slug.score >= 0.85 ? null : 'Use a short, hyphenated, human-readable slug. Ahrefs measured natural-language slugs cited 89.8% of the time against 81.1% for the rest.',
    sources: [SOURCES.airops],
    strength: 'mixed',
  }));

  if (doc.hreflang.length) {
    const hasXDefault = doc.hreflang.some((x) => x.hreflang === 'x-default');
    checks.push(mk({
      id: 'hreflang',
      pillar: 'seo',
      label: 'hreflang set is complete',
      points: 4,
      score: hasXDefault ? 1 : 0.6,
      evidence: [`${doc.hreflang.length} hreflang links`, hasXDefault ? 'x-default present' : 'No x-default'],
      fix: hasXDefault ? null : 'Add an x-default hreflang entry so the locale-less visitor gets a defined page.',
      sources: [SOURCES.googleAI],
      strength: 'mixed',
    }));
  }

  // -------------------------------------------------------------------- AEO
  checks.push(mk({
    id: 'answer-first',
    pillar: 'aeo',
    label: 'The answer appears in the first paragraph',
    points: 12,
    score: metrics.directAnswer ? (metrics.introWords >= 25 && metrics.introWords <= 95 ? 1 : 0.8) : metrics.introWords >= 15 ? 0.35 : 0.1,
    evidence: [
      `Opening block: ${metrics.introWords} words`,
      metrics.intro ? `“${metrics.intro.slice(0, 190)}${metrics.intro.length > 190 ? '…' : ''}”` : 'No opening paragraph found in the HTML',
      metrics.definitionPattern ? 'Opens with a definition (“X is …”)' : null,
    ],
    fix: metrics.directAnswer
      ? null
      : 'Answer the heading in the first 40–60 words, then elaborate. Engines quote leading sentences; 44.2% of sampled LLM citations come from the first 30% of a page.',
    sources: [SOURCES.airops, SOURCES.sistrix],
  }));

  const placement = metrics.placement || { answerAt: null, firstScreenStats: 0, totalWords: 0 };
  const answerShare = placement.answerAt ? placement.answerAt.share : null;
  checks.push(mk({
    id: 'answer-placement',
    pillar: 'aeo',
    label: 'The first substantive claim sits near the top',
    points: 10,
    score:
      answerShare === null
        ? 0.2
        : Math.max(
            0,
            (answerShare <= 0.1 ? 1 : answerShare <= 0.2 ? 0.85 : answerShare <= 0.35 ? 0.6 : answerShare <= 0.5 ? 0.35 : 0.15) -
              (placement.firstScreenStats === 0 ? 0.1 : 0),
          ),
    evidence: [
      answerShare === null
        ? 'No paragraph carries a checkable claim'
        : `First substantive claim starts at word ${placement.answerAt.word} — ${Math.round(answerShare * 100)}% into ${placement.totalWords} words`,
      `${placement.firstScreenStats} quantified claim(s) in the first ${placement.firstScreenWords} words`,
      'Long-context accuracy is U-shaped: relevant passages at the start score best, the middle worst (75.8% → 53.8% on the same task in Liu et al.).',
      answerShare !== null && placement.answerAt ? `“${placement.answerAt.text.slice(0, 160)}”` : null,
    ],
    fix:
      answerShare !== null && answerShare <= 0.2 && placement.firstScreenStats > 0
        ? null
        : 'Move the load-bearing claim — the number, the definition, the verdict — into the first screen. A fact at 60% depth is competing with everything the engine retrieved before it.',
    sources: [SOURCES.lostMiddle, SOURCES.bingGuidelines],
    strength: 'mixed',
  }));

  checks.push(mk({
    id: 'question-headings',
    pillar: 'aeo',
    label: 'Headings are phrased as the questions people ask',
    points: 12,
    score: metrics.questionHeadings.length >= 3 ? 1 : metrics.questionHeadings.length === 2 ? 0.75 : metrics.questionHeadings.length === 1 ? 0.5 : 0.1,
    evidence: [
      `${metrics.questionHeadings.length} question-style H2–H4 out of ${doc.headings.filter((x) => x.level >= 2).length}`,
      metrics.questionHeadings.slice(0, 3).map((x) => `“${x.text}”`).join(' · ') || null,
    ],
    fix: metrics.questionHeadings.length >= 3
      ? null
      : 'Rewrite section headings as the question a person types (“How much does X cost?”), then answer it in the first sentence underneath. Matched pairs: a question as H2 ≈ 1.4× citation odds.',
    sources: [SOURCES.sistrix, SOURCES.toronto],
  }));

  checks.push(mk({
    id: 'faq-block',
    pillar: 'aeo',
    label: 'A structured Q&A block exists',
    points: 8,
    score: metrics.hasFaqPattern.present ? (metrics.hasFaqPattern.hasFaqSchema ? 1 : 0.8) : 0.15,
    evidence: [
      metrics.hasFaqPattern.hasFaqSchema ? 'FAQPage / QAPage schema present' : 'No FAQ schema',
      `${metrics.hasFaqPattern.questionHeadings} question headings, ${metrics.hasFaqPattern.details} <details> blocks`,
      'FAQ rich results were retired in Google Search on 2026-05-07 — the Q&A structure still helps machines parse the page, the rich result does not exist anymore',
    ],
    fix: metrics.hasFaqPattern.present ? null : 'Add a short FAQ at the end: five real questions from search and support, each answered in 2–3 sentences. It is the cheapest way to give a retrieval system pre-cut answers.',
    sources: [SOURCES.tj, SOURCES.airops],
    strength: 'mixed',
  }));

  const paraLengths = metrics.passages.filter((p) => p.wordCount >= 20).map((p) => p.wordCount);
  const medianPara = median(paraLengths);
  checks.push(mk({
    id: 'paragraph-size',
    pillar: 'aeo',
    label: 'Paragraphs are short enough to extract',
    points: 10,
    score: medianPara === null ? 0.3 : medianPara >= 30 && medianPara <= 95 ? 1 : medianPara <= 130 ? 0.6 : 0.3,
    evidence: [
      medianPara === null ? 'No substantial paragraphs' : `Median paragraph: ${medianPara} words across ${paraLengths.length} paragraphs`,
      `${metrics.passages.filter((p) => p.selfContained).length} paragraphs read as self-contained (no dangling pronouns)`,
    ],
    fix: medianPara !== null && medianPara >= 30 && medianPara <= 95
      ? null
      : 'Break 200-word paragraphs into 2–4 sentence units of 40–80 words. Retrieval works on passages, so a passage has to make sense on its own.',
    sources: [SOURCES.stanford, SOURCES.airops],
  }));

  checks.push(mk({
    id: 'extractable-passages',
    pillar: 'aeo',
    label: 'Passages are citation-ready',
    points: 12,
    score: metrics.citationReady.length >= 5 ? 1 : metrics.citationReady.length >= 3 ? 0.8 : metrics.citationReady.length >= 1 ? 0.5 : 0.1,
    evidence: [
      `${metrics.citationReady.length} passages are self-contained, 30–95 words and carry a number or an attribution`,
      metrics.citationReady[0] ? `Example: “${metrics.citationReady[0].text.slice(0, 170)}…”` : 'No passage qualifies',
      `${Math.round(metrics.chunkScore * 100)}% of ~170-word retrieval chunks would stand alone`,
    ],
    fix: metrics.citationReady.length >= 3 ? null : 'Write some sentences that survive being lifted out: name the subject instead of “it”, keep them under 25 words, and put the number in the sentence rather than in a table far above.',
    sources: [SOURCES.stanford, SOURCES.geoPaper],
  }));

  checks.push(mk({
    id: 'lists',
    pillar: 'aeo',
    label: 'Lists carry steps and options',
    points: 8,
    score: doc.structure.listItems >= 8 ? 1 : doc.structure.listItems >= 4 ? 0.7 : doc.structure.listItems >= 1 ? 0.4 : 0.1,
    evidence: [`${doc.structure.listItems} list items (${doc.structure.orderedLists} ordered, ${doc.structure.unorderedLists} unordered)`],
    fix: doc.structure.listItems >= 8 ? null : 'Turn enumerations into real <ul>/<ol> markup. Lists are the format engines lift most cleanly for “steps” and “options” answers.',
    sources: [SOURCES.sistrix, SOURCES.airops],
  }));

  checks.push(mk({
    id: 'tables',
    pillar: 'aeo',
    label: 'A real table is used for comparisons',
    points: 10,
    score: metrics.hasTable ? (doc.structure.tableRows >= 4 ? 1 : 0.7) : doc.structure.tables > 0 ? 0.4 : 0.05,
    evidence: [
      `${doc.structure.tables} table(s), ${doc.structure.tableRows} rows, ${doc.structure.thCells} header cells`,
      metrics.hasTable ? 'Header row present — machine-readable' : 'No table with header cells',
    ],
    fix: metrics.hasTable ? null : 'If the page compares two or more things, put the comparison in a <table> with a header row. It is one of the strongest structural signals in matched-pair data (≈1.5×; +69% odds in one 2026 study).',
    sources: [SOURCES.sistrix, SOURCES.tj],
  }));

  checks.push(mk({
    id: 'summary-block',
    pillar: 'aeo',
    label: 'A summary or TL;DR near the top',
    points: 8,
    score: metrics.hasTldr.present ? 1 : 0.2,
    evidence: [
      metrics.hasTldr.present ? `Found at ${metrics.hasTldr.where}: “${metrics.hasTldr.text}”` : 'No summary block or lead paragraph in the first screen',
    ],
    fix: metrics.hasTldr.present ? null : 'Add three bullets or two sentences under the H1 that state the conclusion. Summary boxes correlate with ~20% more citations between sites.',
    sources: [SOURCES.sistrix, SOURCES.toronto],
    strength: 'mixed',
  }));

  checks.push(mk({
    id: 'readability',
    pillar: 'aeo',
    label: 'Sentences are readable',
    points: 8,
    score: metrics.avgSentence === 0 ? 0.2 : metrics.avgSentence >= 10 && metrics.avgSentence <= 24 && metrics.longSentenceShare < 0.2 ? 1 : metrics.avgSentence <= 28 ? 0.6 : 0.3,
    evidence: [
      `Average sentence: ${Math.round(metrics.avgSentence)} words`,
      `${Math.round(metrics.longSentenceShare * 100)}% of sentences exceed 28 words`,
      `${metrics.sentences} sentences measured`,
    ],
    fix: metrics.avgSentence <= 24 ? null : 'Split long sentences. In the GEO paper, fluency optimisation alone moved visibility 28%, and short sentences were the one style change that held up after controlling for retrieval rank.',
    sources: [SOURCES.geoPaper, SOURCES.airops],
  }));

  checks.push(mk({
    id: 'semantic-html',
    pillar: 'aeo',
    label: 'Semantic landmarks are used',
    points: 5,
    score: (doc.structure.hasMain || doc.structure.hasArticle ? 0.5 : 0) + (doc.structure.hasNav ? 0.2 : 0) + (doc.structure.hasFooter ? 0.15 : 0) + (doc.structure.hasAriaLabels ? 0.15 : 0),
    evidence: [
      `main:${doc.structure.hasMain ? 'yes' : 'no'} article:${doc.structure.hasArticle ? 'yes' : 'no'} nav:${doc.structure.hasNav ? 'yes' : 'no'} footer:${doc.structure.hasFooter ? 'yes' : 'no'}`,
      doc.structure.hasAriaLabels ? 'ARIA labels present' : 'No ARIA labels',
    ],
    fix: doc.structure.hasMain || doc.structure.hasArticle ? null : 'Wrap the content in <main> or <article>. It separates the answer from the navigation around it.',
    sources: [SOURCES.geo16],
  }));

  // -------------------------------------------------------------------- GEO
  const statScore = metrics.words < 250
    ? metrics.stats >= 6 ? 1 : metrics.stats >= 3 ? 0.85 : metrics.stats >= 1 ? 0.35 : 0.05
    : metrics.statsPer500 >= 4 ? 1 : metrics.statsPer500 >= 2.5 ? 0.85 : metrics.statsPer500 >= 1 ? 0.55 : metrics.statsPer500 > 0 ? 0.3 : 0.05;
  checks.push(mk({
    id: 'statistics',
    pillar: 'geo',
    label: 'Quantitative claims, not adjectives',
    points: 12,
    score: statScore,
    evidence: [
      `${metrics.stats} numeric expressions in ${metrics.words} words (${metrics.statsPer500.toFixed(1)} per 500 words)`,
      'GEO paper: statistics addition +30.6% position-adjusted visibility, +22.8% subjective impression',
    ],
    fix: statScore >= 0.85 ? null : 'Replace vague magnitude with a number, a date or a price. Five to seven statistics on an explainer page measured ~20% more citations.',
    sources: [SOURCES.geoPaper, SOURCES.airops],
  }));

  const provenance = metrics.provenance || { statPassages: 0, attributed: 0, share: 0 };
  checks.push(mk({
    id: 'claim-provenance',
    pillar: 'geo',
    label: 'Numbers carry their source in the same paragraph',
    points: 7,
    score:
      provenance.statPassages === 0
        ? 0.4
        : provenance.share >= 0.5
          ? 1
          : provenance.share >= 0.3
            ? 0.8
            : provenance.share >= 0.15
              ? 0.5
              : 0.2,
    evidence: [
      provenance.statPassages
        ? `${provenance.attributed} of ${provenance.statPassages} statistic-bearing paragraphs also name a source (${Math.round(provenance.share * 100)}%)`
        : 'No statistic-bearing paragraph to attribute',
      'Stanford verifiability study: only ~52% of generated citation sentences were fully supported by the cited source — engines prefer text that is checkable without a second fetch',
      'Bing’s 2026 guidelines ask for facts that can be verified independently on the URL itself',
    ],
    fix:
      provenance.statPassages === 0 || provenance.share >= 0.6
        ? null
        : 'Put the source next to the number, not in a references list at the bottom. A quoting model will drop a figure it cannot attribute in the sentence it is copying.',
    sources: [SOURCES.stanford, SOURCES.bingGuidelines],
    strength: 'mixed',
  }));

  checks.push(mk({
    id: 'citations',
    pillar: 'geo',
    label: 'Claims are attributed to sources',
    points: 12,
    score: metrics.authoritativeCitations.length >= 3 ? 1 : metrics.externalLinks.length >= 3 ? 0.7 : metrics.externalLinks.length >= 1 ? 0.45 : 0.1,
    evidence: [
      `${metrics.externalLinks.length} outbound links to other sites, ${metrics.authoritativeCitations.length} to primary or institutional sources`,
      `${metrics.attributions} attribution phrases (“according to”, “research from”, …)`,
      'GEO paper: cite sources +27.5% position-adjusted visibility',
    ],
    fix: metrics.externalLinks.length >= 3 ? null : 'Link the claim to the thing that made it: the study, the dataset, the price list. A citable page cites; that is what makes its own sentences quotable.',
    sources: [SOURCES.geoPaper, SOURCES.stanford],
  }));

  checks.push(mk({
    id: 'quotations',
    pillar: 'geo',
    label: 'Direct quotations from named people',
    points: 10,
    score: metrics.quotes >= 2 ? 1 : metrics.quotes === 1 ? 0.6 : 0.1,
    evidence: [
      `${doc.structure.blockquotes} <blockquote>, ${metrics.quotes} quoted spans`,
      metrics.quotesWithAttribution ? 'Attribution language present near quotes' : 'No attribution language found',
      'GEO paper’s single strongest method: quotation addition +40.9% visibility',
    ],
    fix: metrics.quotes >= 1 ? null : 'Quote a person with a name and a role, even one sentence. In the GEO paper no method beat quotation addition, and no method lost more than keyword stuffing.',
    sources: [SOURCES.geoPaper],
  }));

  checks.push(mk({
    id: 'original-data',
    pillar: 'geo',
    label: 'First-hand data or experience',
    points: 9,
    score: metrics.firstHandSignals >= 2 ? 1 : metrics.firstHandSignals === 1 ? 0.7 : 0.15,
    evidence: [
      `${metrics.firstHandSignals} first-hand signal(s) (“we tested”, “our data”, …)`,
      'Google’s guidance asks for "non-commodity" content: first-hand experience, not restated common knowledge',
    ],
    fix: metrics.firstHandSignals >= 1 ? null : 'Publish one number only you have: your benchmark, your support tickets, your price, your test. Commodity explainers are the easiest thing for a model to answer without you.',
    sources: [SOURCES.googleAI, SOURCES.geoPaper],
    strength: 'strong',
  }));

  checks.push(mk({
    id: 'author',
    pillar: 'geo',
    label: 'A named author with credentials',
    points: 12,
    score: !metrics.author ? (doc.jsonLd.types.includes('organization') ? 0.4 : 0.15) : metrics.authorProfiles.length >= 2 ? 1 : metrics.author.url || metrics.author.source === 'json-ld author' ? 0.8 : 0.55,
    evidence: [
      metrics.author ? `Author: ${metrics.author.name} (${metrics.author.source})` : 'No author found in markup, meta or byline',
      metrics.authorProfiles.length ? `${metrics.authorProfiles.length} sameAs profile links` : 'No sameAs profiles',
      metrics.author && metrics.author.jobTitle ? `Job title: ${metrics.author.jobTitle}` : null,
    ],
    fix: metrics.author ? null : 'Add a named author with a role, a two-line bio and links to their other work. Matched pairs: an author box with a photo ≈1.4× citation odds; in a 2026 matched study, listed credentials were cited 71% of the time against 18% for anonymised pages.',
    sources: [SOURCES.sistrix, SOURCES.tj],
  }));

  checks.push(mk({
    id: 'freshness',
    pillar: 'geo',
    label: 'Visible dates and recent updates',
    points: 12,
    score: freshnessScore(metrics),
    evidence: [
      metrics.latestDate ? `Newest date found: ${metrics.latestDate.raw} (${metrics.latestDate.ageDays} days old)` : 'No publish or update date found',
      metrics.hasCurrentYear ? `Current year (${new Date().getUTCFullYear()}) appears in the title or H1` : metrics.hasOnlyStaleYear ? 'Title/H1 shows only an older year' : 'No year in title or H1',
      'Matched pairs: current year in title >2× odds of citation; update within 12 months +88% odds',
    ],
    fix: freshnessScore(metrics) >= 0.85 ? null : 'Show “Updated 12 March 2026” on the page and in dateModified, and put the year in the title when it is honestly current. A stale year in the title measured 0.7× — it works against you.',
    sources: [SOURCES.tj, SOURCES.sistrix, SOURCES.ahrefsDates],
  }));

  const orgSchema = doc.jsonLd.types.some((t) => ['organization', 'localbusiness', 'website', 'professionalservice'].includes(t));
  checks.push(mk({
    id: 'entity',
    pillar: 'geo',
    label: 'The publisher entity is unambiguous',
    points: 8,
    score: (orgSchema ? 0.5 : 0) + (metrics.authorProfiles.length >= 2 ? 0.3 : 0) + (/about|contact|company|team/i.test(doc.anchors.map((a) => a.href).join(' ')) ? 0.2 : 0),
    evidence: [
      orgSchema ? 'Organization / WebSite entity in JSON-LD' : 'No publisher entity in JSON-LD',
      metrics.authorProfiles.length ? `sameAs: ${metrics.authorProfiles.slice(0, 3).join(', ')}` : 'No sameAs links tying the entity together',
    ],
    fix: orgSchema && metrics.authorProfiles.length ? null : 'Declare the publisher with sameAs links to the profiles that already describe it (Wikipedia, LinkedIn, Crunchbase, GitHub). Models resolve names to entities; ambiguity is how the wrong brand gets cited.',
    sources: [SOURCES.googleAI, SOURCES.geo16],
    strength: 'mixed',
  }));

  checks.push(mk({
    id: 'topical-depth',
    pillar: 'geo',
    label: 'Covers the sub-questions, not only the head term',
    points: 7,
    score: h2s.length >= 6 ? 1 : h2s.length >= 4 ? 0.8 : h2s.length >= 2 ? 0.5 : 0.15,
    evidence: [
      `${h2s.length} H2 sections covering the topic`,
      'Query fan-out splits one question into several concurrent searches, so each sub-question is a separate slot to win',
    ],
    fix: h2s.length >= 4 ? null : 'Add sections for the follow-up questions a person asks next. Google describes query fan-out as multiple concurrent sub-queries; a page that answers only the head question competes for one slot.',
    sources: [SOURCES.googleAI],
  }));

  const topic = metrics.topic || { sections: 0, largestShare: 0, focused: true };
  checks.push(mk({
    id: 'one-topic',
    pillar: 'geo',
    label: 'One topic per URL',
    points: 5,
    score: topic.focused ? 1 : topic.sections >= 10 ? 0.4 : 0.6,
    evidence: [
      topic.sections
        ? `${topic.sections} H2 sections; the largest holds ${Math.round(topic.largestShare * 100)}% of the section text`
        : 'No H2 sections to compare',
      topic.largestHeading ? `Largest section: “${topic.largestHeading.slice(0, 90)}”` : null,
      'Bing’s 2026 guidelines: keep one topic per URL — a page that spans several intents is a weaker grounding match for each of them',
    ],
    fix: topic.focused
      ? null
      : 'Split this page so each URL answers one question, or make one section clearly dominant and link the rest out. Grounding retrieves passages, not sites — a mixed page gives every cluster a mediocre neighbourhood.',
    sources: [SOURCES.bingGuidelines],
    strength: 'mixed',
  }));

  checks.push(mk({
    id: 'llms-txt',
    pillar: 'geo',
    label: 'llms.txt published (low impact, reported for completeness)',
    points: 2,
    score: crawl.llms.status === 200 && crawl.llms.bytes > 100 ? 1 : crawl.llms.status === 200 ? 0.6 : 0,
    evidence: [
      crawl.llms.status === 200 ? `/llms.txt found: ${Math.round(crawl.llms.bytes / 1024)} KB, ${crawl.llms.linkCount} links` : `/llms.txt: ${crawl.llms.status === 404 ? 'not present' : `status ${crawl.llms.status}`}`,
      'Google: publishing one “will neither harm nor help ... Google Search ignores them”',
      'Ahrefs 2026: 28% of 137,210 domains publish one; 97% of those files received zero requests in a month',
    ],
    fix: null,
    sources: [SOURCES.googleAI, SOURCES.llmsSpec, SOURCES.ahrefsLlms],
    strength: 'google-null',
  }));

  checks.push(mk({
    id: 'keyword-stuffing',
    pillar: 'geo',
    label: 'No keyword stuffing',
    points: 4,
    score: keywordStuffingScore(doc),
    evidence: keywordStuffingEvidence(doc),
    fix: null,
    sources: [SOURCES.geoPaper, SOURCES.googleAI],
    strength: 'strong',
  }));

  checks.push(mk({
    id: 'chunkability',
    pillar: 'geo',
    label: 'Content survives being chunked',
    points: 6,
    score: metrics.chunkScore,
    evidence: [
      `${metrics.chunks.length} approximate 170-word chunks, ${metrics.selfContainedChunks} stand alone (${Math.round(metrics.chunkScore * 100)}%)`,
      'Google says there is “no requirement to break your content into tiny pieces” — this measures readability of the pieces, not a supposed chunk size',
    ],
    fix: metrics.chunkScore >= 0.6 ? null : 'Name the subject in each section rather than relying on “it” and “this”. If a passage is cut out, it should still say what it is about.',
    sources: [SOURCES.googleAI, SOURCES.stanford],
    strength: 'mixed',
  }));

  // Everything below is how a robot-challenge response scores.
  if (crawl.challengeDetected) {
    checks.push(mk({
      id: 'bot-challenge',
      pillar: 'crawl',
      label: 'No bot challenge served',
      points: 6,
      score: 0,
      evidence: ['The fetched HTML looks like a challenge or interstitial page, not the document'],
      fix: 'Serve the real page to verified bots. Google’s guide lists “crawling is allowed ... by any CDN or hosting infrastructure” as a fundamental.',
      sources: [SOURCES.googleAI],
    }));
  }

  return checks;
}

// ------------------------------------------------------------------ helpers

function findRobotsDirective(doc, directive) {
  const meta = (doc.metaByName('robots') || '') + ',' + (doc.metaByName('googlebot') || '');
  return new RegExp(`\\b${directive}\\b`, 'i').test(meta) ? [`meta robots: ${directive}`] : [];
}

function searchAllowScore(list) {
  // Blocking Bingbot hurts Copilot; blocking Googlebot is fatal.
  const weights = { Googlebot: 0.6, Bingbot: 0.3, Applebot: 0.1 };
  return list.reduce((acc, c) => acc + (c.allowed ? weights[c.ua] || 0 : 0), 0);
}

function safeHost(value) {
  try {
    return new URL(value).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

function headingSkips(headings) {
  let skips = 0;
  let prev = 0;
  for (const h of headings) {
    if (prev && h.level > prev + 1) skips += 1;
    prev = h.level;
  }
  return skips;
}

function schemaMismatch(doc) {
  const out = [];
  for (const node of doc.jsonLd.nodes) {
    const headline = node.headline || node.name;
    if (typeof headline === 'string' && headline.length > 8) {
      const tokens = headline.toLowerCase().split(/\s+/).filter((t) => t.length > 3);
      const haystack = `${doc.title} ${doc.text.slice(0, 4000)}`.toLowerCase();
      const hit = tokens.filter((t) => haystack.includes(t)).length;
      if (tokens.length >= 3 && hit / tokens.length < 0.4) out.push(`headline “${headline.slice(0, 60)}”`);
    }
    const author = node.author;
    if (author) {
      const name = typeof author === 'string' ? author : author.name;
      if (typeof name === 'string' && name.length > 2 && !doc.text.toLowerCase().includes(name.toLowerCase().slice(0, 12))) {
        out.push(`author “${name}”`);
      }
    }
  }
  return [...new Set(out)].slice(0, 4);
}

function makePerf(doc) {
  const kb = Math.round(doc.perf.bytes / 1024);
  let score = 1;
  const evidence = [`${kb} KB of HTML`, `${doc.perf.scripts} external/script tags`, `${doc.perf.renderBlockingScripts} render-blocking`];
  if (kb > 300) score -= 0.35;
  else if (kb > 150) score -= 0.2;
  if (doc.perf.renderBlockingScripts > 3) score -= 0.25;
  else if (doc.perf.renderBlockingScripts > 0) score -= 0.1;
  if (doc.perf.stylesheets > 5) score -= 0.15;
  if (doc.perf.inlineStyleBytes > 100000) score -= 0.15;
  if (doc.perf.imagesWithoutDimensions > 0 && doc.images.length > 0) {
    score -= 0.05 * Math.min(3, doc.perf.imagesWithoutDimensions);
    evidence.push(`${doc.perf.imagesWithoutDimensions} images without width/height (layout shift risk)`);
  }
  if (doc.images.length && doc.perf.imagesLazy < Math.min(3, doc.images.length)) {
    evidence.push(`${doc.perf.imagesLazy}/${doc.images.length} images lazy-loaded`);
  }
  return { score: Math.max(0, Math.min(1, score)), evidence };
}

function slugCheck(url) {
  let path = '/';
  try {
    const u = new URL(url);
    path = u.pathname;
    const params = [...u.searchParams.keys()];
    const segments = path.split('/').filter(Boolean);
    const evidence = [`Path: ${path}`, `${segments.length} segment(s)${params.length ? `, ${params.length} query parameter(s): ${params.join(', ')}` : ''}`];
    let score = 1;
    if (params.length > 2) score -= 0.4;
    else if (params.length > 0) score -= 0.15;
    if (segments.length > 5) score -= 0.3;
    if (/[A-Z]/.test(path)) score -= 0.15;
    if (path.includes('_')) score -= 0.15;
    if (/\/\d{4,}(\/|$)/.test(path)) score -= 0.2;
    if (/[a-f0-9]{16,}/i.test(path)) score -= 0.2;
    if (segments.length === 0) score -= 0.3;
    return { score: Math.max(0, score), evidence };
  } catch {
    return { score: 0.3, evidence: ['Unparseable URL'] };
  }
}

function freshnessScore(metrics) {
  const { ageDays, hasCurrentYear, hasOnlyStaleYear } = metrics;
  if (ageDays === null) return hasCurrentYear ? 0.35 : 0.1;
  let score;
  if (ageDays <= 90) score = 1;
  else if (ageDays <= 365) score = 0.85;
  else if (ageDays <= 730) score = 0.55;
  else if (ageDays <= 1460) score = 0.3;
  else score = 0.15;
  if (hasCurrentYear) score = Math.min(1, score + 0.1);
  if (hasOnlyStaleYear) score = Math.max(0, score - 0.15);
  return score;
}

const STOPWORDS = /^(that|this|with|from|have|they|their|which|when|what|your|will|also|than|then|there|these|more|most|into|about|been|were|some|such|other|only|very|because|while|where|would|could|should|and|the|for|are|you|our|can|not|but|all|out|get|has|had|how|why|was|its|per|use|one|two|who|may|any|see|now|new|off|own|too|did|his|her|him|she|them|those|each|made|make|many|much|must|just|like|over|same|well|also|even|still|take|taken)$/;

/** Shared word-frequency view of the page text, punctuation stripped. */
function brandTokens(doc) {
  const tokens = new Set();
  const add = (value) => {
    if (typeof value !== 'string') return;
    for (const word of value.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/)) {
      if (word.length >= 3) tokens.add(word);
    }
  };
  add(doc.openGraph && doc.openGraph.siteName);
  if (doc.host) add(doc.host.split('.')[0]);
  for (const node of doc.jsonLd.nodes) {
    if (['organization', 'website', 'publisher'].some((t) => (String(node['@type'] || '')).toLowerCase().includes(t))) add(node.name);
  }
  const titleParts = String(doc.title || '').split(/[|\u2013\u2014-]/);
  if (titleParts.length > 1) add(titleParts[titleParts.length - 1]);
  return tokens;
}

function wordFrequency(doc) {
  const brand = brandTokens(doc);
  // Prose only: repeated link labels and table cells are UI, not stuffing.
  const prose = (doc.blocks || [])
    .filter((b) => (b.type === 'p' || b.type === 'blockquote' || b.type === 'dd') && countWordsMixed(b.text) >= 20)
    .map((b) => b.text)
    .join(' ');
  const cleaned = String(prose || doc.text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return { total: 0, top: null };
  const words = cleaned.split(' ').filter((w) => /^[\p{L}][\p{L}-]{2,}$/u.test(w));
  if (!words.length) return { total: 0, top: null };
  const freq = new Map();
  for (const word of words) freq.set(word, (freq.get(word) || 0) + 1);
  const [word, count] = [...freq.entries()].sort((a, b) => b[1] - a[1])[0];
  return { total: words.length, top: { word, count }, all: freq };
}

function keywordStuffingScore(doc) {
  const { total, all } = wordFrequency(doc);
  const brand = brandTokens(doc);
  if (!all || total < 120) return 1;
  let worst = 0;
  for (const [word, count] of all) {
    if (STOPWORDS.test(word) || brand.has(word)) continue;
    worst = Math.max(worst, count / total);
  }
  if (worst > 0.04) return 0.1;
  if (worst > 0.025) return 0.5;
  if (worst > 0.018) return 0.8;
  return 1;
}

function keywordStuffingEvidence(doc) {
  const { total, all } = wordFrequency(doc);
  if (!all || total < 120) return ['Too little text to judge repetition'];
  let worst = { word: '', count: 0 };
  const brand = brandTokens(doc);
  for (const [word, count] of all) {
    if (STOPWORDS.test(word) || brand.has(word)) continue;
    if (count > worst.count) worst = { word, count };
  }
  return [
    `Most repeated content word: “${worst.word}” ×${worst.count} (${((worst.count / total) * 100).toFixed(1)}% of ${total} words)`,
    'GEO paper: keyword stuffing was the only tested method that scored below the unmodified baseline (−8.3%)',
  ];
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export { makePerf, slugCheck, freshnessScore, median };
