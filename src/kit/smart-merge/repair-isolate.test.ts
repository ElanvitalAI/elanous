// REPAIR-DIRTY-WORKTREE-ISOLATE — the repair lane never waits on (or touches) a hand's dirty / unpushed worktree: it repairs in
// its own detached worktree from the remote head and pushes plain only while the remote is still at that head.
// Real git in temp dirs (kit/smart-merge GitWorld) · literal expectations (rule 11) · one `REPAIR-ISOLATE {json}` line per case.
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { GitWorld } from './fixture.js';
import { repairPr, type Exec, type Focused, type RepairOutcome, type RepairPolicy, type RepairRow } from './repair-lane.js';

// 출처: #41190 scene literals (independent of policy.yaml) — the lane's own numbers are not under test here
const P: RepairPolicy = { refusalsMin: 2, refusalsMinByClass: {}, windowH: 2, staleBehind: 300, perTickMax: 3, maxFailures: 3, takeMain: [], mainDeletionWins: [], mainWinsKeys: {}, generators: [], fix: [], reworkOwnerFallback: 'DSP', parallel: 2, focusedRoute: 'test-run', landWaitAlarmPerCap: 3 };
const OK_EXEC: Exec = () => ({ ok: true, out: '' });
const OK_FOCUSED: Focused = () => ({ ok: true, why: '' });

let worlds: GitWorld[] = [];
afterEach(() => { for (const w of worlds) w.dispose(); worlds = []; });

/** A PR branch `f` one commit off main · main moves after it (the PR needs a main merge) · the land clone holds a hand worktree on `f`. */
function scene(own: Record<string, string> = { 'src/own/f.ts': 'export const f = 1;\n' }, mainMove: Record<string, string> = { 'src/other/m.ts': 'export const m = 1;\n' }) {
  const w = new GitWorld({ 'README.md': 'hello\n', 'src/own/f.ts': 'export const f = 0;\n' });
  worlds.push(w);
  const head = w.onBranch('f', own, 'pr: own change', 'main');
  w.onMain(mainMove);
  const hand = join(w.root, 'hand-wt');
  w.l(['fetch', '-q', 'origin']);
  w.l(['worktree', 'add', '-q', '-b', 'f', hand, 'origin/f']);
  return { w, head, hand };
}
const req = (w: GitWorld, head: string) => ({ repo: w.land, pr: 501, head, branch: 'f', lockDir: w.lockDir });

/** Byte-level picture of the hand's tree: every file (tracked ⊕ untracked) · its HEAD · its status · the repo's stash. */
function snapshot(w: GitWorld, hand: string): string {
  const files: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d)) { if (e === '.git') continue; const p = join(d, e); if (statSync(p).isDirectory()) walk(p); else files.push(`${relative(hand, p)}:${createHash('sha256').update(readFileSync(p)).digest('hex')}`); } };
  walk(hand);
  const g = (args: string[]) => w.l(['-C', hand, ...args]);
  return JSON.stringify({ files: files.sort(), head: g(['rev-parse', 'HEAD']), status: g(['status', '--porcelain=v1', '-uall']), stash: w.l(['stash', 'list']) });
}
const isAncestor = (w: GitWorld, a: string, b: string) => w.landRun(['merge-base', '--is-ancestor', a, b]).status === 0;
const line = (c: string, o: RepairOutcome, extra: Record<string, unknown> = {}) =>
  console.log(`REPAIR-ISOLATE ${JSON.stringify({ case: c, result: o.result, smart: o.smart, head: o.head.slice(0, 12), newHead: o.newHead?.slice(0, 12) ?? null, ...extra })}`);

