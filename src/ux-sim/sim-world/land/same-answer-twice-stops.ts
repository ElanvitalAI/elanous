// SAME-ANSWER-TWICE-STOPS — 12-23 #49665 #51292 #50048 #38230 #51602: «main focused run did not reach its end» 27 times, each time on another
// server. Real: the desk's submit, dispatch and requeue, the light pregate's reading of a run, the receipts. Replaced: the server's output.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { deskRoot, loadJobKinds, loadPregateRatchet, runJobOnce, runPregateLightJob, type PregateLightRemoteResult } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOSTS = ['host-a', 'host-b', 'host-c', 'host-d'] as const;

/** One PR through the desk; `answers` = what each run says · returns the servers used and how the job ended. */
export function play(root: string, answers: readonly (string | null)[], again: 'desk' | 'requester' = 'desk') {
  const stateRoot = join(root, 'state'), seatState = join(root, 'seat-state'), head = 'b'.repeat(40);
  let now = Date.parse('2026-12-23T01:00:00Z');
  const kinds = loadJobKinds(), store = fileDeskStore(deskRoot(stateRoot), () => now), used: string[] = [];
  const ask = () => submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE-BUTLER', params: { pr: '49665', head } }, now).job.key;
  const key = ask();
  for (const error of answers) {
    const launched = dispatchOnce(store, kinds, { runnerHost: 'controller', alive: () => true, kill: () => {}, launch: () => process.pid, nowMs: now,
      room: () => HOSTS.filter(host => !used.includes(host)).map(host => ({ host, free: 1, memAvailGb: 32 })) }).launched;
    if (!launched.length) break;
    used.push(launched[0]!.host!);
    const remote: PregateLightRemoteResult = { kind: 'done', rc: error ? 1 : 0, stderr: '', stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify({ head, grade: 'L2',
      focused: ['src/a.test.ts'], focusedRaw: '2 pass\n 0 fail\n', steps: ['diff-check', 'focused', 'changed-tsc', 'ratchet'].map(name => ({ name, exit: 0 })),
      failure: error ? 'focused' : null, failureTail: '', ...(error ? { focusedBaseline: { error } } : {}) })}\n__GATE_DESK_PREGATE_END__` };
    runJobOnce(stateRoot, key, () => now, { execPregateLight: job => runPregateLightJob(job, { stateRoot, seatState, timeoutMs: 60_000, now: () => now,
      ratchet: loadPregateRatchet(), ensureCommit: () => ({ ok: true }), runRemote: () => remote }) });
    now += 30_000;
    if (again === 'requester') ask();
  }
  const job = store.read(key)!, receipt = join(seatState, 'RES/evidence/PREGATE-RED', `49665-${head.slice(0, 12)}-${used.at(-1)}`, 'receipt.json');
  return { used, status: job.status, rc: job.result?.rc, red: existsSync(receipt) ? JSON.parse(readFileSync(receipt, 'utf8')) as { failure?: string; reason?: string; steps?: { name: string; exit: number }[] } : null };
}

const CUT = 'main focused run did not reach its end';
export function redOf(root: string): string | null {
  for (const again of ['desk', 'requester'] as const) {
    const same = play(join(root, again), [CUT, CUT, CUT, CUT], again);
    if (same.used.length !== 2 || same.status !== 'done' || same.rc !== 1) return `${again}: the same answer was asked for ${same.used.length} times: ${JSON.stringify(same)}`;
    if (same.red?.failure !== 'focused' || !same.red.reason?.includes(CUT) || !same.red.reason.includes(HOSTS[0]) || same.red.steps?.find(s => s.name === 'focused')?.exit !== 1)
      return `${again}: the RED does not say why: ${JSON.stringify(same.red)}`;
  }
  const once = play(join(root, 'once'), [CUT, null]);
  if (once.rc !== 0 || once.red) return `one stop and one good run is not RED: ${JSON.stringify(once)}`;
  const slow = play(join(root, 'slow'), ['baseline-focused TIMEOUT', 'baseline-focused TIMEOUT', null]);
  if (slow.used.length !== 3 || slow.rc !== 0) return `a run that was out of time is the server's: ${JSON.stringify(slow)}`;
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SAME-ANSWER-TWICE-STOPS', title: 'A check that stops at the same place on two servers goes back to the author, not to a third server',
  async run(ctx) { const red = redOf(ctx.universeRoot); return red ? simWorldFailure(red) : { ok: true }; },
}];
