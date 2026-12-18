// PREGATE-RESUBMIT-ORPHAN-HEAD — proof scene (synthetic events on a real gate desk store · real job-kinds.yaml).
// 12-18 17:2x: 93 non-draft open PRs had no pregate receipt on their current head — the steward mailed the author seat
// (OP · a hand with no body) from inside the retired eln OP TUI. Now one sweep tick puts a pregate-light job on the desk.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, submit } from '../kit/gate-desk/index.js';
import { loadJobKinds } from '../kit/gate-desk/live.js';
import type { PrIn } from './matching-table.js';
import { openMsgStore } from '../msg/msg-store.js';
import { msgStoreSentLookup, readStewardRequestPolicy, type StewardDeskSubmit } from './steward-live.js';
import { OPEN_PR_PAGES_ARGS, parseOpenPrPages, readGreenLaneDir, runPregateSweepIo, runStewardPregateSweep } from './steward-pregate-sweep.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world() {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-orphan-')); dirs.push(dir);
  const store = fileDeskStore(dir);
  const kinds = loadJobKinds();
  const desk: StewardDeskSubmit = ({ pr, head, by }) => {
    const r = submit(store, kinds, { kind: 'pregate-light', by, params: { pr: String(pr), head } }, Date.now());
    return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued };
  };
  const mails: string[] = [];
  const post = (m: { to: string; body: string }) => { mails.push(`${m.to}: ${m.body}`); };
  return { store, desk, mails, post };
}
const sha = (c: string) => c.repeat(40);
const pr = (number: number, branch: string, head: string, isDraft = false): PrIn => ({ number, branch, headSha: head, isDraft, title: `pr ${number}` });

