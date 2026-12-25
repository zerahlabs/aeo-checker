/**
 * Derives the content metrics the checks run on.
 * Everything here is measured from the fetched HTML — no model calls.
 */
import { splitSentences, countWordsMixed, parseDate } from './html.js';

const PRONOUNS = /\b(it|this|that|these|those|they|them|their|its|he|she|his|her|we|our|you|your|i)\b/gi;
const WEAK_OPENERS = /^(it|this|that|these|those|they|there)\b/i;
const STAT_PATTERN = /\b\d+(?:[.,]\d+)?\s*(?:%|percent|per cent|×|x\b|million|billion|trillion|thousand|k\b|ms\b|seconds?|minutes?|hours?|days?|weeks?|months?|years?|USD|EUR|GBP|\$|€|£|kg|km|GB|MB)?/gi;
const ATTRIBUTION = /\b(according to|as reported by|per (?:the|a|an)?|reported by|found by|study by|research from|researchers at|data from|survey by|analysis by|published in|in a (?:study|report|survey|paper)|cited|source:)\b/i;
const FIRST_HAND = /\b(we|our)\b[^.!?]{0,80}\b(tested|measured|analys|analyza|studied|surveyed|built|ran|benchmark|audited|collected|tracked|reviewed|interviewed)\b/i;
const QUESTION_STARTERS = /^(who|what|when|where|why|how|which|can|could|should|do|does|did|is|are|was|were|will|would|am i|do i)\b/i;

