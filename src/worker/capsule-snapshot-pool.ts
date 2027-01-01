import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { debug } from '../debug/log.js';
import { snapshotFs as fs, type CapsuleSnapshotSource } from './capsule-snapshot-posix.js';

import type { CapsuleWorkspace } from './capsule-isolation.js';

export interface CapsuleWorkspaceRow extends Partial<CapsuleWorkspace> {
  id: string; kind: 'capsule-workspace'; verb: 'acquire' | 'prewarm'; layer: 'snapshot';
  snapshot_sha: string; path: string; owner: string; created: string; ttl: number; quota: number;
  /** Present on new acquisitions. True when READY was already published under the pool lock. */
  snapshotHit?: boolean;
  state: 'active' | 'released' | 'skipped'; reason?: string;
}
// Workspace links must resolve against each snapshot, not the first tree that populated the shared cache.
function workspaceLinks(modules: string, tree: string): Record<string, string> {
  const links: Record<string, string> = {};
  const visit = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = fs.join(dir, name), stat = lstatSync(path);
      if (stat.isDirectory()) visit(path);
      else if (stat.isSymbolicLink()) {
        const target = readlinkSync(path);
        const absolute = resolve(dirname(path), target);
        const inTree = relative(tree, absolute);
        if (!isAbsolute(inTree) && inTree !== '..' && !inTree.startsWith(`..${sep}`)
          && absolute !== modules && !absolute.startsWith(`${modules}${sep}`)) links[relative(modules, path)] = inTree;
      }
    }
  };
  visit(modules);
  return links;
}
function linkDependencies(modules: string, tree: string, links: Record<string, string>) {
  const destination = fs.join(tree, 'node_modules');
  const keys = Object.keys(links);
  if (!keys.length) { fs.link(modules, destination); return; }
  const visit = (from: string, to: string, prefix: string) => {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) {
      const key = prefix ? fs.join(prefix, name) : name;
      const target = links[key];
      if (target !== undefined) fs.link(fs.join(tree, target), fs.join(to, name));
      else if (keys.some(k => k.startsWith(`${key}${sep}`))) visit(fs.join(from, name), fs.join(to, name), key);
      else fs.link(fs.join(from, name), fs.join(to, name));
    }
  };
  visit(modules, destination, '');
}

/** A lock of its own. The cleanup of old work folders holds `pool.lock` while it measures every one of them, and it touches no snapshot.
 *  12-29: on one server it held it for 17 minutes, and every body that needed a snapshot was refused after five. */
