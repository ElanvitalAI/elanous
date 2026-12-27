// ELAN-SIM-M0 — `eln sim elan <agent-id>` (정본 내부 문서 `ELAN-SIM`). Registered beside the sim tree, not inside
// sim-cli.ts: src/index.ts ensureSimRegistered() hangs this one subcommand under the already-registered `sim` command (lazy — this
// module loads only when `sim` is selected). The runner loads inside the action only.
// exit 0 = every scene passed · 1 = an expectation failed · 2 = infra / unsupported kind or brain / a scene that does not parse.
import type { Command } from 'commander';

/** Attach `elan <agent-id>` to the `sim` command. */
export function registerElanSimCommand(sim: Command): void {
  sim.command('elan [agent-id]')
    .description('엘란(루프 에이전트) 하나를 장면(elan-sim-scene@1)으로 N틱 돌리고 기대 행동 표·연합 탐지기와 대조한다')
    .option('--scene <file|id>', '장면 파일 또는 등록 장면 id (생략 = 그 엘란의 등록 장면 전부)')
    .option('--ticks <n>', '장면의 앞 N틱만')
    .option('--trace <file>', 'Replay a redacted 24-hour mail and ledger trace (read-only)')
    .option('--json', 'elan-sim-receipt@1 목록')
    .action(async (agent: string | undefined, opts: { scene?: string; ticks?: string; trace?: string; json?: boolean }) => {
      try {
        if (opts.trace !== undefined) {
          if (agent || opts.scene || opts.ticks) throw new Error('--trace cannot be combined with an agent, --scene, or --ticks');
          const { replayElanTraceFile } = await import('../ux-sim/elan-sim/trace-replay.js');
          const alarms = replayElanTraceFile(opts.trace);
          console.log(opts.json ? JSON.stringify(alarms, null, 2) : alarms.length ? alarms.map(a => `${a.alarm} ${a.actors.join(',')} ${a.subject} ${a.detail}`).join('\n') : 'No alerts');
          process.exitCode = 0;
          return;
        }
        if (!agent) throw new Error('agent-id or --trace <file> required');
        const { AGENT_RE } = await import('../ux-sim/elan-sim/scene.js');
        if (!AGENT_RE.test(agent)) throw new Error(`invalid agent-id: ${agent}`);
        const { defaultScenes, exitCodeOf, renderElanSim, resolveScene, runElanSimFile } = await import('../ux-sim/elan-sim/run.js');
        if (opts.ticks !== undefined && !/^[1-9]\d*$/u.test(opts.ticks)) throw new Error(`--ticks must be a positive integer: ${opts.ticks}`);
        const files = opts.scene !== undefined ? [resolveScene(agent, opts.scene)] : defaultScenes(agent);
        if (files.some(f => f === null)) throw new Error(`scene ${opts.scene} — no such file and no registered scene of ${agent}`);
        if (!files.length) throw new Error(`${agent}: no registered scenes (src/ux-sim/elan-sim/scenes/${agent}/*.yaml)`);
        const results = [];
        for (const f of files as string[]) results.push(await runElanSimFile(f, agent, opts.ticks !== undefined ? { ticks: Number(opts.ticks) } : {}));
        console.log(opts.json ? JSON.stringify(results.map(r => r.receipt ?? { file: r.file.split('/').pop(), errors: r.errors }), null, 2) : renderElanSim(results));
        process.exitCode = exitCodeOf(results);
      } catch (error) {
        process.exitCode = 2;
        console.error(`sim elan: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  // ELAN-SIM-FED-SWEEP — the patrol in one process (the Weave graphs/triggers/elan-sim-fed-sweep.yaml runs the same layers hourly).
  sim.command('elan-sweep')
    .description('엘란 시뮬 연방 순찰 — 장면 팩 · 라이브 대조 · TUI(els 읽기만) · 리플레이 → 발견 원장 · 칸 제안 · COS 접은 우편 하나')
    .option('--only <layers>', '층만 (쉼표: scene,live,tui,replay,directive)')
    .option('--dry-run', '원장·칸·우편을 쓰지 않는다(관측만)')
    .option('--expect-clear <key>', '이 키(<엘란>|<꼴>)가 이번 순찰에 없어야 rc 0 — 칸의 완료 증거')
    .option('--save-screens <dir>', 'TUI 화면을 장면 고정물(<pane>.txt)로 저장')
    .option('--json', '발견 행 JSON')
    .action(async (opts: { only?: string; dryRun?: boolean; expectClear?: string; saveScreens?: string; json?: boolean }) => {
      try {
        const { runSweepCli } = await import('../ux-sim/elan-sim/sweep/cli.js');
        process.exitCode = await runSweepCli(opts);
      } catch (error) {
        process.exitCode = 2;
        console.error(`sim elan-sweep: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
}
