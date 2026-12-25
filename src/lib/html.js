/**
 * A dependency-free, deliberately small HTML extractor.
 *
 * It runs both in workerd (Workers) and in Node (tests, CLI audits), so the same
 * parsing code backs the API and the fixtures. It is not a spec-compliant parser:
 * it targets the structures an audit actually reads (head metadata, headings,
 * block-level text, links, images, JSON-LD, tables and lists).
 */

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '\u2019',
  lsquo: '\u2018', ldquo: '\u201c', rdquo: '\u201d', mdash: '\u2014', ndash: '\u2013',
  hellip: '\u2026', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', middot: '\u00b7',
  bull: '\u2022', deg: '\u00b0', eacute: '\u00e9', egrave: '\u00e8', uuml: '\u00fc',
  ouml: '\u00f6', auml: '\u00e4', szlig: '\u00df', agrave: '\u00e0', ccedil: '\u00e7',
  pound: '\u00a3', euro: '\u20ac', yen: '\u00a5', times: '\u00d7', divide: '\u00f7',
  laquo: '\u00ab', raquo: '\u00bb', frac12: '\u00bd', frac14: '\u00bc', plusmn: '\u00b1',
};

export function decodeEntities(input) {
  if (!input || input.indexOf('&') === -1) return input || '';
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (match, body) => {
    if (body[0] === '#') {
      const isHex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    const named = ENTITIES[body.toLowerCase()];
    return named === undefined ? match : named;
  });
}

function stripTags(html) {
  return html.replace(/<[^>]*>/g, ' ');
}

export function normalizeText(input) {
  return decodeEntities(String(input || ''))
    .replace(/[\u00a0\u200b\u200c\u200d\ufeff]/g, ' ')
    .replace(/[ \t\r\n\f\v]+/g, ' ')
    .trim();
}

function attr(tag, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
  const m = re.exec(tag);
  if (!m) return null;
  const value = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
  return value === undefined ? null : decodeEntities(value);
}

const BLOCK_TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'blockquote', 'figcaption', 'td', 'th', 'dt', 'dd'];

/** Collect `{type, text}` blocks for the tags an audit reads. */
function collectBlocks(html) {
  const blocks = [];
  const re = new RegExp(`<(${BLOCK_TAGS.join('|')})\\b([^>]*)>([\\s\\S]*?)<\\/\\1\\s*>`, 'gi');
  let m;
  while ((m = re.exec(html)) !== null) {
    const tag = m[1].toLowerCase();
    const text = normalizeText(stripTags(m[3]));
    if (text) blocks.push({ type: tag, text, attrs: m[2] || '' });
  }
  return blocks;
}

function collectJsonLd(html) {
  const out = [];
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const raw = m[1].trim().replace(/^<!\[CDATA\[|\]\]>$/g, '');
    if (!raw) continue;
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Common real-world failure: trailing comma, unescaped newline, comment.
      const repaired = raw
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/[\u0000-\u001f]+/g, ' ');
      try {
        parsed = JSON.parse(repaired);
      } catch {
        parsed = null;
      }
    }
    if (parsed) out.push({ raw, parsed });
  }
  return out;
}

function walkJsonLd(node, visit) {
  if (!node) return;
  if (Array.isArray(node)) {
    for (const item of node) walkJsonLd(item, visit);
    return;
  }
  if (typeof node !== 'object') return;
  visit(node);
  if (node['@graph']) walkJsonLd(node['@graph'], visit);
  for (const key of ['mainEntity', 'itemListElement', 'hasPart', 'about', 'author', 'publisher', 'isPartOf', 'mainEntityOfPage']) {
    if (node[key]) walkJsonLd(node[key], visit);
  }
}

function typeOf(node) {
  const t = node['@type'] || node.type;
  if (!t) return [];
  return (Array.isArray(t) ? t : [t]).map((x) => String(x).toLowerCase());
}

