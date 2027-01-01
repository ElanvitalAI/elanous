import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { failures, isHealFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { failingFile } from '../../../kit/failure-inbox/close-evidence.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { afterRail, observeCanary, settleCanary, type Ports } from '../../../worker/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import type { SimWorldScenario } from '../types.js';

// 12-23: 35 canaries failed, 11 by a fault of ours. HEAL closed the reports with the host, and 32 incidents were folded into the flood row.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANARY-FAIL-REACHES-ITS-OWNER', title: 'A failed canary goes to the owner of its cause, and every install says how many passed and why the others did not',
  async run(ctx) {
    const root = ctx.universeRoot, hosts = ['one', 'two', 'three', 'four'];
    const lines: string[][] = [], letters = new Set<string>(), started: string[][] = [];
    const incident = { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} };
    let text: Record<string, string> = {}, refuse = false;
    const facts = { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts: hosts.map(host => ({ host, preemptible: false, source: 'ledger', roles: ['hand'],
      readiness: { verdict: 'ready', failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
      hq: false, paid: false, paidApproved: false, health: 'healthy', priority: 0, ncpu: 8, note: null })) } as unknown as NonNullable<Ports['facts']>;
    const ports: Ports = { sleep: async () => {}, facts, incident,
      mail: (key, to, body) => { if (refuse || letters.has(key)) return refuse ? null : 1; letters.add(key); lines.push([to, body]); return 1; },
      device: host => { throw Error(text[host] ?? 'HTTP 502'); }, observe: async args => { started.push(args); } };
    const install = (sha: string) => {
      const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' }, req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
      const open = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
      if (!open.ok) throw Error(open.reason);
      assert.ok(closeRequest(io, { ...req, id: open.id }, { rc: 0, target: sha }));
      return open.id;
    };
    const ours = () => failures(root).filter(f => f.by === 'fleet-canary');
    const open = () => readIncidents(incident).filter(i => i.state !== 'resolved' && i.key.startsWith('fleet-canary-')).map(i => i.key).sort();
    const PUSH = 'push failed: ! [remote rejected] cannot lock ref', GONE = 'host two: unreachable or unavailable';

    // 1. The gating probe cannot reach its server, twice. The two others are refused by our own push door.
    const first = 'a'.repeat(40), id = install(first);
    text = Object.fromEntries(hosts.map(h => [h, GONE]));
    await afterRail(root, id, ports);
    assert.equal(lines.length, 0, 'two canaries are still at work');
    text = Object.fromEntries(hosts.map(h => [h, PUSH]));
    for (const [sha, host, n] of started.splice(0)) await observeCanary(root, sha!, host!, Number(n), ports);
    await sweepFailures(root);
    const heal = ours().filter(isHealFailure), repair = ours().filter(f => !isHealFailure(f));
    // Tests only: origin/main's fleet-canary.ts reportProbe (lines 709-713) records each cause,
    // and failure-inbox/index.ts classify assigns repair failures to RECOVERY (line 512).
    // The PR body must state this too: a source comment does not satisfy the proof-only gate.
    // Keep independent promises in the same walk so one failure does not hide another.
    const cases = [
      { part: 'E1.1 같은 까닭 두 건', event: repair.map(f => f.count), expect: [2] },
      { part: 'E1.2 서버 탓 전달', event: heal.map(f => f.owner), expect: ['HEAL', 'HEAL'] },
      { part: 'U1.2 실제 수확 알림', event: lines, expect: [['DIRECTOR', `카나리 0/3 · 설치 ${first.slice(0, 12)} · S2/host/unreachable (four) · S8/ship/push-refused 2건 (two, three)`]] },
    ];
    const errors = cases.flatMap(({ part, event, expect }) =>
      JSON.stringify(event) === JSON.stringify(expect) ? [] : [`${part}: expected ${JSON.stringify(expect)}, observed ${JSON.stringify(event)}`]);
    if (errors.length) throw Error(errors.join('\u2028'));
    assert.ok(heal.length >= 1 && heal.every(f => f.signature!.includes('unreachable')), 'the server goes to HEAL');
    assert.deepEqual(repair.map(f => [f.kind, f.count, f.ref]), [['test', 2, 'fleet-canary']], 'one cause, one record, counted');
    assert.equal(failingFile(repair[0]!), null, 'a canary cause is not a failing test file');
    assert.ok(heal.every(f => f.kind === 'host'), 'server failures keep the host kind');
    assert.match(repair[0]!.evidence!, /cannot lock ref/);
    assert.equal(lines.length, 1);
    assert.equal(lines[0]![0], 'DIRECTOR');
    assert.match(lines[0]![1]!, /^카나리 0\/3 · 설치 a{12} · .*unreachable \(\w+\) · .* 2건 \(\w+, \w+\)$/);
    assert.deepEqual(open(), ['fleet-canary-host-unreachable'], 'the incident has the name of its cause, not of its install');
    assert.equal(ours().find(f => f.id === repair[0]!.id)!.owner, 'RECOVERY');
    await settleCanary(root, first, ports);
    assert.deepEqual([lines.length, ours().find(f => f.id === repair[0]!.id)!.count], [1, 2], 'nothing is said twice');
    assert.deepEqual(ours().map(f => f.id).sort(), [...heal, ...repair].map(f => f.id).sort(), 'replaying settlement preserves every failure identity');
    assert.deepEqual(ours().map(f => f.count).sort(), [1, 1, 2], 'replaying settlement preserves the count of each failure');
    await sweepFailures(root);
    assert.deepEqual(ours().filter(f => !isHealFailure(f)).map(f => [f.id, f.owner, f.count]), [[repair[0]!.id, 'RECOVERY', 2]], 'repeated routing keeps the same counted repair');
    assert.deepEqual(ours().filter(isHealFailure).map(f => f.owner), ['HEAL', 'HEAL'], 'repeated routing keeps both host failures with HEAL');

    // 2. The process of one observing probe dies, so its install never has three results: a later install says so. A refused letter is sent again.
    const pass = (sha: string, n: number, observed: boolean) => { const db = canaryLedger(root); try {
      db.query('INSERT INTO results VALUES (?,?,?)').run(sha, `probe-${n}`, JSON.stringify({ kind: 'fleet-canary', installSha: sha, host: hosts[n], goal: `probe-${n}`, stage: 'S10', reason: 'ok', sha, pr: n, ms: 1, detail: '', observed })); } finally { db.close(); } };
    const at = (sha: string, sec: number) => { const db = canaryLedger(root); try { db.query('INSERT INTO installs VALUES (?,?,?,?,1)').run(sha, new Date(Date.now() + sec * 1000).toISOString(), 'fleet-canary-open', 'r' + sec); } finally { db.close(); } };
    const [second, third, running, old] = ['b', 'c', 'd', 'e'].map(c => c.repeat(40)) as [string, string, string, string];
    at(second, -2400); pass(second, 1, false); pass(second, 2, true);
    at(running, -300); pass(running, 1, false); // its two others are still at work
    at(old, -600); for (const n of [1, 2, 3]) pass(old, n, n > 1);
    at(third, 20); for (const n of [1, 2, 3]) pass(third, n, n > 1);
    refuse = true; await settleCanary(root, third, ports);
    assert.equal(lines.length, 1);
    // A row of the time before this change: one incident for every install and probe.
    raise(incident, { key: `fleet-canary-${second}-repair-2`, owner: 'OP', by: 'GUARDIAN', severity: 'P1', actionRequired: true, detail: 'old' }, new Date());
    refuse = false; await settleCanary(root, old, ports);
    assert.equal(open().length, 1, 'an older build that passed says nothing about a newer one');
    await settleCanary(root, third, ports);
    assert.deepEqual(lines.slice(1).map(l => l[1]), [`카나리 2/3 · 설치 ${'b'.repeat(12)} · 결과 없음 (-)`, `카나리 3/3 · 설치 ${'e'.repeat(12)}`, `카나리 3/3 · 설치 ${'c'.repeat(12)}`]);
    assert.deepEqual(open(), [], 'the newest build that passes all three closes them');
    await settleCanary(root, third, ports);
    assert.equal(lines.length, 4, 'replaying the completed newest install sends no duplicate notification');
    assert.deepEqual(open(), [], 'replaying settlement does not reopen resolved incidents');
    ctx.recorder.step('canary-fail-reaches-its-owner');
    return { ok: true };
  },
}];
