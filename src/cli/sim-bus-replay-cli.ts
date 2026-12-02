// SIM-BUS-REPLAY CLI commands (`eln sim record --bus <window>` & `eln sim bus-replay <fixture>`).
import type { Command } from 'commander';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  SIM_THREE_ENGINES,
  loadBusReplayFixture,
  parseBusEventLog,
  recordBusWindowToScene,
  replayBusSceneThreeEngines,
  replayBusSceneWithEngine,
  type BusReplayGuardMode,
  type SimThreeEngineId,
} from '../ux-sim/sim-world/bus-replay.js';

export function registerSimBusReplayCommands(sim: Command): void {
  const existingRecord = sim.commands.find((cmd) => cmd.name() === 'record');
  if (!existingRecord) {
    sim.command('record')
      .description('실가동 버스 시각창을 비식별 장면 고정물로 녹음한다 (SIM-BUS-REPLAY)')
      .option('--bus <window>', '버스 시각창 (<iso-from>..<iso-to>)')
      .option('--source <file>', '버스 이벤트 JSONL/JSON 원천 파일')
      .option('--out <file>', '출력 장면 JSON 경로')
      .option('--scene-id <id>', '장면 ID', 'BUS-RECORDED-SCENE')
      .option('--title <text>', '장면 설명')
      .option('--json', '구조화 JSON 출력')
      .action((opts: { bus?: string; source?: string; out?: string; sceneId?: string; title?: string; json?: boolean }) => {
        try {
          if (!opts.bus) throw new Error('sim record requires --bus <from>..<to>');
          if (!opts.source) throw new Error('sim record --bus requires --source <bus-events.jsonl>');
          const rawEvents = parseBusEventLog(readFileSync(resolve(opts.source), 'utf8'));
          const fixture = recordBusWindowToScene({
            sceneId: opts.sceneId ?? 'BUS-RECORDED-SCENE',
            ...(opts.title ? { title: opts.title } : {}),
            window: opts.bus,
            rawEvents,
          });
          if (opts.out) {
            const outPath = resolve(opts.out);
            mkdirSync(dirname(outPath), { recursive: true });
            writeFileSync(outPath, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8');
          }
          if (opts.json) {
            console.log(JSON.stringify(fixture));
          } else {
            console.log(JSON.stringify({
              ok: true,
              sceneId: fixture.sceneId,
              events: fixture.events.length,
              scrubbedCount: fixture.scrubbedCount,
              out: opts.out ? resolve(opts.out) : null,
            }));
          }
        } catch (error) {
          console.error(`sim record: ${error instanceof Error ? error.message : String(error)}`);
          process.exitCode = 2;
        }
      });
  }

  sim.command('bus-replay <fixture>')
    .description('녹음된 버스 장면을 3엔진(legacy·graph·bus-replay)으로 재생하고 일치를 검증한다')
    .option('--seed <n>', '결정론 시드', '1')
    .option('--engine <engine>', 'legacy|graph|bus-replay|all', 'all')
    .option('--guard-mode <mode>', 'guarded|pre-guard', 'guarded')
    .option('--json', '구조화 JSON 출력')
    .action((fixturePath: string, opts: { seed?: string; engine?: string; guardMode?: string; json?: boolean }) => {
      try {
        const seed = Number(opts.seed ?? '1');
        if (!Number.isInteger(seed) || seed < 0) throw new Error(`invalid --seed: ${opts.seed}`);
        const guardMode = (opts.guardMode ?? 'guarded') as BusReplayGuardMode;
        if (guardMode !== 'guarded' && guardMode !== 'pre-guard') {
          throw new Error(`--guard-mode must be guarded or pre-guard: ${guardMode}`);
        }
        const fixture = loadBusReplayFixture(resolve(fixturePath));
        const engineOpt = opts.engine ?? 'all';
        if (engineOpt === 'all') {
          const report = replayBusSceneThreeEngines(fixture, { seed, guardMode });
          console.log(JSON.stringify(report));
          if (!report.parityOk || !report.allGreen) process.exitCode = 1;
          return;
        }
        if (!(SIM_THREE_ENGINES as readonly string[]).includes(engineOpt)) {
          throw new Error(`--engine must be legacy, graph, bus-replay, or all: ${engineOpt}`);
        }
        const single = replayBusSceneWithEngine(fixture, engineOpt as SimThreeEngineId, { seed, guardMode });
        console.log(JSON.stringify(single));
        if (single.verdict !== 'green') process.exitCode = 1;
      } catch (error) {
        console.error(`sim bus-replay: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 2;
      }
    });
}
