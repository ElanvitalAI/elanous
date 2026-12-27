// A ready PR moves while its first check is running. Only external services are faked.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { deskRoot, runJobOnce, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { pregateLaneDir, readPregateReceipt } from '../../../kit/receipt/index.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { readFocused } from '../../../land-graph/receipt-evidence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READY-HEAD-ALWAYS-HAS-A-CHECK-REST-U1',
  title: 'A ready PR moving during its check gets a new-head check',
  async run(ctx) {
    const root = ctx.universeRoot, old = 'a'.repeat(40), next = 'b'.repeat(40);
    const now = Date.parse('2026-12-09T13:00:00Z'), clock = () => now;
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(deskRoot(root), clock);
    let pr: PrInfo = { number: 44761, head: old, state: 'OPEN', base: 'main', draft: false, title: 'Ready change', author: 'TC', files: ['src/x.ts'] };
    let lands = 0;
    const receipt = (n: number, h: string) => readPregateReceipt(join(pregateLaneDir('PREGATE-GREEN', root), `${n}-${h.slice(0, 12)}-worker`), { expectedPr: n, red: false });
    const deps: LandDeps = {
      now: () => new Date(now), stateRoot: root, mode: 'live', slots: 3, org: { path: org },
      listPrs: async () => [pr], prNow: async () => pr, receipt, olderReceiptHead: () => receipt(44761, old) ? old : null,
      focused: r => readFocused(r, () => ({ ok: false, stdout: '', missing: true })), security: () => [],
      land: async () => { lands++; return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {},
      rehome: rehomeDesk(store, kinds, 16, () => ({ stranded: false, why: 'worker available' }), clock),
    };
    await tickLand(deps);
    const batch = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'controller', room: () => [{ host: 'worker', free: 4 }], alive: () => true, kill: () => {}, launch: () => 5150 });
    const key = batch.launched[0]?.key;
    if (!key || store.read(key)?.status !== 'running' || store.read(key)?.params.head !== old) return simWorldFailure('old head did not start', 'old head did not start');
    pr = { ...pr, head: next };
    const moved = await tickLand(deps);
    const heads = store.list().map(j => j.params.head).sort();
    ctx.recorder.event('head-moved-during-check', { heads, action: moved.decisions[0]?.action });
    if (JSON.stringify(heads) !== JSON.stringify([old, next]) || moved.decisions[0]?.action !== 'wait') return simWorldFailure(JSON.stringify({ heads, decisions: moved.decisions }), 'new head must get its own check while old check runs');
    runJobOnce(root, key, clock, { onPregateLightDone: () => {}, execPregateLight: j => runPregateLightJob(j, {
      stateRoot: root, seatState: root, timeoutMs: 60_000, now: clock, ensureCommit: () => ({ ok: true }),
      runRemote: () => ({ kind: 'done', rc: 0, stderr: '', stdout: ['__GATE_DESK_PREGATE_BEGIN__', JSON.stringify({ head: old, grade: 'L2', focused: ['src/x.test.ts'], failure: null, steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }], focusedRaw: ' 3 pass\n 0 fail\n' }), '__GATE_DESK_PREGATE_END__'].join('\n') }),
    }) });
    if (receipt(44761, old)?.head !== old || receipt(44761, next) !== null) return simWorldFailure('receipt mismatch', 'old result must not be a new-head receipt');
    const after = await tickLand(deps);
    if (lands !== 0 || after.decisions[0]?.action !== 'refuse' || after.decisions[0]?.cls !== 'stale-head' || store.list().length !== 2) return simWorldFailure(JSON.stringify({ lands, decisions: after.decisions, jobs: store.list().length }), 'old green cannot satisfy the new head');
    return { ok: true };
  },
}];
