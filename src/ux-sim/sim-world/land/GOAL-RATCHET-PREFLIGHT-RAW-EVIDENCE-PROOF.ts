// RATCHET-PREFLIGHT-RAW-EVIDENCE (0.4.18 · OP 12-17 04:4x) — a ratchet-preflight refusal row carries the failing test's raw evidence.
// The real land tick (tickLand · live) lands one PR whose land command answers rc=6 with the 12-17 03:46 KST output shape (#47067:
// runL8ShadowQueue fail · its error / Expected / Received lines · the RATCHET_PREFLIGHT result line naming the host it ran on), while a
// second PR's land is already in flight in the ledger. The refused row must carry raw.assert (the assertion) · raw.tail (≤ 40 lines) ·
// raw.host · raw.fallbackFrom · raw.concurrent = 1. A non-ratchet refusal (merge conflict) carries no raw. No shadow mode.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand } from '../../../land-graph/land-graph.js';
import { RAW_TAIL_LINES } from '../../../land-graph/ratchet-raw-evidence.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-16T18:46:47Z');
const TITLE = 'runL8ShadowQueue groups a pinned queue by reach, bisects on the fake host gate, and writes per-PR manifests without touching remotes';
const OUTPUT = [
  ...Array.from({ length: 60 }, (_, i) => `bun test noise line ${i}`),
  `RATCHET_TEST (fail) ${TITLE} [1061.30ms]`,
  'RATCHET_TEST error: expect(received).toEqual(expected)',
  'RATCHET_TEST Expected: ["pr7","pr8"]',
  'RATCHET_TEST Received: []',
  'RATCHET_TEST       at <anonymous> (src/self-implement/l8-merge-queue.test.ts:561:31)',
  // r1: secrets in the output (an env dump · a token in an error) must reach the ledger masked
  'RATCHET_TEST error: request failed: Authorization: Bearer ghp_0123456789abcdefghijABCDEFGHIJ0123',
  'OPENROUTER_API_KEY=sk-or-v1-0123456789abcdef0123456789abcdef',
  // r1: a long line with astral characters is clipped by code point (never a lone surrogate)
  `${'😀'.repeat(300)}`,
  'RATCHET_PREFLIGHT result=failed main=1111111 head=2222222 integ=3333333 exitCode=1 log=~/.cache/op-enqueue-ratchet/logs/47067-bca23b3dd943.log host=sim-gate-2 fallbackFrom=sim-gate-1',
  'STOP preflight rc=1',
].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RATCHET-PREFLIGHT-RAW-EVIDENCE-PROOF',
  title: 'A ratchet-preflight refusal row carries the assertion · output tail · host · lands in flight (a merge conflict carries none)',
  async run(ctx) {
    const org = join(ctx.universeRoot, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const tick = async (id: string, number: number, land: { rc: number; text: string }, inFlight: number | null) => {
      const stateRoot = join(ctx.universeRoot, id);
      mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
      if (inFlight !== null) {
        appendFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'),
          `${JSON.stringify({ at: new Date(NOW.getTime() - 5 * 60_000).toISOString(), mode: 'live', pr: inFlight, head: 'b'.repeat(40), event: 'landing' })}\n`);
      }
      const pr = { number, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN' as const, title: 't', author: 'TC', files: ['src/x.ts'] };
      const receipt = { dir: `/r/${number}-aaaaaaaaaaaa-sim`, head: pr.head, host: 'sim', focused: ['src/x.test.ts'], rawDir: '/raw' };
      await tickLand({
        now: () => NOW, stateRoot, mode: 'live', slots: 1, org: { path: org }, listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => receipt, olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
        land: async () => land, post: () => {}, record: () => {},
      });
      return readLedger(stateRoot).find((r) => r.event === 'refused' && r.pr === number);
    };
    const red = await tick('ratchet', 47067, { rc: 6, text: OUTPUT }, 47052);
    const conflict = await tick('conflict', 47068, { rc: 7, text: 'STOP merge conflict' }, null);
    ctx.recorder.event('sup:ratchet-raw-evidence', { red, conflict });
    const raw = red?.raw;
    const checks: Array<[string, boolean]> = [
      ['refused as ratchet-preflight', red?.cls === 'ratchet-preflight'],
      ['raw.assert holds the assertion lines', !!raw && raw.assert.some((l) => l.startsWith('error: expect(received).toEqual'))
        && raw.assert.includes('Received: []') && raw.assert.some((l) => l.includes('l8-merge-queue.test.ts:561'))],
      [`raw.tail = the last ${RAW_TAIL_LINES} lines`, !!raw && raw.tail.length === RAW_TAIL_LINES && raw.tail.at(-1) === 'STOP preflight rc=1'],
      ['raw.host · fallbackFrom from the result line', raw?.host === 'sim-gate-2' && raw?.fallbackFrom === 'sim-gate-1'],
      ['raw.concurrent counts the other land in flight', raw?.concurrent === 1],
      ['the why summary is unchanged (title · first failure)', (red?.why ?? '').includes(TITLE.slice(0, 60)) && (red?.why ?? '').includes('first failure')],
      ['a merge-conflict refusal carries no raw', !!conflict && conflict.raw === undefined],
      ['r1 secrets are masked in assert and tail (shared redactor)', !!raw && !JSON.stringify(raw).includes('ghp_0123456789abcdefghij')
        && !JSON.stringify(raw).includes('sk-or-v1-0123456789abcdef') && raw.tail.some((l) => l.startsWith('OPENROUTER_API_KEY=***'))
        && raw.assert.some((l) => l.includes('ghp_***'))],
      ['r1 a long astral line is clipped to 240 code points incl. the ellipsis · no lone surrogate', !!raw && raw.tail.some((l) => Array.from(l).length === 240 && l.endsWith('…'))
        && raw.tail.every((l) => Array.from(l).length <= 240 && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(l))],
    ];
    const bad = checks.filter(([, ok]) => !ok).map(([name]) => name);
    return bad.length ? { ok: false, diff: `${bad.join(' | ')} :: ${JSON.stringify({ red, conflict }).slice(0, 3000)}` } : { ok: true };
  },
}];
