/**
 * Engine profiles.
 *
 * Same checks, five different readers. Each profile re-weights the four pillars and
 * tilts individual checks, then applies the hard gate that actually decides whether the
 * engine can cite the page at all (its retrieval crawler in robots.txt, or the page being
 * unindexable).
 *
 * The tilts are deliberately modest (0.8–1.4). They are relative emphasis, not a claim that
 * any engine has published its ranking function. Each profile records the observation it is
 * based on, so the argument can be checked and argued with.
 */

export const ENGINES = [
  {
    id: 'google',
    name: 'Google AI Overviews & AI Mode',
    short: 'Google',
    gate: 'Googlebot',
    retrieval: 'Googlebot → Search index, then query fan-out across sub-queries',
    weights: {
      'search-crawler-access': 3,
      indexable: 3,
      'snippet-eligible': 3,
      'text-in-html': 3,
      title: 3,
      'content-depth': 2,
      'heading-structure': 2,
      'question-headings': 2,
      'internal-links': 2,
      author: 2,
      'structured-data': 2,
      'page-experience': 2,
      entity: 1,
      freshness: 1,
    },
    basis:
      'Google documents no AI-specific requirements: indexed, snippet-eligible, and included in the Search Console generative-AI control. Retrieval runs on the core ranking systems, so classic crawl and quality signals dominate.',
    sources: ['Google Search Central, Optimizing your website for generative AI features (Jul 2026)', 'Pew Research Center (2025)'],
    caveats: [
      'AI Overviews only trigger when Google judges them “additive to classic Search”.',
      'AI Overviews and AI Mode use different models, so a link in one is not a link in the other.',
      'Excluding a property in Search Console removes it regardless of on-page quality — we cannot see that setting.',
    ],
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT Search',
    short: 'ChatGPT',
    gate: 'OAI-SearchBot',
    retrieval: 'OAI-SearchBot → OpenAI’s own index; ChatGPT rewrites the question into its own searches',
    weights: {
      'search-crawler-access': 0,
      'ai-retrieval-access': 3,
      indexable: 3,
      title: 3,
      'answer-first': 3,
      'answer-placement': 2,
      'extractable-passages': 3,
      'content-depth': 2,
      citations: 2,
      statistics: 2,
      'heading-structure': 2,
      'hidden-text': 2,
      'paragraph-size': 1,
      freshness: 1,
    },
    basis:
      'Toronto (2026): for each question ChatGPT consults about 26 pages and cites 3; it cites 43.8% of the pages its own search ranks first and 3.5% of those at ranks 11–20. Ahrefs measured title–prompt similarity at 0.602 for cited pages against 0.484 for uncited ones.',
    sources: ['Chen & Koudas, What Drives AI Citations? (2026)', 'Ahrefs, 1.4M prompt analysis (2026)'],
    caveats: [
      'Blocking OAI-SearchBot means the site is not shown in ChatGPT search answers, though it can still appear as a navigational link (OpenAI).',
      'A robots.txt change can take ~24 hours to reach OpenAI’s search systems.',
      'ChatGPT-User fetches on a person’s behalf and OpenAI says robots.txt “may not apply” to it.',
    ],
  },
  {
    id: 'copilot',
    name: 'Microsoft Copilot (Bing grounding)',
    short: 'Copilot',
    gate: 'Bingbot',
    retrieval: 'Bingbot → Bing index and grounding service; Copilot sends a short generated query to Bing',
    weights: {
      'search-crawler-access': 3,
      'copilot-controls': 3,
      indexable: 3,
      'hidden-text': 3,
      'answer-first': 3,
      freshness: 3,
      tables: 3,
      lists: 2,
      'question-headings': 2,
      'structured-data': 2,
      'faq-block': 2,
      'one-topic': 2,
      'claim-provenance': 2,
      'crawler-policy-explicit': 1,
      entity: 1,
    },
    basis:
      'Bing rewrote its Webmaster Guidelines in February 2026 to cover Copilot and grounding API results, and names GEO directly. They ask for facts that can be verified independently, one topic per URL, essential information near the top, and warn that stale facts “can directly produce wrong answers” in grounding.',
    sources: ['Bing Webmaster Guidelines (rewritten Feb 2026)', 'Bing AI Performance report, Webmaster Tools (Feb 2026)'],
    caveats: [
      'Copilot has no crawler of its own; Bingbot is the bot that matters.',
      'NOARCHIVE prevents content being used in Copilot answers; NOCACHE limits citations to URL, title and snippet.',
      'From 2027 Microsoft separates AI training from AI grounding, and grounding can only be set page by page.',
    ],
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    short: 'Perplexity',
    gate: 'PerplexityBot',
    retrieval: 'PerplexityBot → live web retrieval at question time; many sources per answer',
    weights: {
      'ai-retrieval-access': 3,
      indexable: 3,
      freshness: 4,
      citations: 3,
      statistics: 3,
      quotations: 2,
      'claim-provenance': 2,
      'extractable-passages': 2,
      tables: 1,
      'content-depth': 1,
      author: 1,
    },
    basis:
      'Perplexity cites more sources per answer than the others (18.2 in one 2026 count, 21.9 in another) and weights recency heavily. GEO-bench replication on Perplexity found the same ordering as the simulated engine: quotations and statistics first, keyword stuffing last.',
    sources: ['Onely citation study (Nov 2026)', 'Aggarwal et al., GEO (KDD 2024), Perplexity replication'],
    caveats: [
      'Perplexity-User fetches for a live question and Perplexity says it “generally ignores robots.txt”.',
      'PerplexityBot is documented as a search crawler, not a training crawler.',
    ],
  },
  {
    id: 'claude',
    name: 'Claude (web search)',
    short: 'Claude',
    gate: 'Claude-SearchBot',
    retrieval: 'Claude-SearchBot → index for Claude search; Claude-User fetches live pages and honours robots.txt',
    weights: {
      'ai-retrieval-access': 3,
      indexable: 3,
      'extractable-passages': 3,
      citations: 3,
      quotations: 3,
      'claim-provenance': 2,
      'paragraph-size': 2,
      'answer-placement': 2,
      freshness: 2,
      'content-depth': 2,
      'hidden-text': 1,
      author: 1,
    },
    basis:
      'Anthropic runs three separate bots and says all three honour robots.txt — including Claude-User, unlike OpenAI’s user fetcher. Anthropic began recognising the IETF “no AI training” preference on 30 October 2026, with a named ClaudeBot rule taking priority.',
    sources: ['Anthropic crawler documentation (2026)', 'AI user-agent reference (Nov 2026)'],
    caveats: [
      'Blocking Claude-SearchBot “may reduce visibility and accuracy in user search results” (Anthropic).',
      'Blocking Anthropic’s IP ranges rather than using robots.txt can stop it reading robots.txt at all.',
    ],
  },
];

