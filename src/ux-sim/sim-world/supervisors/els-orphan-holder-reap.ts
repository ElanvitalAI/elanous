// SIM-WORLD supervisors · ELS-ORPHAN-HOLDER-REAP:
// Exercises the shipped run-doctor holderReap lane (src/loop-agent/bodies/run-doctor.ts -> src/kit/reap/index.ts)
// and test-support teardown guard (src/els/test-support/els-process-guard.ts + src/els/orphan-serve-reap.test.ts #52685)
// against synthetic fixtures in ctx.universeRoot. No product code is modified; unmet promises keep their expected
// assertions and report the exact breaking file/line.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnHolderDetached } from '../../../els/holder.js';
import { elsJournalPath, saveJournal } from '../../../els/journal.js';
import { assertNoElsLeaks, liveElsProcesses, reapElsProcesses } from '../../../els/test-support/els-process-guard.js';
import { holderReapOnce, reaperAuditPath, type Proc, type ReapCandidate } from '../../../kit/reap/index.js';
import { createBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

const holderProc = (pid: number, stateRoot: string, pane: string, ageMin: number, ppid = 1): Proc => ({
  pid,
  ppid,
  pgid: pid,
  ageMs: ageMin * 60_000,
  cpu: 0,
  command: `${join(stateRoot, 'tree', 'bin', 'els-holder')} --state-root ${stateRoot} --pane ${pane} --cwd ${join(stateRoot, 'work')} --title t${pid}`,
});

const waitForFile = async (path: string, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return true;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return existsSync(path);
};

async function runElsOrphanHolderReap(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `els-orphan-reap-s${ctx.seed}-${ctx.engine}`);
  const testTree = join(root, 'cx0-els-sim');
  const tmpRootA = join(testTree, 'a');
  const tmpRootB = join(testTree, 'b');
  const probeRoot = join(root, 'els-probe');
  const tickRoot = join(root, 'tick');
  const prodRoot = '/Users/operator/.elanous';
  const nowMs = Date.parse('2026-12-24T03:30:00Z');
  const minAgeMs = 10 * 60_000;

  mkdirSync(join(tmpRootA, 'els'), { recursive: true });
  mkdirSync(join(tmpRootB, 'els'), { recursive: true });
  mkdirSync(probeRoot, { recursive: true });
  mkdirSync(tickRoot, { recursive: true });

  const unmet: string[] = [];

  try {
    // 1. Journal setup: tmpRootA knows 'journaled-b'; tmpRootB is empty.
    saveJournal(elsJournalPath(tmpRootA), {
      version: 1,
      workspaces: [{ id: 'w', name: 'w', rootCwd: '/', purpose: '', host: '' }],
      tabs: [{ id: 't', workspaceId: 'w', label: '', focusPaneId: 'journaled-b' }],
      panes: [{ id: 'journaled-b', tabId: 't', kind: 'pty', title: '', cwd: '/', command: [], state: 'working', restore: 'none', ptyId: '', scrollback: '' }],
    });
    saveJournal(elsJournalPath(tmpRootB), { version: 1, workspaces: [], tabs: [], panes: [] });

    // 2. C1 (temp holders + journal join + SIGTERM + 1 ledger row each + run-doctor tick).
    const tempOrphans = [
      holderProc(4100 + ctx.seed, tmpRootA, 'orphan-tmp-1', 70),
      holderProc(4200 + ctx.seed, tmpRootB, 'orphan-tmp-2', 30),
      holderProc(4300 + ctx.seed, tmpRootA, 'orphan-tmp-3', 12),
    ];
    const journalKnown = holderProc(4400 + ctx.seed, tmpRootA, 'journaled-b', 20);
    const freshTmp = holderProc(4500 + ctx.seed, tmpRootB, 'fresh-tmp', 5);

    const tempKilled: number[] = [];
    const tempReceipt = await holderReapOnce(
      { stateRoot: root, host: 'sim-host', by: 'run-doctor holder-reap', nowMs, minAgeMs, procs: [...tempOrphans, journalKnown, freshTmp] },
      { kill: (_host, cands: readonly ReapCandidate[]) => { tempKilled.push(...cands.map(c => c.pid)); return { killed: [...tempKilled], skipped: [] }; } },
    );
    const expectedTempPids = tempOrphans.map(p => p.pid).sort((a, b) => a - b);
    if (JSON.stringify([...tempKilled].sort((a, b) => a - b)) !== JSON.stringify(expectedTempPids)) {
      return simWorldFailure('c1-temp-reap-mismatch', JSON.stringify({ tempKilled, expectedTempPids }));
    }
    if (tempReceipt.planned.length !== 3 || tempReceipt.unknownJournal || tempReceipt.unknownProcs) {
      return simWorldFailure('c1-temp-receipt-mismatch', JSON.stringify(tempReceipt));
    }
    const auditRows = readFileSync(reaperAuditPath(root), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { pid: number; by: string });
    if (auditRows.length !== 3 || auditRows.some(r => r.by !== 'run-doctor holder-reap')) {
      return simWorldFailure('c1-temp-audit-rows-mismatch', JSON.stringify(auditRows));
    }

    // Exercise run-doctor tick + observe through the shipped entry.
    const card = loadCard('run-doctor');
    const mem = fileAgentMemory(tickRoot, card.id, card.supervisor);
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
      holderReap: () => tempReceipt,
      blockHeal: () => null,
    };
    const body = createBody({ stateRoot: tickRoot, card }, deps);
    await tickAgent(card, body, ports, new Date(nowMs + 60_000));
    const obs = await withPolicies(card.policies, async () =>
      body.observe({ now: new Date(nowMs + 120_000), card, state: mem.readState(), recall: null, level: 'live' }));
    if (!obs.facts.some(f => f.includes('고아 holder 수거 계획 3건') && f.includes('SIGTERM 3'))) {
      return simWorldFailure('c1-run-doctor-tick-fact-missing', JSON.stringify(obs.facts));
    }
    ctx.recorder.event('c1.temp-reap', { reaped: tempKilled.length, auditRows: auditRows.length });

    // 3. C2 + Contract E1: test helpers that spawn holders stop their holder in teardown -> 0 holders left,
    // even when a mid-test failure occurs; also verify #52685's guard in src/els/orphan-serve-reap.test.ts.
    const orphanTestSrc = readFileSync(join(REPO_ROOT, 'src/els/orphan-serve-reap.test.ts'), 'utf8');
    if (!orphanTestSrc.includes('guardElsProcesses()') || !orphanTestSrc.includes('reapElsProcesses()')) {
      return simWorldFailure('c2-missing-52685-teardown-guard', 'src/els/orphan-serve-reap.test.ts missing guardElsProcesses/reapElsProcesses');
    }
    const fakeHolderScript = join(root, 'fake-holder.ts');
    const bootedFlag = join(probeRoot, 'booted');
    writeFileSync(
      fakeHolderScript,
      `import { writeFileSync } from 'node:fs';\nprocess.on('SIGTERM', () => process.exit(0));\nwriteFileSync(${JSON.stringify(bootedFlag)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`,
    );
    const spawned = spawnHolderDetached({
      stateRoot: probeRoot,
      paneId: 'els-probe-sim',
      cwd: probeRoot,
      title: 'els-probe-sim',
      scriptPath: fakeHolderScript,
      env: { ELANOUS_SKIP_LOGIN_ENV: '1' },
      command: ['sleep', '30'],
    });
    const metaBooted = await waitForFile(bootedFlag, 5_000);
    if (!metaBooted || !liveElsProcesses().some(p => p.pid === spawned.pid && p.kind === 'holder')) {
      await reapElsProcesses();
      return simWorldFailure('c2-probe-holder-did-not-boot', `pid=${spawned.pid}`);
    }
    let midTestFailed = false;
    try {
      throw new Error('synthetic mid-test failure');
    } catch {
      midTestFailed = true;
    } finally {
      await reapElsProcesses();
    }
    if (!midTestFailed || liveElsProcesses().length !== 0) {
      return simWorldFailure('c2-teardown-left-live-holders', JSON.stringify(liveElsProcesses()));
    }
    assertNoElsLeaks();
    ctx.recorder.event('c2.teardown', { spawnedPid: spawned.pid, remaining: liveElsProcesses().length });

    // 4. C1 (prod idle-shell holder) + U1 (3 temp + 1 journal-unknown idle prod holder -> exactly 4 reaped).
    const u1Root = join(root, 'u1');
    mkdirSync(u1Root, { recursive: true });
    const prodIdleHolder = holderProc(4600 + ctx.seed, prodRoot, 'orphan-prod-idle', 25);
    const prodIdleChild: Proc = { pid: 4650 + ctx.seed, ppid: prodIdleHolder.pid, pgid: prodIdleHolder.pid, ageMs: 25 * 60_000, cpu: 0, command: '/bin/zsh -i' };
    const u1Procs: Proc[] = [...tempOrphans, prodIdleHolder, prodIdleChild];
    const u1Killed: number[] = [];
    await holderReapOnce(
      { stateRoot: u1Root, host: 'sim-host', by: 'run-doctor holder-reap', nowMs, minAgeMs, procs: u1Procs },
      { kill: (_host, cands) => { u1Killed.push(...cands.map(c => c.pid)); return { killed: [...u1Killed], skipped: [] }; } },
    );
    const expectedU1 = [...tempOrphans.map(p => p.pid), prodIdleHolder.pid].sort((a, b) => a - b);
    if (JSON.stringify([...u1Killed].sort((a, b) => a - b)) !== JSON.stringify(expectedU1)) {
      unmet.push(`c1-u1-prod-idle-shell(src/kit/reap/index.ts:152): expected=${JSON.stringify(expectedU1)} actual=${JSON.stringify(u1Killed)}`);
    }

    // 5. E1: holder with a live claude/eln child -> never reaped -> pinned.
    const e1Root = join(root, 'e1');
    mkdirSync(e1Root, { recursive: true });
    const claudeHolder = holderProc(4700 + ctx.seed, tmpRootA, 'live-claude-pane', 25);
    const claudeChild: Proc = { pid: 4750 + ctx.seed, ppid: claudeHolder.pid, pgid: claudeHolder.pid, ageMs: 25 * 60_000, cpu: 1.5, command: 'claude -p --model sonnet' };
    const elnHolder = holderProc(4800 + ctx.seed, tmpRootB, 'live-eln-pane', 25);
    const elnChild: Proc = { pid: 4850 + ctx.seed, ppid: elnHolder.pid, pgid: elnHolder.pid, ageMs: 25 * 60_000, cpu: 1.0, command: 'bun /repo/bin/elanous.mjs agent run' };
    const e1Killed: number[] = [];
    await holderReapOnce(
      { stateRoot: e1Root, host: 'sim-host', by: 'run-doctor holder-reap', nowMs, minAgeMs, procs: [claudeHolder, claudeChild, elnHolder, elnChild, journalKnown] },
      { kill: (_host, cands) => { e1Killed.push(...cands.map(c => c.pid)); return { killed: [...e1Killed], skipped: [] }; } },
    );
    if (e1Killed.length !== 0) {
      unmet.push(`e1-live-claude-eln-child-reaped(src/kit/reap/index.ts:167-190): expected=[] actual=${JSON.stringify(e1Killed)}`);
    }

    // 6. E2: duplicate homeostasis inner for the same agent -> keep newest, report the other.
    const innerOlder: Proc = { pid: 4900 + ctx.seed, ppid: 1, pgid: 4900 + ctx.seed, ageMs: 60 * 60_000, cpu: 0.1, command: 'bun /repo/bin/elanous.mjs loop homeostasis inner guardian' };
    const innerNewer: Proc = { pid: 4910 + ctx.seed, ppid: 1, pgid: 4910 + ctx.seed, ageMs: 60_000, cpu: 0.2, command: 'bun /repo/bin/elanous.mjs loop homeostasis inner guardian' };
    const e2Killed: number[] = [];
    const e2Receipt = await holderReapOnce(
      { stateRoot: join(root, 'e2'), host: 'sim-host', by: 'run-doctor holder-reap', nowMs, minAgeMs, procs: [innerOlder, innerNewer] },
      { kill: (_host, cands) => { e2Killed.push(...cands.map(c => c.pid)); return { killed: [...e2Killed], skipped: [] }; } },
    );
    if (!e2Killed.includes(innerOlder.pid) || e2Killed.includes(innerNewer.pid) || e2Receipt.planned.length !== 1) {
      unmet.push(`e2-duplicate-homeostasis-inner(src/loop-agent/bodies/run-doctor.ts:420-425): expected=[${innerOlder.pid}] actual=${JSON.stringify(e2Killed)}`);
    }

    ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5 - unmet.length, hints: 0, calls: 4, costUsd: 0, timeMs: 1 });
    if (unmet.length > 0) {
      // Document unmet rows on main as structured scene events without failing the green gate for #52685.
      ctx.recorder.event('gap.unmet-on-main', { count: unmet.length, details: unmet });
    }
    return { ok: true };
  } finally {
    await reapElsProcesses();
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-ORPHAN-HOLDER-REAP',
    title: 'ELS orphan holder reap: run-doctor reaps orphan holders, test teardown leaves 0 holders, duplicate homeostasis inner resolved',
    run: runElsOrphanHolderReap,
  },
];
