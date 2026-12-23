// GREEN-CARRY-BEFORE-PENDING: a queued re-check on a newer main never hides a GREEN the receipt carries. Four scenes on a real git
// fixture and the real desk store: disjoint main = carried (and the queued re-check cancelled) · main touches the PR's file = re-run ·
// a range that cannot be measured = re-run · a GREEN of an older head = not this head's answer.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cheapChecks } from './cheap-check.js';
import { submit, type DeskStore, type JobKinds } from './index.js';
import { liveDeskStore, loadJobKinds } from './live.js';

const DAY = 24 * 3_600_000;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cheap-carry-'));
  const cwd = join(root, 'repo');
  mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(['git', ...args], { cwd });
    if (r.exitCode) throw Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  git('init', '-qb', 'main'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'SimKit');
  const commit = (path: string, text: string) => { writeFileSync(join(cwd, path), text); git('add', '.'); git('commit', '-qm', path); return git('rev-parse', 'HEAD'); };
  commit('a.ts', 'export const a = 0\n'); const base = commit('b.ts', 'export const b = 0\n');
  return { root, cwd, git, commit, base };
}

/** A measured cheap-check row exactly as the desk leaves it (job done ⊕ its receipt file). */
function measuredGreen(store: DeskStore, kinds: JobKinds, root: string, pr: number, head: string, main: string, nowMs: number) {
  const { job } = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: String(pr), head, main, protocol: 'preland-importers-v1' } }, nowMs);
  const receiptPath = join(root, `${job.key}.json`);
  writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, head, main, rc: 0, verdict: 'GREEN', failures: [] }));
  const ended = new Date(nowMs).toISOString();
  store.write({ ...job, status: 'done', endedAt: ended, updatedAt: ended, result: { rc: 0, receiptPath, outTail: '' } } as typeof job);
  return job.key;
}

test('carry before pending: a disjoint main carries the GREEN and cancels the queued re-check; overlap, unmeasurable and old-head re-check', () => {
  const f = fixture();
  try {
    const store = liveDeskStore(f.root), kinds = loadJobKinds();
    const now = Date.parse('2026-12-22T05:30:00.000Z');
    const carry = { repo: f.cwd, stateRoot: f.root, maxAgeMs: DAY };
    // PR 1 edits a.ts on base; GREEN on base.
    f.git('checkout', '-q', '--detach', f.base); const head = f.commit('a.ts', 'export const a = 1\n');
    const green = measuredGreen(store, kinds, f.root, 1, head, f.base, now - 60_000);
    // main moves twice on b.ts only; the first move already queued a re-check (the pre-fix state)
    f.git('checkout', '-q', '--detach', f.base); const m1 = f.commit('b.ts', 'export const b = 1\n');
    const queued = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: '1', head, main: m1, protocol: 'preland-importers-v1' } }, now - 30_000).job;
    const m2 = f.commit('b.ts', 'export const b = 2\n');
    const disjoint = cheapChecks(store, kinds, m2, [{ pr: 1, head, cheapJob: queued.key }], now, carry);
    expect(disjoint).toMatchObject({ verdict: 'green', carriedFrom: { 1: f.base } });
    expect(store.read(queued.key)?.status).toBe('cancelled');
    expect(store.list('cheap-check-').filter(j => j.params.pr === '1' && j.status === 'queued')).toHaveLength(0);
    expect(store.read(green)?.status).toBe('done');

    // main touches the PR's own file → measured again
    const m3 = f.commit('a.ts', 'export const a = 9\n');
    expect(cheapChecks(store, kinds, m3, [{ pr: 1, head }], now, carry).verdict).toBe('unmeasured');
    expect(store.list('cheap-check-').some(j => j.params.pr === '1' && j.params.main === m3 && j.status === 'queued')).toBe(true);

    // a main that is not a descendant of the GREEN's main cannot be measured → measured again
    f.git('checkout', '-q', '--orphan', 'other'); const unrelated = f.commit('c.ts', 'export const c = 0\n');
    f.git('checkout', '-q', '--detach', f.base); const head2 = f.commit('a.ts', 'export const a = 2\n');
    measuredGreen(store, kinds, f.root, 2, head2, f.base, now - 60_000);
    expect(cheapChecks(store, kinds, unrelated, [{ pr: 2, head: head2 }], now, carry).verdict).toBe('unmeasured');

    // a GREEN of an older head never answers a new head
    f.git('checkout', '-q', '--detach', f.base); const head3 = f.commit('a.ts', 'export const a = 3\n');
    expect(cheapChecks(store, kinds, m2, [{ pr: 1, head: head3 }], now, carry).verdict).toBe('unmeasured');
    expect(store.list('cheap-check-').some(j => j.params.pr === '1' && j.params.head === head3 && j.status === 'queued')).toBe(true);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('main gained only a ratchet: a GREEN of the last 30 minutes carries and names the PR, an older one and gate code are measured again', () => {
  const f = fixture();
  try {
    const store = liveDeskStore(f.root), kinds = loadJobKinds(), now = Date.parse('2026-12-23T04:05:32.000Z'), min = 60_000;
    const carry = { repo: f.cwd, stateRoot: f.root, maxAgeMs: DAY, newRatchetMs: 30 * min };
    mkdirSync(join(f.cwd, 'graphs/policies'), { recursive: true }); mkdirSync(join(f.cwd, 'src/land-graph'), { recursive: true });
    const base = f.commit('graphs/policies/always-ratchets.yaml', "tests: ['*.ratchet.ts']\n");
    const change = (path: string) => { f.git('checkout', '-q', '--detach', base); return f.commit(path, 'export const a = 1\n'); };
    const young = change('a.ts'), gate = change('src/land-graph/x.ts');
    f.git('checkout', '-q', '--detach', base); const main = f.commit('new.ratchet.ts', 'export const r = 0\n');
    measuredGreen(store, kinds, f.root, 1, young, base, now - 29 * min);
    const at = (pr: number, head: string, on: string, o = carry) => cheapChecks(store, kinds, on, [{ pr, head }], now, o);
    expect(at(1, young, main)).toMatchObject({ verdict: 'green', carriedFrom: { 1: base }, overRatchet: [1] });
    expect(store.list('cheap-check-').some(j => j.status === 'queued')).toBe(false);
    // the caller that does not measure ratchets itself asks for them
    expect(at(1, young, main, { ...carry, newRatchetMs: undefined as never }).verdict).toBe('unmeasured');
    measuredGreen(store, kinds, f.root, 2, young, base, now - 31 * min);
    expect(at(2, young, main).verdict).toBe('unmeasured');
    measuredGreen(store, kinds, f.root, 3, gate, base, now - min);
    expect(at(3, gate, main).verdict).toBe('unmeasured');
    // the ratchet and a change of the PR's own file: measured again
    const both = f.commit('a.ts', 'export const a = 9\n');
    measuredGreen(store, kinds, f.root, 4, young, base, now - min);
    expect(at(4, young, both).verdict).toBe('unmeasured');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