const clamp = (n) => Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0));

/**
 * Score one engine against the checks it actually uses.
 *
 * Each profile weights 10–15 checks that its vendor documents or that published studies
 * found predictive. A hard gate is applied first: a blocked retrieval crawler or an
 * unindexable page caps the score, because no amount of on-page work survives it.
 */
export function scoreEngine(engine, { checks, crawlerAccess, pageIndexable }) {
  const byId = new Map(checks.map((c) => [c.id, c]));
  const gateCrawler = (crawlerAccess || []).find((c) => c.ua.toLowerCase() === engine.gate.toLowerCase());
  const gateBlocked = gateCrawler ? !gateCrawler.allowed : false;

  const weighted = [];
  for (const [id, weight] of Object.entries(engine.weights)) {
    const check = byId.get(id);
    if (!check || check.applicable === false || weight <= 0) continue;
    weighted.push({ check, weight });
  }

  const totalWeight = weighted.reduce((acc, x) => acc + x.weight, 0);
  const raw = totalWeight ? weighted.reduce((acc, x) => acc + x.weight * clamp(x.check.score), 0) / totalWeight : 0;
  let score = Math.round(clamp(raw) * 1000) / 10;

  let capReason = null;
  if (!pageIndexable) {
    capReason = 'The page is not indexable, so no engine can cite it.';
    score = Math.min(score, 0);
  } else if (gateBlocked) {
    capReason = `${engine.gate} is blocked in robots.txt. This engine cannot retrieve the page, so no on-page work moves its score until that rule is lifted.`;
    score = Math.min(score, 32);
  }

  const leverage = weighted
    .map(({ check, weight }) => ({
      id: check.id,
      label: check.label,
      pillar: check.pillar,
      weight,
      lost: Math.round(weight * (1 - check.score) * 10) / 10,
      score: check.score,
      status: check.status,
      fix: check.fix,
    }))
    .filter((x) => x.lost > 0)
    .sort((a, b) => b.lost - a.lost)
    .slice(0, 3);

  return {
    id: engine.id,
    name: engine.name,
    short: engine.short,
    retrieval: engine.retrieval,
    score,
    grade: capReason && gateBlocked ? 'blocked' : score >= 85 ? 'strong' : score >= 70 ? 'fair' : score >= 50 ? 'weak' : 'blocked',
    gate: { crawler: engine.gate, blocked: gateBlocked, capped: capReason },
    uses: weighted.length,
    leverage,
    basis: engine.basis,
    sources: engine.sources,
    caveats: engine.caveats,
  };
}

export function scoreEngines({ checks, crawlerAccess, pageIndexable }) {
  return ENGINES.map((engine) => scoreEngine(engine, { checks, crawlerAccess, pageIndexable }));
}

/** How far apart the engines land on this page. A wide spread means engine-specific work pays. */
export function engineSpread(engines) {
  if (!engines || !engines.length) return 0;
  const scores = engines.map((e) => e.score);
  return Math.round((Math.max(...scores) - Math.min(...scores)) * 10) / 10;
}
