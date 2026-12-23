// GOAL-JOB-OVERRUN-REAPER-PROOF (JOB-OVERRUN-REAPER C1 · E1 · E2 · E3 · U1) — the reaper graph's node operations (observe → reap →
// verify → record) over three synthetic ledger hosts (one unreachable), the REAL policies (job-overrun-reaper.yaml · job-kinds.yaml ·
// simkit.yaml · gate-remote-supervise caps) and a host process table the kill port edits. Two passes, 40 minutes apart:
//   pass 1: 2 overruns reaped (sim-scene on the gate host · sim-runner on the hand host with its ledger factor 2.0) · 3 normal jobs
//           kept · a reused pid refused · a kind with no declared cap = red incident · the unreachable host «측정 불가» (desk room out)
//   pass 2: the same cell overruns again → RUN-DOCTOR verdict routed to BRD · the desk holds that cell · a second observe while the
//           pass is open answers «busy» (r1 m5 · no interleaving).
//   r1 m1 a group that outlived its leader is reported «orphaned», never signalled · r1 m2 a job that did not lead its group is
//   «ungrouped» — reported to RUN-DOCTOR, never signalled (its parent's group lives · r1c design A) · r1 m4 a kill the reaper cannot re-measure is «unverified»
//   (red · never a strike) · r1 m3 an unreadable world ledger is red with one GUARDIAN incident (pass 3 · pass 4).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Proc, Registration } from '../../../kit/reap/index.js';
import { groupKillScript, isZombie, parseKillOutput, type OverrunFinding } from '../../../kit/job-overrun/index.js';
import * as live from '../../../kit/job-overrun/live.js';
import { runOverrunNode, type OverrunIo } from '../../../kit/job-overrun/node.js';
import type { SimWorldScenario } from '../types.js';

const ONE_MINUTE_MS = 60_000;
const T0 = Date.parse('2026-12-17T03:00:00Z');

