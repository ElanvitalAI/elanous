// Exercise the real land tick and real desk store; only the PR service and clock are fake.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { deskRoot, runJobOnce, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READY-HEAD-ALWAYS-HAS-A-CHECK-REST-C1',
  title: 'A moved ready head gets one check on the first look',
  async run(ctx) {
    const root = ctx.universeRoot, org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const now = Date.parse('2026-12-09T13:00:00Z');
    const store = fileDeskStore(deskRoot(root), () => now);
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const prs: PrInfo[] = [
      { number: 44761, head: 'b'.repeat(40), state: 'OPEN', base: 'main', draft: false, title: 'Moved head', author: 'TC', files: ['src/one.ts'] },
      { number: 44762, head: 'c'.repeat(40), state: 'OPEN', base: 'main', draft: false, title: 'New head', author: 'TC', files: ['src/two.ts'] },
    ];
    const deps: LandDeps = {
      now: () => new Date(now), stateRoot: root, mode: 'live', slots: 3, org: { path: org },
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: () => null, olderReceiptHead: n => n === 44761 ? 'a'.repeat(40) : null,
      focused: () => ({ ok: false, stdout: '', missing: true } as never), security: () => [],
      land: async () => ({ rc: 0, text: 'merged' }), post: () => {}, record: () => {},
      rehome: rehomeDesk(store, kinds, 16, () => ({ stranded: false, why: 'worker available' }), () => now),
    };
    await tickLand(deps);
    const first = store.list().filter(j => j.kind === 'pregate-light');
    if (first.filter(j => j.params.pr === '44761' && j.params.head === 'b'.repeat(40)).length !== 1)
      return simWorldFailure(JSON.stringify(first.map(j => j.params)), 'C1: moved current head must be checked once in the first look');
    if (first.filter(j => j.params.pr === '44762' && j.params.head === 'c'.repeat(40)).length !== 1)
      return simWorldFailure(JSON.stringify(first.map(j => j.params)), 'E1: ready head without a receipt still gets its check');
    await tickLand(deps);
    const second = store.list().filter(j => j.kind === 'pregate-light');
    if (second.filter(j => j.params.pr === '44761' && j.params.head === 'b'.repeat(40)).length !== 1)
      return simWorldFailure(JSON.stringify(second.map(j => j.params)), 'C1: repeated look must not ask twice for the same head');
    const batch = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'controller', room: () => [{ host: 'worker', free: 4 }], alive: () => true, kill: () => {}, launch: () => 5150 });
    for (const { key } of batch.launched) {
      runJobOnce(root, key, () => now, { onPregateLightDone: () => {}, execPregateLight: j => runPregateLightJob(j, {
        stateRoot: root, seatState: root, timeoutMs: 60_000, now: () => now, ensureCommit: () => ({ ok: true }),
        runRemote: () => ({ kind: 'done', rc: 1, stderr: '', stdout: ['__GATE_DESK_PREGATE_BEGIN__', JSON.stringify({ head: j.params.head, grade: 'L2', focused: ['src/x.test.ts'], failure: 'focused', steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 1 }, { name: 'changed-tsc', exit: 0 }], focusedRaw: ' 0 pass\n 1 fail\n' }), '__GATE_DESK_PREGATE_END__'].join('\n') }),
      }) });
    }
    const completed = store.list().filter(j => j.kind === 'pregate-light' && j.params.pr === '44761' && j.params.head === 'b'.repeat(40) && j.status === 'done');
    if (completed.length !== 1) return simWorldFailure(JSON.stringify(completed), 'C1: the moved head check must finish before the next look');
    await tickLand(deps);
    const after = store.list().filter(j => j.kind === 'pregate-light' && j.params.pr === '44761' && j.params.head === 'b'.repeat(40));
    if (after.length !== 1 || after[0]!.attempt !== 1)
      return simWorldFailure(JSON.stringify(after), 'C1: a completed check must not be requested again');
    ctx.recorder.event('simkit.metric', { first: first.length, second: second.length, after: after.length });
    return { ok: true };
  },
}];