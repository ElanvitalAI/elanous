import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveHandWtAgeDeps, runHandWtAge, sweepHandDisk } from '../../../kit/reap/hand-wt-age.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-48561-PROOF',
  title: 'Disk pressure preserves active and unpublished mission worktrees and respects reservation ownership',
  async run(ctx) {
    const homeDir = realpathSync(ctx.universeRoot);
    const store = join(homeDir, '.elanous', 'agent-missions');
    mkdirSync(store, { recursive: true });
    const origin = join(homeDir, 'origin.git');
    execFileSync('git', ['init', '--bare', origin], { stdio: 'pipe' });
    const trees = ['running', 'pending'].map(name => {
      const batch = join(homeDir, 'fleet-work', 'mission-' + name);
      const tree = join(batch, 'tree');
      mkdirSync(tree, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', args, { cwd: tree, stdio: 'pipe' });
      git('init');
      writeFileSync(join(tree, 'work'), name);
      git('add', 'work');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', name);
      git('remote', 'add', 'origin', origin);
      if (name === 'running') git('push', 'origin', 'HEAD:refs/heads/main');
      writeFileSync(join(batch, 'launch.pid'), '99999999');
      writeFileSync(join(store, name + '.json'), JSON.stringify({
        cwd: tree, status: name === 'running' ? 'running' : 'done', updatedAt: new Date(Date.now() + 1000).toISOString(),
      }));
      return { tree, name };
    });
    const now = new Date(Date.now() + 24 * 3600_000);
    const root = join(homeDir, 'hands');
    const last = runHandWtAge({ root, homeDir, apply: true }, {
      ...liveHandWtAgeDeps, now: () => now, freeMb: () => 1000, busyPaths: () => [],
    });
    const errors: string[] = [];
    if (last.mode !== 'pressure' || !last.kept['mission-running'] || !last.kept['mission-unpublished']
      || last.removed.length || trees.some(({ tree, name }) => !existsSync(join(tree, 'work'))
        || readFileSync(join(tree, 'work'), 'utf8') !== name)) errors.push('capsule protection');

    const path = join(homeDir, 'ledger.jsonl');
    const host = 'worker';
    const actor = { id: 'vm:worker', kind: 'vm', mode: 'owner', registered: true, host } as const;
    const patch = (meta: Record<string, unknown>) => recordWorldEvents([{
      event: 'world-actor', at: now.toISOString(), by: 'test', actor: { ...actor, meta },
    }], path);
    const meta = () => foldWorld(readResourceLedger(path), now).actors.find(a => a.id === actor.id)?.meta;
    const sweep = (freeMbNow: number) => sweepHandDisk([host], {
      path, now, actorOf: () => actor, isLocal: () => true,
      ask: () => ({ schema: 'hand-wt-age-answer/1', root, last, freeMbNow, running: false, started: true }),
    })?.[0]?.change;
    patch({ health: 'reserved', healthNote: 'operator', maintenance: { phase: 'maintenance' } });
    for (const phase of ['maintenance', 'ended']) {
      if (sweep(1000) !== 'held' || !meta()?.diskHold || meta()?.healthNote !== 'operator') errors.push('hold ' + phase);
      patch({ maintenance: null });
      if (sweep(64000) !== 'released' || meta()?.diskHold !== null || meta()?.health !== 'reserved'
        || meta()?.healthNote !== 'operator') errors.push('release ' + phase);
    }
    patch({ health: 'healthy', healthNote: null, maintenance: null });
    if (sweep(1000) !== 'held' || meta()?.health !== 'reserved' || !String(meta()?.healthNote).startsWith('disk pressure')) errors.push('disk ownership');
    patch({ maintenance: { phase: 'maintenance' } });
    if (sweep(64000) !== 'released' || !meta()?.diskHold || meta()?.health !== 'reserved') errors.push('deferred release');
    patch({ maintenance: null });
    if (sweep(64000) !== 'released' || meta()?.diskHold !== null || meta()?.health !== 'healthy') errors.push('release after maintenance');
    patch({ maintenance: { phase: 'maintenance' } });
    if (sweep(1000) !== 'held' || meta()?.health !== 'healthy') errors.push('hold during maintenance');
    patch({ maintenance: null });
    if (sweep(1000) !== 'kept' || meta()?.health !== 'reserved') errors.push('reserve after maintenance');
    if (sweep(64000) !== 'released' || meta()?.health !== 'healthy') errors.push('normal release');
    ctx.recorder.event('guardian-pressure', { kept: last.kept, removed: last.removed, errors });
    return errors.length ? { ok: false, diff: errors.join(', ') } : { ok: true };
  },
}];
