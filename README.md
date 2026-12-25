# AEO Checker

**Paste a URL. Get an evidence-weighted audit of how likely a page is to be found by Google and quoted by
ChatGPT, Claude, Perplexity and Google AI Overviews.**

Live shape of the site: an audit app, a research note, an engine reference, three case studies and a method page. Everything is one
Cloudflare Worker with static assets — no database, no API keys, no model provider, no bindings beyond `ASSETS`.

```
POST /api/audit            { "url": "https://example.com/page" }   → JSON report
GET  /api/audit?url=…      &format=md                              → Markdown report
GET  /api/health                                                   → liveness
```

---

## Why this exists

The SEO/AEO/GEO literature is large, contradictory and mostly mediated through vendor blogs. This repository does
three things about that:

1. **It audits** a page across four pillars — crawl access, SEO, AEO (answer readiness) and GEO (generative
   visibility) — with 51 checks over 400 points.
2. **It cites** the evidence behind every check, at three strengths, so the score is an argument rather than a
   number. Checks where Google documents “this does not matter” still appear, and are worth almost nothing
   (llms.txt: 2 points out of 400).
3. **It admits** what it cannot see: CDN-level blocks, Search Console's generative-AI setting, off-site mentions,
   model-side knowledge, and the fact that citation sets rotate weekly.

The scoring model is deterministic: no model is called anywhere in the audit path, so the same HTML produces the
same report. That is what makes the [controlled A/B on the case-study page](public/case-study.html) meaningful
(41.9 → 92.3 with the page as the only variable).

4. **It re-scores** the same page five times — Google AI Overviews, ChatGPT, Copilot, Perplexity, Claude — using
   only the checks each engine is documented or measured to use, and caps the score when that engine's retrieval
   crawler is blocked. See `/engines` for the evidence behind each weight.
5. **It simulates queries**: the questions the page plausibly answers, scored for lexical match, the section that
   answers them, and the evidence an intent needs but the page does not carry.

## Stack

| Layer | Choice | Notes |
| --- | --- | --- |
| Runtime | Cloudflare Workers (module worker) | `src/worker.js`, `nodejs_compat` |
| Static hosting | Workers Static Assets | `public/`, `run_worker_first: true` so security headers apply |
| Parsing | Hand-written HTML/robots/JSON-LD extractor | Zero runtime dependencies; runs identically in workerd and Node |
| Frontend | Plain HTML + CSS + one ES module | No build step, no framework, CSP-friendly |
| Tests | `node:test`-less harness + jsdom smoke test | `npm test` |
| Deployment | `wrangler deploy` | Free plan is enough |

Total runtime dependencies: **none**. Dev dependencies: `wrangler`, `jsdom`.

## Run it locally

```bash
npm install
npm run dev            # http://localhost:8787
npm test               # 95 audit assertions + DOM smoke test + content lint
node bin/audit.mjs https://example.com/article     # CLI, same engine
node bin/audit.mjs https://example.com/article --json > report.json
```

### Cloudflare plan note

The audit parses up to 4 MB of HTML, which costs roughly **40–80 ms of CPU** on a typical 300–600 KB page.
Workers **Free** caps an invocation at 10 ms of CPU, so a full-page audit will exceed that on most real sites;
Workers **Paid** ($5/month) allows 30 s and runs it comfortably. Free-plan alternative: lower
`MAX_HTML_BYTES` in `src/lib/audit.js` (the parsing cost scales with page size) and accept thinner audits on
very large pages.

## Deploy to Cloudflare

```bash
npx wrangler login         # once
npm run deploy             # → https://aeo-checker.<your-subdomain>.workers.dev
```

Custom domain: add a route in `wrangler.jsonc` (or the dashboard → Workers → Triggers → Custom Domains), then
update the absolute URLs in `public/*.html` (`canonical`, `og:*`, JSON-LD), `public/robots.txt` and
`public/sitemap.xml`.

Deploying from CI: `.github/workflows/deploy.yml` runs on push to `main` and expects
`CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` repository secrets.

Everything else has no configuration: there are no KV namespaces, D1 databases, R2 buckets, secrets or variables.

## The four pillars