export function deriveMetrics(doc) {
  const paragraphs = doc.blocks
    .filter((b) => b.type === 'p' || b.type === 'li' || b.type === 'dd')
    .map((b) => b.text)
    .filter((t) => countWordsMixed(t) >= 6);

  const sentenceList = [];
  for (const p of paragraphs) sentenceList.push(...splitSentences(p));
  const sentenceLengths = sentenceList.map((s) => countWordsMixed(s)).filter((n) => n > 0);
  const avgSentence = sentenceLengths.length ? sentenceLengths.reduce((a, b) => a + b, 0) / sentenceLengths.length : 0;
  const longSentenceShare = sentenceLengths.length
    ? sentenceLengths.filter((n) => n > 28).length / sentenceLengths.length
    : 0;

  const fullText = doc.text || '';
  const words = countWordsMixed(fullText);

  const stats = (fullText.match(STAT_PATTERN) || []).length;
  const attributions = (fullText.match(new RegExp(ATTRIBUTION.source, 'gi')) || []).length;

  // Quotations: blockquote tags plus quoted spans long enough to carry a claim.
  const quotedSpans = (fullText.match(/[\u201c"][^\u201d"]{25,400}[\u201d"]/g) || []).length;
  const quotes = doc.structure.blockquotes + quotedSpans;
  const quotesWithAttribution = ATTRIBUTION.test(fullText) && quotes > 0;

  const questionHeadings = doc.headings.filter((h) => h.level >= 2 && h.level <= 4 && (h.text.includes('?') || QUESTION_STARTERS.test(h.text)));

  const externalLinks = doc.anchors.filter(
    (a) => a.external && a.host && !isSocial(a.host) && a.text && a.text.length > 2,
  );
  const authoritativeCitations = externalLinks.filter((a) =>
    /\.(gov|edu|org)$/.test(a.host) ||
    /(wikipedia|arxiv|doi|nature|science|who\.int|europa\.eu|nih\.gov|nist|ieee|acm)\./.test(a.host) ||
    a.host.includes('wikipedia.org'),
  );

  const authorFromJsonLd = extractAuthors(doc.jsonLd.nodes);
  const metaAuthor = doc.metaByName('author');
  const byline = findByline(doc.blocks);
  const author = authorFromJsonLd[0] || byline || (metaAuthor ? { name: metaAuthor, source: 'meta author' } : null);
  const authorProfiles = collectSameAs(doc.jsonLd.nodes);

  const allDates = [...doc.dates.published, ...doc.dates.modified, ...doc.dates.timeTagDates, ...doc.dates.visible];
  const latest = allDates.reduce((acc, d) => (!acc || d.timestamp > acc.timestamp ? d : acc), null);
  const published = doc.dates.published[0] || null;
  const modified = doc.dates.modified[0] || null;
  const now = Date.now();
  const ageDays = latest ? Math.floor((now - latest.timestamp) / 86400000) : null;

  const currentYear = new Date().getUTCFullYear();
  const yearSignals = [doc.title, ...doc.h1s.map((h) => h.text)].filter(Boolean);
  const hasCurrentYear = yearSignals.some((t) => new RegExp(`\\b${currentYear}\\b`).test(t));
  const hasOnlyStaleYear = !hasCurrentYear &&
    yearSignals.some((t) => {
      const years = t.match(/\b(20\d{2})\b/g) || [];
      return years.some((y) => Number(y) < currentYear);
    });

  const passages = buildPassages(doc, paragraphs);
  const citationReady = passages.filter((p) => p.selfContained && p.wordCount >= 30 && p.wordCount <= 95 && (p.hasStat || p.hasAttribution));
  const chunks = buildChunks(paragraphs, 170);
  const structureSignals = deriveStructureSignals(doc, passages);

  const intro = paragraphs[0] || '';
  const introWords = countWordsMixed(intro);
  const firstSentence = splitSentences(intro)[0] || '';
  const firstSentenceWords = countWordsMixed(firstSentence);
  const directAnswer =
    introWords >= 20 && introWords <= 130 && firstSentenceWords >= 8 && firstSentenceWords <= 45;
  const definitionPattern = /^(?:[A-Z][\w\s-]{2,60})\s+(?:is|are|refers to|means|describes)\b/.test(intro) ||
    /\b(is|are) (?:a|an|the)\b[^.]{10,}/.test(intro.slice(0, 220));

  const searchCrawlerBlocked = null; // filled by checks from robots

  return {
    words,
    paragraphs: paragraphs.length,
    sentences: sentenceList.length,
    avgSentence,
    longSentenceShare,
    stats,
    statsPer500: words ? (stats / words) * 500 : 0,
    attributions,
    quotes,
    quotesWithAttribution,
    questionHeadings,
    questionHeadingShare: doc.headings.filter((h) => h.level >= 2).length
      ? questionHeadings.length / doc.headings.filter((h) => h.level >= 2).length
      : 0,
    externalLinks,
    authoritativeCitations,
    author,
    authorProfiles,
    hasAuthorBio: Boolean(author) && (doc.structure.hasFooter || doc.jsonLd.types.includes('person')),
    latestDate: latest ? { ...latest, ageDays } : null,
    published,
    modified,
    ageDays,
    hasCurrentYear,
    hasOnlyStaleYear,
    firstHandSignals: (fullText.match(new RegExp(FIRST_HAND.source, 'gi')) || []).length,
    intro,
    introWords,
    firstSentenceWords,
    directAnswer,
    definitionPattern,
    passages,
    citationReady,
    chunks,
    selfContainedChunks: chunks.filter((c) => c.selfContained).length,
    chunkScore: chunks.length ? chunks.filter((c) => c.selfContained).length / chunks.length : 0,
    hasTable: doc.structure.tables > 0 && doc.structure.thCells > 0,
    hasList: doc.structure.listItems >= 5,
    hasFaqPattern: detectFaq(doc),
    hasTldr: detectTldr(doc),
    placement: structureSignals.placement,
    provenance: structureSignals.provenance,
    topic: structureSignals.topic,
    searchCrawlerBlocked,
    statsWithUnits: stats,
  };
}

function isSocial(host) {
  return /(^|\.)(facebook|twitter|x|instagram|linkedin|youtube|tiktok|pinterest|reddit|threads|bsky|mastodon)\./.test(host);
}

function extractAuthors(nodes) {
  const out = [];
  for (const node of nodes) {
    const author = node.author;
    if (!author) continue;
    const list = Array.isArray(author) ? author : [author];
    for (const a of list) {
      if (typeof a === 'string' && a.trim()) out.push({ name: a.trim(), source: 'json-ld author' });
      else if (a && typeof a === 'object' && a.name) {
        out.push({
          name: String(a.name).trim(),
          source: 'json-ld author',
          url: a.url || null,
          sameAs: Array.isArray(a.sameAs) ? a.sameAs : [],
          jobTitle: a.jobTitle || null,
        });
      }
    }
  }
  return out;
}

function findByline(blocks) {
  for (const block of blocks.slice(0, 25)) {
    const m = /^(?:by|written by|author:)\s+([A-Z][\p{L}.'-]+(?:\s+[A-Z][\p{L}.'-]+){0,3})/u.exec(block.text);
    if (m && block.text.length < 220) return { name: m[1].trim(), source: 'visible byline' };
  }
  return null;
}

function collectSameAs(nodes) {
  const found = new Set();
  for (const node of nodes) {
    const sameAs = node.sameAs;
    if (!sameAs) continue;
    for (const s of Array.isArray(sameAs) ? sameAs : [sameAs]) {
      if (typeof s === 'string' && /^https?:/.test(s)) found.add(s);
    }
  }
  return [...found];
}

function buildPassages(doc, paragraphs) {
  const headingBefore = new Map();
  let lastHeading = null;
  for (const block of doc.blocks) {
    if (/^h[1-6]$/.test(block.type)) lastHeading = block.text;
    else if (block.type === 'p' && block.text.length > 40 && !headingBefore.has(block.text)) {
      headingBefore.set(block.text, lastHeading);
    }
  }
  return paragraphs.map((text, i) => {
    const wc = countWordsMixed(text);
    const pronounHits = (text.match(PRONOUNS) || []).length;
    const pronounDensity = wc ? pronounHits / wc : 1;
    const selfContained = wc >= 25 && wc <= 140 && pronounDensity < 0.09 && !WEAK_OPENERS.test(text);
    return {
      index: i,
      text,
      wordCount: wc,
      pronounDensity,
      selfContained,
      hasStat: STAT_PATTERN.test(text) ? (text.match(STAT_PATTERN) || []).length > 0 : false,
      hasAttribution: ATTRIBUTION.test(text),
      hasQuote: /[\u201c"][^\u201d"]{15,}[\u201d"]/.test(text),
      heading: headingBefore.get(text) || null,
    };
  });
}

function buildChunks(paragraphs, targetWords = 170) {
  const chunks = [];
  let current = { parts: [], words: 0 };
  const flush = () => {
    if (!current.parts.length) return;
    const text = current.parts.join(' ');
    const pronounDensity = (text.match(PRONOUNS) || []).length / Math.max(1, current.words);
    chunks.push({
      text: text.length > 320 ? `${text.slice(0, 317)}...` : text,
      wordCount: current.words,
      selfContained: pronounDensity < 0.1 && current.words >= 40 && !WEAK_OPENERS.test(text),
    });
    current = { parts: [], words: 0 };
  };
  for (const p of paragraphs) {
    const wc = countWordsMixed(p);
    if (current.words + wc > targetWords && current.parts.length) flush();
    current.parts.push(p);
    current.words += wc;
    if (current.words >= targetWords) flush();
  }
  flush();
  return chunks;
}

/**
 * Three measurements the v2 engine added, all derived from block order:
 *
 * placement  — where the first substantive claim sits, as a share of the page. Context use in
 *              long-context models is U-shaped (first and last positions win, the middle loses),
 *              so a fact buried at 60% depth is the worst place to put a fact you want quoted.
 * provenance — how many statistic-bearing paragraphs also carry attribution in the same
 *              paragraph. A number with no source in its own paragraph is one a quoting engine
 *              has to either launder or drop.
 * topic      — how concentrated the page is. Bing's 2026 guidelines ask for one topic per URL.
 */
function deriveStructureSignals(doc, passages) {
  const wordCountOf = (t) => countWordsMixed(t);
  const totalWords = Math.max(1, wordCountOf(doc.text));

  let walked = 0;
  let answerAt = null;
  let firstScreenStats = 0;
  const sectionWords = [];
  let currentHeading = null;
  let currentWords = 0;

  for (const block of doc.blocks) {
    const w = wordCountOf(block.text);
    const statsHere = (block.text.match(STAT_PATTERN) || []).length;
    if (walked <= 150) firstScreenStats += statsHere;
    if (answerAt === null && block.type === 'p' && w >= 12) {
      const hasNumber = /\d/.test(block.text);
      const isClaim = hasNumber || ATTRIBUTION.test(block.text) || /\b(is|are|means|refers to|lets|helps)\b/i.test(block.text);
      if (isClaim) {
        answerAt = {
          word: walked,
          share: Math.round((walked / totalWords) * 1000) / 1000,
          text: block.text.length > 200 ? `${block.text.slice(0, 197)}…` : block.text,
        };
      }
    }
    if (block.type === 'h2') {
      if (currentHeading !== null) sectionWords.push({ heading: currentHeading, words: currentWords });
      currentHeading = block.text;
      currentWords = 0;
    } else if (currentHeading !== null) {
      currentWords += w;
    }
    walked += w;
  }
  if (currentHeading !== null) sectionWords.push({ heading: currentHeading, words: currentWords });

  const sectionTotal = sectionWords.reduce((acc, s) => acc + s.words, 0);
  const largest = sectionWords.reduce((acc, s) => (!acc || s.words > acc.words ? s : acc), null);

  const statPassages = passages.filter((p) => p.hasStat);
  const attributed = statPassages.filter((p) => p.hasAttribution);

  return {
    placement: {
      answerAt,
      firstScreenStats,
      totalWords,
      firstScreenWords: Math.min(150, totalWords),
    },
    provenance: {
      statPassages: statPassages.length,
      attributed: attributed.length,
      share: statPassages.length ? Math.round((attributed.length / statPassages.length) * 100) / 100 : 0,
    },
    topic: {
      sections: sectionWords.length,
      largestShare: sectionTotal && largest ? Math.round((largest.words / sectionTotal) * 100) / 100 : 0,
      largestHeading: largest ? largest.heading : null,
      // A page with several H2 sections where none dominates is usually several intents
      // stapled to one URL.
      focused: sectionWords.length < 6 || !largest ? true : largest.words / Math.max(1, sectionTotal) >= 0.12,
    },
  };
}

function detectFaq(doc) {
  const hasFaqSchema = doc.jsonLd.types.some((t) => ['faqpage', 'qapage', 'question'].includes(t));
  const questionHeadings = doc.headings.filter((h) => h.text.includes('?')).length;
  const details = doc.structure.details;
  return { hasFaqSchema, questionHeadings, details, present: hasFaqSchema || questionHeadings >= 3 || details >= 3 };
}

function detectTldr(doc) {
  const markers = /^(tl;?dr|in short|key takeaways?|the short version|summary|bottom line|at a glance|what you need to know)\b/i;
  for (const block of doc.blocks.slice(0, 40)) {
    if (markers.test(block.text)) return { present: true, where: block.type, text: block.text.slice(0, 160) };
    const heading = doc.headings.find((h) => markers.test(h.text));
    if (heading) return { present: true, where: `h${heading.level}`, text: heading.text };
  }
  // A short bolded/lead paragraph immediately under the H1 also counts.
  const firstP = doc.blocks.find((b) => b.type === 'p' && countWordsMixed(b.text) > 8);
  if (firstP && countWordsMixed(firstP.text) <= 55 && doc.blocks.indexOf(firstP) < 12) {
    return { present: true, where: 'lead paragraph', text: firstP.text.slice(0, 160) };
  }
  return { present: false };
}

export function freshness(docs) {
  const values = docs.flatMap((d) => [...d.dates.published, ...d.dates.modified]);
  const latest = values.reduce((acc, d) => (!acc || d.timestamp > acc.timestamp ? d : acc), null);
  return latest ? { iso: parseDate(latest.raw)?.iso || null, raw: latest.raw } : null;
}
