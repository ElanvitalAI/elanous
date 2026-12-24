import { readFileSync } from 'node:fs';
import { countSource } from '../../../../scripts/ratchets/resource-facts-literals.js';
import { buildBundle, decide, type Row } from '../../../kit/council-knowledge/index.js';
import meetings from '../../../kit/council-knowledge/fixtures/meetings49.json';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

// This scene exercises admission with synthetic receipts; it does not assert that a real pregate has run.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51730-PROOF',
  title: 'Council replay and repaired-head landing admission',
  async run(ctx) {
    const fixturePath = 'src/kit/council-knowledge/fixtures/meetings49.json';
    const fixture = readFileSync(fixturePath, 'utf8');
    if (countSource(fixturePath, fixture).expiry[fixturePath]) return { ok: false, reason: 'Fixture is flagged as an expiry', diff: 'expected no expiry match' };
    const meeting = meetings.meetings[0]!;
    const first = meeting.stages[0]!;
    const stage = { id: String(first[0]), owner: String(first[1]), lever: String(first[2]), shown: Number(first[3]) };
    const row: Row = { part: 'outcomes', stage: stage.id, at: meeting.read, source: 'fixture', text: 'prior failure', blocks: true };
    const bundle = buildBundle([row], { at: meeting.at, stages: [stage.id], parts: ['outcomes'], maxChars: 1000 }); // 출처: 내부 문서 `COUNCIL-KNOWLEDGE-SUPPLY` — synthetic bundle test
    const decisions = [decide([stage], bundle)[0]?.choice, decide([stage], buildBundle([], { at: meeting.at, stages: [stage.id], parts: [], maxChars: 0 }))[0]?.choice, decide([{ ...stage, shown: null }], bundle)[0]?.choice]; // 출처: 내부 문서 `COUNCIL-KNOWLEDGE-SUPPLY` — synthetic empty bundle
    if (JSON.stringify(decisions) !== JSON.stringify(['none', 'act', 'unknown'])) return { ok: false, reason: 'Council decision behavior changed', diff: JSON.stringify(decisions) };

    const head = 'a'.repeat(40), oldHead = 'b'.repeat(40);
    const pr: PrInfo = { number: 51730, head, base: 'main', state: 'OPEN', draft: false, title: 'Council knowledge repair', author: 'fixture', files: [fixturePath] };
    let receiptHead = oldHead;
    let failure: string | null = null;
    const deps: LandDeps = {
      now: () => new Date('2026-12-23T12:00:00Z'), stateRoot: ctx.universeRoot, mode: 'shadow', slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (number, current) => number === pr.number && current === receiptHead ? {
        head: current, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['council-knowledge/index.test.ts'],
        ...(failure ? { red: { failed: [{ name: failure, exit: 1 }] } } : {}),
      } : null,
      olderReceiptHead: (number, current) => number === pr.number && current !== receiptHead ? receiptHead : null,
      focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('Unexpected live landing'); }, post: () => {}, record: () => {},
    };
    const stale = (await tickLand(deps)).decisions[0];
    receiptHead = head;
    failure = 'ratchet';
    const red = (await tickLand(deps)).decisions[0];
    failure = 'merge-main';
    const conflict = (await tickLand(deps)).decisions[0];
    failure = null;
    const green = (await tickLand(deps)).decisions[0];
    const actual = [stale?.cls, red?.cls, conflict?.cls, green?.action, green?.head];
    ctx.recorder.event('land.repair.51730', { decisions, actual });
    return JSON.stringify(actual) === JSON.stringify(['stale-head', 'pregate-red', 'merge-conflict', 'land', head])
      ? { ok: true } : { ok: false, reason: 'Landing admission changed', diff: JSON.stringify(actual) };
  },
}];
