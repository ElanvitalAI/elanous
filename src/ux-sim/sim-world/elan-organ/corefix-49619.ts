import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createMissionOutStore, createProcessAgentRunner, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { applyHeadlessMissionCorrection } from '../../../agent-mission/headless-correction.js';
import type { SimWorldScenario } from '../types.js';
import { writeSyntheticNativeLogin } from '../worker/mission-env-lease.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49619', title: 'Measured turns and rejected correction replies',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), root = join(ctx.universeRoot, 'ledger');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    git('init'); git('config', 'user.name', 'Simulation'); git('config', 'user.email', 'sim@example.invalid'); git('commit', '--allow-empty', '-m', 'base');
    const store = createMissionOutStore(root);
    const create = (name: string) => store.create({ agent: 'claude', prompt: 'Implement this change.', cwd: repo, outputPath: join(ctx.universeRoot, `${name}.tmp`), targetOutputPath: join(ctx.universeRoot, `${name}.md`) });
    const failures: string[] = [];
    const check = (part: string, expected: unknown, actual: unknown) => { if (JSON.stringify(expected) !== JSON.stringify(actual)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
    const empty = create('empty');
    const initialHead = git('rev-parse', 'HEAD');
    let spawned = 0;
    const fakeSpawn = (() => {
      spawned++;
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end: () => undefined } });
      queueMicrotask(() => { writeFileSync(empty.outputPath, 'Done'); child.stdout.write('{"type":"system","subtype":"init"}\n{"type":"assistant"}\n{"type":"result","num_turns":1}\n'); child.emit('close', 0); });
      return child;
    }) as unknown as typeof spawn;
    const home = join(ctx.universeRoot, 'fake-home');
    writeSyntheticNativeLogin(home, 'claude');
    await runMissionOutWorker(root, empty.missionId, createProcessAgentRunner(root, fakeSpawn, { PATH: process.env.PATH, HOME: home }), { bodyOrder: () => ['claude'] });
    check('C1', ['failed', 'no-progress', initialHead], [store.read(empty.missionId)?.status, store.read(empty.missionId)?.tried?.[0]?.class, git('rev-parse', 'HEAD')]);
    check('U1', [1, false], [spawned, existsSync(empty.targetOutputPath)]);
    for (const [name, result] of [['unknown', '{"type":"result"}'], ['multiple', '{"type":"result","num_turns":2}']] as const) {
      const ordinary = create(name);
      const spawnOrdinary = (() => {
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end: () => undefined } });
        queueMicrotask(() => { writeFileSync(ordinary.outputPath, 'Done'); child.stdout.write(`{"type":"assistant"}\n${result}\n`); child.emit('close', 0); });
        return child;
      }) as unknown as typeof spawn;
      await runMissionOutWorker(root, ordinary.missionId, createProcessAgentRunner(root, spawnOrdinary, { PATH: process.env.PATH, HOME: home }), { bodyOrder: () => ['claude'] });
      check(`E1-${name}`, 'completed', store.read(ordinary.missionId)?.status);
    }

    const corrected = create('corrected'); let calls = 0;
    const correction = () => applyHeadlessMissionCorrection({ stateRoot: root, missionId: corrected.missionId, text: 'Correct the work', scope: 'repo', stop: false, priority: 'P0' }, store);
    await runMissionOutWorker(root, corrected.missionId, async attempt => {
      calls++;
      if (calls === 1) { await correction(); writeFileSync(attempt.outputPath, 'Initial answer'); return { code: 0, turns: 2 }; }
      if (calls === 2) { await correction(); writeFileSync(attempt.outputPath, 'Rejected answer'); await store.reply(corrected.missionId, 'Rejected answer', true); return { code: 0, turns: 1 }; }
      git('commit', '--allow-empty', '-m', 'correction'); writeFileSync(attempt.outputPath, 'Corrected'); return { code: 0, turns: 1 };
    }, { bodyOrder: () => ['claude'] });
    check('E1', ['failed', 2, false], [store.read(corrected.missionId)?.status, calls, existsSync(corrected.targetOutputPath)]);
    if (failures.length) throw new Error(failures.join('\u2028'));
    return { ok: true };
  },
}];
