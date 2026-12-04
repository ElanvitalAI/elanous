// LAND-TRAIN-BUNDLE v1.2 — stack release (code node of serve): the lane's stack file holds `<base> <child>|note` pairs (a PR
// stacked on another PR). When the base lands, the child is flipped to base main, marked needs-merge (its branch still carries
// the base's pre-squash commits → stale-base-revert at land), handed to repair (smart-merge graph or the author), and goes into
// the queue only once a same-head GREEN receipt exists for its current head. Before this lived in a scratch shell tick that
// requeued children straight away (they then failed as stale-base or "no receipt" and left the queue).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { QueueStore } from './queue.js';

export interface StackPair { base: number; child: number; note: string; needsMerge: boolean }

const NEEDS_MERGE = '[needs-merge]';

/** `<base> <child>|note` lines; a child already flipped carries `[needs-merge]` in its note. Junk lines are dropped. */
export function parseStacks(text: string): StackPair[] {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).flatMap((l) => {
    const m = /^(\d+)\s+(\d+)(?:\|(.*))?$/.exec(l);
    if (!m) return [];
    const note = m[3] ?? '';
    return [{ base: Number(m[1]), child: Number(m[2]), note: note.replace(NEEDS_MERGE, '').trim(), needsMerge: note.includes(NEEDS_MERGE) }];
  });
}

export function formatStacks(pairs: readonly StackPair[]): string {
  return pairs.map((p) => `${p.base} ${p.child}|${p.needsMerge ? `${NEEDS_MERGE} ` : ''}${p.note.replace(/\n/g, ' ')}`).join('\n') + (pairs.length ? '\n' : '');
}

export interface StackDeps {
  read(): StackPair[];
  /** Replace `before` (what read() gave) with `after`, keeping lines another writer appended meanwhile. */
  write(before: readonly StackPair[], after: readonly StackPair[]): void;
  /** true = the base landed on main · false = still open · null = unreadable now (keep the pair). */
  baseLanded(pr: number): boolean | null;
  /** Flip the child's base to main; false = failed now (retry next tick). */
  retarget(child: number): boolean;
  /** Hand the child to repair (smart-merge graph or an author request) — fire and forget. */
  needsMerge(child: number, base: number): void;
  /** true = a same-head GREEN receipt exists for the child's current head · null = unreadable now. */
  green(child: number): boolean | null;
  queue: QueueStore;
  ledger(event: Record<string, unknown>): void;
}

/** One pass over the stack file. Returns the children released into the queue and the ones waiting on a merge + receipt. */
export function releaseStacks(d: StackDeps): { released: number[]; waiting: number[] } {
  const pairs = d.read();
  const keep: StackPair[] = []; const released: number[] = []; const waiting: number[] = [];
  let changed = false;
  for (const p0 of pairs) {
    const p = { ...p0 };
    if (!p.needsMerge) {
      const landed = d.baseLanded(p.base);
      if (landed !== true) { keep.push(p); continue; }
      if (!d.retarget(p.child)) { keep.push(p); d.ledger({ event: 'train.stack-retarget-failed', base: p.base, child: p.child }); continue; }
      p.needsMerge = true; changed = true;
      d.needsMerge(p.child, p.base);
      d.ledger({ event: 'train.stack-retarget', base: p.base, child: p.child });
    }
    const green = d.green(p.child);
    if (green === true) {
      d.queue.requeue([{ pr: p.child, note: `stack: base #${p.base} landed · merged main · GREEN${p.note ? ` · ${p.note}` : ''}`.slice(0, 200) }]);
      released.push(p.child); changed = true;
      d.ledger({ event: 'train.stack-release', base: p.base, child: p.child });
    } else { keep.push(p); waiting.push(p.child); }
  }
  if (changed) d.write(pairs, keep);
  return { released, waiting };
}

/** The stack file under the queue's flock: the rewrite keeps every line another writer appended after our read. */
export function fileStackStore(file: string, lock: string): Pick<StackDeps, 'read' | 'write'> {
  return {
    read: () => { try { return parseStacks(readFileSync(file, 'utf8')); } catch { return []; } },
    write(before, after) {
      const seen = new Set(before.map((p) => `${p.base} ${p.child}`));
      const script = 'cur=$(cat "$1" 2>/dev/null); { cat -; printf "%s\n" "$cur" | awk -v seen="$2" \'BEGIN{n=split(seen,a,",");for(i=1;i<=n;i++)s[a[i]]=1} NF{split($0,f,"|"); if(!(f[1] in s)) print}\'; } > "$1.new" && mv "$1.new" "$1"';
      const r = spawnSync('flock', [lock, 'sh', '-c', script, 'land-train-stacks', file, [...seen].join(',')], { input: formatStacks(after), encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`stacks ${file}: ${(r.stderr ?? '').trim() || `rc=${r.status}`}`);
    },
  };
}
