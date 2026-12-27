import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runDaemonPortGate, scanDaemonPortSource } from '../../../../scripts/ci-daemon-port-gate.js';
import { runReleaseLandGate } from '../../../../scripts/release-build.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Simulated receipts exercise landing decisions; they are not a live pregate receipt.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55695-PROOF',
  title: 'The release gate accepts the repaired proof and landing pins receipts to the current head',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const file = 'src/ux-sim/sim-world/land/goal-security-fu-51347-proof.ts';
    const source = readFileSync(join(repo, file), 'utf8');
    const marker = '${DEFAULT_NEXUS_HTTP_PORT}';
    if (!source.includes(marker)) return simWorldFailure('shared port missing', 'repair');
    const mutated = source.split(marker).join(String(DEFAULT_NEXUS_HTTP_PORT));
    const gate = (text: string) => runDaemonPortGate({ args: [], scan: () => new Map([[file, scanDaemonPortSource(text)]]), loadBaseline: () => new Map(), log: () => {}, error: () => {} });
    const repaired = gate(source);
    const reverted = gate(mutated);
    if (repaired !== 0 || reverted !== 1) return simWorldFailure(JSON.stringify({ repaired, reverted }), 'port ratchet must reject the old literal');
    try { runReleaseLandGate(); } catch (error) { return simWorldFailure(String(error), 'release gate'); }

    const head = 'b'.repeat(40);
    const oldHead = 'a'.repeat(40);
    const pr: PrInfo = { number: 55695, head, base: 'main', draft: false, state: 'OPEN', title: 'repair port gate', author: 'fixture', files: [file] };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused: ['scripts/ratchets/release-build-gate.test.ts'], focusedExit: 0 };
    const cases: ReadonlyArray<{ name: string; receipt: Receipt | null; old: string | null; pass: number; fail: number; action: string; cls?: string }> = [
      { name: 'green', receipt: green, old: null, pass: 1, fail: 0, action: 'land' },
      { name: 'missing', receipt: null, old: null, pass: 1, fail: 0, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, old: oldHead, pass: 1, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, old: null, pass: 1, fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'red', receipt: green, old: null, pass: 0, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
      { name: 'empty', receipt: green, old: null, pass: 0, fail: 0, action: 'refuse', cls: 'baseline-failing-focused' },
    ];
    for (const row of cases) {
      const deps: LandDeps = {
        stateRoot: join(ctx.universeRoot, row.name), now: () => new Date('2026-12-25T00:00:00Z'), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === 55695 && row.receipt?.head === wanted ? row.receipt : null,
        olderReceiptHead: () => row.old, focused: () => ({ pass: row.pass, fail: row.fail }), security: () => [],
        land: async () => { throw new Error('dry tick attempted to land'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions[0];
      if (result.error || result.decisions.length !== 1 || decision?.head !== head || decision.action !== row.action || decision.cls !== row.cls) {
        return simWorldFailure(JSON.stringify({ case: row.name, decision, error: result.error }), 'landing decision');
      }
      ctx.recorder.event('land.repair.55695', { case: row.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
