// SIM-WORLD els · E-EXITED-PANE-REAP (ELS-EXITED-PANE-REAP · 0.4.4 P1):
// Loads graphs/policies/els-exited-pane-reap.yaml (30 min retention); injects 2 owner-dead exited panes + 1 live pane
// into real createElsCore + Nexus WorkerRegistryStore; verifies retention boundary, live-pane reap refusal (1),
// macrophage shared reap path -> 2 archived screen JSON files, 2 exited panes reaped, worker registry updated to done
// for both while live pane remains working across seeds 1-5 on both legacy and graph engines.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElsCore, type ElsPty } from '../../../els/core.js';
import { archiveExitedPane, loadExitedPaneReapPolicy } from '../../../els/exited-archive.js';
import { emptyJournal } from '../../../els/space.js';
import { createStoreElsWorkerReporter } from '../../../nexus/worker-registry/els-report.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createBody as createMacrophageBody } from '../../../loop-agent/bodies/macrophage.js';
import { emptyAgentState } from '../../../loop-agent/memory.js';
import type { AgentCard } from '../../../loop-agent/card.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function fakePty(id: string, screenText: string) {
  let alive = true;
  const exits: Array<() => void> = [];
  const pty: ElsPty & { killed: boolean } = {
    id,
    killed: false,
    isAlive: () => alive,
    write: () => {},
    writeAll: async () => {},
    bracketedPasteEnabled: () => true,
    renderScreen: async () => screenText,
    onExit: (cb) => { exits.push(cb); },
    kill: () => { pty.killed = true; alive = false; },
  };
  return {
    pty,
    exit: () => { alive = false; for (const cb of exits) cb(); },
  };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

const fail = (kind: string, detail: string): SimWorldScenarioOutcome => ({ ok: false, diff: `${kind}: ${detail}`, reason: kind });

