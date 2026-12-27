import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { openWorkspaceStore, workspaceSalvageId } from '../../../worker/capsule-workspace-store.js';
import { sweepWorkspaceGc } from '../../../worker/capsule-workspace-gc.js';
import type { SimWorldScenario } from '../types.js';

export function checkCapsuleCleanup(root: string): string[] {
  const repo = join(root, 'capsule-repo'), pads = join(root, 'capsule-pads'), state = join(root, 'capsule-state');
  mkdirSync(repo, { recursive: true }); mkdirSync(pads, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
  writeFileSync(join(repo, '.gitignore'), 'secret\n'); writeFileSync(join(repo, 'base'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
  const baseSha = git('rev-parse', 'HEAD'), store = openWorkspaceStore(state), bad: string[] = [];
  const check = (name: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
  try {
    for (const name of ['clean', 'changed', 'ignored', 'live', 'mounted']) {
      const path = join(pads, name), upper = join(path, 'upper'); mkdirSync(upper, { recursive: true });
      if (name === 'changed') writeFileSync(join(upper, 'result'), 'work');
      if (name === 'ignored') writeFileSync(join(upper, 'secret'), 'private work');
      store.register(path, repo, 'capsule-ws', baseSha);
      const row = store.port.row!(path)!;
      store.port.put({ ...row, pid: undefined, state: name === 'live' ? 'live' : 'dead', ownerAlive: name === 'live', changedAt: 0, upper, lower: repo, mounts: name === 'mounted' ? [join(path, 'mount')] : [] } as never);
    }
    const unmount = store.port.unmount; store.port.unmount = path => { if (path.endsWith('/mount')) throw Error('mount busy'); unmount(path); };
    const policy = { yellow: 0, red: 0, grace: 1, ttl: 1, quota: 1, evictionOrder: ['snapshot', 'harvested', 'autopsy'] };
    const result = sweepWorkspaceGc(store.port, policy, 10000);
    check('unchanged copy removed', existsSync(join(pads, 'clean')), false);
    check('sweep reports unchanged removal', result.removed?.includes(join(pads, 'clean')), true);
    const db = new Database(join(state, 'capsule-ws', 'ledger.sqlite'), { readonly: true });
    try { check('removal reported', db.query("SELECT kind FROM events WHERE path = ? AND kind = 'removed'").all(join(pads, 'clean')).length, 1); } finally { db.close(); }
    check('changed work preserved', git('show', `refs/heads/capsule-salvage/${workspaceSalvageId(join(pads, 'changed'))}:result`), 'work');
    check('ignored work preserved', git('show', `refs/heads/capsule-salvage/${workspaceSalvageId(join(pads, 'ignored'))}:secret`), 'private work');
    check('live copy retained', existsSync(join(pads, 'live')), true);
    check('busy mount retained', existsSync(join(pads, 'mounted')), true);
    check('busy mount refusal reported', result.refusals, 1);
    sweepWorkspaceGc(store.port, policy, 10000);
    check('live copy survives replay', existsSync(join(pads, 'live')), true);
  } finally { store.close(); }
  return bad;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNCHANGED-CAPSULE-COPY-GOES', title: 'Ended unchanged capsule copies are cleaned safely',
  async run({ universeRoot }) {
    const bad = checkCapsuleCleanup(join(universeRoot, 'capsule-cleanup'));
    return bad.length ? { ok: false, diff: bad.join(' | ') } : { ok: true };
  },
}];
