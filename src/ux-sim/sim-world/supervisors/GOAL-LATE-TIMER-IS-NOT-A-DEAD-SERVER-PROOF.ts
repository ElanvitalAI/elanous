// LATE-TIMER-IS-NOT-A-DEAD-SERVER · test universe: the shipped ssh port, sweep, sweep step and row writer; a stand-in `ssh` program and synthetic hosts.
// S: 12-23 09:37 the readiness sweep called 11 of 19 servers unreachable. Asked by hand, each answered in 6 to 15 s. C: the sweep's own process
//    was blocked for over 40 s, so every probe's 40 s timer fired before the answers were read. Healthy servers took no landing check for
//    another ten minutes. Six other sweeps ran past the graph's 210 s and lost their whole report.
// Q: is an answer that has arrived read, does a server that hangs still end, and do servers that got no turn come first next time?
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sweepStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { hostKindOf, liveReadinessGate, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveSsh, liveWriteRows, sweepReadiness, type SweepDeps } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const fact = (host: string): HostFact => ({ host, roles: ['gate'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', tags: ['role:gate', 'os:linux'] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LATE-TIMER-IS-NOT-A-DEAD-SERVER-PROOF', title: 'A server that answered is not called unreachable because the sweep was busy, and a sweep out of time keeps its report',
  async run(ctx) {
    const path = process.env.PATH, clone = globalThis.structuredClone;
    try {
      const bin = join(ctx.universeRoot, 'bin'); mkdirSync(bin, { recursive: true });
      // the stand-in: `hang` never answers, every other host answers at once
      writeFileSync(join(bin, 'ssh'), '#!/bin/sh\ncase "$*" in *hang*) exec sleep 20 ;; *ends-124*) exit 124 ;; *ends-137*) exit 137 ;; *slow-end*) sleep 1; exit 137 ;; esac\necho answered\n'); chmodSync(join(bin, 'ssh'), 0o755);
      process.env.PATH = bin + ':' + path;
      const limit = 800, block = (ms: number) => Bun.sleepSync(ms);
      // C1 the process is blocked past the limit of three probes; all three had answered
      const three = ['a', 'b', 'c'].map(h => liveSsh(h, 'true', limit)); block(limit * 2);
      const answered = (await Promise.all(three)).map(r => [r.status, r.stdout.trim()]);
      // E1 a server that hangs ends at its limit; also when the process was blocked, at most one more limit later
      const t0 = Date.now(), hung = await liveSsh('hang', 'true', limit), plain = Date.now() - t0;
      const t1 = Date.now(), blocked = liveSsh('hang', 'true', limit); block(limit * 2); const late = await blocked, after = Date.now() - t1;
      // E4 the outer watchdog of Linux, with the real `timeout`: a hung ssh it ended is no answer. A remote check that itself ended with 124 or
      // 137 is one, also when this process was blocked past the limit before it read that.
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')!, cut: (number | null)[] = [];
      try {
        Object.defineProperty(process, 'platform', { value: 'linux' });
        const slow = liveSsh('hang', 'true', limit); block(limit + 4000); cut.push((await slow).status); // the watchdog's limit has passed as well
        for (const code of ['124', '137', 'slow']) { const own = liveSsh(code === 'slow' ? 'slow-end' : 'ends-' + code, 'true', limit); block(limit + 4000); cut.push((await own).status); }
      } finally { Object.defineProperty(process, 'platform', platform); }
      assert.ok(Bun.which('timeout'), 'the outer watchdog is there'); assert.deepEqual(cut, [null, 124, 137, 137], 'E4 ' + JSON.stringify(cut));
      ctx.recorder.event('late.timer', { answered, hung: [hung.status, plain], late: [late.status, after] });
      assert.deepEqual(answered, [[0, 'answered'], [0, 'answered'], [0, 'answered']]);
      assert.deepEqual([hung.status, late.status], [null, null]);
      assert.ok(plain < limit * 4 && after < limit * 2 + limit * 4, 'a hung server ends');

      // C2 one server hangs and the sweep's time is up: the ones that got no turn are named, not called unreachable, and the next sweep starts with them
      const base = loadReadinessPolicy(), now = new Date(), root = join(ctx.universeRoot, 'state');
      const policy = { ...base, sweep: { ...base.sweep, concurrency: 1, startWithinS: 0.1 } }; // not-policy: scene clock
      const asked: string[] = [];
      const deps: SweepDeps = { policy, done: null, hosts: ['a', 'b', 'c'].map(fact), tipEpoch: null, now: () => now, writeRows: rows => rows.length, role: { hqVersion: null, maxPatchLag: 0 },
        tabRoots: { root, seatRoot: root }, ssh: async host => { asked.push(host); await Bun.sleep(150); return { status: null, stdout: '', stderr: 'timeout', startMs: 0, endMs: 1 }; } };
      const first = await sweepReadiness(deps);
      asked.length = 0;
      for (let i = 0; i < 4; i++) await sweepStep(root, deps);
      ctx.recorder.event('late.budget', { results: first.results.map(r => r.host), left: first.left, order: [...asked], cursor: readFileSync(join(root, 'host-readiness/next-host'), 'utf8') });
      assert.deepEqual([first.results.map(r => r.host), first.left], [['a'], ['b', 'c']], 'C2 ' + JSON.stringify([first.results.map(r => r.host), first.left]));
      assert.deepEqual(asked, ['a', 'b', 'c', 'a'], 'C2 turns ' + asked.join()); // nobody waits forever behind the server that hangs
      // E3 a verdict about to run out does not push back a server that already lost its turn
      const lifecycle = liveReadinessGate(+now).contract!.lifecycle;
      assert.ok(lifecycle, 'readiness contract must provide lifecycle policy');
      const urgentRow = { verdict: 'ready' as const, at: new Date(+now - (lifecycle.get(hostKindOf(fact('a'), null))!.verdictMaxAgeS * 1000 - 60_000)).toISOString(), failed: [], passed: [], kind: 'permanent' as const, reason: 'ok' };
      const soon = { ...policy, lifecycle, sweepIntervalMs: 600_000 }; // not-policy: scene clock
      const hosts = [{ ...fact('a'), readiness: urgentRow } as unknown as HostFact, fact('b'), fact('c')], other = join(ctx.universeRoot, 'urgent');
      asked.length = 0;
      const turns = { ...deps, policy: soon, hosts, tabRoots: { root: other, seatRoot: other } };
      const plainOrder = (await sweepReadiness({ ...turns, hosts: [hosts[1]!, hosts[2]!, hosts[0]!] })).results.map(r => r.host);
      asked.length = 0; for (let i = 0; i < 3; i++) await sweepStep(other, turns);
      ctx.recorder.event('late.urgent', { plainOrder, turns: [...asked] });
      assert.deepEqual([plainOrder, asked], [['a'], ['a', 'b', 'c']], 'E3 ' + JSON.stringify([plainOrder, asked]));
      // C5 a server is started in time and its probe would run past the end: the sweep still ends, names it for the next one, keeps the others'
      //    verdicts, and starts no repair it cannot check. The end stands before the graph's own cut.
      const applied: string[] = [], given: number[] = [], kept: string[] = [], logins: string[] = [], t2 = Date.now();
      // «c» answers late with everything that is written from an answer: a hand's tab, an ended login, an old scratch folder
      const inbox = join(ctx.universeRoot, 'inbox'), seats = join(ctx.universeRoot, 'seats'); mkdirSync(join(inbox, 'state'), { recursive: true }); mkdirSync(seats, { recursive: true });
      const files = () => [inbox, seats].flatMap(d => readdirSync(d, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => { const p = join(f.parentPath, f.name); return `${p.slice(ctx.universeRoot.length)}:${readFileSync(p).length}`; })).sort();
      const late5 = await sweepReadiness({ ...deps, policy: { ...base, sweep: { ...base.sweep, concurrency: 3, endsWithinS: 2 } }, inboxRoot: inbox, tabRoots: { root: inbox, seatRoot: seats }, authDoor: async (p, h) => { logins.push(h + ':' + p); return { result: 'failed' }; }, apply: async a => { applied.push(a); return true; }, writeRows: rows => { kept.push(...rows.map(r => r.host)); return rows.length; }, // not-policy: scene clock
        ssh: async (host, _s, ms) => { given.push(ms); if (host === 'c') { await Bun.sleep(5000); return { status: 0, stdout: 'os=Linux\nhand_tab=["HAND-X","p",1,2,"","Linux","/h"]\nbrain_mirror=expired\nbrain_auth=missing\nmission_scratch_kb=999999999', stderr: '', startMs: 0, endMs: 1 }; } return { status: 0, stdout: 'os=Linux', stderr: '', startMs: 0, endMs: 1 }; } });
      const tookS = (Date.now() - t2) / 1000; // not-policy: ms in a second
      const saved = files(), signedIn = [...logins];
      await Bun.sleep(3500); // not-policy: the late answer of «c» arrives here, after the report, and writes nothing
      const cutAt = Number(/host-readiness-sweep:[\s\S]*?timeout_ms: (\d+)/u.exec(readFileSync(join(import.meta.dir, '../../../../graphs/triggers/recipes.yaml'), 'utf8'))![1]) / 1000; // not-policy: ms in a second
      ctx.recorder.event('late.end', { results: late5.results.map(r => r.host), left: late5.left, applied, kept, short: tookS < 4 });
      assert.deepEqual([late5.results.map(r => r.host), late5.left, applied, kept.sort()], [['a', 'b'], ['c'], [], ['a', 'b']], 'C5 ' + JSON.stringify([late5.results.map(r => r.host), late5.left, applied, kept]));
      assert.deepEqual([files(), logins, late5.writeFailed], [saved, signedIn, []], 'C5 nothing is written after the end');
      assert.ok(!logins.some(l => l.startsWith('c:')) && tookS < 4 && given.every(ms => ms <= 2000) && base.sweep.startWithinS + base.sweep.probeTimeoutS < base.sweep.endsWithinS && base.sweep.endsWithinS < cutAt);
      // E5 one at a time, and the first one hangs until the end: the others are never started, although the time to start is not up
      const askedNow: string[] = [];
      const only = await sweepReadiness({ ...deps, policy: { ...base, sweep: { ...base.sweep, concurrency: 1, endsWithinS: 0.6 } }, // not-policy: scene clock
        ssh: async host => { askedNow.push(host); await Bun.sleep(1200); return { status: 0, stdout: 'os=Linux', stderr: '', startMs: 0, endMs: 1 }; } }); // not-policy: scene clock
      await Bun.sleep(1000); // not-policy: what a cut check still does would show here
      ctx.recorder.event('late.none-after-end', { asked: askedNow, left: only.left });
      assert.deepEqual([askedNow, only.left], [['a'], ['a', 'b', 'c']], 'E5 ' + JSON.stringify([askedNow, only.left]));
      // E2 with time enough nothing is left over and the report says nothing about it
      const whole = await sweepReadiness({ ...deps, policy: base });
      assert.deepEqual([whole.results.length, 'left' in whole], [3, false]);

      // C4 a server whose answer was lost is asked again in the same sweep; one that stays silent is asked twice, not forever; no time left = no second try
      const seen: string[] = [], waits: number[] = [];
      const lossy: SweepDeps = { ...deps, policy: base, again: { afterS: 60, wait: async ms => { waits.push(ms); } }, ssh: async host => { seen.push(host);
        return host === 'b' || host === 'a' && seen.filter(x => x === 'a').length === 1 ? { status: null, stdout: '', stderr: 'timeout', startMs: 0, endMs: 1 } : { status: 0, stdout: 'os=Linux', stderr: '', startMs: 0, endMs: 1 }; } };
      const again = (await sweepReadiness(lossy)).results.map(r => r.host + ':' + (r.outcome === 'unreachable' ? 'silent' : 'answered'));
      const counts = ['a', 'b', 'c'].map(h => seen.filter(x => x === h).length), waited = [...waits];
      // the wait used up the sweep's time: nothing starts after it
      seen.length = 0; await sweepReadiness({ ...lossy, policy: { ...base, sweep: { ...base.sweep, startWithinS: 0.3 } }, again: { afterS: 0.1, wait: async () => { await Bun.sleep(400); } }, ssh: async h => { seen.push(h); return { status: null, stdout: '', stderr: '', startMs: 0, endMs: 1 }; } }); // not-policy: scene clock
      const lateWait = [...seen];
      waits.length = 0; await sweepReadiness({ ...lossy, policy: { ...base, sweep: { ...base.sweep, startWithinS: 0.01 } }, ssh: async () => { await Bun.sleep(30); return { status: null, stdout: '', stderr: '', startMs: 0, endMs: 1 }; } }); // not-policy: scene clock
      ctx.recorder.event('late.again', { again, counts, waited, noTime: waits, lateWait });
      assert.deepEqual([again, counts, waited, waits], [['a:answered', 'b:silent', 'c:answered'], [2, 2, 1], [60_000], []]);
      assert.deepEqual(lateWait, ['a', 'b', 'c']);

      // C3 the verdict is written without copying the ledger, and the rows of an earlier writer are seen
      const ledger = join(ctx.universeRoot, 'ledger/events.jsonl'); mkdirSync(join(ctx.universeRoot, 'ledger'), { recursive: true });
      assert.equal(writeHost({ host: 'a', op: 'add', by: 'loop:guardian', kind: 'host', health: 'ready', reason: 'Synthetic', addTags: ['role:gate', 'os:linux'] }, { ledgerPath: ledger, now }).result, 'applied');
      let copies = 0; globalThis.structuredClone = ((v: unknown, o?: StructuredSerializeOptions) => { if (Array.isArray(v) && v.length) copies++; return clone(v, o); }) as typeof structuredClone;
      const row = (at: number) => ({ verdict: 'ready' as const, at: new Date(+now + at).toISOString(), failed: [], passed: ['ssh', 'bun'], kind: 'permanent' as const, reason: 'ok' });
      const wrote = [liveWriteRows([{ host: 'a', row: row(2000) }], ledger, now), liveWriteRows([{ host: 'a', row: row(1000) }], ledger, now)]; // the second one is older than what is on record
      globalThis.structuredClone = clone;
      const actor = foldWorld(readResourceLedger(ledger), now).actors.find(a => a.host === 'a');
      ctx.recorder.event('late.write', { wrote, copies, at: (actor?.meta.readiness as { at?: string } | undefined)?.at, tags: actor?.meta.tags });
      assert.deepEqual([wrote, copies], [[1, 0], 0]);
      assert.ok((actor?.meta.tags as string[]).includes('role:gate'), 'the tags stay');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { process.env.PATH = path; globalThis.structuredClone = clone; }
  },
}];
