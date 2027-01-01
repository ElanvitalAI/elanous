import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawn, type SpawnOptionsWithoutStdio } from 'node:child_process';
import { createMissionOutStore, createProcessAgentRunner, missionChildEnv, runMissionOutWorker } from './mission-out.js';
import { relayMissionWorkerEnv, relayMissionToolEnv } from './hq-relay-mission.js';
import { writeSyntheticMissionLease } from '../ux-sim/sim-world/worker/mission-env-lease.js';

test('mission committer reaches git through relay without changing its author', () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-commit-'));
  try {
    const git = (args: string[], env: NodeJS.ProcessEnv = process.env) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
    git(['init', '-q']);
    git(['config', 'user.name', 'Original Author']);
    git(['config', 'user.email', 'author@example.invalid']);
    const child = missionChildEnv(root, '12345678-abcd', { PATH: process.env.PATH, HOME: root }, undefined, undefined, '[COMMIT-SAYS-WHICH-BODY] work');
    const env = relayMissionToolEnv(relayMissionWorkerEnv(child));
    git(['commit', '--allow-empty', '-qm', 'test'], env);
    expect(git(['show', '-s', '--format=%cn|%an'])).toBe('COMMIT-SAYS-WHICH-BODY · mission 12345678|Original Author');
    const fallback = missionChildEnv(root, '12345678-abcd', { PATH: process.env.PATH, HOME: root }, undefined, undefined, 'no goal\n[OTHER]');
    expect(fallback.GIT_COMMITTER_NAME).toBe('12345678-abcd');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('real mission worker gives its shell the mission committer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-worker-commit-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('config', 'user.name', 'Original Author');
    git('config', 'user.email', 'author@example.invalid');
    writeSyntheticMissionLease(join(root, 'state'), 'claude');
    const store = createMissionOutStore(join(root, 'state'));
    const record = store.create({ agent: 'claude', prompt: '[CELL-EXAMPLE] implement', cwd: root,
      outputPath: join(root, 'answer.tmp'), targetOutputPath: join(root, 'answer.md') });
    const fakeBrain = ((_command: string, _args: readonly string[], options: SpawnOptionsWithoutStdio) => spawn('/bin/sh', ['-c',
      'cat >/dev/null; git commit --allow-empty -qm work && printf "finished\\n" > "$1"', 'fake-brain', record.outputPath], options)) as unknown as typeof spawn;
    const runner = createProcessAgentRunner(join(root, 'state'), fakeBrain, { PATH: process.env.PATH, HOME: root });
    await runMissionOutWorker(join(root, 'state'), record.missionId, runner, { bodyOrder: () => ['claude'],
      relay: { relay: { url: () => 'http://hq.invalid', token: () => 'synthetic', fetch: (async () => Response.json({ ok: true })) as unknown as typeof fetch } } });
    expect(store.read(record.missionId)?.error).toBeUndefined();
    expect(store.read(record.missionId)?.status).toBe('completed');
    expect(git('show', '-s', '--format=%cn|%an')).toBe(`CELL-EXAMPLE · mission ${record.missionId.slice(0, 8)}|Original Author`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
