// MAIN-ASKS-FOR-A-GATE — 12-23 14:48Z: main had no result for 45 minutes and nobody was called. The check asked the same servers every half
// minute, each refusal left a report of its own that named a commit and no server, and those reports stood in front of HEAL's queue.
// Real: the status service of the train, the failure inbox, the HEAL tick with its readiness measurement and repair. Given: the clock, the answer
// of the check, why each server refuses, and what a server says over ssh.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { healTick } from '../../../guardian/heal-loop.js';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, type SweepDeps } from '../../../kit/host-readiness/live.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { liveCapacityRanking } from '../../../land-graph/land-check-hosts.js';
import { livePaths, loadLandTrainPolicyFile, mainRatchetGate, ratchetPool, splitGates } from '../../../land-graph/train/live.js';
import { mainWithServerBun } from '../../../land-graph/train/main-server-bun.js';
import { parseLandTrainPolicy as parseLandTrainPolicyText } from '../../../land-graph/train/plan.js';
import { FREE_UNASKED, MAIN_GATE_LINE } from '../../../land-graph/train/main-gate-ask.js';
import { checkMainWebBuild } from '../../../land-graph/train/main-web-build.js';
import { serveMainStatus } from '../../../land-graph/train/main-refresh.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { recordWorldEvents, readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

const ONE_MINUTE = 60_000, T0 = Date.parse('2026-12-24T00:00:00Z');

async function world(root: string, refused: Record<string, string>, repairWorks: boolean) {
  let now = new Date(T0), head = 'a'.repeat(40), answer: { rc: number; out: string } | undefined = { rc: 0, out: '' };
  assert.ok((await setOpsValue({ key: 'main-red.yaml#poll_sec', value: 1, by: 'OP', why: 'scene' }, { stateRoot: root })).ok);
  const clock = () => now, gate = mainRatchetGate(root, () => head, async () => [], undefined, undefined, undefined, clock);
  const stop = serveMainStatus(root, { gate, clock, ready: () => true, check: async () => answer, refusals: () => refused });
  const file = join(root, 'land-rail', 'main-age.json');
  const at = async (min: number): Promise<void> => {
    now = new Date(T0 + min * ONE_MINUTE);
    for (let i = 0; i < 400 && (!existsSync(file) || JSON.parse(readFileSync(file, 'utf8')).at !== now.toISOString()); i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).at, now.toISOString(), `the service looked at minute ${min}`);
  };
  const measured = join(root, 'land-rail', 'main-status.json');
  for (let i = 0; i < 400 && !existsSync(measured); i++) await new Promise(r => setTimeout(r, 20));
  const cases = () => failures(root).filter(r => r.line === MAIN_GATE_LINE);
  const ledger = resourceLedgerPath(root);
  recordWorldEvents(Object.keys(refused).map(host => ({ event: 'world-actor' as const, at: now.toISOString(), by: 'SIM', actor: { id: 'host:' + host, kind: 'host' as const, host, registered: true, mode: 'owner' as const,
    meta: { tags: ['role:gate', 'billing:fixed'], registryHealth: 'ready', paidApproved: true } } })), ledger);
  const facts = () => resolveFacts({ actors: foldWorld(readResourceLedger(ledger), now).actors, ledger: null, policy: null, now }).hosts;
  let repaired = false; const probed: string[] = [];
  const heal = () => healTick(root, { policy: { ...loadReadinessPolicy(), roleChecks: { gate: ['gate_runtime'] } }, done: null, hosts: facts(), now: clock, tipEpoch: null,
    ssh: async (host: { host?: string } | string) => { probed.push(typeof host === 'string' ? host : String(host.host)); return { status: 0, stderr: '', startMs: +now, endMs: +now,
      stdout: ['tailnet=ok', 'bun=1.3.4', 'node=v25.8.2', 'git=git version 2.43.0', 'repo=/synthetic', 'modules=/synthetic', 'native=ok', 'disk_free_kb=209715200', 'root_free_kb=314572800', 'mem_total_kb=33554432',
        'brain_auth=ok', 'work_tree=true', 'origin_url=https://example.invalid/sim.git', 'pty_spawn=ok', 'root_scratch=ok', 'gate_mirror=ok', 'data_disk=ok', 'tailnet_name=ok', 'remote_peer=ok', 'git_name=sim', 'git_email=sim@example.invalid', 'epoch=' + (+now / 1000), 'gate_runtime=' + (repaired ? 'ok' : 'missing')].join('\n') }; },
    apply: async () => { repaired = repairWorks; return repairWorks; }, writeRows: rows => liveWriteRows(rows, ledger, now) } as SweepDeps, facts);
  const mailTo = (to: string): string[] => { const m = openMsgStore(join(root, 'msg', 'messages.db')); try { return m.list(to, 0, 100).map(x => x.body).filter(b => b.startsWith('Main has no check') || b.startsWith('Main cannot build')); } finally { m.close(); } };
  return { at, cases, heal, mailTo, stop, probed, root, clock, set: (o: { head?: string; answer?: typeof answer }) => { if (o.head) head = o.head; if ('answer' in o) answer = o.answer; } };
}