describe('PREGATE-RESUBMIT-ORPHAN-HEAD — steward pregate rows go to the gate desk, not to a mailbox', () => {
  test('the policy names the per-tick cap', () => {
    expect(readStewardRequestPolicy().pregateSweepMaxPerTick).toBeGreaterThanOrEqual(1);
  });

  test('a new head with no receipt → one queued desk job by the author seat in one tick · re-tick = same job · mail 0', () => {
    const w = world();
    const prs = [pr(47001, 'op/fix-a', sha('a')), pr(47002, 'tc-h-cx-9/b', sha('b')), pr(47003, 'op/draft', sha('c'), true),
      pr(47004, 'op/has-receipt', sha('d'))];
    const greenLanes = [`47004-${sha('d').slice(0, 12)}-msb1`];
    const deps = { prs, greenLanes, knownSeats: new Set(['OP']), desk: w.desk, maxNew: 30, post: w.post };

    const first = runStewardPregateSweep(deps);
    expect(first.rows).toBe(2);
    expect(first.submitted.map((s) => `${s.pr} ${s.by}`)).toEqual(['47001 OP', '47002 steward']);
    const jobs = w.store.list().filter((j) => j.kind === 'pregate-light');
    expect(jobs.map((j) => `${j.params.pr}@${j.params.head} ${j.status} by ${j.by}`).sort())
      .toEqual([`47001@${sha('a')} queued by OP`, `47002@${sha('b')} queued by steward`]);

    const second = runStewardPregateSweep(deps);
    expect(second.submitted).toHaveLength(0);
    expect(second.reused).toBe(2);
    expect(w.store.list().filter((j) => j.kind === 'pregate-light')).toHaveLength(2);
    expect(w.mails).toEqual([]);

    // the head moves → a new job (the old head's job stays as it was)
    const moved = runStewardPregateSweep({ ...deps, prs: [pr(47001, 'op/fix-a', sha('e'))] });
    expect(moved.submitted.map((s) => s.head)).toEqual([sha('e').slice(0, 12)]);
    expect(w.store.list().filter((j) => j.kind === 'pregate-light')).toHaveLength(3);
  });

  test('the cap counts only NEW jobs: open jobs do not starve later PRs', () => {
    const w = world();
    const prs = [1, 2, 3, 4].map((n) => pr(48000 + n, 'op/x', sha(String(n))));
    const one = runStewardPregateSweep({ prs, greenLanes: [], knownSeats: new Set(['OP']), desk: w.desk, maxNew: 2 });
    expect(one.submitted.map((s) => s.pr)).toEqual([48001, 48002]);
    expect(one.deferred).toBe(2);
    const two = runStewardPregateSweep({ prs, greenLanes: [], knownSeats: new Set(['OP']), desk: w.desk, maxNew: 2 });
    expect(two.submitted.map((s) => s.pr)).toEqual([48003, 48004]);
    expect(two.reused).toBe(2);
  });

  test('a desk that throws falls back to the old mail for a known seat (fail-open) and is counted failed', () => {
    const w = world();
    const r = runStewardPregateSweep({ prs: [pr(49001, 'op/y', sha('f')), pr(49002, 'zz/y', sha('9'))], greenLanes: [], knownSeats: new Set(['OP']),
      desk: () => { throw new Error('desk locked'); }, maxNew: 30, post: w.post });
    expect(r.failed.map((f) => f.pr)).toEqual([49001, 49002]);
    expect(w.mails).toHaveLength(1);
    expect(w.mails[0]).toStartWith('OP: [steward] pregate #49001');
  });

  // r1 must ① — the live IO path (runPregateSweepIo · the CLI's door) carries a real ledger post: a desk failure is mailed once.
  test('IO path: desk throws → failed counted · fallback mail written to the msg ledger once (same head re-tick = no second mail)', async () => {
    const w = world();
    const dir = mkdtempSync(join(tmpdir(), 'pregate-orphan-ledger-')); dirs.push(dir);
    const lanes = mkdtempSync(join(tmpdir(), 'pregate-orphan-lanes-')); dirs.push(lanes);
    const store = openMsgStore(join(dir, 'messages.db'));
    const io = {
      listPrs: async () => [pr(50001, 'op/z', sha('7'))],
      readGreenLanes: async () => readGreenLaneDir(lanes),
      knownSeats: async () => new Set(['OP']),
      maxNew: () => 30,
      desk: (() => { throw new Error('desk locked'); }) as StewardDeskSubmit,
      post: (mail: Parameters<typeof store.append>[0]) => { store.append(mail); },
      sent: msgStoreSentLookup((sql, args) => store.db.query(sql).all(...(args as (string | number)[])) as unknown[]),
    };
    const one = await runPregateSweepIo(io);
    expect(one.failed).toEqual([{ pr: 50001, why: 'desk locked' }]);
    expect(one.unmeasured).toEqual([]);
    await runPregateSweepIo(io);
    const rows = store.db.query("SELECT recipient, body FROM msg_messages WHERE body LIKE '[steward] pregate%'").all() as Array<{ recipient: string; body: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.body).toBe('[steward] pregate #50001 on its current head 777777777777 (light) — no same-head receipt yet');
    store.close();
    expect(w.mails).toEqual([]);
  });

  // r1 must ② — a missing / unreadable receipt dir is «unmeasured», never «no receipts»: nothing is submitted.
  test('IO path: missing receipt dir → unmeasured · zero desk calls', async () => {
    let calls = 0;
    const r = await runPregateSweepIo({
      listPrs: async () => [pr(50002, 'op/q', sha('8'))],
      readGreenLanes: async () => readGreenLaneDir('/nonexistent/pregate-orphan/PREGATE-GREEN'),
      knownSeats: async () => new Set(['OP']), maxNew: () => 30,
      desk: () => { calls += 1; return { key: 'k', status: 'queued', reused: false, requeued: false }; },
    });
    expect(calls).toBe(0);
    expect(r.rows).toBe(0);
    expect(r.unmeasured).toHaveLength(1);
    expect(r.unmeasured[0]).toStartWith('green-lanes(ENOENT');
    const listFail = await runPregateSweepIo({ listPrs: async () => { throw new Error('gh down'); }, readGreenLanes: async () => [],
      knownSeats: async () => new Set(), maxNew: () => 30, desk: () => { calls += 1; return { key: 'k', status: 'queued', reused: false, requeued: false }; } });
    expect(listFail.unmeasured).toEqual(['prs(gh down)']);
    expect(calls).toBe(0);
  });

  // r1 must ③ — past 300 open PRs the oldest are still read (all pages · created asc) and served first.
  test('301+ open PRs: every page is parsed and the oldest PRs are submitted first', async () => {
    expect(OPEN_PR_PAGES_ARGS).toContain('--paginate');
    expect(OPEN_PR_PAGES_ARGS[2]).toBe('repos/{owner}/{repo}/pulls?state=open&sort=created&direction=asc&per_page=100');
    const lines = Array.from({ length: 350 }, (_, i) => JSON.stringify({ number: 350 - i, branch: 'op/many', headSha: (350 - i).toString(16).padStart(40, '0'), isDraft: false, title: `t${350 - i}` }));
    const prs = parseOpenPrPages(lines.join('\n') + '\n');
    expect(prs).toHaveLength(350);
    const w = world();
    const r = await runPregateSweepIo({ listPrs: async () => prs, readGreenLanes: async () => [], knownSeats: async () => new Set(['OP']), maxNew: () => 3, desk: w.desk });
    expect(r.rows).toBe(350);
    expect(r.submitted.map((x) => x.pr)).toEqual([1, 2, 3]);
    expect(r.deferred).toBe(347);
    expect(() => parseOpenPrPages('{"message":"rate limited"}\n')).toThrow('not a PR line');
  });
});
