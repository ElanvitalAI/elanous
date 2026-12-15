/**
 * `eln land rail-watch` — post-rail regression watch (src/land-graph/rail-watch.ts). The trigger graph
 * graphs/triggers/rail-watch.yaml runs it every 10 min; it watches intake age every tick and probes one queued PR per rail.
 * Read-only toward GitHub and git (one `git log` on the HQ clone): it never reverts a PR — the card carries the revert command.
 * RAIL-WATCH-ROLLBACK: a confirmed regression of a RAIL install rolls the installed build back (graphs/policies/rail-watch.yaml).
 */
import type { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { liveGhGovernorPolicy } from '../kit/gh-governor/index.js';
import { landTrainQueuePath } from '../land-graph/train/queue.js';
import { configuredLandRepo } from '../land-graph/land-repo.js';
import { landingOwner } from '../org/land-authority.js';
import { installJsonCommit, parseSuspects, SMOKES, tickRailWatch, type RailWatchDeps, type RailWatchRollbackPolicy, type SmokeResult } from '../land-graph/rail-watch.js';
import { defaultInstallRoot, rollbackDevInstall } from './self-update.js';
import { existsSync, readFileSync } from 'node:fs';
import { resolveLandRepo } from './land-graph-cli.js';
import { homedir } from 'node:os';

/** Smokes run the CLI of THIS package (the installed build when the trigger runs it), each bounded to 60 s. */
export function runSmokesWith(bin: string, runtime = process.execPath, timeoutMs = 60_000): SmokeResult[] {
  return SMOKES.map(s => {
    const out = spawnSync(runtime, [bin, ...s.argv], { encoding: 'utf8', timeout: timeoutMs, env: { ...process.env, NO_COLOR: '1' } }); // Source: each smoke < 2 s on mshq 11-26; 60 s = hung.
    const ok = out.status === 0;
    const timedOut = (out.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    const tail = `${out.stderr ?? ''}\n${out.stdout ?? ''}`.trim().split('\n').filter(Boolean).slice(-2).join(' ⏎ ');
    const code = timedOut ? `timeout (${Math.round(timeoutMs / 1000)} s)` : out.status !== null ? String(out.status) : `signal ${out.signal ?? '?'}`;
    return { id: s.id, ok, detail: ok ? 'exit 0' : `exit ${code} · ${tail.slice(0, 200)}` };
  });
}

/** CLI of the installed build (<install root>/current/node_modules/elanous/bin/elanous.mjs). */
export const installedBin = (root = defaultInstallRoot()): string => join(root, 'current', 'node_modules', 'elanous', 'bin', 'elanous.mjs');

/** graphs/policies/rail-watch.yaml `rollback:` — unreadable or malformed = no rollback (card only), never a guess. */
export function loadRailWatchRollbackPolicy(path = join(import.meta.dir, '../../graphs/policies/rail-watch.yaml')): RailWatchRollbackPolicy | undefined {
  try {
    const { parse } = require('yaml') as typeof import('yaml');
    const r = ((parse(readFileSync(path, 'utf8')) ?? {}) as { rollback?: Record<string, unknown> }).rollback ?? {};
    const n = (k: string): number => { const v = r[k]; if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(k); return v; };
    if (typeof r.enabled !== 'boolean' || typeof r.rail_source_pattern !== 'string' || !r.rail_source_pattern) return undefined;
    new RegExp(r.rail_source_pattern);
    return { enabled: r.enabled, confirmReads: n('confirm_reads'), maxPerDay: n('max_per_day'), cooldownMin: n('cooldown_min'), verifyMin: n('verify_min'), railSourcePattern: r.rail_source_pattern };
  } catch { return undefined; }
}

const installSourceOf = (root: string): string | null => {
  try { const p = join(root, 'install.json'); if (!existsSync(p)) return null; const v = (JSON.parse(readFileSync(p, 'utf8')) as { source?: unknown }).source; return typeof v === 'string' ? v : null; } catch { return null; }
};

export function defaultRailWatchDeps(over: Partial<RailWatchDeps> = {}): RailWatchDeps {
  const defaultRoot = join(homedir(), 'elanous-hq', 'repo.git');
  const repo = resolveLandRepo({ defaultRoot });
  const train = resolveLandRepo({ cfgRepo: configuredLandRepo(), defaultRoot });
  const policy = liveGhGovernorPolicy();
  const stateRoot = over.stateRoot ?? effectiveInstanceRoot();
  const owner = landingOwner();
  return {
    now: () => new Date(),
    stateRoot,
    ...(policy && train.root ? { intake: { target: { slug: train.slug, cwd: train.root }, policy, owner, queue: landTrainQueuePath(stateRoot) } } : {}),
    installedSha: () => installJsonCommit(defaultInstallRoot()),
    // The installed build's own CLI (the commit install.json names), not this module's tree.
    runSmokes: () => runSmokesWith(installedBin()),
    landedBetween(from, to) {
      if (!repo.root) return null;
      spawnSync('git', ['-C', repo.root, 'fetch', '-q', 'origin', 'main'], { timeout: 60_000 }); // Source: one fetch so both rail commits are known.
      const out = spawnSync('git', ['-C', repo.root, 'log', '--first-parent', '--format=%H%x09%s', `${from}..${to}`], { encoding: 'utf8', timeout: 30_000 });
      return out.status === 0 ? parseSuspects(out.stdout ?? '') : null;
    },
    post(to, body) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { openMsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
      const store = openMsgStore();
      try { store.post({ from: 'rail-watch', to, kind: 'info', body } as Parameters<typeof store.post>[0]); } finally { store.close(); }
    },
    recipients: [...new Set([owner, 'OP'])],
    ...(() => { const p = loadRailWatchRollbackPolicy(); return p ? { rollbackPolicy: p } : {}; })(),
    installSource: () => installSourceOf(defaultInstallRoot()),
    rollback: () => { const r = rollbackDevInstall(); return r.ok ? { ok: true as const, to: r.record.commit ?? null } : { ok: false as const, reason: r.reason }; },
    ...over,
  };
}

export function registerRailWatch(land: Command, deps: () => RailWatchDeps = () => defaultRailWatchDeps()): void {
  land.command('rail-watch').description('Post-rail regression watch: smoke the installed build once per rail · confirmed regression of a rail install → roll back to the previous build ⊕ Rx · card suspects + revert commands')
    .option('--json').action((o: { json?: boolean }) => {
      try {
        const r = tickRailWatch(deps());
        console.log(o.json ? JSON.stringify(r) : `rail-watch · ${r.status} · ${r.prev?.slice(0, 12) ?? '—'} → ${r.sha?.slice(0, 12) ?? '?'}${r.regressed ? ` · regressed ${r.regressed.join(',')} · suspects ${(r.suspects ?? []).map(s => `#${s.pr}`).join(' ') || '—'}` : ''}`);
        if (r.status === 'unknown-sha') process.exitCode = 1;
      } catch (e) { console.error(`rail-watch: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
}