interface HostState { reachable: boolean; procs: Proc[]; registry: Registration[] }
const proc = (pid: number, pgid: number, ageMs: number, command: string, ppid = 1): Proc => ({ pid, ppid, pgid, ageMs, cpu: 120, command });
const reg = (host: string, kind: string, job: string, pid: number, at: number, cmd: string, cell?: string): Registration =>
  ({ host, pid, pgid: pid, cmd, at: new Date(at).toISOString(), ttlMs: 0, by: 'sim', kind, job, ...(cell ? { cell } : {}) });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JOB-OVERRUN-REAPER-PROOF',
  title: 'C1 E1 E2 E3 U1 · every job kind against its declared cap on every ledger host — exact groups only · repeat → RUN-DOCTOR',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'sim-job-overrun-'));
    try {
      let now = T0;
      const policy = live.loadOverrunPolicy();
      const caps = live.liveCapResolver(policy);
      const SIM = 'bun scripts/sim-world-runner.ts desktop ATELIER-BYOK-KEYS-EDGES';
      const hosts: Record<string, HostState> = {
        'sim-gate': { reachable: true, procs: [], registry: [] },
        'sim-hand': { reachable: true, procs: [], registry: [] },
        'sim-down': { reachable: false, procs: [], registry: [] },
      };
      const start = (host: string, kind: string, job: string, pid: number, ageMin: number, cmd: string, cell?: string, children = 2) => {
        hosts[host]!.registry.push(reg(host, kind, job, pid, now - ageMin * ONE_MINUTE_MS, cmd, cell));
        hosts[host]!.procs.push(proc(pid, pid, ageMin * ONE_MINUTE_MS, cmd), ...Array.from({ length: children }, (_, i) => proc(pid + 1 + i, pid, ageMin * ONE_MINUTE_MS - 1000, `${cmd} worker`)));
      };
      // pass-1 world
      start('sim-gate', 'sim-scene', 'scene-a#1', 1100, 35, `eln job run scene-a`, 'ATELIER-BYOK-KEYS-EDGES');  // cap 20 × 1.5 = 30 → overrun
      start('sim-gate', 'pregate-light', 'pg-1#1', 1200, 5, 'eln job run pg-1');                                  // cap 15 → running
      start('sim-gate', 'e4-evidence', 'e4-1#1', 1300, 8, 'eln job run e4-1');                                    // cap 10 → running
      hosts['sim-gate']!.registry.push(reg('sim-gate', 'pr-facts', 'facts-old#1', 4242, now - 50 * ONE_MINUTE_MS, 'eln job run facts-old'));
      hosts['sim-gate']!.procs.push(proc(4242, 4242, 2 * ONE_MINUTE_MS, '/usr/sbin/cupsd -l'));                              // pid reused → refused
      start('sim-hand', 'harness-child', 'h-1', 2100, 400, 'bun src/harness/harness-queue-child.ts');             // cap 360 × 2.0 = 720 → running
      start('sim-hand', 'sim-runner', 'desktop#2200', 2200, 31, SIM);                                              // cap 15 × 2.0 = 30 → overrun
      start('sim-hand', 'mystery-kind', 'm-1', 2300, 12, 'bun scripts/mystery.ts', undefined, 0);                  // no cap → red
      // r1 m1: leader 1700 died; two processes still hold pgid 1700 → orphaned (reported · not signalled)
      hosts['sim-gate']!.registry.push(reg('sim-gate', 'sim-scene', 'scene-orphan#1', 1700, now - 40 * ONE_MINUTE_MS, 'eln job run scene-orphan'));
      hosts['sim-gate']!.procs.push(proc(1701, 1700, 39 * ONE_MINUTE_MS, 'eln job run scene-orphan worker'), proc(1702, 1700, 39 * ONE_MINUTE_MS, 'eln job run scene-orphan worker'));
      // r1c m2: a self gate that does not lead its group (parent shell 999 leads it · bystander 998 in the same group) — ungrouped
      hosts['sim-hand']!.procs.push(proc(999, 999, 300 * ONE_MINUTE_MS, '-zsh'), proc(998, 999, 300 * ONE_MINUTE_MS, 'tail -f notes', 999));
      hosts['sim-hand']!.registry.push({ ...reg('sim-hand', 'self-gate', 'self-gate-2400', 2400, now - 220 * ONE_MINUTE_MS, 'eln self gate --changed'), pgid: -1 });
      hosts['sim-hand']!.procs.push(proc(2400, 999, 220 * ONE_MINUTE_MS, 'eln self gate --changed', 999), proc(2401, 999, 219 * ONE_MINUTE_MS, 'bun test shard', 2400), proc(2402, 999, 219 * ONE_MINUTE_MS, 'tsgo', 2401));
      let ledgerDown = false;
      let liveLedgerError = false;
      let dropAfterKill = false;
      const raised: Array<{ key: string; owner: string; coordinator: string }> = [];
      const killed: string[] = [];
      const io: OverrunIo = {
        now: () => now,
        policy: () => policy,
        capMin: caps,
        hosts: () => (liveLedgerError ? live.liveReaperHosts({ ...policy, hostTopic: 'missing-topic' }, now)
          : ledgerDown ? { hosts: [{ host: 'sim-gate', factor: policy.factorDefault, local: true }], error: 'world ledger hosts unreadable: sim (nexus down)' }
          : { hosts: [{ host: 'sim-gate', factor: policy.factorDefault, local: false }, { host: 'sim-hand', factor: 2, local: false }, { host: 'sim-down', factor: policy.factorDefault, local: false }] }),
        snapshot: (h) => { const s = hosts[h.host]; if (!s) return { host: h.host, reachable: true, procs: [], registry: [] }; return s.reachable ? { host: h.host, reachable: true, procs: [...s.procs], registry: [...s.registry] } : { host: h.host, reachable: false, why: 'ssh ps failed (sim: host down)' }; },
        kill: (h, f: OverrunFinding) => {
          // the port runs the same script text the live port sends; the sim host answers it from its process table
          // the identity checks the host script makes (leader alive · command · group · born before its row), then its signal set
          const script = groupKillScript(f, policy.termGraceSec, policy.cmdPrefixChars);
          if (!f.group || !script.includes(`-- -${f.pgid}`)) return parseKillOutput('REFUSED not a group leader');
          const s = hosts[h.host]!;
          const leader = s.procs.find((p) => p.pid === f.pid && !isZombie(p));
          if (!leader) return parseKillOutput('REFUSED leader gone');
          if (!leader.command.startsWith(f.cmd.slice(0, policy.cmdPrefixChars))) return parseKillOutput('REFUSED command');
          if (f.group && leader.pgid !== f.pgid) return parseKillOutput('REFUSED group');
          if (leader.ageMs / 1000 < f.minAgeSec) return parseKillOutput('REFUSED younger than its row');
          const set = new Set(s.procs.filter((p) => p.pgid === f.pgid).map((p) => p.pid));
          s.procs = s.procs.filter((p) => !set.has(p.pid));
          killed.push(`${h.host}:${f.pgid}:${set.size}`);
          if (dropAfterKill) s.reachable = false;
          return parseKillOutput('TERM\nLEFT=0');
        },
        raise: (input) => { raised.push({ key: input.key, owner: input.owner, coordinator: input.coordinator }); return 'opened'; },
        self: () => new Set([process.pid]),
      };
      const step = (operation: string, observe?: Record<string, unknown>) =>
        runOverrunNode({ nodeInput: { operation }, input: { vars: { stateRoot: root } }, ...(observe ? { outputs: { observe } } : {}) }, io);
      const pass = (overlap = false) => {
        const observe = step('observe');
        const out: Record<string, Record<string, unknown>> = { observe };
        if (overlap) {
          out.overlap = step('observe');
          // r1b should ①: a step that names another pass does nothing
          try { step('reap', { pass: 'not-this-pass' }); out.foreign = { outcome: 'acted' }; } catch (e) { out.foreign = { outcome: 'refused', why: String(e) }; }
        }
        if ((observe.overruns as number) >= 1) { out.reap = step('reap', observe); out.verify = step('verify', observe); }
        out.record = step('record', observe);
        return out;
      };
      const p1 = pass();
      ctx.recorder.event('sup:job-overrun-pass1', p1);
      const unmeasured = live.unmeasuredHosts(root, now);
      const keptAfterPass1 = [1200, 1300].every((pid) => hosts['sim-gate']!.procs.some((p) => p.pid === pid)) && hosts['sim-hand']!.procs.some((p) => p.pid === 2100);
      // between the passes the two normal gate jobs finish on time (their groups leave the process table)
      hosts['sim-gate']!.procs = hosts['sim-gate']!.procs.filter((p) => p.pgid !== 1200 && p.pgid !== 1300);
      // pass 2 — 40 minutes later the same cell's evidence run is relaunched and overruns again
      now += 40 * ONE_MINUTE_MS;
      for (const s of Object.values(hosts)) s.procs = s.procs.map((p) => ({ ...p, ageMs: p.ageMs + 40 * ONE_MINUTE_MS }));
      start('sim-gate', 'sim-scene', 'scene-a#2', 1500, 33, 'eln job run scene-a', 'ATELIER-BYOK-KEYS-EDGES');
      const p2 = pass(true);
      ctx.recorder.event('sup:job-overrun-pass2', p2);
      const verdicts = live.readVerdicts(root);
      const held = live.heldCellReason(root, 'ATELIER-BYOK-KEYS-EDGES', now);
      // pass 3 (r1 m4) — a sim runner overruns, the kill lands, then its host drops before the re-measure
      now += 10 * ONE_MINUTE_MS;
      start('sim-hand', 'sim-runner', 'desktop#2600', 2600, 31, SIM);
      dropAfterKill = true;
      const p3 = pass();
      ctx.recorder.event('sup:job-overrun-pass3', p3);
      hosts['sim-hand']!.reachable = true; dropAfterKill = false;
      // pass 4 (r1 m3) — the world ledger cannot be read
      now += 10 * ONE_MINUTE_MS;
      ledgerDown = true;
      const p4 = pass();
      ctx.recorder.event('sup:job-overrun-pass4', p4);
      // pass 5 (47057#7) — real liveReaperHosts propagates selector/ledger lookup failure instead of silently dropping remotes
      now += ONE_MINUTE_MS;
      ledgerDown = false;
      liveLedgerError = true;
      const p5 = pass();
      liveLedgerError = false;
      ctx.recorder.event('sup:job-overrun-pass5', p5);
      // 47057#1 · 47057#2 — reexecAsGroupLeader re-execs both non-leaders and psRead failures into an independent group
      const cleanEnv = { ...process.env };
      delete cleanEnv.ELANOUS_JOB_GROUP_LEADER;
      delete cleanEnv.ELANOUS_JOB_GROUP_PARENT;
      const reexecFn = (live as { reexecAsGroupLeader?: typeof live.reexecAsGroupLeader }).reexecAsGroupLeader;
      const reexecPsFail = typeof reexecFn === 'function'
        ? await reexecFn({ psRead: () => null, execPath: '/bin/sh', argv: ['-c', 'exit 5'], env: cleanEnv })
        : null;
      const reexecNonLeader = typeof reexecFn === 'function'
        ? await reexecFn({ pid: 2400, psRead: () => ({ pgid: 999 }), execPath: '/bin/sh', argv: ['-c', 'exit 7'], env: cleanEnv })
        : null;
      const ledger = live.readLedger(root);
      const o1 = p1.observe!; const r1 = p1.record!;
      const checks: Array<[string, boolean]> = [
        ['U1 pass-1 2 overruns · 3 running · 1 refused · 1 no-cap · 1 orphaned · 1 unmeasured', o1.overruns === 2 && o1.ungrouped === 1 && o1.running === 3 && o1.refused === 1 && o1.no_cap === 1 && o1.orphaned === 1 && o1.unmeasured === 1],
        ['C1 exactly the two overrun groups reaped (3 procs each)', killed.slice(0, 2).sort().join(',') === 'sim-gate:1100:3,sim-hand:2200:3' && p1.verify?.verified === 2],
        ['m1 orphaned group (leader gone) never signalled · GUARDIAN incident', hosts['sim-gate']!.procs.filter((p) => p.pgid === 1700).length === 2 && raised.some((r) => r.key === 'job-overrun:orphaned:sim-gate' && r.owner === 'GUARDIAN')],
        ['m2 ungrouped: the non-leader gate is never signalled · RUN-DOCTOR incident · parent shell ⊕ bystander live', [999, 998, 2400, 2401, 2402].every((pid) => hosts['sim-hand']!.procs.some((p) => p.pid === pid))
          && !killed.some((k) => k.includes(':999:')) && raised.some((r) => r.key === 'job-overrun:ungrouped:self-gate' && r.owner === 'RUN-DOCTOR')],
        ['m5 a second observe inside the open pass = busy', p2.overlap?.outcome === 'busy' && p2.overlap?.pass === p2.observe?.pass],
        ['should ① a step of another pass is refused', p2.foreign?.outcome === 'refused'],
        ['should ② ledger-unreadable pass keeps the remote «측정 불가» mark', live.unmeasuredHosts(root, now).has('sim-down')],
        ['m4 kill not re-measurable = unverified · red · no sim-runner strike', p3.verify?.outcome === 'fail' && p3.record?.outcome === 'red' && ledger.some((r) => r.verdict === 'unverified' && r.job === 'desktop#2600')
          && !live.readVerdicts(root).some((v) => v.kind === 'sim-runner')],
        ['m3 unreadable world ledger = red · GUARDIAN incident', p4.observe?.hosts_error === 1 && p4.record?.outcome === 'red' && raised.some((r) => r.key === 'job-overrun:hosts-unreadable' && r.owner === 'GUARDIAN')],
        ['C1 normal jobs untouched', keptAfterPass1 && hosts['sim-hand']!.procs.some((p) => p.pid === 2100) && p2.observe!.running === 1],
        ['pid reuse refused (cupsd alive)', hosts['sim-gate']!.procs.some((p) => p.pid === 4242) && ledger.some((r) => r.verdict === 'pid-reused' && r.pid === 4242)],
        ['E1 no-cap kind red incident', raised.some((r) => r.key === 'job-overrun:no-cap:mystery-kind' && r.owner === policy.actor) && (r1.no_cap_kinds as string[]).includes('mystery-kind')],
        ['E2 unreachable host = unmeasured (desk room out)', unmeasured.has('sim-down') && !unmeasured.has('sim-gate') && ledger.some((r) => r.verdict === 'unmeasurable' && r.host === 'sim-down')],
        ['pass-1 no verdict yet (one strike per kind)', (r1.verdicts as unknown[]).length === 0],
        ['E3 pass-2 repeat → RUN-DOCTOR verdict routed BRD', verdicts.length === 1 && verdicts[0]!.owner === 'RUN-DOCTOR' && verdicts[0]!.route === policy.owners.cell && verdicts[0]!.cell === 'ATELIER-BYOK-KEYS-EDGES'
          && raised.some((r) => r.key === verdicts[0]!.signature && r.owner === 'BRD' && r.coordinator === 'RUN-DOCTOR')],
        ['E3 desk holds the cell', held !== null],
        ['ledger rows: reaped ×3 (verified only)', ledger.filter((r) => r.verdict === 'reaped').length === 3],
        ['47057#7 liveReaperHosts propagates lookup error instead of silent local-only', p5.observe?.hosts_error === 1 && p5.record?.outcome === 'red' && p5.record?.hosts_error === 1],
        ['47057#1 reexecAsGroupLeader re-execs on psRead failure', reexecPsFail === 5],
        ['47057#2 reexecAsGroupLeader re-execs non-leader into new group', reexecNonLeader === 7],
      ];
      const bad = checks.filter(([, ok]) => !ok).map(([name]) => name);
      return bad.length ? { ok: false, diff: `${bad.join(' | ')} :: ${JSON.stringify({ p1, p2, p3, p4, killed, raised, verdicts })}`.slice(0, 4000) } : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
