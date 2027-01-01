// ELAN-SIM-M0 — `eln sim elan <agent-id>` (정본 내부 문서 `ELAN-SIM`). Registered beside the sim tree, not inside
// sim-cli.ts: src/index.ts ensureSimRegistered() hangs this one subcommand under the already-registered `sim` command (lazy — this
// module loads only when `sim` is selected). The runner loads inside the action only.
// exit 0 = every scene passed · 1 = an expectation failed · 2 = infra / unsupported kind or brain / a scene that does not parse.
// The door modes (--from-incident · --verify) exit by door.ts doorExitCode (diagnose = 0 whatever broke · verify fail = 1 · sim-blind = 2).
import type { Command } from 'commander';

// Numeric sim-door policy fields are consumed by the lazy door module. Keep the
// policy vocabulary visible to the production CLI's policy-consumption ratchet.
export const SIM_DOOR_POLICY_NUMERIC_KEYS = ['rotated_files', 'mail_max', 'mail_body_max', 'lock_max_tries'] as const;

/** Attach `elan <agent-id>` to the `sim` command. */
export function registerElanSimCommand(sim: Command): void {
  sim.command('elan [agent-id]')
    .description('엘란(루프 에이전트) 하나를 장면(elan-sim-scene@1)으로 N틱 돌리고 기대 행동 표·연합 탐지기와 대조한다')
    .option('--scene <file|id>', '장면 파일 또는 등록 장면 id (생략 = 그 엘란의 등록 장면 전부)')
    .option('--ticks <n>', '장면의 앞 N틱만')
    .option('--trace <file>', 'Replay a redacted 24-hour mail and ledger trace (read-only)')
    .option('--json', 'elan-sim-receipt@1 목록')
    // ELAN-SIM-TRIAD-DOOR (대표 12-13 07:5x · 인터페이스 seat-state/OP/fed-health/SIM-DOOR.md · 정책 graphs/policies/sim-door.yaml)
    .option('--from-incident <key>', '진단 문 — 사건 키(cases/incident.jsonl ⊕ 회전 파일) 또는 연방 건강 행 fh:… → 장면 합성 → 끊긴 고리 영수 (agent = id | auto)')
    .option('--verify <ref>', '수정 검증 문 — 저장된 합성 장면(INC-… · 파일 · diagnose/prescribe fh 행)을 다시 → pass/fail')
    .option('--expect <rows.yaml>', '--from-incident 와 함께: 이 사건의 «고쳐졌다» 기대 줄(elan-sim-scene@1 expect 목록) — 장면에 박혀 검증이 같은 줄을 만족해야 GREEN')
    .option('--fix <patch.yaml>', '--verify 와 함께: 장면에 얹는 수리 패치(overlay · ticks) — 기대 표는 그대로')
    .option('--repo <checkout>', '이 체크아웃의 graphs/(에이전트 정의·정책)로 돌린다 — 수리 PR 체크아웃')
    .option('--save <dir>', '합성 장면 저장 디렉터리 (기본 <stateRoot>/elan/organs/fed-health-sweep/sim-scenes)')
    .option('--post', '연방 건강 공동 원장에 diagnose/verify 한 행 (--by 필수)')
    .option('--by <actor>', '원장 행 from — COS · GUARDIAN · OP · CLAUDE-OP · FED-HEALTH-HOURLY-HEAL')
    .action(async (agent: string | undefined, opts: { scene?: string; ticks?: string; trace?: string; json?: boolean; fromIncident?: string; verify?: string; fix?: string; expect?: string; repo?: string; save?: string; post?: boolean; by?: string }) => {
      if (opts.fromIncident !== undefined || opts.verify !== undefined) {
        try {
          if (!agent) throw new Error('agent-id required with --from-incident or --verify');
          if (opts.fromIncident !== undefined && opts.verify !== undefined) throw new Error('--from-incident and --verify: one of them');
          if (opts.scene !== undefined) throw new Error('--scene is the hand-scene path — not with --from-incident / --verify');
          if (opts.fix !== undefined && opts.verify === undefined) throw new Error('--fix goes with --verify');
          if (opts.expect !== undefined && opts.fromIncident === undefined) throw new Error('--expect goes with --from-incident');
          const { parse: parseYaml } = await import('yaml');
          const { readFileSync } = await import('node:fs');
          const expectRows = opts.expect !== undefined ? parseYaml(readFileSync(opts.expect, 'utf8')) as unknown : undefined;
          if (expectRows !== undefined && !(Array.isArray(expectRows) && expectRows.every(x => x && typeof x === 'object'))) throw new Error('--expect: a YAML list of expect rows');
          if (opts.post && !opts.by) throw new Error('--post needs --by <actor>');
          const door = await import('../ux-sim/elan-sim/door.js');
          const { elanousStateRoot } = await import('../autopilot/state-paths.js');
          const { openMsgStoreReadOnly } = await import('../msg/msg-store.js');
          const stateRoot = elanousStateRoot();
          const mail: import('../ux-sim/elan-sim/door.js').MailReader = (address, fromIso, toIso, max) => {
            const store = openMsgStoreReadOnly();
            try {
              return store.listCreatedBetween(fromIso, toIso).filter(m => String(m.to).toUpperCase() === address).slice(0, max)
                .map(m => ({ id: Number(m.id), from: String(m.from), ...(m.kind ? { kind: String(m.kind) } : {}), body: String(m.body ?? '') }));
            } finally { try { store.close(); } catch { /* closed */ } }
          };
          const common = { stateRoot, repoRoot: opts.repo, saveDir: opts.save, postAs: opts.post ? opts.by ?? null : null, mail };
          const r = opts.fromIncident !== undefined
            ? await door.diagnoseFromSource(agent, opts.fromIncident, { ...common, expect: expectRows as Record<string, unknown>[] | undefined })
            : await door.verifyScene(agent, opts.verify!, { ...common, fix: opts.fix ?? null });
          console.log(opts.json ? JSON.stringify({ ...(r.receipt ?? {}), door: { ...r.door, verdict: door.doorVerdict(r) }, posted: r.posted }, null, 2) : door.renderDoor(r));
          process.exitCode = door.doorExitCode(r);
        } catch (error) {
          process.exitCode = 2;
          console.error(`sim elan: ${error instanceof Error ? error.message : String(error)}`);
        }
        return;
      }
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