| Pillar | Weight | What it asks |
| --- | --- | --- |
| Crawl access | 20% | Can search and AI retrieval crawlers fetch, index and quote the page at all? |
| SEO foundation | 30% | Classic ranking signals. Retrieval still gates every citation. |
| AEO — answer readiness | 22% | Can a machine lift one clean, correct answer out of the page? |
| GEO — generative visibility | 28% | Evidence density, attribution, authorship, freshness, entity clarity. |

Full catalogue with point values and evidence classes: `public/methodology.html`.

### Not-applicable rules

A homepage has no byline, so checks that ask for one are marked `n/a` and removed from the pillar maximum
instead of being scored zero. Page types: `homepage`, `article`, `product`, `docs`, `page`.

## Project layout

```
src/worker.js            Worker entry: /api routes + static assets + security headers
src/lib/audit.js          orchestration, HTTP fetching, scoring, Markdown export
src/lib/html.js           HTML extractor (head, blocks, JSON-LD, links, images, dates, AI controls, hidden text)
src/lib/robots.js         RFC 9309 subset parser/matcher + the 26-crawler list and retired tokens
src/lib/analysis.js       derived content metrics (passages, chunks, statistics, freshness)
src/lib/checks.js         the 51 checks, their points, evidence classes and sources
src/lib/engines.js        five engine profiles: weights, gates, leverage
src/lib/queries.js        query simulation from headings, subject and intent evidence
public/                   the site (index, research, engines, case-study, methodology, 404, robots, llms.txt, sitemap)
public/assets/app.js      the audit interface
test/run.mjs              fixture server + 95 assertions
test/dom.mjs              jsdom smoke test of the interface
research/NOTES.md         the research dossier every claim on /research traces to
research/scans/*.json     full reports behind every number on /case-study
research/run-case-study.mjs  regenerates those scans
bin/audit.mjs             CLI wrapper
```

## Research behind the scoring

Primary sources, all linked on the site:

- **Google Search Central** — *Optimizing your website for generative AI features* (2026-05-15, updated
  2026-07-10) and the retired *AI features and your website* (2025-12-10); robots.txt and snippet-control docs.
- **Aggarwal et al.**, *GEO: Generative Engine Optimization*, KDD 2024 (arXiv:2311.09735).
- **Liu, Zhang & Liang**, *Evaluating Verifiability in Generative Search Engines*, EMNLP 2023 Findings
  (arXiv:2304.09848) — the Stanford citation audit: 51.5% recall, 74.5% precision, r = −0.96 against perceived
  utility.
- **Chen & Koudas** (Toronto, 2026), *What Drives AI Citations?* (arXiv:2610.15033).
- **Kumar et al.**, *GEO-16* (arXiv:2509.10762).
- **Liu, Zhang & Liang**, *Lost in the Middle: How Language Models Use Long Contexts*, TACL 2024
  (arXiv:2307.03172) — the U-shaped position effect behind the answer-placement check.
- **Bing Webmaster Guidelines**, rewritten February 2026 to cover Copilot and the grounding API; the 2026 AI
  training / AI grounding split; the AI Performance report in Webmaster Tools.
- **OpenAI** and **Anthropic** crawler documentation (2026), including the deprecated-token list we warn about.
- **Pew Research Center**, AI summaries and clicks, 22 July 2025.
- **Cloudflare** crawl-to-refer data; **SISTRIX**, **AirOps**, **Ahrefs**, **TJ Digital** 2026 matched-pair and
  panel studies.

Where those studies disagree — schema markup, heading counts, whether structure predicts survival — the
disagreement is described on `/research` rather than averaged away.

## API notes

- One page per request. The audit fetches the page, `/robots.txt`, `/llms.txt` and the sitemap.
- 4 MB page cap, 1 MB side-file cap, 12 s timeout, 5 redirects. Private and loopback hosts are refused
  (`AEO_ALLOW_PRIVATE=1` for the CLI, used only by the fixtures).
- Results are cached in-memory per isolate for 10 minutes (`refresh: true` bypasses it). No persistence.
- Deterministic output: report JSON includes the fetcher timestamp, the pillar maths and per-check evidence.

## Limitations

Stated in the product and repeated here: a scan is one page on one day, fetched as an honest generic bot. It
cannot see Search Console state, CDN-level bot rules, off-site citations, or model-side knowledge. The measured
effect of being cited on clicks was ~1% of visits in Pew's data — this tool optimises for being *quotable*, not
for a traffic forecast.

## License

MIT.