export const SNAPSHOT_LOCK = 'snapshots.lock';
const rootOf = (stateRoot: string) => fs.join(stateRoot, 'capsule-ws');
const validSha = (sha: string) => { if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Expected a pinned commit SHA'); };
export function capsuleWorkspaceRows(stateRoot = elanousStateRoot()): CapsuleWorkspaceRow[] {
  const dir = fs.join(rootOf(stateRoot), 'rows');
  return existsSync(dir) ? readdirSync(dir).filter(n => n.endsWith('.json')).map(n => JSON.parse(readFileSync(fs.join(dir, n), 'utf8'))) : [];
}
export function snapshotInventory(stateRoot = elanousStateRoot(), head?: string, cut?: string) {
  const rows = capsuleWorkspaceRows(stateRoot), dir = fs.join(rootOf(stateRoot), 'snap');
  return { rows, snapshots: (existsSync(dir) ? readdirSync(dir) : []).map(sha => {
    const refs = rows.filter(r => r.snapshot_sha === sha && r.state === 'active').length;
    return { sha, refs, ready: existsSync(fs.join(dir, sha, 'READY')), evictable: head && cut ? refs === 0 && sha !== head && sha !== cut : null };
  }) };
}

/** All transitions, including reference insertion and eviction, share a kernel lock. No lock-file counters.
 * TTL is metadata, not permission to delete an unacknowledged live mount after a slow capsule. */
export function createSnapshotPool(source: CapsuleSnapshotSource, owner: string, stateRoot = elanousStateRoot()) {
  const root = rootOf(stateRoot);
  const value = (key: string) => opsNumber(`capsule-snapshot-pool.yaml#${key}`, stateRoot);
  const locked = async <T>(fn: () => Promise<T>): Promise<T> => {
    const unlock = await fs.lock(fs.join(root, SNAPSHOT_LOCK), value('lock_wait_ms'), value('lock_poll_ms'));
    try { return await fn(); } finally { unlock(); }
  };
  const save = (row: CapsuleWorkspaceRow) => fs.atomic(fs.join(root, 'rows', `${row.id}.json`), row);
  const rowFor = (sha: string, verb: CapsuleWorkspaceRow['verb'], state: CapsuleWorkspaceRow['state'], reason?: string): CapsuleWorkspaceRow => ({
    id: randomUUID(), kind: 'capsule-workspace', verb, layer: 'snapshot', snapshot_sha: sha,
    path: fs.join(root, 'snap', sha, 'tree'), owner, created: new Date().toISOString(),
    ttl: value('ttl_ms'), quota: value('disk_budget_bytes'), state, ...(reason ? { reason } : {}),
  });
  const ensure = async (sha: string) => {
    const dir = fs.join(root, 'snap', sha), tree = fs.join(dir, 'tree');
    if (existsSync(fs.join(dir, 'READY'))) return { dir: tree, snapshotHit: true };
    fs.remove(dir); // An interrupted writer never published READY: rebuild under the same kernel lock.
    mkdirSync(tree, { recursive: true });
    await source.exportPinned(sha, tree);
    const lock = ['bun.lock', 'bun.lockb', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'].find(n => existsSync(fs.join(tree, n)));
    if (!lock) throw Error('Snapshot has no dependency lockfile');
    // A separate cache generation keeps old snapshots' dependency trees alive during migration.
    const hash = createHash('sha256').update('workspace-links-v2\0').update(readFileSync(fs.join(tree, lock))).digest('hex');
    const deps = fs.join(root, 'deps', hash), modules = fs.join(deps, 'node_modules');
    const readyPath = fs.join(deps, 'READY');
    if (!existsSync(readyPath) || !Object.hasOwn(JSON.parse(readFileSync(readyPath, 'utf8')), 'links')) {
      fs.remove(deps);
      mkdirSync(deps, { recursive: true });
      await source.installDependencies(tree);
      const links = workspaceLinks(fs.join(tree, 'node_modules'), tree);
      renameSync(fs.join(tree, 'node_modules'), modules);
      fs.seal(modules);
      fs.atomic(fs.join(deps, 'READY'), { hash, links });
    }
    const ready = JSON.parse(readFileSync(fs.join(deps, 'READY'), 'utf8')) as { links?: Record<string, string> };
    linkDependencies(modules, tree, ready.links ?? {});
    fs.seal(tree);
    fs.atomic(fs.join(dir, 'READY'), { sha, hash }); // Last, atomic publication; partial trees are never returned.
    debug.log('capsule.workspace', 'snapshot-ready', { sha, hash });
    return { dir: tree, snapshotHit: false };
  };
  const acquireSnapshot = async (sha: string, workspace?: CapsuleWorkspace) => {
    validSha(sha);
    return locked(async () => {
      const { dir, snapshotHit } = await ensure(sha);
      const row = { ...rowFor(sha, 'acquire', 'active'), snapshotHit, ...workspace };
      save(row);
      return { dir, snapshotHit, release: () => locked(async () => { row.state = 'released'; save(row); }) };
    });
  };
  const reconcile = async (head: string, cut: string, queued: readonly string[]) => {
    [head, cut, ...queued].forEach(validSha);
    return locked(async () => {
      const wanted = new Set([head, cut]);
      for (const s of snapshotInventory(stateRoot, head, cut).snapshots) if (s.evictable && !wanted.has(s.sha)) fs.remove(fs.join(root, 'snap', s.sha));
      // Dependencies remain pinned by every surviving snapshot, even one awaiting recovery.
      const collectDependencies = () => {
        const hashes = new Set(readdirSync(fs.join(root, 'snap')).flatMap(sha => {
          const marker = fs.join(root, 'snap', sha, 'READY');
          return existsSync(marker) ? [JSON.parse(readFileSync(marker, 'utf8')).hash] : [];
        }));
        const depsRoot = fs.join(root, 'deps');
        if (existsSync(depsRoot)) for (const hash of readdirSync(depsRoot)) if (!hashes.has(hash)) fs.remove(fs.join(depsRoot, hash));
      };
      collectDependencies();
      const results: CapsuleWorkspaceRow[] = [];
      for (const sha of wanted) {
        const ready = existsSync(fs.join(root, 'snap', sha, 'READY'));
        const budget = value('disk_budget_bytes'), used = fs.bytes(root);
        let reason: string | undefined;
        if (!ready && used + value('build_reserve_bytes') > budget) reason = 'disk-budget';
        else {
          await ensure(sha);
          if (!ready && fs.bytes(root) > budget) { fs.remove(fs.join(root, 'snap', sha)); collectDependencies(); reason = 'disk-budget'; }
        }
        const row = rowFor(sha, 'prewarm', reason ? 'skipped' : 'released', reason);
        save(row); results.push(row);
        debug.log('capsule.workspace', 'prewarm', { sha, state: row.state, reason });
      }
      return results;
    });
  };
  mkdirSync(fs.join(root, 'snap'), { recursive: true });
  return { acquireSnapshot, reconcile };
}