export function parseHtml(html, pageUrl) {
  const src = String(html || '');
  const lower = src.toLowerCase();

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(src);
  const title = titleMatch ? normalizeText(titleMatch[1]) : '';

  const metas = [];
  const metaRe = /<meta\b[^>]*>/gi;
  let m;
  while ((m = metaRe.exec(src)) !== null) {
    const tag = m[0];
    const content = attr(tag, 'content');
    if (content === null) continue;
    metas.push({
      name: (attr(tag, 'name') || '').toLowerCase() || null,
      property: (attr(tag, 'property') || '').toLowerCase() || null,
      httpEquiv: (attr(tag, 'http-equiv') || '').toLowerCase() || null,
      content,
    });
  }
  const metaByName = (name) => {
    const hit = metas.find((x) => x.name === name || x.property === name);
    return hit ? hit.content : null;
  };

  const links = [];
  const linkRe = /<link\b[^>]*>/gi;
  while ((m = linkRe.exec(src)) !== null) {
    const tag = m[0];
    const rel = (attr(tag, 'rel') || '').toLowerCase();
    if (!rel) continue;
    links.push({ rel, href: attr(tag, 'href') || '', hreflang: attr(tag, 'hreflang'), sizes: attr(tag, 'sizes') });
  }

  const htmlTag = /<html\b([^>]*)>/i.exec(src);
  const lang = htmlTag ? (attr(htmlTag[0], 'lang') || '').trim() : '';

  const anchors = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  while ((m = anchorRe.exec(src)) !== null) {
    const href = attr(m[0], 'href');
    if (!href) continue;
    const text = normalizeText(stripTags(m[2])).slice(0, 200);
    anchors.push({
      href,
      text,
      rel: (attr(m[0], 'rel') || '').toLowerCase(),
      ariaLabel: attr(m[0], 'aria-label'),
      target: attr(m[0], 'target'),
    });
  }

  const images = [];
  const imgRe = /<img\b[^>]*>/gi;
  while ((m = imgRe.exec(src)) !== null) {
    images.push({
      src: attr(m[0], 'src') || attr(m[0], 'data-src') || '',
      alt: attr(m[0], 'alt'),
      loading: (attr(m[0], 'loading') || '').toLowerCase() || null,
      width: attr(m[0], 'width'),
      height: attr(m[0], 'height'),
    });
  }

  const jsonLdNodes = [];
  const jsonLdBlocks = collectJsonLd(src);
  for (const block of jsonLdBlocks) {
    walkJsonLd(block.parsed, (node) => jsonLdNodes.push(node));
  }
  const jsonLdTypes = new Set();
  for (const node of jsonLdNodes) for (const t of typeOf(node)) jsonLdTypes.add(t);

  // Visible text: drop non-content containers, then walk block tags.
  const contentHtml = src
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<template\b[\s\S]*?<\/template>/gi, ' ')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(contentHtml);
  const articleMatch = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(contentHtml);
  const mainHtml = mainMatch ? mainMatch[1] : articleMatch ? articleMatch[1] : '';

  // Visible text is every word a reader sees, with block boundaries kept as newlines.
  // `<div>`-soup pages have no <p> tags, so text and structure are collected separately.
  const textHtml = contentHtml
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|header|footer|blockquote|td|th|dd|dt|figcaption)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
  const text = decodeEntities(textHtml.replace(/<[^>]*>/g, ' '))
    .replace(/[\u00a0\u200b\u200c\u200d\ufeff]/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t\r\f\v]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');

  const blocks = collectBlocks(contentHtml);
  const mainBlocks = mainHtml ? collectBlocks(mainHtml) : [];
  const blockChars = blocks.reduce((n, b) => n + b.text.length, 0);
  if (blockChars < Math.min(600, text.length * 0.5)) {
    // No paragraph markup: fall back to line-level blocks so the audit can read it.
    const seen = new Set(blocks.map((b) => b.text));
    for (const line of text.split('\n')) {
      if (line.length < 40 || seen.has(line)) continue;
      blocks.push({ type: 'p', text: line, attrs: '', synthetic: true });
      seen.add(line);
    }
  }

  const wordCount = countWords(text);
  const mainWordCount = mainBlocks.length ? countWords(mainBlocks.map((b) => b.text).join(' ')) : 0;

  const headings = blocks
    .filter((b) => /^h[1-6]$/.test(b.type))
    .map((b) => ({ level: Number(b.type[1]), text: b.text }));

  const tables = countTags(contentHtml, 'table');
  const listItems = countTags(contentHtml, 'li');
  const orderedLists = countTags(contentHtml, 'ol');
  const unorderedLists = countTags(contentHtml, 'ul');
  const blockquotes = countTags(contentHtml, 'blockquote');
  const citeTags = countTags(contentHtml, 'cite');
  const details = countTags(contentHtml, 'details');
  const definitionLists = countTags(contentHtml, 'dl');
  const figures = countTags(contentHtml, 'figure');
  const timeTags = [...contentHtml.matchAll(/<time\b[^>]*>/gi)].map((x) => x[0]);
  const tableRows = countTags(contentHtml, 'tr');
  const thCells = countTags(contentHtml, 'th');

  const canonical = links.find((l) => l.rel.split(/\s+/).includes('canonical'));
  const scriptCount = (lower.match(/<script\b/g) || []).length;
  const inlineScriptBytes = sumMatch(src, /<script\b[^>]*>([\s\S]*?)<\/script>/gi, 1);
  const stylesheetCount = links.filter((l) => l.rel.split(/\s+/).includes('stylesheet')).length;
  const inlineStyleBytes = sumMatch(src, /<style\b[^>]*>([\s\S]*?)<\/style>/gi, 1);

  const h1s = headings.filter((h) => h.level === 1);
  const base = pageUrl ? safeUrl(pageUrl) : null;

  const linksOut = anchors.map((a) => {
    const url = base ? resolveUrl(a.href, base) : null;
    return {
      ...a,
      url: url ? url.href : null,
      host: url ? url.hostname.replace(/^www\./, '') : null,
      external: url && base ? url.hostname.replace(/^www\./, '') !== base.hostname.replace(/^www\./, '') : false,
      protocol: url ? url.protocol : null,
    };
  });

  const dates = collectDates({ jsonLdNodes, metas, timeTags, blocks });

  return {
    host: base ? base.hostname.replace(/^www\./, '') : null,
    title,
    titleLength: title.length,
    lang,
    metas,
    metaByName,
    links,
    canonical: canonical ? canonical.href : null,
    hreflang: links.filter((l) => l.hreflang).map((l) => ({ hreflang: l.hreflang, href: l.href })),
    anchors: linksOut,
    images,
    jsonLd: {
      blocks: jsonLdBlocks.length,
      nodes: jsonLdNodes,
      types: [...jsonLdTypes],
      articleTypes: [...jsonLdTypes].filter((t) => ['article', 'newsarticle', 'blogposting', 'techarticle', 'report'].includes(t)),
    },
    blocks,
    mainBlocks,
    text,
    wordCount,
    mainWordCount,
    headings,
    h1s,
    structure: {
      tables,
      tableRows,
      thCells,
      listItems,
      orderedLists,
      unorderedLists,
      blockquotes,
      citeTags,
      details,
      definitionLists,
      figures,
      timeTags: timeTags.length,
      hasMain: /<main\b/i.test(src),
      hasArticle: /<article\b/i.test(src),
      hasHeader: /<header\b/i.test(src),
      hasNav: /<nav\b/i.test(src),
      hasFooter: /<footer\b/i.test(src),
      hasAside: /<aside\b/i.test(src),
      hasAriaLabels: /aria-label=/i.test(src),
      hasFigcaption: /<figcaption\b/i.test(src),
    },
    perf: {
      bytes: byteLength(src),
      scripts: scriptCount,
      stylesheets: stylesheetCount,
      inlineScriptBytes,
      inlineStyleBytes,
      renderBlockingScripts: countMatch(src, /<script\b(?![^>]*\b(?:async|defer|type\s*=\s*["']?module)\b)[^>]*src=/gi),
      imagesWithoutDimensions: images.filter((i) => !i.width || !i.height).length,
      imagesLazy: images.filter((i) => i.loading === 'lazy').length,
      imagesMissingAlt: images.filter((i) => !i.alt || !i.alt.trim()).length,
    },
    dates,
    openGraph: {
      title: metaByName('og:title'),
      description: metaByName('og:description'),
      image: metaByName('og:image'),
      type: metaByName('og:type'),
      siteName: metaByName('og:site_name'),
    },
    twitter: {
      card: metaByName('twitter:card'),
      title: metaByName('twitter:title'),
      description: metaByName('twitter:description'),
    },
  };
}

function collectDates({ jsonLdNodes, metas, timeTags, blocks }) {
  const dates = { published: [], modified: [], visible: [], timeTagDates: [] };
  const push = (arr, value, source) => {
    if (!value || typeof value !== 'string') return;
    const raw = value.trim();
    if (!raw) return;
    const parsed = parseDate(raw);
    if (!parsed) return;
    if (arr.some((d) => d.iso === parsed.iso)) return;
    arr.push({ raw, iso: parsed.iso, timestamp: parsed.timestamp, source });
  };

  for (const node of jsonLdNodes) {
    if (node.datePublished) push(dates.published, node.datePublished, 'json-ld datePublished');
    if (node.dateModified) push(dates.modified, node.dateModified, 'json-ld dateModified');
    if (node.dateCreated) push(dates.published, node.dateCreated, 'json-ld dateCreated');
    if (node.uploadDate) push(dates.published, node.uploadDate, 'json-ld uploadDate');
  }
  for (const meta of metas) {
    if (meta.property === 'article:published_time' || meta.name === 'date' || meta.name === 'pubdate') {
      push(dates.published, meta.content, `meta ${meta.property || meta.name}`);
    }
    if (meta.property === 'article:modified_time' || meta.name === 'last-modified') {
      push(dates.modified, meta.content, `meta ${meta.property || meta.name}`);
    }
  }
  for (const tag of timeTags) {
    const dt = attr(tag, 'datetime');
    if (dt) push(dates.timeTagDates, dt, 'time[datetime]');
  }

  const monthNames = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec';
  const patterns = [
    new RegExp(`\\b(?:updated|last updated|revised|modified)\\b[^0-9]{0,20}(\\d{1,2}\\s+(?:${monthNames})\\.?\\s+\\d{4}|(?:${monthNames})\\.?\\s+\\d{1,2},?\\s+\\d{4}|\\d{4}-\\d{2}-\\d{2})`, 'gi'),
    new RegExp(`\\b(?:published|posted|posted on)\\b[^0-9]{0,20}(\\d{1,2}\\s+(?:${monthNames})\\.?\\s+\\d{4}|(?:${monthNames})\\.?\\s+\\d{1,2},?\\s+\\d{4}|\\d{4}-\\d{2}-\\d{2})`, 'gi'),
  ];
  for (const block of blocks.slice(0, 60)) {
    if (block.type !== 'p' && block.type !== 'li' && !/^h[1-6]$/.test(block.type)) continue;
    if (block.text.length > 400) continue;
    for (const re of patterns) {
      re.lastIndex = 0;
      let mm;
      while ((mm = re.exec(block.text)) !== null) {
        const verb = mm[0].toLowerCase();
        const target = /updat|revis|modif/.test(verb) ? dates.modified : dates.published;
        push(target, mm[1], 'visible text');
        push(dates.visible, mm[1], 'visible text');
      }
    }
  }
  return dates;
}

export function parseDate(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  let date;
  if (iso) {
    date = new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
  } else {
    const cleaned = raw.replace(/^(\d{1,2})(st|nd|rd|th)/i, '$1').replace(/\b(updated|published|last|modified|on)\b/gi, '').trim();
    if (!/\d{4}/.test(cleaned)) return null;
    date = new Date(cleaned);
  }
  if (!date || Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  if (year < 1990 || year > 2100) return null;
  return { iso: date.toISOString().slice(0, 10), timestamp: date.getTime() };
}

function countTags(html, tag) {
  return (html.match(new RegExp(`<${tag}\\b`, 'gi')) || []).length;
}

function countMatch(html, re) {
  return (html.match(re) || []).length;
}

function sumMatch(html, re, group = 1) {
  let total = 0;
  let m;
  const rx = new RegExp(re.source, re.flags);
  while ((m = rx.exec(html)) !== null) total += byteLength(m[group] || '');
  return total;
}

export function countWords(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;

/** Words per token approximation, CJK-aware (roughly 1 token per char count / 1.6). */
export function countWordsMixed(text) {
  const value = String(text || '');
  if (!CJK.test(value)) return countWords(value);
  const cjkChars = (value.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g) || []).length;
  const latin = countWords(value.replace(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g, ' '));
  return latin + Math.round(cjkChars / 1.6);
}

export function byteLength(text) {
  const value = String(text || '');
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

export function safeUrl(value, base) {
  try {
    return base ? new URL(value, base) : new URL(value);
  } catch {
    return null;
  }
}

export function resolveUrl(href, base) {
  if (!href) return null;
  const trimmed = href.trim();
  if (/^(mailto:|tel:|javascript:|#|data:)/i.test(trimmed)) return null;
  return safeUrl(trimmed, base);
}

/** Split prose into sentences without a full NLP stack. */
export function splitSentences(text) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (!value) return [];
  return value
    .split(/(?<=[.!?])["'\u201d\u2019)\]]?\s+(?=[A-Z0-9"'\u201c\u2018(\[])/)
    .map((s) => s.trim())
    .filter(Boolean);
}
