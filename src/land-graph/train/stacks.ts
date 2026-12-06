// LAND-TRAIN-BUNDLE v1.2 — stack release (code node of serve): the lane's stack file holds `<base> <child>|note` pairs (a PR
// stacked on another PR). When the base lands, the child is flipped to base main, marked needs-merge (its branch still carries
// the base's pre-squash commits → stale-base-revert at land), handed to repair (smart-merge graph or the author), and goes into
// the queue only once a same-head GREEN receipt exists for its current head. Before this lived in a scratch shell tick that
// requeued children straight away (they then failed as stale-base or "no receipt" and left the queue).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { QueueStore } from './queue.js';

export interface StackPair { base: number; child: number; note: string; needsMerge: boolean; /** released together with its (unlanded) parent — the dependency is kept until the child is released with the parent mark */ withParent?: boolean }

const NEEDS_MERGE = '[needs-merge]';
const WITH_PARENT = '[with-parent]';

/** `<base> <child>|note` lines; a child already flipped carries `[needs-merge]` in its note. Junk lines are dropped. */
export function parseStacks(text: string): StackPair[] {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).flatMap((l) => {
    const m = /^(\d+)\s+(\d+)(?:\|(.*))?$/.exec(l);
    if (!m) return [];
    const note = m[3] ?? '';
    return [{ base: Number(m[1]), child: Number(m[2]), note: note.replace(NEEDS_MERGE, '').replace(WITH_PARENT, '').trim(), needsMerge: note.includes(NEEDS_MERGE), ...(note.includes(WITH_PARENT) ? { withParent: true } : {}) }];
  });
}

export function formatStacks(pairs: readonly StackPair[]): string {
  return pairs.map((p) => `${p.base} ${p.child}|${p.needsMerge ? `${NEEDS_MERGE} ` : ''}${p.withParent ? `${WITH_PARENT} ` : ''}${p.note.replace(/\n/g, ' ')}`).join('\n') + (pairs.length ? '\n' : '');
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

/** The queue note mark of a stacked child released together with its parent (pickTrain reads it · composeTrain lets the child ride
 *  right behind its parent: its files that are the parent's own are not an overlap). */
export const STACK_PARENT_MARK = 'stack-parent:#';
export const stackParentOf = (note: string): number | null => { const i = note.indexOf(STACK_PARENT_MARK); if (i < 0) return null; const n = parseInt(note.slice(i + STACK_PARENT_MARK.length), 10); return Number.isSafeInteger(n) && n > 0 ? n : null; };

/** One pass over the stack file. Returns the children released into the queue and the ones waiting on a merge + receipt.
 *  LAND-TRAIN-BATCH-RESTORE (대표 12-06 11:1x «사슬 base 착지 → 나머지 자동 재적층 · 한 열차»): a chain releases transitively in one pass —
 *  a child whose base was released in this same pass is released too (marked with its parent), and the released children go back to
 *  the queue head in chain order (parent before child) so one train can carry the whole remaining chain. */
export function releaseStacks(d: StackDeps): { released: number[]; waiting: number[] } {
  const all = d.read();
  const keep: StackPair[] = []; const released: number[] = []; const waiting: number[] = [];
  const requeue: { pr: number; note: string }[] = [];
  let changed = false;
  // chain order: a pair whose base is another pair's child comes after that pair
  const childOf = new Set(all.map((p) => p.child));
  const pairs: StackPair[] = [];
  const pending = [...all];
  for (let guard = 0; pending.length && guard <= all.length; guard++) {
    for (let i = 0; i < pending.length;) {
      const p = pending[i]!;
      if (!childOf.has(p.base) || pairs.some((q) => q.child === p.base)) { pairs.push(p); pending.splice(i, 1); } else i++;
    }
  }
  pairs.push(...pending);   // a cycle (never valid) keeps its file order
  for (const p0 of pairs) {
    const p = { ...p0 };
    const parentReleased = released.includes(p.base);
    if (!p.needsMerge) {
      const landed = parentReleased ? true : d.baseLanded(p.base);
      if (landed !== true) { keep.push(p); continue; }
      if (!d.retarget(p.child)) { keep.push(p); d.ledger({ event: 'train.stack-retarget-failed', base: p.base, child: p.child }); continue; }
      p.needsMerge = true; changed = true;
      if (parentReleased) p.withParent = true;   // kept in the file: a later pass still releases it only with the parent mark
      d.needsMerge(p.child, p.base);
      d.ledger({ event: 'train.stack-retarget', base: p.base, child: p.child });
    }
    const green = d.green(p.child);
    if (green === true) {
      const withParent = parentReleased || p.withParent === true;
      const mark = withParent ? `${STACK_PARENT_MARK}${p.base} · ` : '';
      requeue.push({ pr: p.child, note: `${mark}stack: base #${p.base} ${withParent ? 'rides in front' : 'landed'} · GREEN${p.note ? ` · ${p.note}` : ''}`.slice(0, 200) });
      released.push(p.child); changed = true;
      d.ledger({ event: 'train.stack-release', base: p.base, child: p.child, ...(withParent ? { withParent: true } : {}) });
    } else { keep.push(p); waiting.push(p.child); }
  }
  if (requeue.length) d.queue.requeue(requeue);   // one write · chain order at the queue head
  if (changed) d.write(all, keep);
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
