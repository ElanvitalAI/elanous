import { spawnSync } from 'node:child_process';
import { posix } from 'node:path';
import { debug } from '../../debug/log.js';

const LIMIT_MS = 2800; // not-policy: keep the landing decision under three seconds
const MAX_CACHE = 4; // not-policy: only recent main trees are useful
const MAX_SPECS = 40_000; // not-policy: file contents read once; a few times what the screen reaches
const cache = new Map<string, Set<string>>();
/** What a file's content names, by content: the next commit reads only the files that changed, and a walk that ran out of time goes on there. */
const specsOf = new Map<string, readonly string[]>();

function reach(repo: string, tree: string, deadline: number): Set<string> | null {
  const key = `${repo}\0${tree}`;
  if (cache.has(key)) return cache.get(key)!;
  const git = (args: string[], input?: string) => {
    const timeout = deadline - Date.now();
    if (timeout <= 0) return null;
    const result = spawnSync('git', args, { cwd: repo, input, timeout, maxBuffer: 64 * 1024 * 1024 }); // not-policy: bounds a git tree or batch response
    return result.status === 0 ? result.stdout : null;
  };
  const listing = git(['ls-tree', '-rz', '--full-tree', tree]);
  if (!listing) return null;
  const blobs = new Map<string, string>();
  for (const item of listing.toString().split('\0')) {
    const match = /^\d+ blob ([a-f0-9]+)\t(.*)$/s.exec(item);
    if (match) blobs.set(match[2]!, match[1]!);
  }
  const seen = new Set<string>();
  let pending = [...blobs.keys()].filter(p => /^apps\/pwa\/src\/.*\.[cm]?[jt]sx?$/.test(p) && !/\.(?:test|spec)\.[^.]+$/.test(p) && !p.startsWith('apps/pwa/src/test-devices/'));
  while (pending.length) {
    const level = [...new Set(pending)].filter(p => !seen.has(p));
    pending = [];
    if (!level.length) break;
    const unread = [...new Set(level.filter(p => /\.[cm]?[jt]sx?$/.test(p)).map(p => blobs.get(p)!))].filter(id => !specsOf.has(id));
    if (unread.length) {
      const output = git(['cat-file', '--batch'], unread.join('\n') + '\n');
      if (!output) return null;
      let offset = 0;
      for (const id of unread) {
        const end = output.indexOf(10, offset), match = /^[a-f0-9]+ blob (\d+)$/.exec(output.subarray(offset, end).toString());
        if (end < 0 || !match) return null;
        const start = end + 1, size = Number(match[1]);
        if (start + size >= output.length) return null;
        const imports = /(?:\b(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s*)?|\b(?:require|import)\s*\(\s*)['"]([^'"\n]+)['"]/g;
        specsOf.set(id, [...output.subarray(start, start + size).toString().matchAll(imports)].map(ref => ref[1]!).filter(spec => spec.startsWith('.') || spec.startsWith('@/')));
        offset = start + size + 1;
      }
    }
    for (const file of level) {
      seen.add(file);
      for (const spec of specsOf.get(blobs.get(file)!) ?? []) {
        const base = spec.startsWith('@/') ? 'apps/pwa/src/' + spec.slice(2) : spec.startsWith('.') ? posix.normalize(posix.join(posix.dirname(file), spec)) : '';
        if (!base || base.startsWith('../')) continue;
        const stem = base.replace(/\.(?:mjs|cjs|js|jsx)$/, '');
        const candidates = [base, ...['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.json'].map(x => stem + x), ...['.ts', '.tsx', '.js', '.json'].map(x => base + '/index' + x)];
        const found = candidates.find(p => blobs.has(p));
        if (found && !seen.has(found)) pending.push(found);
      }
    }
  }
  cache.set(key, seen);
  if (specsOf.size > MAX_SPECS) specsOf.clear();
  while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
  return seen;
}

/** A newly reachable repository file makes this a screen change. */
export function screenReachChanged(repo: string, main: string, head: string, changed: string[], started: number): boolean | null {
  const asked = Date.now(), found = look(repo, main, head, changed, started);
  // The landing waits for this look: its time is on record for every pull request. `null` = no answer in time.
  debug.log('land.screen-reach', 'look', { main, head, ms: Date.now() - asked, found }, { level: 'info' });
  return found;
}

function look(repo: string, main: string, head: string, changed: string[], started: number): boolean | null {
  try {
    const deadline = started + LIMIT_MS;
    const before = reach(repo, main, deadline);
    if (!before) return null;
    if (!changed.some(p => before.has(p))) return false;
    const timeout = deadline - Date.now();
    if (timeout <= 0) return null;
    const merge = spawnSync('git', ['merge-tree', '--write-tree', main, head], { cwd: repo, encoding: 'utf8', timeout });
    if (merge.status !== 0) return null;
    const tree = merge.stdout.split('\n')[0]!.trim();
    const after = reach(repo, tree, deadline);
    return after ? [...after].some(p => !before.has(p)) : null;
  } catch { return null; }
}