describe('repair lane — a hand\'s dirty / unpushed worktree is isolated, never a transient', () => {
  test('dirty hand worktree + PR needing a main merge → repaired in an isolated tree · the hand tree byte-identical', () => {
    const { w, head, hand } = scene();
    writeFileSync(join(hand, 'src/own/f.ts'), 'export const f = 2; // hand mid-edit\n');
    writeFileSync(join(hand, 'scratch.txt'), 'untracked note\n');
    const before = snapshot(w, hand);
    const o = repairPr(req(w, head), P, { exec: OK_EXEC, focused: OK_FOCUSED }, true);
    const after = snapshot(w, hand);
    const remote = w.remoteHead('f');
    line('dirty-hand', o, { handIdentical: before === after, remote: remote.slice(0, 12) });
    expect(o.result).toBe('repaired');
    expect(o.smart).toBe('merged');
    expect(o.newHead).toBe(remote);
    expect(isAncestor(w, head, remote)).toBe(true);
    expect(isAncestor(w, w.l(['rev-parse', 'origin/main']), remote)).toBe(true);
    expect(o.why).toContain('has uncommitted changes on f — left untouched, repaired in an isolated worktree from the remote head');
    expect(after).toBe(before);
    expect(readFileSync(join(hand, 'src/own/f.ts'), 'utf8')).toBe('export const f = 2; // hand mid-edit\n');
  });

  test('unpushed local commits in the hand tree → isolated repair from the remote head · the local commits untouched', () => {
    const { w, head, hand } = scene();
    writeFileSync(join(hand, 'src/own/g.ts'), 'export const g = 1;\n');
    w.l(['-C', hand, 'add', '-A']); w.l(['-C', hand, 'commit', '-q', '-m', 'hand: local only']);
    const local = w.l(['-C', hand, 'rev-parse', 'HEAD']);
    const before = snapshot(w, hand);
    const o = repairPr(req(w, head), P, { exec: OK_EXEC, focused: OK_FOCUSED }, true);
    const remote = w.remoteHead('f');
    line('unpushed-hand', o, { handIdentical: before === snapshot(w, hand), localKept: w.l(['rev-parse', 'refs/heads/f']) === local, localInRemote: isAncestor(w, local, remote) });
    expect(o.result).toBe('repaired');
    expect(o.why).toContain('has commits on f not pushed to the PR head — left untouched');
    expect(snapshot(w, hand)).toBe(before);
    expect(w.l(['rev-parse', 'refs/heads/f'])).toBe(local);
    expect(isAncestor(w, head, remote)).toBe(true);
    expect(isAncestor(w, local, remote)).toBe(false);
  });

  test('the remote head moves mid-repair → nothing pushed (never forced) · a clear «remote moved» row', () => {
    const { w, head, hand } = scene();
    writeFileSync(join(hand, 'README.md'), 'dirty\n');
    let moved = '';
    // a fix step runs inside the isolated worktree before the push — the author pushes to the branch right then
    const racing: Exec = () => { moved = w.onBranch('f', { 'src/own/race.ts': 'export const r = 1;\n' }, 'hand: pushes during the repair'); return { ok: true, out: '' }; };
    const o = repairPr(req(w, head), { ...P, fix: [['race']] }, { exec: racing, focused: OK_FOCUSED }, true);
    line('remote-moved', o, { remote: w.remoteHead('f').slice(0, 12), moved: moved.slice(0, 12) });
    expect(o.result).toBe('transient');
    expect(o.smart).toBe('head-moved');
    expect(o.why.startsWith('remote moved — nothing pushed: branch moved to ')).toBe(true);
    expect(w.remoteHead('f')).toBe(moved);
    expect(o.newHead).toBeUndefined();
  });

  test('a conflict that needs a human → rework (the hand tree still untouched · nothing pushed)', () => {
    const { w, head, hand } = scene({ 'src/own/f.ts': 'export const f = 1;\n' }, { 'src/own/f.ts': 'export const f = 9;\n' });
    writeFileSync(join(hand, 'src/own/f.ts'), 'export const f = 3;\n');
    const before = snapshot(w, hand);
    const o = repairPr(req(w, head), P, { exec: OK_EXEC, focused: OK_FOCUSED }, true);
    line('conflict', o, { handIdentical: before === snapshot(w, hand), remoteUnchanged: w.remoteHead('f') === head });
    expect(o.result).toBe('rework');
    expect(o.smart).toBe('needs-llm'); // the sync lane never asks an LLM — own-file hunks go to the author
    expect(o.why).toContain('src/own/f.ts');
    expect(o.why).toContain('left untouched');
    expect(snapshot(w, hand)).toBe(before);
    expect(w.remoteHead('f')).toBe(head);
  });

  test('repeat runs on a dirty hand tree never leave 3 consecutive transient rows on one PR·head', () => {
    const { w, head, hand } = scene();
    writeFileSync(join(hand, 'src/own/f.ts'), 'export const f = 4;\n');
    const rows: RepairRow[] = [];
    let cur = head;
    for (const tick of ['t1', 't2', 't3', 't4']) {
      const o = repairPr(req(w, cur), P, { exec: OK_EXEC, focused: OK_FOCUSED }, true);
      rows.push({ at: tick, pr: o.pr, head: o.head, result: o.result, why: o.why });
      cur = w.remoteHead('f');
    }
    let streak = 0; let worst = 0; let prev = '';
    for (const r of rows) { const k = `${r.pr}@${r.head}`; streak = r.result === 'transient' ? (k === prev ? streak + 1 : 1) : 0; prev = r.result === 'transient' ? k : ''; worst = Math.max(worst, streak); }
    console.log(`REPAIR-ISOLATE ${JSON.stringify({ case: 'repeat', results: rows.map(r => r.result), worstTransientStreak: worst })}`);
    expect(rows.map(r => r.result)).toEqual(['repaired', 'up-to-date', 'up-to-date', 'up-to-date']);
    expect(worst).toBe(0);
  });
});