/** MAIN-ASKS-THE-FREEST (12-29): which server the check of main really runs on. Real: the ranking, the list and the order of asking. */
async function askedForMain(root: string, load: Record<string, number>, buns: Record<string, string | null> = {}) {
  const loadAt = new Date().toISOString(), stateRoot = root, asked: string[] = [];
  const facts = resolveFacts({ actors: null, ledger: null, policy: { hosts: Object.fromEntries(Object.keys(load).map(h => [h, { roles: ['gate', 'test'], health: 'healthy' }])) } as never, tagSchema: loadHostTagSchema() })
    .hosts.map(f => ({ ...f, ncpu: 32, load1: load[f.host]!, loadAt, memAvailGb: 200 }));
  const ranked = liveCapacityRanking(Date.now(), { resourceFacts: () => ({ hosts: facts }), hostsFor: () => facts.map(f => f.host) }).ordered;
  const list = (lane: 'main' | 'train') => ratchetPool({ ...livePaths(), stateRoot, ledgerFile: join(root, 'train.jsonl') }, parseLandTrainPolicyText(loadLandTrainPolicyFile(undefined, root)), [], facts, ranked, lane).map(h => h.host);
  const run = await mainWithServerBun(list('main'), async host => { asked.push(host); return { result: { verdict: 'green', detail: '', measuredHost: host }, run: { rc: 0, out: host } }; },
    async host => host in buns ? buns[host]! : '1.5.0', '1.5.0');
  return { asked, on: run?.out, train: list('train'), reserved: splitGates(root, Object.keys(load)).main };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-ASKS-FOR-A-GATE', title: 'When main has no result for a quarter of an hour, HEAL gets one case that names every server and its reason, and it closes with the next result',
  async run(ctx) {
    // C1-C3: refused, told once, first in HEAL's queue, one server comes back, and only a result closes it.
    const w = await world(join(ctx.universeRoot, 'back'), { 'gate-a': 'not-ready: less than 100 GB free', 'gate-b': 'overloaded: free cores -1 < 1' }, true);
    try {
      await w.at(1); w.set({ head: 'b'.repeat(40), answer: undefined });
      await w.at(14); assert.equal(w.cases().length, 0, 'a short gap calls nobody');
      await w.at(16); w.set({ head: 'c'.repeat(40) }); await w.at(17);
      const [one, ...more] = w.cases();
      assert.equal(more.length, 0, 'one case, whatever commit main is at'); assert.equal(one?.count, 1, 'and it is not repeated at every look');
      assert.deepEqual([one?.owner, JSON.parse(one!.evidence!).refused], ['HEAL', { 'gate-a': 'not-ready: less than 100 GB free', 'gate-b': 'overloaded: free cores -1 < 1' }]);
      recordFailure('Host transport failure', { kind: 'host', ref: 'a-host-that-is-gone', by: 'TRAIN' }, w.root, T0 - 600 * ONE_MINUTE);
      await w.heal();
      const said = JSON.parse(readFileSync(join(w.root, 'loop-agents/heal/heal-actions.jsonl'), 'utf8').trim().split('\n')[0]!);
      assert.deepEqual([said.failure, said.back], [one!.id, ['gate-a']], 'main goes before older cases, and the server that lacked something is back');
      assert.equal(w.cases()[0]!.closed, undefined, 'a ready server is not yet a result');
      assert.deepEqual([w.mailTo('GUARDIAN'), w.mailTo('TRAIN-MANAGER')], [[], []]);
      // C4: the server is measured ready and the check still refuses it → it is not back, and GUARDIAN hears of it.
      await w.at(24); assert.equal(w.cases()[0]!.count, 2); await w.heal();
      assert.equal(w.mailTo('GUARDIAN').length, 1, 'ready twice and refused twice is not repaired');
      w.set({ answer: { rc: 0, out: '' } }); await w.at(25);
      for (let i = 0; i < 200 && w.cases()[0]!.closed === undefined; i++) await new Promise(r => setTimeout(r, 25));
      assert.ok(w.cases()[0]!.closed !== undefined, 'the next result closes it');
    } finally { await w.stop(); }
    // E1: no server comes back → GUARDIAN is asked for one. E2: a free server that was never asked → the train is told its name.
    for (const [name, refused, to, other] of [['none', { 'gate-a': 'not-ready: less than 100 GB free' }, 'GUARDIAN', 'TRAIN-MANAGER'],
      ['unasked', { 'gate-a': 'not-ready: less than 100 GB free', 'gate-free': FREE_UNASKED }, 'TRAIN-MANAGER', 'GUARDIAN']] as const) {
      const e = await world(join(ctx.universeRoot, name), refused, false);
      try {
        await e.at(1); e.set({ answer: undefined }); await e.at(18); assert.equal(e.cases().length, 1);
        await e.heal(); await e.heal();
        assert.deepEqual([e.mailTo(to).length, e.mailTo(other).length], [1, 0], `one letter, to the one who can act (${name})`);
        if (name === 'none') {   // E3: a broken web screen is told at once (since #57798) and only once, however often it is recorded.
          let shas = 0; const broken = (min: number) => checkMainWebBuild(e.root, String(++shas).repeat(40), { changed: () => null, build: async () => ({ rc: 1, out: 'no such export' }), clock: () => new Date(T0 + min * ONE_MINUTE) });
          await broken(18); await broken(20); await e.at(20); assert.equal(e.mailTo('TC').length, 1);
          await broken(34); await e.at(34); await broken(35); await e.at(35); assert.equal(e.mailTo('TC').length, 1);
          const row = JSON.parse(readFileSync(join(e.root, 'land-rail', 'web-build.json'), 'utf8'));
          assert.deepEqual([row.since, row.broken], [new Date(T0 + 18 * ONE_MINUTE).toISOString(), { from: '1'.repeat(40) }], 'when it broke and which commits are broken are both kept');
        }
        assert.match(e.mailTo(to)[0]!, name === 'none' ? /gate-a/ : /never asked: gate-free/);
      } finally { await e.stop(); }
    }
    // F1: the first name of the alphabet is busy → the check goes to the free server, and the train still leaves that first one alone.
    // F2: the free one has another Bun → it is not asked at all. F3: a server that says nothing about its Bun is asked. F4: every server busy → one is asked.
    const load = { 'gate-a': 31, 'gate-b': 12, 'gate-c': 2 }, at = (n: string) => join(ctx.universeRoot, n);
    assert.deepEqual(await askedForMain(at('free'), load), { asked: ['gate-c'], on: 'gate-c', train: ['gate-c', 'gate-b'], reserved: ['gate-a'] });
    assert.deepEqual((await askedForMain(at('bun'), load, { 'gate-c': '1.4.2' })).asked, ['gate-b']);
    assert.deepEqual((await askedForMain(at('silent'), load, { 'gate-c': null })).asked, ['gate-c']);
    assert.deepEqual((await askedForMain(at('busy'), { 'gate-a': 60, 'gate-b': 40, 'gate-c': 50 })).asked.length, 1, 'main is never left without a server');
    return { ok: true };
  },
}];
