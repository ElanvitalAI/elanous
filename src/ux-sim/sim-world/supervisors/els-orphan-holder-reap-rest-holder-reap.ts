// SIM-WORLD supervisors · ELS-ORPHAN-HOLDER-REAP-REST-HOLDER-REAP (parent ELS-ORPHAN-HOLDER-REAP C1 · P0):
// Injects a real-shaped holder table (`…els-holder… --state-root <tmp> --pane <p> …`) and the els journal's live panes:
//   4 orphan holders — PPID 1 · tmp test state root · pane absent from the journal · age ≥ 10m grace window
//   preserved       — production roots, a 12-minute journal-known pane, an unreadable journal, a live server, and a fresh
//                     tmp orphan inside its 10m grace window
// Verifies (seeds 1-5 · both engines): exactly the 4 orphan PIDs are SIGTERMed by exact PID + command re-verification,
// one audit row each (res/reaper/audit.jsonl), live holders untouched, the tick fact line, and two fail-closed inputs
// (unreadable journal · unreadable process table) reap nothing. Load-bearing guards are falsified in-scene: joining off
// plans the journal-known holder (the cell defect «B is skipped forever» flipped to its mirror «alive B is reaped»),
// and dropping the age guard plans the fresh orphan.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { elsJournalPath, saveJournal } from '../../../els/journal.js';
import { holderMetaPath, holderSnapshotPath, holderSocketPath, holdersDir } from '../../../els/holder.js';
import { elsSocketPath } from '../../../els/protocol.js';
import { startElsServer } from '../../../els/server.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBody, liveDeps, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { tickAgent, type AgentPorts, type Observation } from '../../../loop-agent/runtime.js';
import { holderReapOnce, planHolderReap, reaperAuditPath, type Proc, type ReapCandidate } from '../../../kit/reap/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

/** One injected holder process row in the real els-holder argv shape (src/els/holder.ts). */
const holder = (pid: number, stateRoot: string, pane: string, ageMin: number, ppid = 1): Proc => ({
  pid,
  ppid,
  pgid: pid,
  ageMs: ageMin * 60_000,
  cpu: 0,
  command: `${join(stateRoot, 'tree', 'bin', 'els-holder')} --state-root ${stateRoot} --pane ${pane} --cwd ${join(stateRoot, 'work')} --title t${pid}`,
});

