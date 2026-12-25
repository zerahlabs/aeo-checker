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

/** AI + search crawlers the audit checks, grouped by what the operator says they use them for. */
export const CRAWLERS = [
  { ua: 'Googlebot', label: 'Googlebot', operator: 'Google', purpose: 'search', impact: 'Indexing and AI Overviews / AI Mode. This is the only Search access lever Google documents.' },
  { ua: 'Google-Extended', label: 'Google-Extended', operator: 'Google', purpose: 'training', impact: 'Gemini training and grounding. Google says it does not affect Search inclusion or ranking.' },
  { ua: 'Bingbot', label: 'Bingbot', operator: 'Microsoft', purpose: 'search', impact: 'Bing index, which also feeds Copilot answers.' },
  { ua: 'GPTBot', label: 'GPTBot', operator: 'OpenAI', purpose: 'training', impact: 'OpenAI model training. Separate from the search crawler.' },
  { ua: 'OAI-SearchBot', label: 'OAI-SearchBot', operator: 'OpenAI', purpose: 'search', impact: 'Surfacing sites in ChatGPT search results and its link list.' },
  { ua: 'ChatGPT-User', label: 'ChatGPT-User', operator: 'OpenAI', purpose: 'user', impact: 'Live fetch triggered by a person. OpenAI says robots.txt "may not apply".' },
  { ua: 'ClaudeBot', label: 'ClaudeBot', operator: 'Anthropic', purpose: 'training', impact: 'Anthropic training crawl.' },
  { ua: 'Claude-SearchBot', label: 'Claude-SearchBot', operator: 'Anthropic', purpose: 'search', impact: 'Anthropic search-style crawling for citations.' },
  { ua: 'PerplexityBot', label: 'PerplexityBot', operator: 'Perplexity', purpose: 'search', impact: 'Surfacing and linking sites in Perplexity answers.' },
  { ua: 'Perplexity-User', label: 'Perplexity-User', operator: 'Perplexity', purpose: 'user', impact: 'User-triggered fetch; Perplexity says it generally ignores robots.txt.' },
  { ua: 'CCBot', label: 'CCBot', operator: 'Common Crawl', purpose: 'training', impact: 'The corpus many models are trained on.' },
  { ua: 'Applebot', label: 'Applebot', operator: 'Apple', purpose: 'search', impact: 'Siri, Spotlight and Safari suggestions.' },
  { ua: 'Applebot-Extended', label: 'Applebot-Extended', operator: 'Apple', purpose: 'training', impact: 'Apple generative model training.' },
  { ua: 'meta-externalagent', label: 'meta-externalagent', operator: 'Meta', purpose: 'training', impact: 'Meta AI training crawl.' },
  { ua: 'Bytespider', label: 'Bytespider', operator: 'ByteDance', purpose: 'training', impact: 'ByteDance training crawl.' },
];