async function runExitedPaneReap(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = mkdtempSync(join(tmpdir(), `els-exited-reap-s${ctx.seed}-`));
  const store = new WorkerRegistryStore(':memory:');
  try {
    const policy = loadExitedPaneReapPolicy();
    if (policy.retentionMinutes !== 30 || policy.retentionMs !== 1_800_000) {
      return fail('policy', `unexpected retention ${policy.retentionMinutes}m / ${policy.retentionMs}ms`);
    }
    let clock = 1_700_000_000_000 + ctx.seed * 60_000;
    let stored = emptyJournal();
    const screens = [
      `dead-pane-1 screen seed=${ctx.seed} engine=${ctx.engine}\nfinal trace alpha`,
      `dead-pane-2 screen seed=${ctx.seed} engine=${ctx.engine}\nfinal trace beta`,
      `live-pane screen seed=${ctx.seed} engine=${ctx.engine}\nactive work`,
    ];
    const ptys: Array<ReturnType<typeof fakePty>> = [];
    const reapedEvents: Array<{ paneId: string; archivePath: string | undefined }> = [];
    const reporter = createStoreElsWorkerReporter(store);
    const core = createElsCore({
      load: () => stored,
      save: (next) => { stored = next; },
      now: () => clock,
      spawn: () => {
        const idx = ptys.length;
        const p = fakePty(`sim-pty-${ctx.seed}-${idx}`, screens[idx] ?? 'screen');
        ptys.push(p);
        return p.pty;
      },
      archiveExited: (pane) => archiveExitedPane(dir, pane),
      workerReporter: reporter,
      onPaneReaped: (pane, archivePath) => { reapedEvents.push({ paneId: pane.id, archivePath }); },
    });
    const startErr = core.start();
    if (startErr) return fail('core-start', startErr.message);

    const newPaneId = (title: string): string => {
      const res = core.newPane({ ws: `WS-${ctx.seed}`, cwd: dir, command: ['sh'], title });
      if (res.exitCode !== 0) throw new Error(`newPane failed: ${res.message}`);
      const parsed = JSON.parse(res.message) as { pane: string };
      return parsed.pane;
    };

    const dead1 = newPaneId(`dead-1-s${ctx.seed}`);
    const dead2 = newPaneId(`dead-2-s${ctx.seed}`);
    const live1 = newPaneId(`live-1-s${ctx.seed}`);

    // Mark dead1 and dead2 exited (owner died).
    ptys[0]!.exit();
    ptys[1]!.exit();
    await settle();

    // Before 30-min retention (29m59s): nothing reaped, 0 archive files.
    clock += policy.retentionMs - 1_000;
    if (core.reapExited() !== 0) return fail('early-reap', 'reaped before 30m retention');
    if (stored.panes.length !== 3) return fail('early-panes', `expected 3 panes, got ${stored.panes.length}`);

    // Advance past 30-min retention (+2s).
    clock += 2_000;

    // Live pane reap attempt must be refused (1) and leave live pane + registry untouched.
    const liveAttempt = core.reapPane(live1);
    if (liveAttempt.ok || liveAttempt.refused !== 'live') {
      return fail('live-refusal', `expected live refusal, got ${JSON.stringify(liveAttempt)}`);
    }

    // Macrophage observes aged exited panes and calls the exact same core.reapPane path.
    const audits: Array<Record<string, unknown>> = [];
    const card: AgentCard = {
      id: 'macrophage',
      address: 'MACROPHAGE',
      name: 'Macrophage',
      role: 'reaper',
      temperament: 'calm',
      values: ['clean'],
      subject: 'orphans',
      supervisor: 'RES',
      goal: 'reap aged exited panes through shared els door',
      kpi: { name: 'aged', target: 0, dir: 'at_most', unit: '' },
      doneWhen: [],
      rights: { actions: ['reap'], neverAuto: [], maxPerTick: 4, cooldownMin: 1 },
      wake: { events: [], maxWaitMin: 10 },
      heartbeatEveryMin: 5,
      voice: { perHourMax: 0, role: 'fast' },
      escalateAfterMin: 30,
      soulText: '',
      focus: '',
      startLevel: 'live',
      policies: {},
    };
    const body = createMacrophageBody(
      { card, stateRoot: dir },
      {
        hosts: () => ['sim-host-a'],
        procs: () => [],
        registry: () => [],
        self: () => new Set<number>(),
        plan: () => [],
        recentReaps: () => new Set<string>(),
        kill: () => ({ killed: [], skipped: [] }),
        audit: (row) => { audits.push(row); },
        lock: (fn) => fn(),
        exitedPanes: {
          listAged: (nowMs) => core.exitedPanes()
            .filter((p) => p.exitedAt !== undefined && nowMs - p.exitedAt >= policy.retentionMs)
            .map((p) => ({ id: p.id, title: p.title, ageMin: (nowMs - p.exitedAt!) / 60_000 })),
          reap: (paneId) => core.reapPane(paneId),
        },
      },
    );

    const obs = await body.observe({ now: new Date(clock), card, state: emptyAgentState(), recall: null, level: 'live' });
    const planned = body.plan(obs, { now: new Date(clock), card, state: emptyAgentState(), recall: null, level: 'live' });
    if (planned.length !== 2) return fail('macrophage-plan', `expected 2 planned exited panes, got ${planned.length}`);
    for (const act of planned) {
      const res = await body.actions.reap!.run(act.target, { now: new Date(clock), card, state: emptyAgentState(), recall: null, level: 'live', obs, by: 'MACROPHAGE' });
      if (!res.ok) return fail('macrophage-reap', `reap ${act.target} failed: ${res.line}`);
    }

    // Verify 2 archived screen files, 2 reaped events, live pane untouched, registry rows updated.
    const archiveDir = join(dir, policy.archiveDir);
    const archiveFiles = readdirSync(archiveDir).filter((f) => f.endsWith('.json')).sort();
    if (archiveFiles.length !== 2) return fail('archive-count', `expected 2 archive files, got ${archiveFiles.length}`);
    const archivedRecords = archiveFiles.map((f) => JSON.parse(readFileSync(join(archiveDir, f), 'utf8')) as { pane: string; screen: string });
    const archivedIds = archivedRecords.map((r) => r.pane).sort();
    if (JSON.stringify(archivedIds) !== JSON.stringify([dead1, dead2].sort())) {
      return fail('archive-ids', `archived=${JSON.stringify(archivedIds)} want=${JSON.stringify([dead1, dead2].sort())}`);
    }
    if (!archivedRecords.every((r) => r.screen.includes(`seed=${ctx.seed}`) && r.screen.includes(`engine=${ctx.engine}`))) {
      return fail('archive-screen', 'archived screen text did not preserve original scrollback');
    }
    if (reapedEvents.length !== 2) return fail('reaped-events', `expected 2, got ${reapedEvents.length}`);
    if (audits.length !== 2) return fail('macrophage-audits', `expected 2 audits, got ${audits.length}`);
    if (stored.panes.map((p) => p.id).join(',') !== live1) {
      return fail('remaining-panes', `expected only ${live1}, got ${JSON.stringify(stored.panes.map((p) => p.id))}`);
    }
    const workers = store.listWorkers();
    const dead1Row = workers.find((w) => w.paneId === dead1 || w.id === dead1);
    const dead2Row = workers.find((w) => w.paneId === dead2 || w.id === dead2);
    const live1Row = workers.find((w) => w.paneId === live1 || w.id === live1);
    if (dead1Row?.actualState !== 'done' || dead2Row?.actualState !== 'done') {
      return fail('registry-dead', `dead1=${dead1Row?.actualState} dead2=${dead2Row?.actualState}`);
    }
    if (!live1Row || live1Row.actualState === 'done') {
      return fail('registry-live', `live1=${live1Row?.actualState}`);
    }
    if (ptys[2]!.pty.killed) return fail('live-killed', 'live pty was killed');

    ctx.recorder.event('els-exited-reap:run', {
      seed: ctx.seed,
      engine: ctx.engine,
      reaped: reapedEvents.length,
      archives: archiveFiles.length,
      liveRefused: 1,
      macrophageAudits: audits.length,
    });
    return { ok: true };
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'E-EXITED-PANE-REAP',
    title: 'owner-dead exited panes (2) archived and reaped after 30m YAML retention via shared macrophage path; worker registry reflects done; live pane reap refused (1)',
    run: runExitedPaneReap,
  },
];
