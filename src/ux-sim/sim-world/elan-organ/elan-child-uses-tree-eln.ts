// Done when: A test-universe tree parent launches its child with its own tree entry and test config.
// Done when: An installed eln first in the parent's PATH cannot take over the child or its nested eln calls.
// Done when: Actual execution identifies the tree eln, not the installed fake.
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { FleetDriverPolicy } from '../../../worker/fleet.js';
import { loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { cliBuildIdentity } from '../../../version/build-stamp.js';
import type { SimWorldScenario } from '../types.js';

const policy: FleetDriverPolicy = {
  id: 'child-harness', label: 'child harness', contractKind: 'pane-agent', receives: ['cli'], operations: ['spawn', 'collect', 'stop'],
  collectTailLines: 5, defaultRuntime: 'eln', runtimes: { eln: ['eln', 'agent', '--json', '{goal}'] },
  cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/salvage',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-CHILD-USES-TREE-ELN-ELAN-ORGAN',
  title: 'Elan children use the parent tree eln before an installed eln',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'repo'); const state = join(root, 'state');
    const install = join(root, 'home', '.local', 'share', 'elanous', 'bin');
    mkdirSync(repo, { recursive: true }); mkdirSync(install, { recursive: true });
    writeFileSync(join(install, 'eln'), '#!/bin/sh\necho INSTALLED_ELN\n'); chmodSync(join(install, 'eln'), 0o755);
    const tree = resolve(import.meta.dir, '../../../..');
    const contract = resolveElanWorkdirContract({
      run: 'scene', universe: 'test', prodRoot: join(root, 'prod'), stateRoot: state, configDir: state,
      stateDirSource: 'explicit', runtimeRoot: tree, installed: false, execPath: process.execPath, installedEln: null,
      repo, worktreeRoot: '.worktrees/capsule', salvageRoot: '.worktrees/salvage',
      parentEnv: { HOME: join(root, 'home'), PATH: [install, '/usr/bin', '/bin'].join(delimiter) },
    }, loadElanWorkdirPolicy());
    const observations: { argv: string[]; direct: string; nested: string; directStatus: number | null; nestedStatus: number | null }[] = [];
    const host: ChildHarnessHost = {
      git: (_cwd, args) => args[0] === 'rev-parse' ? 'base0\n' : '', rssBytes: () => null,
      start(argv, _cwd, env) {
        // Execute the actual selected entry with a harmless version query instead of starting an LLM.
        const direct = execute(argv[0]!, [...argv.slice(1, 4), '--version'], env);
        const nested = execute('/bin/sh', ['-c', 'eln --version'], env);
        observations.push({ argv: [...argv], direct: direct.stdout, nested: nested.stdout, directStatus: direct.status, nestedStatus: nested.status });
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => { child.stdout.emit('data', Buffer.from('{"sessionId":"S","reply":"CHILD_HARNESS_END done ok"}\n')); child.emit('close', 0); }, 1);
        return child as unknown as ChildProcess;
      },
    };
    const driver = createChildHarnessFleetDriver(host, { continueSettings: { maxContinues: 0, perTurnWallMs: 60000 } });
    await runDriver(driver, repo, contract);
    const result = observations[0];
    ctx.recorder.event('child.executed', { result });
    if (!result) return { ok: false, diff: 'child was not started' };
    // The tree's own version line, read from the same source `eln --version` prints (the 12-09 scene pinned 0.4.8-dev.0).
    const treeVersion = `${cliBuildIdentity().version} `;
    if (result.argv[0] !== process.execPath || result.argv[1] !== join(tree, 'bin', 'elanous.mjs') || result.argv[2] !== '--config-dir' || result.argv[3] !== state || result.argv[4] !== 'agent')
      return { ok: false, diff: 'child did not receive the parent tree entry and test config' };
    if (result.directStatus !== 0 || result.nestedStatus !== 0 || !result.direct.startsWith(treeVersion) || !result.nested.startsWith(treeVersion) || result.direct.includes('INSTALLED_ELN') || result.nested.includes('INSTALLED_ELN'))
      return { ok: false, diff: `wrong eln executed: ${JSON.stringify(result)}` };
    return { ok: true };
  },
}];

function execute(command: string, args: string[], env: Readonly<Record<string, string>>) {
  return spawnSync(command, args, { env: { ...env } as unknown as NodeJS.ProcessEnv, encoding: 'utf8' });
}

async function runDriver(driver: ReturnType<typeof createChildHarnessFleetDriver>, repo: string, contract: ReturnType<typeof resolveElanWorkdirContract>) {
  const { ref } = await driver.spawn({ goal: 'scene', owner: 'TC', params: { repo, workdir: contract } }, policy, () => {});
  await driver.cleanup!(ref, policy);
}
