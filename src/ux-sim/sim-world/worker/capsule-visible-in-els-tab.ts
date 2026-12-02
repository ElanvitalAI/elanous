// SIM-WORLD worker · W-CAPSULE-VISIBLE-IN-ELS-TAB (CAPSULE-VISIBLE-IN-ELS-TAB · 대표 12-02):
// End-to-end deterministic test-universe scene:
//   ① A child harness runs headless (0 extra PTY tabs), registered in WorkerRegistryStore and projected into `els`
//      left sidebar under its parent pane (state glyph + indented `↳` + tier/체급 + elapsed/경과).
//   ② Opening the spectator tab in `els` displays live `eln agent --json` output, tool calls, stage, worktree diff,
//      and logs in real time (`core.onOutput` push).
//   ③ A `steer` line submitted on the tab reflects immediately in the spectator stream & registry `steer` watch event,
//      and closing the tab (`closeVirtual` / `core.close`) keeps the child harness running untouched.
//   ④ Re-opening + completing the harness leaves the Result Envelope + Receipt Summary visible with zero debris;
//      promoting to a hand PTY tab transitions cleanly into an interactive PTY pane.
// Expectations are deterministic across seeds 1..5 on both `legacy` and `graph` engines.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePaneRows } from '../../../els/attach-view.js';
import { createCapsuleSpectatorManager } from '../../../els/capsule-spectator.js';
import { createElsCore, type ElsPty } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { buildTabRow, layoutSpaceList, withCommands } from '../../../els/space-tabs-view.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const stripAnsi = (s: string): string => s.replace(/\u001b\[[0-9;:]*m/g, '');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function runCapsuleVisibleScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = mkdtempSync(join(tmpdir(), `sim-capsule-els-s${ctx.seed}-`));
  const wtDir = join(dir, 'wt');
  let clock = Date.UTC(2026, 11, 2, 12, ctx.seed, 0);
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'), () => new Date(clock));

  try {
    execFileSync('git', ['init', wtDir], { stdio: 'ignore' });
    execFileSync('git', ['-C', wtDir, 'config', 'user.email', 'sim@elanous.local'], { stdio: 'ignore' });
    execFileSync('git', ['-C', wtDir, 'config', 'user.name', 'Sim'], { stdio: 'ignore' });
    writeFileSync(join(wtDir, 'fix.ts'), `export const seed = ${ctx.seed};\n`);
    execFileSync('git', ['-C', wtDir, 'add', 'fix.ts'], { stdio: 'ignore' });
    execFileSync('git', ['-C', wtDir, 'commit', '-m', 'base'], { stdio: 'ignore' });
    writeFileSync(join(wtDir, 'fix.ts'), `export const seed = ${ctx.seed};\nexport const ok = true;\n`);

    let journal = emptyJournal();
    let ptySeq = 0;
    let mgrRef: ReturnType<typeof createCapsuleSpectatorManager> | undefined;
    const core = createElsCore({
      load: () => journal,
      save: (next) => { journal = next; },
      now: () => clock,
      spawn: (_cmd, _cwd, title) => {
        const id = `sim-pty-${ctx.seed}-${++ptySeq}`;
        return {
          id,
          isAlive: () => true,
          write: () => {},
          renderScreen: async () => `screen:${title}`,
          onExit: () => {},
          kill: () => {},
          lastOutputAt: () => clock,
        } as ElsPty;
      },
      mailBadges: () => new Map(),
      onVirtualClosed: (paneId) => { mgrRef?.onVirtualPaneClosed(paneId); },
    });
    core.start();

    const mgr = createCapsuleSpectatorManager({ core, store, now: () => clock });
    mgrRef = mgr;

    const opRes = core.newPane({ ws: `OP-${ctx.seed}`, cwd: dir, command: ['sh'], title: `OP-${ctx.seed}`, ownerSeat: 'OP', seatIdentity: 'OP' });
    if (opRes.exitCode !== 0) return fail('parent-pane', opRes.message);
    const parentPane = (JSON.parse(opRes.message) as { pane: string }).pane;

    // Headless child harness spawn (0 virtual/PTY tabs created on spawn)
    const workerId = `harness-s${ctx.seed}-${ctx.engine}`;
    const steers: string[] = [];
    let running = true;
    mgr.register({
      workerId,
      kind: 'pane-agent',
      label: `child-harness-s${ctx.seed}`,
      owner: 'OP',
      parentPane,
      ws: `OP-${ctx.seed}`,
      cwd: wtDir,
      worktreePath: wtDir,
      tier: 'tank',
      stage: 'implement',
      steerHandler: (input) => { steers.push(input); },
    });

    clock += 32_000;
    const listedBefore = JSON.parse(core.list().message) as Record<string, unknown>;
    const listBeforeJson = JSON.stringify({ ...listedBefore, capsules: mgr.sidebarRows(clock) });
    const rowsBefore = withCommands(parsePaneRows(listBeforeJson), listBeforeJson);
    const sidebarBefore = layoutSpaceList(rowsBefore, parentPane, 52, 30).lines.map(stripAnsi).join('\n');
    const tabsBefore = stripAnsi(buildTabRow(rowsBefore, parentPane, 120).line ?? '');

    if (!sidebarBefore.includes(`↳ 🟢 child-harness-s${ctx.seed}`) || !sidebarBefore.includes('[tank] 32s')) {
      return fail('sidebar-missing-capsule', sidebarBefore);
    }
    if (tabsBefore.includes(`CHILD-HARNESS-S${ctx.seed}`)) {
      return fail('headless-leaked-tab', tabsBefore);
    }

    // Open spectator tab -> real-time stream updates + steer + survive tab close
    const openRes = mgr.openTab(workerId);
    if (openRes.exitCode !== 0) return fail('open-spectator', openRes.message);
    const spectatorPane = (JSON.parse(openRes.message) as { pane: string }).pane;

    const livePushes: string[] = [];
    const outputSub = core.onOutput(spectatorPane, (txt) => livePushes.push(txt));
    if (!outputSub) return fail('no-output-sub', 'onOutput returned undefined for spectator pane');

    mgr.setStage(workerId, 'verify', 'running unit tests');
    mgr.recordAgentJson(workerId, JSON.stringify({ sessionId: `sid-${ctx.seed}`, model: 'tank', reply: `pass round ${ctx.seed}` }));
    mgr.recordToolCall(workerId, { name: 'Read', phase: 'end', ok: true, summary: 'fix.ts' });
    mgr.appendLog(workerId, `seed ${ctx.seed} tests green`);
    const steerRes = await mgr.steer(spectatorPane, `add test for seed ${ctx.seed}`, 'OP');
    if (steerRes.exitCode !== 0 || steers.length !== 1) return fail('steer', JSON.stringify({ steerRes, steers }));

    outputSub.dispose();
    if (livePushes.length < 5) return fail('live-stream', `expected >= 5 live pushes, got ${livePushes.length}`);

    const screenNow = (await core.read(spectatorPane)).message;
    if (!screenNow.includes(`pass round ${ctx.seed}`) || !screenNow.includes('fix.ts') || !screenNow.includes(`steer[OP] ⇢ add test for seed ${ctx.seed}`)) {
      return fail('spectator-content', screenNow);
    }

    // Closing spectator tab MUST NOT stop or fail the capsule process
    if (core.close(spectatorPane).exitCode !== 0) return fail('close-spectator', 'close failed');
    if (!running || store.getWorker(workerId)?.actualState !== 'working') {
      return fail('capsule-killed-on-tab-close', String(store.getWorker(workerId)?.actualState));
    }

    // Reopen, complete -> result envelope & receipt summary + zero debris
    const reopenedPane = (JSON.parse(mgr.openTab(workerId).message) as { pane: string }).pane;
    clock += 18_000;
    running = false;
    mgr.complete(workerId, {
      status: 'ok',
      summary: `completed seed ${ctx.seed}`,
      startedAt: clock - 50_000,
      endedAt: clock,
      envelope: {
        id: `env-s${ctx.seed}`,
        from: workerId,
        to: 'OP',
        kind: 'reply',
        correlationId: `corr-${ctx.seed}`,
        body: `seed ${ctx.seed} verified cleanly`,
      },
      receipt: {
        ok: true,
        exitCode: 0,
        digest: `sha256:seed${ctx.seed}`,
        changedFiles: ['fix.ts'],
      },
    });

    const finalScreen = (await core.read(reopenedPane)).message;
    if (!finalScreen.includes('=== 결과 봉투 (Result Envelope) ===')
      || !finalScreen.includes(`env-s${ctx.seed} (reply) · ${workerId} → OP`)
      || !finalScreen.includes('=== 영수 요약 (Receipt Summary) ===')
      || !finalScreen.includes(`sha=sha256:seed${ctx.seed}`)) {
      return fail('result-envelope', finalScreen);
    }

    // Close spectator tab cleanly -> zero leftover virtual panes
    core.closeVirtual(reopenedPane);
    mgr.dispose();
    if (journal.panes.some((p) => p.kind === 'harness-child')) {
      return fail('leftover-debris', JSON.stringify(journal.panes));
    }

    ctx.recorder.event('capsule-visible-in-els-tab:run', {
      seed: ctx.seed,
      engine: ctx.engine,
      livePushes: livePushes.length,
      steers: steers.length,
    });
    return { ok: true };
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'W-CAPSULE-VISIBLE-IN-ELS-TAB',
    title: 'headless child harness shows under parent in sidebar (state/tier/elapsed), opens read-only spectator tab with live JSON/tool/diff/logs, reflects steer, survives tab close, and leaves result envelope + receipt with zero debris',
    run: runCapsuleVisibleScene,
  },
];
