import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as leaseScenarios } from './hq-vault-oauth-mirror-lease.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46346-PROOF',
  title: 'Codex lease and mirror behavior pass, and landing requires a green receipt for the repaired head',
  async run(ctx) {
    const lease = await leaseScenarios[0]!.run(ctx);
    if (!lease.ok) return lease;

    const oldHead = 'ac5c0063bd5bf015e917af2d8ad6c7fe9b4ac514';
    const head = 'e'.repeat(40);
    const receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['src/secret/codex-lease.test.ts'] };
    const facts: Facts = {
      pr: { number: 46346, head, title: 'Wire the Codex access lease', base: 'main', state: 'OPEN',
        author: 'fixture', draft: false, files: ['src/secret/codex-lease.ts'] },
      receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 },
      hold: null, security: [], landedBefore: false,
      terra: { verdict: "pass", securityFindings: [] },
    };
    const red = { failed: [{ name: 'tsc', exit: 1 }] };
    const outcomes = {
      current: decide(facts).action,
      old: decide({ ...facts, receipt: { ...receipt, head: oldHead, red }, olderReceiptHead: oldHead }).cls,
      red: decide({ ...facts, receipt: { ...receipt, red } }).cls,
      conflict: decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } }).cls,
    };
    ctx.recorder.event('land.repair.admission', outcomes);
    return outcomes.current === 'land' && outcomes.old === 'stale-head'
      && outcomes.red === 'pregate-red' && outcomes.conflict === 'merge-conflict'
      ? { ok: true } : { ok: false, diff: JSON.stringify(outcomes) };
  },
}];
