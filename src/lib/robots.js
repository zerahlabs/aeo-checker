/**
 * robots.txt parsing and matching (RFC 9309 subset).
 *
 * Longest-match-wins with Allow winning ties, `*` wildcards and `$` anchors, which is
 * what Google, Bing and the major AI crawlers document. Unknown directives are kept
 * for reporting but never affect the verdict (that is also what real crawlers do with
 * `Content-Signal`, which no crawler has confirmed reading).
 */

export function parseRobots(text) {
  const lines = String(text || '').split(/\r?\n/);
  const groups = [];
  const sitemaps = [];
  const contentSignals = [];
  const unknown = new Set();
  let current = null;
  let lastWasAgent = false;

  for (const rawLine of lines) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (field === 'user-agent' || field === 'useragent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], line: groups.length };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }

    lastWasAgent = false;
    if (field === 'sitemap') {
      sitemaps.push(value);
      continue;
    }
    if (field === 'content-signal') {
      contentSignals.push(value);
      continue;
    }
    if (field === 'allow' || field === 'disallow') {
      if (!current) continue;
      // "Disallow:" with an empty value means "allow everything" — record nothing.
      if (field === 'disallow' && value === '') continue;
      current.rules.push({ type: field, path: value || '/' });
      continue;
    }
    if (!['crawl-delay', 'host', 'request-rate', 'visit-time', 'noindex'].includes(field)) unknown.add(field);
  }

  return { groups, sitemaps, contentSignals, unknown: [...unknown], raw: String(text || '') };
}

function agentMatches(token, ua) {
  if (token === '*') return true;
  const clean = String(ua || '').toLowerCase();
  if (!token) return false;
  // Crawlers match their product token as a case-insensitive substring of the UA.
  return clean.includes(token);
}

function toRegExp(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const withWildcards = escaped.replace(/\*/g, '.*');
  const anchored = withWildcards.endsWith('\\$') ? `${withWildcards.slice(0, -2)}$` : `${withWildcards}`;
  return new RegExp(`^${anchored}`);
}

/**
 * Decide whether `ua` may fetch `path` (path + query, no host).
 * Returns { allowed, rule, reason }.
 */
export function isAllowed(robots, ua, path = '/') {
  if (!robots || !robots.groups || robots.groups.length === 0) {
    return { allowed: true, rule: null, reason: 'no robots.txt rules' };
  }
  const clean = String(ua || '*').toLowerCase();

  // Specificity ranking: longest matching agent token wins, `*` only if nothing else matches.
  let bestToken = null;
  for (const group of robots.groups) {
    for (const token of group.agents) {
      if (token === '*') continue;
      if (!clean.includes(token)) continue;
      if (!bestToken || token.length > bestToken.length) bestToken = token;
    }
  }

  let candidates;
  let matchedOn;
  if (bestToken) {
    candidates = robots.groups.filter((g) => g.agents.includes(bestToken));
    matchedOn = bestToken;
  } else {
    candidates = robots.groups.filter((g) => g.agents.includes('*'));
    matchedOn = '*';
  }
  if (candidates.length === 0) return { allowed: true, rule: null, reason: `no group matches "${ua}"` };

  let winner = null;
  for (const group of candidates) {
    for (const rule of group.rules) {
      if (rule.path === '*' || rule.path === '/') {
        if (rule.type === 'disallow' && !winner) winner = { rule, len: 0 };
        if (rule.type === 'disallow' && winner && winner.len === 0) winner = { rule, len: 0 };
        continue;
      }
      if (!toRegExp(rule.path).test(path)) continue;
      const len = rule.path.replace(/\*/g, '').replace(/\$$/, '').length;
      if (!winner || len > winner.len || (len === winner.len && rule.type === 'allow')) {
        winner = { rule, len };
      }
    }
  }

  if (!winner) return { allowed: true, rule: null, reason: `no rule in group "${matchedOn}" matches ${path}` };
  return {
    allowed: winner.rule.type === 'allow',
    rule: winner.rule,
    reason:
      winner.rule.type === 'allow'
        ? `Allow: ${winner.rule.path} in group "${matchedOn}"`
        : `Disallow: ${winner.rule.path} in group "${matchedOn}"`,
  };
}

/**
 * AI + search crawlers the audit checks.
 *
 * `honors` records whether the operator documents respecting robots.txt for that token.
 * It matters because blocking a fetcher that ignores robots.txt changes nothing, and
 * blocking a *search* bot removes the site from answers even though the page is fine.
 * `purpose`: search = retrieval index that can produce citations, user = on-demand fetch
 * triggered by a person, training = model training, agent = autonomous browsing.
 */
