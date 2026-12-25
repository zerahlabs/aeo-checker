/**
 * Query simulation.
 *
 * No model calls. This takes the page's own wording, derives the questions it plausibly
 * answers, and checks how well each question is answered *by this page* — title overlap,
 * heading overlap, opening overlap, then whether the page carries the evidence that intent
 * needs (a price for "cost", a table for "vs", steps for "how to").
 *
 * It is a lexical proxy, not a search engine. What it is good at is exposing the gap between
 * the question a page wants and the words and proof it actually shipped.
 */

const STOP = new Set(
  `a an and are as at be been being by for from has have had how in into is it its of on or our
  that the their them then there these they this to was were what when where which who why will
  with you your we us i me my not no but if than so such can could should would may might do does
  did done all any more most other some only own same very just also about over under between
  guide complete best top new using use used get got make made`
    .split(/\s+/)
    .filter(Boolean),
);

const SEPARATORS = /\s+[|·•—–]\s+|\s*[|·•—–]\s*|:\s+|\s+-\s+/;

function stem(token) {
  let t = token;
  if (t.length > 5 && /ing$/.test(t)) t = t.slice(0, -3);
  else if (t.length > 4 && /ed$/.test(t)) t = t.slice(0, -2);
  if (t.length > 3 && /ies$/.test(t)) t = `${t.slice(0, -3)}y`;
  else if (t.length > 3 && /[^s]s$/.test(t)) t = t.slice(0, -1);
  return t;
}

