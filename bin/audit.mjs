#!/usr/bin/env node
/**
 * CLI wrapper around the same audit code the Worker runs.
 *   node bin/audit.mjs https://example.com
 *   node bin/audit.mjs https://example.com --json > report.json
 *   node bin/audit.mjs https://example.com --md
 */
import { audit, toMarkdown } from '../src/lib/audit.js';

const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith('--'));
const asJson = args.includes('--json');
const asMd = args.includes('--md');

if (!target) {
  console.error('Usage: node bin/audit.mjs <url> [--json|--md]');
  process.exit(1);
}

try {
  const report = await audit(target);
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else if (asMd) {
    console.log(toMarkdown(report));
  } else {
    console.log(`\n  ${report.url}`);
    console.log(`  overall ${report.scores.overall}/100 (${report.scores.grade}) · ${report.durationMs} ms · ${report.counts.pass} pass / ${report.counts.warn} warn / ${report.counts.fail} fail\n`);
    for (const p of report.pillars) {
      const bar = '█'.repeat(Math.round(p.score / 5)).padEnd(20, '·');
      console.log(`  ${p.label.padEnd(26)} ${bar} ${String(p.score).padStart(5)}  (weight ${Math.round(p.weight * 100)}%)`);
    }
    console.log('\n  Crawler access');
    for (const c of report.crawlerAccess) {
      console.log(`    ${c.allowed ? '✓' : '✗'} ${c.label.padEnd(22)} ${c.operator.padEnd(14)} ${c.purpose}`);
    }
    console.log('\n  Top fixes');
    for (const f of report.topFixes) {
      console.log(`    [${f.status}] ${f.label}  (−${f.pointsLost} pts)`);
      if (f.fix) console.log(`        → ${f.fix.slice(0, 150)}`);
    }
    console.log('');
  }
} catch (error) {
  console.error(`error: ${error.message}`);
  process.exit(2);
}
