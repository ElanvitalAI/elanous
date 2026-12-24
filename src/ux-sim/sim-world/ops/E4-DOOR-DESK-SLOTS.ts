import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { defaultChecklistEvidenceRunDeps, runChecklistEvidence } from '../../../cli/release-checklist-read-cli.js';
import { cancel, finish, submit, type Job } from '../../../kit/gate-desk/index.js';
import { deskRoot, e4NoReceiptWhy, liveDeskStore, liveDispatch, liveScaleTick, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { deskHostSlots } from '../../../kit/gate-desk/host-slots.js';
import { resolveGateRemoteSettings } from '../../../self-implement/gate-remote.js';
import { readWorldActors, resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { SLOT_DIR } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'synthetic-gate', FULL = 'synthetic-test', PLAIN = 'synthetic-plain';
// This scene temporarily changes process.env and the resource-facts cache. Seeds share a process.
let previousScene = Promise.resolve();
/** The host behind the `ssh` name: a push lands in a real bare mirror, and the lock lines of the received script run as sent, against
 *  lock files in the scene's own folder. Only the measured command after the lock is replaced. */
const SSH = (home: string) => `#!/bin/sh
while [ "$1" = -o ]; do shift 2; done; shift
case "$*" in git-*) cd "${home}" && exec sh -c "$*";; esac
SCRIPT="${home}/script$SC_ID"; LOCK="${home}/lock$SC_ID.sh"
cat > "$SCRIPT"
grep -q '^GS=' "$SCRIPT" || exit 255
W="${home}/work$SC_ID"; rm -rf "$W"; mkdir -p "$W"
printf 'touch "$W/started"; if [ -n "$SC_MARK" ]; then touch "$SC_MARK"; while [ ! -f "$SC_RELEASE" ]; do sleep 0.1; done; fi; echo "1 pass"; printf "\\\\n__GATE_REMOTE_RC=0\\\\n" >&2\\n' > "$W/supervise.sh"
{ echo "export W='$W'; infra() { echo \\"infra $1\\" >&2; exit 97; }"; sed -n '/^GS=/,/exit 98$/p' "$SCRIPT" | sed 's#${SLOT_DIR}#${home}/slots#'; } > "$LOCK"
exec sh "$LOCK"
`;

/** 출처: 12-22 08:53–09:37Z — the desk counted 3–4 slots on a host, the evidence door locked at 2, and the third run came back
 *  «busy (2 slots)» without measuring anything. Here the desk places a run on a host it counts three slots for; the run goes through
 *  the real evidence door, its real lock lines meet real held locks, and the outcome goes back to the desk. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'E4-DOOR-DESK-SLOTS', title: 'A desk-reserved evidence run takes its lock from the slots the desk counted',
  async run(ctx) {
    const prior = previousScene;
    let releaseScene!: () => void;
    previousScene = new Promise<void>(resolve => { releaseScene = resolve; });
    await prior;
    // The runner's universe may be under the production state root, where the ledger write guard
    // correctly refuses test writes. Keep this scene's complete synthetic state outside that root.
    const root = mkdtempSync('/tmp/sc449-');
    const ledger = resourceLedgerPath(root), bin = join(root, 'bin'), repo = join(root, 'repo'), home = join(root, 'host');
    const env: Record<string, string> = { RESOURCE_FACTS_LEDGER: ledger, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1', PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` };
    const before = Object.keys(env).map(k => [k, process.env[k]] as const);
    const holders: ChildProcess[] = [];
    Object.assign(process.env, env);
    try {
      for (const dir of [bin, repo, join(home, 'slots'), join(home, 'mirror')]) mkdirSync(dir, { recursive: true });
      writeFileSync(join(bin, 'ssh'), SSH(home)); chmodSync(join(bin, 'ssh'), 0o755);
      const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
      execFileSync('git', ['init', '-q', '--bare', join(home, 'mirror/elanous-agent.git')]);
      writeFileSync(join(repo, 'package.json'), '{"name":"sim"}'); writeFileSync(join(repo, 'a.test.ts'), '');
      git('init', '-q'); git('add', '.'); git('commit', '-qm', 'sim'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');

      const now = Date.now(), at = new Date(now).toISOString();
      const record = (hosts: readonly { host: string; role: string; load1: number; tags: string[]; memGb?: number }[]) => {
        recordWorldEvents(hosts.map(h => ({ event: 'world-actor', by: 'GUARDIAN', at, actor: { id: `vm:${h.host}`, host: h.host, mode: 'owner', kind: 'vm', registered: true,
          meta: { paid: true, paidApproved: true, ncpu: 16, load1: h.load1, memAvailGb: h.memGb ?? 79, diskFreeMb: 500_000, factsAt: at, registryHealth: 'ready', health: 'healthy', registryState: 'active', guardian: { capacity: { cores: 16, memGb: h.memGb ?? 79 } },
            preemptible: false, tags: ['billing:on-demand', h.role, ...h.tags] } } })) as Parameters<typeof recordWorldEvents>[0], ledger);
        liveWriteRows(hosts.map(({ host, tags }) => ({ host, row: { at, verdict: 'ready', failed: [], passed: ['base', 'root_disk', 'data_disk', 'unheld', 'tailnet_name', 'eln_version', 'work_tree',
          'git_identity', 'worker_identity', 'impl_role', 'pty_spawn', 'gh', 'codex', 'gh_auth', ...(tags.length ? ['userns'] : []), 'brain_login', 'gate_runtime', 'gate_role', 'gate_mirror'] } })) as Parameters<typeof liveWriteRows>[0], ledger, new Date(now));
        resetResourceFactsCache();
      };
      record([{ host: HOST, role: 'role:gate', load1: 0, tags: ['capability:userns'] }]);

      const store = liveDeskStore(root), kinds = loadJobKinds();
      const place = (cell: string, nowMs = now): Job => {
        submit(store, kinds, { by: 'JUDGE-BUTLER', kind: 'e4-evidence', params: { cell, version: 'sim', build: 'sim' } }, nowMs);
        const dispatch = liveDispatch(root, nowMs, { launch: () => process.pid });
        const job = store.list().find(j => j.params.cell === cell)!;
        assert.equal(job.status, 'running', `the desk did not place ${cell}: expected running, observed ${job.status}; dispatch ${JSON.stringify(dispatch)}; job ${JSON.stringify(job)}; world ${JSON.stringify(readWorldActors(ledger, new Date(nowMs)))}`); assert.equal(job.host, HOST);
        return job;
      };
      /** The run as the desk starts it (`evidence run <cell> --host <h> --desk-reserved …`) and the outcome it records. */
      const run = (job: Job) => {
        const item = { id: job.params.cell!, title: '완료 경계 증거 명령: bun test a.test.ts', status: 'yellow', evidence: '' };
        const deps = { ...defaultChecklistEvidenceRunDeps('sim', () => true, { treeRoot: repo }), readItem: () => item as never, localHost: () => 'sim-hq', registryHosts: () => [], hostHealth: () => null,
          preferHost: job.host!, reservation: { root: deskRoot(root), key: job.key, attempt: job.attempt } };
        let said = 'ran';
        try { const r = runChecklistEvidence('sim', job.params.cell!, deps); assert.equal(r.rc, 0, JSON.stringify(r)); finish(store, job.key, job.attempt, { rc: 0 }, now); }
        catch (e) { said = String(e); finish(store, job.key, job.attempt, { rc: null, why: e4NoReceiptWhy(said, 1), failed: true }, now); }
        return { said, lockSlots: Number(/while \[ \$n -le (\d+) \]/u.exec(readFileSync(join(home, 'script'), 'utf8'))?.[1]), job: store.read(job.key)! };
      };
      const hold = async (slot: number) => {
        const ready = join(home, `held-${slot}`), lock = join(home, 'slots', `slot${slot}`);
        if (existsSync(ready)) unlinkSync(ready);
        holders.push(spawn('sh', ['-c', `if command -v flock >/dev/null; then L="flock -n"; else L="lockf -k -s -t 0"; fi; $L "$1" sh -c 'touch "$1"; sleep 300' x "$2"`, 'x', lock, ready], { detached: true, stdio: 'ignore' }));
        for (let i = 0; i < 200 && !existsSync(ready); i++) await Bun.sleep(25);
        assert.ok(existsSync(ready), `slot ${slot} is not held`);
      };

      const existingFailures: string[] = [];
      const preserve = (check: () => void) => { try { check(); } catch (error) { existingFailures.push(`existing check: ${String(error)}`); } };
      for (const h of holders) try { process.kill(-h.pid!, 'SIGKILL'); } catch { /* already gone */ }
      await Bun.sleep(200);
      for (const job of store.list()) store.remove(job.key);
      const worker = join(root, 'worker.ts');
      writeFileSync(worker, `import { defaultChecklistEvidenceRunDeps, runChecklistEvidence } from ${JSON.stringify(join(process.cwd(), 'src/cli/release-checklist-read-cli.ts'))};
const job = JSON.parse(process.env.SC_JOB!);
const item = { id: job.params.cell, title: '완료 경계 증거 명령: bun test a.test.ts', status: 'yellow', evidence: '' };
const deps = { ...defaultChecklistEvidenceRunDeps('sim', () => true, { treeRoot: process.env.SC_REPO! }), readItem: () => item, localHost: () => 'sim-hq', registryHosts: () => [], hostHealth: () => null, preferHost: job.host, reservation: { root: process.env.SC_DESK!, key: job.key, attempt: job.attempt } };
try { console.log(JSON.stringify(runChecklistEvidence('sim', job.params.cell, deps))); } catch (e) { console.error(String(e)); process.exitCode = 1; }
`);
      const observed = new Map<number, { locks: number; counted: number; queued: string; why: string | undefined; capable: boolean }>();
      for (const size of [3, 4] as const) {
        record([{ host: HOST, role: 'role:gate', load1: 0, tags: ['capability:userns'], memGb: size === 3 ? 79 : 100 }]);
        const counted = deskHostSlots(resolveGateRemoteSettings(undefined), Date.now()).capOf(HOST);
        const cycleRelease = join(root, `release-${size}`);
        const workers: ChildProcess[] = [];
        for (let i = 1; i <= size; i++) {
          const job = place(`LIVE-${size}-${i}`), marker = join(root, `mark-${size}-${i}`);
          const child = spawn(process.execPath, [worker], { env: { ...process.env, SC_JOB: JSON.stringify(job), SC_REPO: repo, SC_DESK: deskRoot(root), SC_ID: `-${size}-${i}`, SC_MARK: marker, SC_RELEASE: cycleRelease }, stdio: 'ignore', detached: true });
          workers.push(child); holders.push(child);
          for (let tries = 0; tries < 600 && !existsSync(marker) && child.exitCode === null; tries++) await Bun.sleep(25);
          if (!existsSync(marker)) break;
        }
        const extra = submit(store, kinds, { by: 'JUDGE-BUTLER', kind: 'e4-evidence', params: { cell: `LIVE-FULL-${size}`, version: 'sim', build: 'sim' } }, now);
        const report = liveDispatch(root, now, { launch: () => process.pid });
        const why = report.waiting?.find(w => w.key === extra.job.key)?.why;
        observed.set(size, { locks: workers.filter((_, i) => existsSync(join(root, `mark-${size}-${i + 1}`))).length, counted, queued: store.read(extra.job.key)!.status, why, capable: !(report.capabilityWaiting ?? []).some(w => w.key === extra.job.key) });
        cancel(store, extra.job.key, now);
        writeFileSync(cycleRelease, 'release');
        for (const child of workers) {
          for (let tries = 0; tries < 40 && child.exitCode === null; tries++) await Bun.sleep(25);
          if (child.exitCode === null) try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ }
        }
        await Bun.sleep(200);
        for (const j of store.list().filter(j => j.params.cell?.startsWith(`LIVE-${size}-`) && j.status === 'running')) finish(store, j.key, j.attempt, { rc: 0 }, now);
      }
      const cases = [
        { part: 'C1.1', event: observed.get(4), expect: { locks: 4, counted: 4 } },
        { part: 'C1.2', event: observed.get(4), expect: { queued: 'queued', why: `room-0, ${HOST} busy (4 slots)` } },
        { part: 'E1.1', event: observed.get(3), expect: { locks: 3, counted: 3 } },
        { part: 'E1.2', event: observed.get(3), expect: { queued: 'queued', why: `room-0, ${HOST} busy (3 slots)` } },
        { part: 'E1.3', event: observed.get(4), expect: { locks: 4, counted: 4 } },
        { part: 'E1.4', event: observed.get(4), expect: { queued: 'queued', why: `room-0, ${HOST} busy (4 slots)` } },
        { part: 'E1.5', event: observed.get(4), expect: { queued: 'queued', why: `room-0, ${HOST} busy (4 slots)`, capable: true } },
        { part: 'U1.1', event: observed.get(3), expect: { locks: 3, counted: 3 } },
        { part: 'U1.2', event: observed.get(3), expect: { queued: 'queued', why: `room-0, ${HOST} busy (3 slots)` } },
        { part: 'U1.3', event: observed.get(4), expect: { locks: 4, counted: 4 } },
        { part: 'U1.4', event: observed.get(4), expect: { queued: 'queued', why: `room-0, ${HOST} busy (4 slots)` } },
      ];
      const failures: string[] = [];
      for (const { part, event, expect } of cases) {
        const actual = Object.fromEntries(Object.keys(expect).map(key => [key, event?.[key as keyof typeof event]]));
        if (JSON.stringify(actual) !== JSON.stringify(expect)) failures.push(`${part} desk slot outcome is wrong: expected ${JSON.stringify(expect)}, observed ${JSON.stringify(actual)}`);
      }
      if (failures.length) throw new Error(failures.join('\u2028'));
      holders.length = 0;
      for (const job of store.list()) store.remove(job.key);
      record([{ host: HOST, role: 'role:gate', load1: 0, tags: ['capability:userns'], memGb: 79 }]);
      try {
      ctx.recorder.step('two runs hold the host: the third fits in the slots the desk counted');
      await hold(1); await hold(2);
      const third = run(place('THIRD'));
      ctx.recorder.event('e4-door-slots', { step: 'third', said: third.said, lockSlots: third.lockSlots, status: third.job.status });
      preserve(() => assert.deepEqual([third.said, third.lockSlots, third.job.status], ['ran', 3, 'done'], JSON.stringify(third)));

      ctx.recorder.step('three runs hold the host: nothing is measured and the desk queues the run again');
      await hold(3);
      const full = run(place('FULL'));
      const later = liveDispatch(root, now + 60 * 60_000, { launch: () => process.pid, room: () => [] });
      const again = store.read(full.job.key)!;
      ctx.recorder.event('e4-door-slots', { step: 'full', said: full.said, lockSlots: full.lockSlots, why: full.job.result?.why, status: full.job.status, next: again.status, attempt: again.attempt });
      preserve(() => assert.equal(full.lockSlots, 3, full.said)); preserve(() => assert.match(full.said, /synthetic-gate\(busy \(3 slots\)\)/u));
      preserve(() => assert.match(full.job.result?.why ?? '', /^infra no test host reached/u));
      preserve(() => assert.deepEqual([again.status, again.infraAttempts, again.params.avoid_hosts, later.launched.length], ['queued', 1, HOST, 0], JSON.stringify(again)));

      ctx.recorder.step('the waiting line names why its own hosts are closed, never why other hosts are');
      const action = (hosts: Parameters<typeof record>[0], at: number) => {
        record(hosts);
        return liveScaleTick(root, { nowMs: at }).lanes.find(l => l.lane === 'test-run' && l.jobKind === 'e4-evidence')?.action;
      };
      const plain = { host: PLAIN, role: 'role:test', load1: 64, tags: [] as string[] };
      const none = action([plain], now), capable = action([plain, { host: FULL, role: 'role:test', load1: 64, tags: ['capability:userns'] }], now + 1000);
      ctx.recorder.event('e4-door-slots', { step: 'reason', none, capable });
      assert.equal(none, 'e4-evidence: blocked on capability capability:userns · 1 queued', none);
      assert.equal(capable, 'e4-evidence: no room for capability:userns (its hosts: overloaded 1) · 1 queued', capable);

      // The requester withdraws the already-checked retry before asking independent questions.
      cancel(store, again.key, now);
      // Reset to the actual gate host, then exercise each row separately through the shipped evidence entry point.
      // The three holders are real OS locks, not desk capacity substitutes.
      process.kill(-holders[2]!.pid!, 'SIGKILL');
      await Bun.sleep(100);
      for (const size of [3, 4] as const) {
        record([{ host: HOST, role: 'role:gate', load1: 0, tags: ['capability:userns'], memGb: size === 3 ? 79 : 100 }]);
        const counted = deskHostSlots(resolveGateRemoteSettings(undefined), Date.now()).capOf(HOST);
        for (const row of ['C1', 'E1', 'U1'] as const) {
          const last = run(place(`${row}-${size}-LAST`));
          const observed = { counted, lockSlots: last.lockSlots, said: last.said, status: last.job.status, started: existsSync(join(home, 'work/started')) };
          const expected = { counted: size, lockSlots: size, said: 'ran', status: 'done', started: true };
          const message = `${row}: last of ${size} slots must execute through the evidence door; expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`;
          if (row === 'C1') preserve(() => assert.deepEqual(observed, expected, message));
          if (row === 'E1') preserve(() => assert.deepEqual(observed, expected, message));
          if (row === 'U1') preserve(() => assert.deepEqual(observed, expected, message));
        }
        await hold(size);
        for (const row of ['C1', 'E1', 'U1'] as const) {
          const blocked = run(place(`${row}-${size}-FULL`));
          const observed = { counted, lockSlots: blocked.lockSlots, said: blocked.said, status: blocked.job.status, started: existsSync(join(home, 'work/started')) };
          const matches = counted === size && blocked.lockSlots === size && blocked.job.status === 'failed' && !observed.started && blocked.said.includes(`${HOST}(busy (${size} slots))`);
          const message = `${row}: full ${size}-slot host must report its busy reason without executing; expected count=${size}, lock=${size}, failed, busy (${size} slots), started=false; observed ${JSON.stringify(observed)}`;
          if (row === 'C1') preserve(() => assert.ok(matches, message));
          if (row === 'E1') preserve(() => assert.ok(matches, message));
          if (row === 'U1') preserve(() => assert.ok(matches, message));
          // Dispose of this isolated completed fixture before the desk can retry it for the next question.
          store.remove(blocked.job.key);
        }
      }
      assert.equal(capable, 'e4-evidence: no room for capability:userns (its hosts: overloaded 1) · 1 queued',
        `E1: overloaded userns host must not be reported as capability blocked; expected overloaded 1; observed ${capable}`);
      } catch (error) { existingFailures.push(`existing check: ${String(error)}`); }
      if (existingFailures.length) throw new Error(existingFailures.join('\u2028'));
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally {
      for (const h of holders) try { process.kill(-h.pid!, 'SIGKILL'); } catch { /* already gone */ }
      for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      resetResourceFactsCache();
      rmSync(root, { recursive: true, force: true });
      releaseScene();
    }
  },
}];
