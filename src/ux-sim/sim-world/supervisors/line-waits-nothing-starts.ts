import { join } from 'node:path';
import { dispatchOnce, finish, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { accountableOf } from '../../../kit/liaison/rnr.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { liveRecoveryHold, requestRecovery } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LINE-WAITS-NOTHING-STARTS', title: 'A waiting kind with no starts calls its owner once',
  async run(ctx) {
    const errors: string[] = [];
    const eq = (part: string, observed: unknown, expected: unknown) => {
      if (JSON.stringify(observed) !== JSON.stringify(expected)) errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const kinds = loadJobKinds(), policy = loadIncidentPolicy().policy!, liaison = loadLiaisonMap()!;
    const owner = accountableOf(liaison.rnr, kinds.desk.zeroSuccess!.ownerDomain);
    eq('C1-configured-owner', owner, 'GATE-DESK');
    const boundary = { room: () => [{ host: 'desk-sim', free: 20 }], laneCap: () => 0, launch: () => process.pid, sameHead: () => () => null };
    const start = Date.UTC(2026, 11, 24, 10, 33), minute = 60_000;
    const setup = (name: string, n: number, at: number) => {
      const root = join(ctx.universeRoot, name), store = liveDeskStore(root);
      for (let i = 0; i < n; i++) submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: String(i + 1), head: i.toString(16).padStart(40, '0') } }, at);
      return { root, store };
    };
    const rows = (root: string) => readIncidents({ stateRoot: root, policy }).filter(r => r.key === 'job-kind-standstill:pregate-light');
    const calls = (root: string) => {
      const mail = openMsgStore(join(root, 'msg', 'messages.db'));
      try { return mail.list(owner!, 0, 100).filter(m => m.body.includes('job-kind-standstill:pregate-light')); }
      finally { mail.close(); }
    };
    const tick = (root: string, at: number) => liveDispatch(root, at, boundary);
    const early = setup('early', 1, start); tick(early.root, start + 29 * minute); eq('E1-before-30', rows(early.root).length, 0); eq('E1-before-30-calls', calls(early.root).length, 0);
    tick(early.root, start + 30 * minute); eq('C1-exactly-30', rows(early.root).length, 1);
    eq('C1-exactly-30-detail', rows(early.root)[0]?.meta.detail, 'pregate-light: 1 waiting, oldest 30 min, lane cap (lane=pregate; cap=0; occupied slots=0; remaining budget=0; required slots=1) ×1');
    eq('C1-exactly-30-call-count', calls(early.root).length, 1);
    eq('C1-exactly-30-call-detail', calls(early.root)[0]?.body, '[사건 job-kind-standstill:pregate-light] pregate-light: 1 waiting, oldest 30 min, lane cap (lane=pregate; cap=0; occupied slots=0; remaining budget=0; required slots=1) ×1');
    const empty = setup('empty', 0, start); tick(empty.root, start + 87 * minute); eq('E1-empty', rows(empty.root).length, 0); eq('E1-empty-no-call', calls(empty.root).length, 0);
    const held = setup('held', 1, start);
    requestRecovery(held.root, { cause: 'manual-hold', count: 1, hands: [], owner: 'TC', kinds: ['pregate-light'], prs: [1] }, new Date(start + 86 * minute));
    eq('hold-active', liveRecoveryHold(held.root, start + 87 * minute)?.kinds.has('pregate-light'), true);
    tick(held.root, start + 87 * minute); eq('E1-held', rows(held.root).length, 0);
    eq('E1-held-no-call', calls(held.root).length, 0);
    const unrelated = setup('unrelated', 1, start);
    requestRecovery(unrelated.root, { cause: 'manual-hold', count: 1, hands: [], owner: 'TC', kinds: ['pregate-light'], prs: [2] }, new Date(start + 86 * minute));
    eq('unrelated-hold-active', liveRecoveryHold(unrelated.root, start + 87 * minute)?.kinds.has('pregate-light'), true);
    tick(unrelated.root, start + 87 * minute);
    eq('C1-unrelated-incident', rows(unrelated.root).length, 1);
    eq('C1-unrelated-owner', rows(unrelated.root)[0]?.owner, owner);
    eq('C1-unrelated-detail', rows(unrelated.root)[0]?.meta.detail, 'pregate-light: 1 waiting, oldest 87 min, lane cap (lane=pregate; cap=0; occupied slots=0; remaining budget=0; required slots=1) ×1');
    eq('C1-unrelated-call-count', calls(unrelated.root).length, 1);
    eq('C1-unrelated-call-detail', calls(unrelated.root)[0]?.body, '[사건 job-kind-standstill:pregate-light] pregate-light: 1 waiting, oldest 87 min, lane cap (lane=pregate; cap=0; occupied slots=0; remaining budget=0; required slots=1) ×1');
    const recent = setup('recent', 2, start);
    const recentJob = recent.store.open()[0]!;
    const recentAt = start + 80 * minute;
    recent.store.write({ ...recentJob, status: 'running', host: 'desk-sim', startedAt: new Date(recentAt).toISOString(), updatedAt: new Date(recentAt).toISOString() });
    finish(recent.store, recentJob.key, recentJob.attempt, { rc: 0 }, recentAt);
    tick(recent.root, start + 87 * minute); eq('E1-recent-no-incident', rows(recent.root).length, 0);
    eq('E1-recent-no-call', calls(recent.root).length, 0);
    const running = setup('running', 2, start);
    const runningJob = running.store.open()[0]!;
    const runningAt = start + 80 * minute;
    running.store.write({ ...runningJob, status: 'running', host: 'desk-sim', runner: { host: 'desk-sim', pid: process.pid }, startedAt: new Date(runningAt).toISOString(), updatedAt: new Date(runningAt).toISOString() });
    tick(running.root, start + 87 * minute);
    eq('E1-in-flight-no-incident', rows(running.root).length, 0);
    eq('E1-in-flight-no-call', calls(running.root).length, 0);
    const runningEvent = setup('running-event', 2, start);
    const eventAt = start + 80 * minute;
    const eventLaunch = dispatchOnce(runningEvent.store, kinds, {
      nowMs: eventAt, runnerHost: 'sim', room: () => [{ host: 'desk-sim', free: 1 }],
      registryHosts: () => new Set(['desk-sim']), launch: () => process.pid, alive: () => true, kill: () => {},
    });
    const eventJob = eventLaunch.launched[0] && runningEvent.store.read(eventLaunch.launched[0].key);
    if (eventJob) runningEvent.store.write({ ...eventJob, remoteRun: { id: 'e'.repeat(32), delta: null } });
    const eventStarted = eventJob && runJobOnce(runningEvent.root, eventJob.key, () => eventAt, {
      expectedAttempt: eventJob.attempt,
      execPregateLight: (_job, _stateRoot, _timeoutMs) => ({ kind: 'pending', why: 'simulated started', confirmed: true } as never),
    });
    eq('E1-in-flight-event-started', eventStarted?.status, 'running');
    tick(runningEvent.root, start + 87 * minute);
    eq('E1-in-flight-event-no-incident', rows(runningEvent.root).length, 0);
    eq('E1-in-flight-event-no-call', calls(runningEvent.root).length, 0);
    const u1Boundary = { room: () => [{ host: 'desk-sim', free: 20 }], laneCap: (lane: string) => lane === 'pregate' ? 0 : null, launch: () => process.pid, sameHead: () => () => null };
    const otherPr = setup('other-pr', 0, start);
    submit(otherPr.store, kinds, { kind: 'pr-repair', by: 'SIM', params: { pr: '1001', head: 'a'.repeat(40) } }, start + 80 * minute);
    const otherPrStart = dispatchOnce(otherPr.store, kinds, { nowMs: start + 80 * minute, runnerHost: 'sim', room: () => [{ host: 'desk-sim', free: 20 }], registryHosts: () => new Set(['desk-sim']), launch: () => process.pid, alive: () => true, kill: () => {} });
    const otherReview = setup('other-review', 0, start);
    submit(otherReview.store, kinds, { kind: 'review-repair', by: 'SIM', params: { pr: '1002', head: 'b'.repeat(40) } }, start + 81 * minute);
    const otherReviewStart = dispatchOnce(otherReview.store, kinds, { nowMs: start + 81 * minute, runnerHost: 'sim', room: () => [{ host: 'desk-sim', free: 20 }], registryHosts: () => new Set(['desk-sim']), launch: () => process.pid, alive: () => true, kill: () => {} });
    const u1 = setup('u1', 74, start);
    const u1Report = liveDispatch(u1.root, start + 87 * minute, u1Boundary);
    eq('U1-other-line-first-start', otherPrStart.launched.filter(job => job.kind === 'pr-repair').length, 1);
    eq('U1-other-line-second-start', otherReviewStart.launched.filter(job => job.kind === 'review-repair').length, 1);
    eq('U1-other-lines-running', [otherPr.store.open(), otherReview.store.open()].flat().filter(job => job.status === 'running').map(job => job.kind).sort(), ['pr-repair', 'review-repair']);
    eq('U1-boundary-waiting', u1Report.queued['pregate-light']?.count, 74);
    eq('U1-boundary-reason', u1Report.waiting?.filter(wait => wait.why.startsWith('lane cap (')).length, 74);
    eq('U1-boundary-owner-call-count', calls(u1.root).length, 1);
    eq('U1-boundary-owner-call-detail', calls(u1.root)[0]?.body, '[사건 job-kind-standstill:pregate-light] pregate-light: 74 waiting, oldest 87 min, lane cap (lane=pregate; cap=0; occupied slots=0; remaining budget=0; required slots=1) ×74');
    const busy = setup('busy', 2, start);
    const launched = dispatchOnce(busy.store, kinds, { nowMs: start + minute, runnerHost: 'sim', room: () => [{ host: 'desk-sim', free: 1 }], registryHosts: () => new Set(['desk-sim']), launch: () => process.pid, alive: () => true, kill: () => {} });
    eq('busy-launch', launched.launched.length, 1);
    const busyJob = busy.store.read(launched.launched[0]?.key ?? 'missing');
    if (busyJob) {
      const returned = runJobOnce(busy.root, busyJob.key, () => start + 2 * minute, { expectedAttempt: busyJob.attempt, execPregateLight: () => ({ busy: 'host busy' }) });
      eq('busy-returned-to-queue', returned?.status, 'queued');
    }
    tick(busy.root, start + 30 * minute);
    eq('busy-no-start', rows(busy.root).length, 1);
    const main = setup('main', 74, start);
    for (let i = 0; i < 3; i++) {
      const other = submit(main.store, kinds, { kind: 'land-facts', by: 'SIM', params: { pr: String(i + 100), head: 'abc', fp: 'fp' } }, start + (80 + i) * minute).job;
      const at = new Date(start + (80 + i) * minute).toISOString();
      main.store.write({ ...other, status: 'running', host: 'desk-sim', startedAt: at, updatedAt: at });
      eq(`U1-other-start-${i}`, finish(main.store, other.key, other.attempt, { rc: 0 }, Date.parse(at))?.status, 'done');
    }
    const report = tick(main.root, start + 87 * minute);
    const first = rows(main.root);
    eq('U1-waiting', report.queued['pregate-light']?.count, 74);
    eq('U1-reason', report.waiting?.filter(w => w.why.startsWith('lane cap (')).length, 74);
    eq('C1-one', first.length, 1);
    eq('C1-owner', first[0]?.owner, owner);
    eq('C1-detail', first[0]?.meta.detail, 'pregate-light: 74 waiting, oldest 87 min, lane cap (lane=pregate; cap=0; occupied slots=0; remaining budget=0; required slots=1) ×74');
    eq('C1-owner-call-count', calls(main.root).length, 1);
    eq('C1-owner-call-detail', calls(main.root)[0]?.body, '[사건 job-kind-standstill:pregate-light] pregate-light: 74 waiting, oldest 87 min, lane cap (lane=pregate; cap=0; occupied slots=0; remaining budget=0; required slots=1) ×74');
    for (let i = 1; i <= 3; i++) tick(main.root, start + (87 + i) * minute);
    eq('E1-repeat', rows(main.root)[0]?.meta.count, 1);
    eq('E1-repeat-calls', calls(main.root).length, 1);
    const job = main.store.open().find(j => j.kind === 'pregate-light')!;
    const t = start + 91 * minute;
    main.store.write({ ...job, status: 'running', host: 'desk-sim', startedAt: new Date(t).toISOString(), updatedAt: new Date(t).toISOString() });
    finish(main.store, job.key, job.attempt, { rc: 0 }, t);
    tick(main.root, t);
    eq('C1-close', rows(main.root)[0]?.state, 'resolved');
    tick(main.root, t + 29 * minute);
    eq('E1-recent-start', rows(main.root)[0]?.state, 'resolved');
    tick(main.root, t + 31 * minute);
    const later = rows(main.root)[0];
    eq('C1-later', later?.state, 'detected');
    eq('C1-later-new', later?.detectedAt === first[0]?.detectedAt, false);
    eq('C1-later-call-count', calls(main.root).length, 2);
    ctx.recorder.event('desk.standstill', { report, first, later, errors });
    return errors.length ? { ok: false, reason: errors.join('\u2028'), diff: errors.join('\u2028') } : { ok: true };
  },
}];
