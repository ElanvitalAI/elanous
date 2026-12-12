import { mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { MISSION_PINNED_ELN_BIN, resolvePinnedMissionWorker } from '../../../agent-mission/cli-worker-session.js';
import { missionChildEnv } from '../../../agent-mission/mission-out.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { elanWorkdirBody, loadElanWorkdirPolicy, materializeElanWorkdir, resolveElanWorkdirContract, type ElanWorkdirParentFacts } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';

export function probeMissionWorkerVersionPin(universeRoot: string) {
  const root = realpathSync(universeRoot);
  const configDir = join(root, 'test-config');
  const current = join(root, 'current');
  const initial = join(root, 'initial');
  const upgraded = join(root, 'upgraded');
  const packageRoot = (version: string) => join(version, 'node_modules', 'elanous');
  const entry = (version: string) => join(packageRoot(version), 'bin', 'elanous.mjs');
  const launcher = join(root, 'bin', 'eln');
  const handScript = join(root, 'hand.mjs');
  for (const version of [initial, upgraded]) {
    mkdirSync(dirname(entry(version)), { recursive: true });
    writeFileSync(entry(version), 'console.log(JSON.stringify(process.argv.slice(1)));\n');
  }
  symlinkSync(initial, current);
  mkdirSync(dirname(launcher));
  writeFileSync(launcher, '#!/bin/sh\nexec "$MISSION_PROBE_BUN" "$MISSION_PROBE_ENTRY" "$@"\n', { mode: 0o755 });
  writeFileSync(handScript, `
    import { $ } from 'bun';
    const probe = await $\`eln probe \${process.argv[2]}\`.nothrow();
    process.exit(probe.exitCode);
  `);
  const facts: ElanWorkdirParentFacts = {
    run: 'mission-version-probe', universe: 'test', prodRoot: join(root, 'prod'), stateRoot: configDir,
    configDir, stateDirSource: 'explicit', runtimeRoot: packageRoot(current), installed: true,
    execPath: process.execPath, installedEln: launcher, repo: null, worktreeRoot: null, salvageRoot: null,
    parentEnv: { PATH: process.env.PATH },
  };
  const policy = loadElanWorkdirPolicy();
  const body = elanWorkdirBody(resolveElanWorkdirContract(facts, policy), facts.run, { worktree: false });
  const pin = resolvePinnedMissionWorker(facts, policy);
  materializeElanWorkdir(body);
  materializeElanWorkdir(pin);
  const workerEnv = { ...body.env, [MISSION_PINNED_ELN_BIN]: pin.eln.binDir };
  const replacement = join(root, 'replacement');
  symlinkSync(upgraded, replacement);
  renameSync(replacement, current);

  const configArgs = ['--config-dir', configDir];
  return (['codex', 'agy', 'claude'] as const).map(agent => {
    const env = missionChildEnv(configDir, facts.run, workerEnv, undefined, agent);
    // The hand's shell resolves eln from the PATH supplied by the mission.
    const result = spawnElanousSync([agent], {
      bin: handScript, stateDir: configDir, cwd: root, encoding: 'utf8',
      env: { ...env, MISSION_PROBE_BUN: process.execPath, MISSION_PROBE_ENTRY: entry(current) },
    });
    if (result.status !== 0) throw new Error(String(result.error ?? result.stderr));
    return {
      agent,
      observed: JSON.parse(String(result.stdout)) as string[],
      expected: [entry(agent === 'claude' ? upgraded : initial), ...configArgs, 'probe', agent],
    };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-WORKER-VERSION-PIN',
  title: 'The live mission keeps its startup installation for Codex and agy after current moves',
  async run(ctx) {
    const observations = probeMissionWorkerVersionPin(ctx.universeRoot);
    const failures = observations.filter(({ observed, expected }) => JSON.stringify(observed) !== JSON.stringify(expected));
    ctx.recorder.event('mission-worker.version-pin', { observations });
    return failures.length ? { ok: false, diff: JSON.stringify(failures) } : { ok: true };
  },
}];