export const CRAWLERS = [
  // Google
  { ua: 'Googlebot', label: 'Googlebot', operator: 'Google', purpose: 'search', honors: 'yes', impact: 'Indexing and therefore AI Overviews and AI Mode. Google documents no separate AI crawler for these.' },
  { ua: 'Google-Gemini', label: 'Google-Gemini', operator: 'Google', purpose: 'user', honors: 'no', impact: 'Gemini fetching on a user’s behalf. Google’s user-triggered fetchers do not consult robots.txt.' },
  { ua: 'Google-Agent', label: 'Google-Agent', operator: 'Google', purpose: 'agent', honors: 'no', impact: 'Agentic browsing on a user’s behalf; robots.txt is not the control, network policy is.' },
  { ua: 'Google-Extended', label: 'Google-Extended', operator: 'Google', purpose: 'training', honors: 'yes', impact: 'Gemini training and grounding only. Google says it does not affect Search inclusion or ranking.' },
  { ua: 'Google-CloudVertexBot', label: 'Google-CloudVertexBot', operator: 'Google', purpose: 'training', honors: 'yes', impact: 'Crawls sites their owners have explicitly asked Vertex AI to visit (AI Applications).' },
  // Microsoft
  { ua: 'Bingbot', label: 'Bingbot', operator: 'Microsoft', purpose: 'search', honors: 'yes', impact: 'The Bing index, which is also the pool Copilot and the grounding API draw from. Bing says blocking it excludes the site from grounding.' },
  { ua: 'MSNbot', label: 'MSNbot', operator: 'Microsoft', purpose: 'search', honors: 'yes', impact: 'Legacy Bing token; the 2026 AI preference meta accepts MSNbot or Bingbot.' },
  // OpenAI
  { ua: 'OAI-SearchBot', label: 'OAI-SearchBot', operator: 'OpenAI', purpose: 'search', honors: 'yes', impact: 'ChatGPT search. Blocking it means the site is not shown in ChatGPT search answers, though a navigational link can still appear. Changes take up to ~24 h.' },
  { ua: 'GPTBot', label: 'GPTBot', operator: 'OpenAI', purpose: 'training', honors: 'yes', impact: 'OpenAI training. Independent of search: allowing one does not imply the other.' },
  { ua: 'ChatGPT-User', label: 'ChatGPT-User', operator: 'OpenAI', purpose: 'user', honors: 'no', impact: 'User-triggered fetch. OpenAI says robots.txt “may not apply”. Not used to decide search inclusion.' },
  { ua: 'OAI-AdsBot', label: 'OAI-AdsBot', operator: 'OpenAI', purpose: 'agent', honors: 'yes', impact: 'Fetches landing pages for ChatGPT ads; blocking it affects ad review, not organic answers.' },
  // Anthropic
  { ua: 'ClaudeBot', label: 'ClaudeBot', operator: 'Anthropic', purpose: 'training', honors: 'yes', impact: 'Anthropic training. Honours robots.txt and Crawl-delay; an explicit rule wins over the aipref preference.' },
  { ua: 'Claude-SearchBot', label: 'Claude-SearchBot', operator: 'Anthropic', purpose: 'search', honors: 'yes', impact: 'Anthropic’s index for search answers. Anthropic warns blocking it “may reduce visibility and accuracy in user search results”.' },
  { ua: 'Claude-User', label: 'Claude-User', operator: 'Anthropic', purpose: 'user', honors: 'yes', impact: 'Live fetch for a user’s question — and unlike OpenAI’s equivalent, Anthropic says it does consult robots.txt.' },
  { ua: 'Claude-Agent', label: 'Claude-Agent', operator: 'Anthropic', purpose: 'agent', honors: 'yes', impact: 'Hosted browsers acting on a user’s behalf (introduced November 2026).' },
  // Perplexity
  { ua: 'PerplexityBot', label: 'PerplexityBot', operator: 'Perplexity', purpose: 'search', honors: 'yes', impact: 'Surfacing and linking sites in Perplexity answers.' },
  { ua: 'Perplexity-User', label: 'Perplexity-User', operator: 'Perplexity', purpose: 'user', honors: 'no', impact: 'User-triggered fetch; Perplexity says it “generally ignores robots.txt”.' },
  // Everyone else
  { ua: 'Amazonbot', label: 'Amazonbot', operator: 'Amazon', purpose: 'user', honors: 'yes', impact: 'Alexa answers and Amazon search services.' },
  { ua: 'Applebot', label: 'Applebot', operator: 'Apple', purpose: 'search', honors: 'yes', impact: 'Siri, Spotlight and Safari suggestions.' },
  { ua: 'Applebot-Extended', label: 'Applebot-Extended', operator: 'Apple', purpose: 'training', honors: 'yes', impact: 'Apple generative model training.' },
  { ua: 'CCBot', label: 'CCBot', operator: 'Common Crawl', purpose: 'training', honors: 'yes', impact: 'The crawl corpus many models train on.' },
  { ua: 'meta-externalagent', label: 'meta-externalagent', operator: 'Meta', purpose: 'training', honors: 'yes', impact: 'Meta AI training crawl.' },
  { ua: 'Bytespider', label: 'Bytespider', operator: 'ByteDance', purpose: 'training', honors: 'partial', impact: 'ByteDance crawl; robots.txt compliance has been inconsistent in practice.' },
  { ua: 'DuckAssistBot', label: 'DuckAssistBot', operator: 'DuckDuckGo', purpose: 'search', honors: 'yes', impact: 'DuckDuckGo AI-assisted answers.' },
  { ua: 'MistralAI-User', label: 'MistralAI-User', operator: 'Mistral', purpose: 'user', honors: 'yes', impact: 'Le Chat fetching for a user’s question.' },
  { ua: 'cohere-ai', label: 'cohere-ai', operator: 'Cohere', purpose: 'training', honors: 'yes', impact: 'Cohere training crawl.' },
];

/** Tokens vendors have retired. A robots.txt that only names these is not applying the rule the owner thinks. */
export const DEPRECATED_AGENTS = [
  { token: 'anthropic-ai', replaced: 'ClaudeBot', note: 'Anthropic renamed its training crawler; the old token no longer matches current Anthropic traffic.' },
  { token: 'claude-web', replaced: 'Claude-User', note: 'Retired user-fetch token.' },
  { token: 'facebookexternalhit', replaced: 'meta-externalagent', note: 'Link-preview fetcher, not the AI training crawl.' },
  { token: 'CCBot/2.0', replaced: 'CCBot', note: 'Version-suffixed token; only the product token is matched.' },
];

/** True when robots.txt names this token in any group (regardless of allow/disallow). */
export function agentIsNamed(robots, token) {
  const needle = String(token || '').toLowerCase();
  return (robots?.groups || []).some((g) => g.agents.some((a) => a === needle || a.includes(needle)));
}