export function tokenize(text) {
  if (!text) return [];
  return (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+.#-]*/gu) || [])
    .map((t) => t.replace(/[.]+$/, ''))
    .filter((t) => t.length >= 2 && !STOP.has(t) && !/^\d+$/.test(t))
    .map(stem)
    .filter((t) => t.length >= 2);
}

function cleanTitle(title) {
  if (!title) return '';
  return title.split(SEPARATORS)[0].trim();
}

const LEADING_FILLER = new Set(
  `how much many long often does do is are can should will would could what why when where which who
  a an the my your our their its to of for in on at`.split(/\s+/),
);
const TRAILING_INTENT = /\s+(cost|costs|pricing|price|prices)$/i;

function subjectOf(title, h1) {
  const base = cleanTitle(title) || h1 || '';
  let words = base.split(/\s+/).filter(Boolean);
  // Drop leading interrogatives and auxiliaries: “How much does a heat pump cost” → “heat pump cost”.
  while (words.length > 1 && LEADING_FILLER.has(words[0].toLowerCase().replace(/[^a-z]/g, ''))) words = words.slice(1);
  let core = words.join(' ');
  // Cut at the first preposition/conjunction: the head noun phrase is what queries hang off.
  core = core.split(/\s+(?:in|for|on|at|by|from|with|and|or|that|which|when|versus|vs\.?)\s+/i)[0];
  core = core.replace(/[?!.:,;]+$/g, '').replace(TRAILING_INTENT, '').trim();
  const kept = core.split(/\s+/).filter(Boolean).slice(0, 4);
  return kept.join(' ').toLowerCase();
}

function detectSignals(doc, metrics) {
  const text = doc.text || '';
  const lower = text.toLowerCase();
  const count = (re) => (lower.match(re) || []).length;
  const priceHits = count(/[$€£]\s?\d|\b\d+\s?(?:usd|eur|gbp|inr)\b|per (?:month|seat|user|year)|\b(pricing|price|cost|plans?)\b/g);
  const comparisonHits = count(/\b(vs\.?|versus|compared (?:to|with)|alternatives?|competitors?|better than)\b/g);
  const howToHits = count(/\b(step \d|first,|then,|next,|how to|walkthrough|tutorial)\b/g);
  const definitionHits = count(/\b(is|are|refers to|means|defined as|stands for)\b/g);
  return {
    price: priceHits >= 3 || /[$€£]\s?\d/.test(text),
    priceHits,
    comparison: metrics.hasTable || comparisonHits >= 2,
    comparisonHits,
    howTo: doc.structure.orderedLists > 0 || howToHits >= 3,
    howToHits,
    definition: metrics.definitionPattern || definitionHits >= 2,
    hasTable: metrics.hasTable,
    hasStats: metrics.stats >= 3,
    hasAuthor: Boolean(metrics.author),
    hasDate: Boolean(metrics.latestDate),
    fresh: metrics.ageDays !== null && metrics.ageDays <= 400,
  };
}

const INTENTS = {
  definition: { label: 'Definition', needs: ['definition'], add: 'Open with a one-sentence definition in the form “X is …”.' },
  howto: { label: 'How-to', needs: ['howTo'], add: 'Add a numbered procedure with imperative steps and a target outcome.' },
  cost: { label: 'Cost', needs: ['price'], add: 'State a price or range with the unit and the date it was checked.' },
  comparison: { label: 'Comparison', needs: ['comparison'], add: 'Add a comparison table with named alternatives and one row per option.' },
  trust: { label: 'Vetting', needs: ['hasAuthor', 'hasDate'], add: 'Add a named author with credentials and a visible last-updated date.' },
  question: { label: 'Question', needs: [], add: 'Answer this heading in the first two sentences beneath it.' },
  evidence: { label: 'Evidence', needs: ['hasStats'], add: 'Add at least three numbers with units and an attribution.' },
  fresh: { label: 'Recency', needs: ['fresh'], add: 'Refresh the content and show the update date in the page body.' },
};

function scoreOne(query, ctx) {
  const qTokens = tokenize(query);
  if (!qTokens.length) return null;
  const { titleTokens, headingTokenSets, introTokens, bodyTokens, signals } = ctx;

  const perToken = qTokens.map((t) => {
    if (titleTokens.has(t)) return 1;
    if (headingTokenSets.some((s) => s.has(t))) return 0.85;
    if (introTokens.has(t)) return 0.75;
    if (bodyTokens.has(t)) return 0.45;
    return 0;
  });
  const coverage = perToken.reduce((a, b) => a + b, 0) / perToken.length;
  const missing = qTokens.filter((_, i) => perToken[i] === 0);

  // Exact phrase in title/heading is worth more than bag-of-words overlap.
  const norm = query.toLowerCase().replace(/\s+/g, ' ');
  let bonus = 0;
  if (ctx.title && ctx.title.toLowerCase().includes(norm)) bonus += 0.1;
  else if (ctx.headings.some((h) => h.text.toLowerCase().includes(norm))) bonus += 0.05;

  return { coverage, missing, bonus };
}

function intentSatisfaction(intent, signals) {
  const spec = INTENTS[intent];
  if (!spec) return { factor: 1, missing: [] };
  const missing = spec.needs.filter((n) => !signals[n]);
  const factor = missing.length === 0 ? 1 : Math.max(0.5, 1 - missing.length * 0.3);
  return { factor, missing };
}

function bestSection(qTokens, ctx) {
  if (!ctx.sections.length) return null;
  let best = null;
  for (const section of ctx.sections) {
    const tokens = tokenize(`${section.heading} ${section.text}`);
    if (!tokens.length) continue;
    const set = new Set(tokens);
    const hits = qTokens.filter((t) => set.has(t)).length;
    const headingHits = qTokens.filter((t) => tokenize(section.heading).includes(t)).length;
    const score = hits / qTokens.length + headingHits * 0.25;
    if (!best || score > best.score) best = { score, section };
  }
  return best && best.section;
}

export function simulateQueries(doc, metrics) {
  const signals = detectSignals(doc, metrics);
  const subject = subjectOf(doc.title, doc.h1s[0]?.text) || doc.host || 'this topic';
  const questionHeadings = doc.headings.filter(
    (h) => h.level >= 2 && h.level <= 3 && (h.text.includes('?') || /^(how|what|why|when|where|which|can|do|does|is|are|should)\b/i.test(h.text)),
  );

  const candidates = [];
  // 1. The questions the page already asks out loud.
  for (const h of questionHeadings.slice(0, 6)) {
    candidates.push({ q: h.text.replace(/\?+$/, '').replace(/^#+\s*/, '').trim(), intent: /^(how|step)/i.test(h.text) ? 'howto' : 'question', source: 'heading' });
  }
  // 2. The intents a buyer/user actually types around this subject.
  candidates.push({ q: `what is ${subject}`, intent: 'definition', source: 'generated' });
  candidates.push({ q: `${subject} cost`, intent: 'cost', source: 'generated' });
  candidates.push({ q: `${subject} vs alternatives`, intent: 'comparison', source: 'generated' });
  candidates.push({ q: `is ${subject} worth it`, intent: 'trust', source: 'generated' });
  candidates.push({ q: subject, intent: 'definition', source: 'navigational' });

  // Build the comparison context once.
  const sections = [];
  let current = { heading: doc.h1s[0]?.text || cleanTitle(doc.title) || 'Introduction', parts: [] };
  for (const block of doc.blocks) {
    if (/^h[1-4]$/.test(block.type)) {
      if (current.parts.length) sections.push({ heading: current.heading, text: current.parts.join(' ') });
      current = { heading: block.text, parts: [] };
    } else if (block.type === 'p' || block.type === 'li' || block.type === 'td') {
      current.parts.push(block.text);
    }
  }
  if (current.parts.length) sections.push({ heading: current.heading, text: current.parts.join(' ') });

  const ctx = {
    title: doc.title || '',
    headings: doc.headings,
    titleTokens: new Set(tokenize(doc.title)),
    headingTokenSets: doc.headings.map((h) => new Set(tokenize(h.text))),
    introTokens: new Set(tokenize(metrics.intro)),
    bodyTokens: new Set(tokenize(doc.text)),
    sections: sections.map((s) => ({ ...s, text: s.text.slice(0, 1200) })),
    signals,
  };

  const seen = new Set();
  const scored = [];
  for (const candidate of candidates) {
    const key = candidate.q.toLowerCase().trim();
    if (!key || seen.has(key) || key.length < 4) continue;
    if (tokenize(key).length < 2) continue;
    seen.add(key);
    const base = scoreOne(candidate.q, ctx);
    if (!base) continue;
    const intent = intentSatisfaction(candidate.intent, signals);
    const raw = Math.min(1, (base.coverage + base.bonus) * intent.factor);
    const section = bestSection(tokenize(candidate.q), ctx);
    scored.push({
      query: candidate.q,
      intent: candidate.intent,
      intentLabel: INTENTS[candidate.intent]?.label || 'General',
      source: candidate.source,
      score: Math.round(raw * 100),
      coverage: Math.round(base.coverage * 100),
      missing: base.missing.slice(0, 6).map(unstem),
      missingEvidence: intent.missing,
      answeredBy: section
        ? { heading: section.heading.slice(0, 90), excerpt: firstSentences(section.text, 2).slice(0, 240) }
        : null,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 6);

  // Gaps: intents the page half-answers, with the single change that would close them.
  const gaps = [];
  for (const q of scored) {
    if (!q.missingEvidence.length) continue;
    const spec = INTENTS[q.intent];
    if (gaps.some((g) => g.intent === q.intent)) continue;
    gaps.push({
      intent: q.intent,
      label: spec.label,
      query: q.query,
      missing: q.missingEvidence,
      add: spec.add,
      score: q.score,
    });
  }

  const signalList = [
    ['price', 'a price with a unit'],
    ['comparison', 'a comparison table'],
    ['howTo', 'an ordered procedure'],
    ['hasStats', 'quantified evidence'],
    ['hasAuthor', 'a named author'],
    ['hasDate', 'a visible date'],
  ]
    .filter(([key]) => signals[key])
    .map(([, label]) => label);

  return {
    subject,
    queries: top,
    gaps: gaps.slice(0, 3),
    signals: signalList,
    fanOut: `Google AI Mode decomposes one question into sub-queries and cites per sub-query; ${top.length} plausible entry points are listed. Lexical match only — not a ranking prediction.`,
  };
}

function unstem(stemmed) {
  return stemmed;
}

function firstSentences(text, n) {
  const parts = text.split(/(?<=[.!?])\s+/);
  return parts.slice(0, n).join(' ').trim();
}
