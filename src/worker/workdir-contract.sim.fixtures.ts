import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadElanWorkdirPolicy, type ElanWorkdirParentFacts } from './workdir-contract.js';

export const TREE = resolve(import.meta.dir, '..', '..');
export const POLICY = loadElanWorkdirPolicy();
const dirs: string[] = [];
export const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
export function cleanupDirs(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

export const facts = (over: Partial<ElanWorkdirParentFacts> = {}): ElanWorkdirParentFacts => {
  const state = over.stateRoot ?? tmp('wd-state-');
  return {
    run: 'elan-w-1', universe: 'test', prodRoot: '/home/sim/.elanous', stateRoot: state, configDir: state, stateDirSource: 'explicit',
    runtimeRoot: '/src/tree', installed: false, execPath: '/usr/local/bin/bun', installedEln: null,
    repo: '/src/tree', worktreeRoot: '.worktrees/capsule', salvageRoot: '.worktrees/capsule-salvage',
    parentEnv: { PATH: '/opt/elanous/bin:/usr/bin', HOME: '/home/sim' },
    ...over,
  };
};
