import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isAllowedHandWorkspacePath, isForbiddenRootScratchPath } from '../../../instance/work-root.js';
import { handWorkspaceStatus, loadHandWorkspacePolicy } from '../../../kit/hand-workspace/index.js';
import { migrateHandWorkspace } from '../../../kit/hand-workspace/migrate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-WORKSPACE-MIGRATE',
  title: 'Drained hand workspaces converge to zero legacy entries and zero unregistered seats on each host',
  async run(ctx) {
    const seat = 'HAND-SIM';
    for (const hostIndex of [0, 1]) {
      const host = `sim-${ctx.seed}-${hostIndex}`;
      const homeDir = join(ctx.universeRoot, host);
      const hqRoot = join(homeDir, 'hq');
      const policy = { ...loadHandWorkspacePolicy(), minFreeMb: 0, legacyHomeEntries: { [host]: ['hand-checkout'] } };
      const opts = { host, homeDir, hqRoot, policy };
      const status = () => handWorkspaceStatus({ ...opts, tmpStaleHours: 1 });
      mkdirSync(join(hqRoot, 'hands', seat), { recursive: true });
      const entries = [
        { source: join(hqRoot, 'work', seat, 'work-note'), destination: 'work' },
        { source: join(hqRoot, 'tmp', seat, 'tmp-note'), destination: 'tmp' },
        { source: join(hqRoot, 'worktrees', 'worktree-note'), destination: 'worktrees' },
        { source: join(homeDir, 'source', 'hand-checkout'), destination: 'work' },
      ] as const;
      for (const { source } of entries) {
        mkdirSync(dirname(source), { recursive: true });
        writeFileSync(source, source);
      }
      const before = status();
      if (before.outsideRoot.length !== entries.length || before.unregistered.length !== 1) {
        return { ok: false, reason: 'Legacy entries or unregistered seat missing from initial status', diff: JSON.stringify(before) };
      }
      for (const entry of entries) {
        const input = { ...opts, ...entry, seat, drained: true };
        const active = migrateHandWorkspace(input, () => [entry.source]);
        ctx.recorder.event('hand-workspace-active', { host, ...active });
        if (active.outcome !== 'deferred') return { ok: false, reason: 'Active path moved', diff: JSON.stringify(active) };
        const moved = migrateHandWorkspace(input, () => []);
        ctx.recorder.event('hand-workspace-drained', { host, ...moved });
        if (moved.outcome !== 'moved' || readFileSync(moved.target, 'utf8') !== entry.source) {
          return { ok: false, reason: 'Drained entry was not preserved', diff: JSON.stringify(moved) };
        }
      }
      const after = status();
      const exceptions = entries.slice(0, 3).filter(({ source }) =>
        isAllowedHandWorkspacePath(source, seat, hqRoot) || !isForbiddenRootScratchPath(source, hqRoot, homeDir));
      ctx.recorder.event('hand-workspace-status', {
        host, outsideRoot: after.outsideRoot.length, unregistered: after.unregistered.length, exceptions: exceptions.length,
      });
      if (after.outsideRoot.length || after.unregistered.length || exceptions.length) {
        return { ok: false, reason: 'Host did not converge to zero legacy entries, unregistered seats, and exceptions',
          diff: JSON.stringify({ outsideRoot: after.outsideRoot, unregistered: after.unregistered, exceptions }) };
      }
    }
    return { ok: true };
  },
}];