async function runElsOrphanHolderReapRest(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), `sr-${ctx.engine[0]}${ctx.seed}-`));
  let server: ReturnType<typeof createServer> | undefined;
  try {
    // Nest test roots under a `cx-els-*` segment so `parseHolderCommand`'s `els-test-tree` check matches even when TMPDIR is a workspace-local path.
    const testRootBase = join(root, 'cx-els-r');
    const tmpRootA = join(testRootBase, 'a');
    const tmpRootB = join(testRootBase, 'b');
    const badRoot = join(testRootBase, 'bad');
    const liveRoot = join(testRootBase, 'l');
    for (const dir of [tmpRootA, tmpRootB, badRoot, liveRoot]) mkdirSync(join(dir, 'els'), { recursive: true });
    const empty = { version: 1 as const, workspaces: [], tabs: [], panes: [] };
    saveJournal(elsJournalPath(tmpRootB), empty);
    saveJournal(elsJournalPath(liveRoot), empty);
    writeFileSync(elsJournalPath(badRoot), '{broken');
    saveJournal(elsJournalPath(tmpRootA), { version: 1, workspaces: [{ id: 'w', name: 'w', rootCwd: '/', purpose: '', host: '' }], tabs: [{ id: 't', workspaceId: 'w', label: '', focusPaneId: 'journaled-b' }], panes: [{ id: 'journaled-b', tabId: 't', kind: 'pty', title: '', cwd: '/', command: [], state: 'working', restore: 'none', ptyId: '', scrollback: '' }] });
    server = createServer(socket => socket.destroy());
    await new Promise<void>((resolve, reject) => { server!.once('error', reject); server!.listen(elsSocketPath(liveRoot), resolve); });
    const prodRoot = '/Users/operator/.elanous';
    const orphans = [
      holder(4100 + ctx.seed, tmpRootA, 'orphan-a', 70), // etime 70m — below planReap's 2h line, above the 10m holder grace
      holder(4200 + ctx.seed, tmpRootB, 'orphan-b', 115),
      holder(4300 + ctx.seed, tmpRootA, 'orphan-c', 30),
      holder(4400 + ctx.seed, tmpRootB, 'orphan-d', 12),
    ];
    const preserved = [
      holder(4500 + ctx.seed, prodRoot, 'live-prod-1', 200),
      holder(4600 + ctx.seed, prodRoot, 'live-prod-2', 200),
      holder(4700 + ctx.seed, tmpRootA, 'journaled-b', 12),
      holder(4900 + ctx.seed, badRoot, 'unreadable', 12),
      holder(5000 + ctx.seed, liveRoot, 'live-server', 12), // tmp root but the els journal still owns the pane -> alive
    ];
    const fresh = holder(4800 + ctx.seed, tmpRootB, 'fresh-orphan', 5); // inside the 10m grace window -> waits
    const procs = [...orphans, ...preserved, fresh];
    const journalIds = new Set(['journaled-b', 'some-other-seat-pane']);

    // GREEN path: one planning pass kills exactly the four orphans, one audit row each, live holders untouched.
    const killed: number[] = [];
    const receipt = await holderReapOnce(
      { stateRoot: root, host: 'sim-host', by: 'run-doctor holder-reap', nowMs: Date.parse('2026-12-24T03:30:00Z'), minAgeMs: 10 * 60_000, procs },
      { kill: (_host, cands: readonly ReapCandidate[]) => { killed.push(...cands.map(c => c.pid)); return { killed: [...killed], skipped: [] }; } },
    );
    const expected = orphans.map(o => o.pid).sort((a, b) => a - b);
    if (JSON.stringify(killed.sort((a, b) => a - b)) !== JSON.stringify(expected)) {
      return fail('killed-not-exactly-the-four-orphans', { killed, expected });
    }
    if (!receipt.unknownJournal || receipt.unknownProcs || receipt.planned.length !== 4) {
      return fail('receipt-shape-mismatch', receipt);
    }
    const auditText = (readFileSync(reaperAuditPath(root), 'utf8')).trim();
    const rows = auditText.split('\n').map(l => JSON.parse(l) as { pid: number; by: string; pane: string });
    if (rows.length !== 4 || new Set(rows.map(r => r.pid)).size !== 4 ||
        rows.some(r => r.by !== 'run-doctor holder-reap') ||
        JSON.stringify(rows.map(r => r.pid).sort((a, b) => a - b)) !== JSON.stringify(expected)) {
      return fail('audit-rows-not-four', rows);
    }
    if (rows.some(r => preserved.some(p => p.pid === r.pid) || r.pid === fresh.pid)) {
      return fail('preserved-holder-audited', rows);
    }

    // Load-bearing guard ① — the els-journal join: joining off would plan the journal-known holder (the defect mirror).
    const joinedOff = planHolderReap(procs, journalIds, Date.parse('2026-12-24T03:30:00Z'), { join: false, minAgeMs: 10 * 60_000 });
    if (!joinedOff.some(c => c.pane === 'journaled-b')) {
      return fail('join-guard-not-load-bearing', joinedOff.map(c => c.pane));
    }

    // Load-bearing guard ② — the grace window: dropping the age guard would plan the fresh orphan.
    const ageOff = planHolderReap(procs, journalIds, Date.parse('2026-12-24T03:30:00Z'), { minAgeMs: 0 });
    if (!ageOff.some(c => c.pane === 'fresh-orphan')) {
      return fail('age-guard-not-load-bearing', ageOff.map(c => c.pane));
    }

    // Production root is structurally out even with both guards off.
    const prodLeak = planHolderReap(procs, new Set(), Date.parse('2026-12-24T03:30:00Z'), { join: false, minAgeMs: 0 })
      .filter(c => preserved.slice(0, 2).some(p => p.pid === c.pid));
    if (prodLeak.length) return fail('production-holder-planned', prodLeak);

    // Tick lane: the body surfaces one fact line per receipt through the injected deps.holderReap.
    const card = loadCard('run-doctor');
    const mem = fileAgentMemory(join(root, 'tick'), card.id, card.supervisor);
    const ports: AgentPorts = { memory: mem, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
    const deps: RunDoctorDeps = {
      redGates: () => [],
      greens: () => new Map(),
      failedRuns: () => [],
      hosts: () => [],
      inflight: () => false,
      diagnoses: () => [],
      writeDiagnosis: () => {},
      recordRunVisit: () => {},
      retries: () => [],
      retry: () => ({ ok: false, line: 'none' }),
      recordRetry: () => {},
      holderReap: () => laneReceipt,
      blockHeal: () => null,
    };
    let laneReceipt = { ...receipt, unknownJournal: false };
    const body = createBody({ stateRoot: join(root, 'tick'), card }, deps);
    await tickAgent(card, body, ports, new Date(Date.parse('2026-12-24T03:31:00Z')));
    const obs = await withPolicies(card.policies, async () =>
      body.observe({ now: new Date(Date.parse('2026-12-24T03:32:00Z')), card, state: mem.readState(), recall: null, level: 'live' }));
    if (!obs.facts.some(f => f.includes('고아 holder 수거 계획 4건') && f.includes('SIGTERM 4'))) {
      return fail('tick-fact-line-missing', obs.facts);
    }

    // Fail-closed: unreadable journal (null) → no read, no reap, the unknown fact line.
    const fcKilled: number[] = [];
    const fcReceipt = await holderReapOnce(
      { stateRoot: join(root, 'fc'), host: 'sim-host', by: 'run-doctor holder-reap', nowMs: Date.parse('2026-12-24T03:33:00Z'), minAgeMs: 10 * 60_000, procs: [preserved[3]!]  },
      { kill: (_host, cands) => { fcKilled.push(...cands.map(c => c.pid)); return { killed: fcKilled, skipped: [] }; } },
    );
    if (!fcReceipt.unknownJournal || fcReceipt.planned.length !== 0 || fcKilled.length !== 0) {
      return fail('unreadable-journal-not-fail-closed', fcReceipt);
    }
    const noProcs = await holderReapOnce(
      { stateRoot: join(root, 'fc'), host: 'sim-host', by: 'run-doctor holder-reap', nowMs: Date.parse('2026-12-24T03:33:00Z'), minAgeMs: 10 * 60_000 },
      { ps: () => null, kill: () => { throw new Error('unreadable process table must not kill'); } },
    );
    if (!noProcs.unknownProcs || noProcs.planned.length) return fail('unreadable-process-table-not-fail-closed', noProcs);
    laneReceipt = fcReceipt;
    const obsFc = await withPolicies(card.policies, async () =>
      body.observe({ now: new Date(Date.parse('2026-12-24T03:34:00Z')), card, state: mem.readState(), recall: null, level: 'live' }));
    if (!obsFc.facts.some(f => f.includes('els 저널 읽기 실패'))) {
      return fail('fail-closed-fact-line-missing', obsFc.facts);
    }

    // Additive checks (SCENE-LOOKS-ELS-ORPHAN-HOLDER-REAP-REST-HOLDER-REAP):
    // 1. Drive the shipped run-doctor entry (`createBody` + `liveDeps(...).holderReap`, no completed-receipt stub)
    //    with synthetic holder processes (real dummy PIDs + fake `ps` in PATH) and synthetic journals.
    // 2. Verify real reaper invocation, command re-verification (PID reuse skip), SIGTERM to exactly 4 orphan PIDs,
    //    preservation of live holders, and 4 audit ledger rows.
    // 3. Verify the previously delivered ELS-ORPHAN-HOLDER-REAP (#52685) behavior against a pinned baseline.
    const pidAlive = (pid: number): boolean => {
      try { process.kill(pid, 0); return true; } catch { return false; }
    };
    const spawnDummy = () => Bun.spawn(['sleep', '300'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
    const dummyProcs: ReturnType<typeof spawnDummy>[] = [];
    const origPath = process.env.PATH ?? '';
    let elsServer: Awaited<ReturnType<typeof startElsServer>> | undefined;
    let serveRoot: string | undefined;
    try {
      const realOrphans = [
        { proc: spawnDummy(), rootDir: tmpRootA, pane: 'orphan-a', age: '70:00' },
        { proc: spawnDummy(), rootDir: tmpRootB, pane: 'orphan-b', age: '01:55:00' },
        { proc: spawnDummy(), rootDir: tmpRootA, pane: 'orphan-c', age: '30:00' },
        { proc: spawnDummy(), rootDir: tmpRootB, pane: 'orphan-d', age: '12:00' },
      ];
      const realPreserved = [
        { proc: spawnDummy(), rootDir: prodRoot, pane: 'live-prod-1', age: '03:20:00' },
        { proc: spawnDummy(), rootDir: prodRoot, pane: 'live-prod-2', age: '03:20:00' },
        { proc: spawnDummy(), rootDir: tmpRootA, pane: 'journaled-b', age: '12:00' },
        { proc: spawnDummy(), rootDir: liveRoot, pane: 'live-server', age: '12:00' },
      ];
      const realFresh = { proc: spawnDummy(), rootDir: tmpRootB, pane: 'fresh-orphan', age: '05:00' };
      const realReused = { proc: spawnDummy(), rootDir: tmpRootB, pane: 'reused-orphan', age: '30:00' };
      dummyProcs.push(
        ...realOrphans.map(x => x.proc),
        ...realPreserved.map(x => x.proc),
        realFresh.proc,
        realReused.proc,
      );

      const cmdFor = (rootDir: string, pane: string, pid: number) =>
        `${join(rootDir, 'tree', 'bin', 'els-holder')} --state-root ${rootDir} --pane ${pane} --cwd ${join(rootDir, 'work')} --title t${pid}`;

      const binDir = join(root, 'fake-bin');
      const psTablePath = join(root, 'ps-table.txt');
      const psReverifyPath = join(root, 'ps-reverify.json');
      mkdirSync(binDir, { recursive: true });

      const mainTableEntries = [...realOrphans, ...realPreserved, realFresh].map(item => ({
        pid: item.proc.pid,
        age: item.age,
        cmd: cmdFor(item.rootDir, item.pane, item.proc.pid),
      }));
      const reverifyMap: Record<string, string> = {};
      for (const e of mainTableEntries) reverifyMap[String(e.pid)] = e.cmd;
      reverifyMap[String(realReused.proc.pid)] = '/usr/bin/innocent-reused-pid --unrelated';
      writeFileSync(psReverifyPath, JSON.stringify(reverifyMap));
      writeFileSync(psTablePath, mainTableEntries.map(e => `${e.pid} 1 ${e.pid} ${e.age} 0.0 ${e.cmd}`).join('\n') + '\n');

      const sleepShim = join(binDir, 'sleep');
      writeFileSync(sleepShim, '#!/bin/sh\nexit 0\n');
      chmodSync(sleepShim, 0o755);

      const psShim = join(binDir, 'ps');
      writeFileSync(
        psShim,
        `#!/bin/sh
if [ "$1" = "-o" ] && [ "$2" = "command=" ] && [ "$3" = "-p" ]; then
  bun -e 'const m = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")); console.log(m[process.argv[2]] ?? "");' ${JSON.stringify(psReverifyPath)} "$4"
  exit 0
fi
cat ${JSON.stringify(psTablePath)}
`,
      );
      chmodSync(psShim, 0o755);
      process.env.PATH = `${binDir}:${origPath}`;

      const realTickRoot = join(root, 'real-tick');
      const realLive = liveDeps(realTickRoot, card.address, { seatRoot: realTickRoot });
      const realDeps: RunDoctorDeps = {
        ...deps,
        holderReap: realLive.holderReap!,
      };
      const realMem = fileAgentMemory(realTickRoot, card.id, card.supervisor);
      const realPorts: AgentPorts = { memory: realMem, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
      const realBody = createBody({ stateRoot: realTickRoot, card }, realDeps);
      let realTickObs: Observation | undefined;
      const origObserve = realBody.observe.bind(realBody);
      realBody.observe = async (obsCtx) => {
        realTickObs = await origObserve(obsCtx);
        return realTickObs;
      };
      await tickAgent(card, realBody, realPorts, new Date(Date.parse('2026-12-24T03:35:00Z')));
      if (!realTickObs || !realTickObs.facts.some(f => f.includes('고아 holder 수거 계획 4건') && f.includes('SIGTERM 4 · skip 0'))) {
        return fail('real-run-doctor-holder-reap-fact-missing', realTickObs?.facts ?? null);
      }

      const expectedRealPids = realOrphans.map(o => o.proc.pid).sort((a, b) => a - b);
      const deadDeadline = Date.now() + 3_000;
      while (Date.now() < deadDeadline && realOrphans.some(o => pidAlive(o.proc.pid))) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      const stillAliveOrphans = realOrphans.filter(o => pidAlive(o.proc.pid)).map(o => o.proc.pid);
      if (stillAliveOrphans.length > 0) {
        return fail('real-orphan-pids-not-sigtermed', { stillAliveOrphans, expectedRealPids });
      }
      const killedPreserved = [...realPreserved, realFresh].filter(p => !pidAlive(p.proc.pid)).map(p => p.proc.pid);
      if (killedPreserved.length > 0) {
        return fail('real-live-or-fresh-holders-killed', killedPreserved);
      }

      const realAuditPath = reaperAuditPath(realTickRoot);
      if (!existsSync(realAuditPath)) {
        return fail('real-reaper-audit-ledger-missing', realAuditPath);
      }
      const realRows = readFileSync(realAuditPath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l) as { pid: number; by: string; pane: string });
      if (
        realRows.length !== 4 ||
        new Set(realRows.map(r => r.pid)).size !== 4 ||
        realRows.some(r => r.by !== 'run-doctor holder-reap') ||
        JSON.stringify(realRows.map(r => r.pid).sort((a, b) => a - b)) !== JSON.stringify(expectedRealPids)
      ) {
        return fail('real-audit-rows-mismatch', { realRows, expectedRealPids });
      }

      // Command re-verification check through shipped run-doctor entry: mismatched command in `ps -o command= -p` must skip SIGTERM.
      const reusedCmd = cmdFor(realReused.rootDir, realReused.pane, realReused.proc.pid);
      writeFileSync(psTablePath, `${realReused.proc.pid} 1 ${realReused.proc.pid} ${realReused.age} 0.0 ${reusedCmd}\n`);
      const reuseTickRoot = join(root, 'real-reuse-tick');
      const reuseLive = liveDeps(reuseTickRoot, card.address, { seatRoot: reuseTickRoot });
      const reuseMem = fileAgentMemory(reuseTickRoot, card.id, card.supervisor);
      const reusePorts: AgentPorts = { memory: reuseMem, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
      const reuseBody = createBody({ stateRoot: reuseTickRoot, card }, { ...deps, holderReap: reuseLive.holderReap! });
      let reuseObs: Observation | undefined;
      const origReuseObserve = reuseBody.observe.bind(reuseBody);
      reuseBody.observe = async (obsCtx) => {
        reuseObs = await origReuseObserve(obsCtx);
        return reuseObs;
      };
      await tickAgent(card, reuseBody, reusePorts, new Date(Date.parse('2026-12-24T03:36:00Z')));
      if (!reuseObs || !reuseObs.facts.some(f => f.includes('고아 holder 수거 계획 1건') && f.includes('SIGTERM 0 · skip 1'))) {
        return fail('command-reverification-did-not-skip', reuseObs?.facts ?? null);
      }
      if (!pidAlive(realReused.proc.pid)) {
        return fail('command-mismatch-pid-was-killed', realReused.proc.pid);
      }
      if (existsSync(reaperAuditPath(reuseTickRoot))) {
        return fail('command-mismatch-wrote-audit-row', reaperAuditPath(reuseTickRoot));
      }

      // Previously delivered ELS-ORPHAN-HOLDER-REAP (#52685) pinned baseline:
      // startElsServer sweeps unclaimed dead holder residue while preserving journal-claimed pane residue.
      const baselineRoot = mkdtempSync(join(tmpdir(), 'e'));
      serveRoot = baselineRoot;
      mkdirSync(holdersDir(baselineRoot), { recursive: true });
      saveJournal(elsJournalPath(baselineRoot), {
        version: 1,
        workspaces: [{ id: 'w', name: 'w', rootCwd: '/', purpose: '', host: '' }],
        tabs: [{ id: 't', workspaceId: 'w', label: '', focusPaneId: 'journaled-b' }],
        panes: [{ id: 'journaled-b', tabId: 't', kind: 'pty', title: '', cwd: '/', command: [], state: 'working', restore: 'none', ptyId: '', scrollback: '' }],
      });
      const makeDeadMeta = (paneId: string) =>
        JSON.stringify({
          paneId,
          ptyId: `pty-${paneId}`,
          pid: 400_000,
          cwd: baselineRoot,
          command: ['sleep', '30'],
          title: paneId,
          socketPath: holderSocketPath(baselineRoot, paneId),
          startedAt: Date.now(),
          cols: 80,
          rows: 24,
        });
      writeFileSync(holderMetaPath(baselineRoot, 'orphan-dead'), makeDeadMeta('orphan-dead'));
      writeFileSync(holderSocketPath(baselineRoot, 'orphan-dead'), 'leftover');
      writeFileSync(holderSnapshotPath(baselineRoot, 'orphan-dead'), '{"screen":"frozen"}');
      writeFileSync(holderSocketPath(baselineRoot, 'meta-less'), 'leftover-socket');
      writeFileSync(holderMetaPath(baselineRoot, 'journaled-b'), makeDeadMeta('journaled-b'));
      writeFileSync(holderSocketPath(baselineRoot, 'journaled-b'), 'claimed-socket');

      elsServer = await startElsServer({ stateRoot: baselineRoot, stall: false });
      if ('exitCode' in elsServer) {
        return fail('els-serve-baseline-start-failed', elsServer.message);
      }
      const pinnedBaseline = {
        sweptDeadMeta: true,
        sweptDeadSocket: true,
        sweptDeadSnap: true,
        sweptStraySocket: true,
        keptJournaledMeta: true,
        keptJournaledSocket: true,
      };
      const actualBaseline = {
        sweptDeadMeta: !existsSync(holderMetaPath(baselineRoot, 'orphan-dead')),
        sweptDeadSocket: !existsSync(holderSocketPath(baselineRoot, 'orphan-dead')),
        sweptDeadSnap: !existsSync(holderSnapshotPath(baselineRoot, 'orphan-dead')),
        sweptStraySocket: !existsSync(holderSocketPath(baselineRoot, 'meta-less')),
        keptJournaledMeta: existsSync(holderMetaPath(baselineRoot, 'journaled-b')),
        keptJournaledSocket: existsSync(holderSocketPath(baselineRoot, 'journaled-b')),
      };
      if (JSON.stringify(actualBaseline) !== JSON.stringify(pinnedBaseline)) {
        return fail('els-orphan-holder-reap-baseline-mismatch', { actualBaseline, pinnedBaseline });
      }
    } finally {
      process.env.PATH = origPath;
      if (elsServer && !('exitCode' in elsServer)) await elsServer.close();
      if (serveRoot) rmSync(serveRoot, { recursive: true, force: true });
      for (const p of dummyProcs) {
        try { p.kill('SIGKILL'); } catch { /* already exited */ }
      }
    }
    return { ok: true };
  } finally {
    if (server?.listening) await new Promise<void>(resolve => server!.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-ORPHAN-HOLDER-REAP-REST-HOLDER-REAP',
    title: 'ELS orphan holder reap rest: exactly the four orphan holder PIDs SIGTERMed, live holders preserved, four audit rows, fail-closed on unreadable journal or process table (parent ELS-ORPHAN-HOLDER-REAP C1)',
    run: runElsOrphanHolderReapRest,
  },
];
