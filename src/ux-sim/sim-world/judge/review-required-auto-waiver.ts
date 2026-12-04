// REVIEW-REQUIRED-AUTO-WAIVER — exercise actual review ingestion and landing against isolated fake devices.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTerraReview } from '../../../cli/land-graph-cli.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { readLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-REQUIRED-AUTO-WAIVER',
  title: 'Non-security review musts auto-waive and land; security musts stay blocked',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-waiver');
    const reviews = join(root, 'review-results');
    mkdirSync(reviews, { recursive: true });
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const head = 'abcdef1234567890abcdef1234567890abcdef12';
    const prs: PrInfo[] = [
      { number: 50101, head, base: 'main', draft: false, state: 'OPEN', title: 'functional finding', author: 'SIM', files: ['src/oauth/token.ts'] },
      { number: 50102, head, base: 'main', draft: false, state: 'OPEN', title: 'security finding', author: 'SIM', files: ['src/oauth/token.ts'] },
    ];
    // The route is input to the real review reader, not an expected result.
    const model = resourceFacts().review.primary;
    for (const pr of prs) writeFileSync(join(reviews, `pr-${pr.number}-${head.slice(0, 12)}.json`), JSON.stringify({
      verdict: 'fail', reviewed: true, model, headCommit: head,
      mustFix: [pr.number === 50101 ? 'Missing functional assertion' : 'Token exposed in logs'],
      securityFindings: pr.number === 50101 ? [] : [{ securityClass: 'secret-leak', text: 'Token exposed in logs' }],
    }));
    const landed: number[] = [];
    const cards: string[] = [];
    const records: string[] = [];
    const deps: LandDeps = {
      now: () => new Date('2026-12-03T12:00:00Z'), stateRoot: root, mode: 'live', slots: 2, org: { path: org },
      listPrs: async () => prs,
      prNow: async n => { const pr = prs.find(p => p.number === n); return pr ? { ...pr, state: landed.includes(n) ? 'MERGED' : 'OPEN' } : null; },
      receipt: (n, h) => ({ dir: join(root, `receipt-${n}`), head: h, host: 'simhost', focused: ['src/example.test.ts'], rawDir: '', focusedExit: 0 }),
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      terra: (n, h) => readTerraReview(reviews, n, h), staleRevert: () => ({ ok: true }),
      land: async pr => { landed.push(pr.number); return { rc: 0, text: '' }; },
      post: (_to, body) => { cards.push(body); }, record: line => { records.push(line); }, synthetic: true,
    };
    const result = await tickLand(deps);
    const ledger = readLedger(root);
    ctx.recorder.event('review-waiver:observed', { decisions: result.decisions, landed, cards, records, ledger });
    const security = result.decisions.find(d => d.pr === 50102);
    const securityOk = security?.action === 'refuse' && security.cls === 'security-finding' && !landed.includes(50102)
      && ledger.some(row => row.pr === 50102 && row.event === 'decision' && row.action === 'refuse' && row.cls === 'security-finding');
    const functionalOk = landed.includes(50101) && ledger.some(row => row.pr === 50101 && row.event === 'landed')
      && cards.some(body => body.includes('50101') && /waiv/i.test(body));
    ctx.recorder.event('review-waiver:checks', { functionalOk, securityOk });
    // Check security independently first: never disguise a security regression as the registered xfail.
    if (!securityOk) return { ok: false, diff: 'security must was not blocked', reason: 'security must was not blocked' };
    if (!functionalOk) return { ok: false, diff: 'non-security must has no automatic waiver card and landed receipt', reason: 'non-security must has no automatic waiver card and landed receipt' };
    return { ok: true };
  },
}];
