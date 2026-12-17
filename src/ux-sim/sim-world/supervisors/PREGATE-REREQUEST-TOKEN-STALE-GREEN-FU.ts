// PREGATE-REREQUEST-TOKEN-STALE-GREEN-FU (0.4.18 P1 · #46839 post-review must3 · OP 12-18 01:5x KST).
// Before: the requester's door (`eln job submit` → receiptAnswersAsk) judged a TOKEN re-ask by the earlier job's queuedAt — a same-head
// GREEN written between that earlier ask and this regate / infra_retry ask «answered» it, so the re-run the requester asked for never
// happened (①). The answer was printed with the earlier job as it was — a cancelled / failed job came back `answered: true` (②) — and the
// asker's `eln job collect --by <asker>` never saw it (the job stayed the earlier requester's).
// Scene (③ · the real CLI: commander ⊕ registerJobCommands ⊕ the live desk store ⊕ the live same-head finder, on an isolated stateRoot
// and seat-state — ELANOUS_STATE_DIR · ELANOUS_SEAT_STATE point inside the universe, checked before anything runs):
//   S1 · the earlier ask (land-graph-rehome) ended failed (infra) 30 min ago · a same-head GREEN landed 10 min ago by another path ·
//        COS asks again with infra_retry=1 → NOT answered · requeued · queued (the GREEN predates this ask).
//   S2 · the same for regate=receipt-source over a cancelled earlier ask → requeued · queued.
//   S3 · a tokenless re-ask by COS over a cancelled earlier ask its requester has not collected → answered as COS's own done record
//        (rc 0 · the receipt) · the earlier job left as it was · the same ask again = the same record · `eln job collect --by COS`
//        returns the answer once and `--by land-graph-rehome` its cancelled run once (r1 must1 · neither result is lost).
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { Command } from 'commander';
import { registerJobCommands } from '../../../kit/gate-desk/cli.js';
import { cancel, parseJobKinds, submit, type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveSameHeadGreen } from '../../../kit/gate-desk/live.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { seatStateRoot } from '../../../loop-agent/bodies/run-lifecycle-shared.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const MIN = 60_000; // 출처: scene unit · one minute in ms
const PR = 46839; // 출처: OP 12-18 · the PR whose post-review raised must3
const heads = { s1: 'a1'.repeat(20), s2: 'b2'.repeat(20), s3: 'c3'.repeat(20) }; // 출처: scene · one full sha per case

const inside = (root: string, p: string): boolean => { const r = relative(root, p); return r === '' || (!r.startsWith(`..${sep}`) && r !== '..' && !r.startsWith(sep)); };

/** A same-head PREGATE-GREEN with its focused raw readable here, written `ageMin` ago (the receipt shape the live finder reads). */
function writeGreen(seat: string, head: string, ageMin: number): string {
  const dir = join(seat, 'RES', 'evidence', 'PREGATE-GREEN', `${PR}-${head.slice(0, 12)}-simhost`);
  mkdirSync(dir, { recursive: true });
  const raw = 'bun test v1.4.2\n 1 pass\n 0 fail\n';
  writeFileSync(join(dir, 'focused.raw'), raw);
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({
    pr: PR, head, host: 'simhost', by: 'land-graph', mode: 'light', grade: 'L2', status: 'LIGHT_PASS_NOT_FULL_GATE', mergedOk: true,
    base: '0'.repeat(40), focused: ['src/x.test.ts'], rawDir: dir, rawSha256: { 'focused.raw': createHash('sha256').update(raw).digest('hex') },
    steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }, { name: 'ratchet', exit: 0 }],
    security: { status: 'REVIEW_REQUIRED', candidates: [], scanned: false }, generatedAt: new Date(Date.now() - ageMin * MIN).toISOString(),
  }));
  const t = (Date.now() - ageMin * MIN) / 1000;
  utimesSync(join(dir, 'receipt.json'), t, t);
  return join(dir, 'receipt.json');
}

/** `eln job <args…>` through the shipped command tree — stdout captured (the door prints one JSON line with --json). */
async function eln(args: readonly string[]): Promise<unknown> {
  const program = new Command().exitOverride();
  registerJobCommands(program);
  const chunks: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  (process.stdout as unknown as { write: (c: string | Uint8Array) => boolean }).write = (c) => { chunks.push(String(c)); return true; };
  try { await program.parseAsync(['bun', 'eln', 'job', ...args]); } finally { (process.stdout as unknown as { write: typeof write }).write = write; }
  return JSON.parse(chunks.join('').trim().split('\n').pop() ?? 'null');
}

export async function staleGreenScene(universe: string): Promise<{ observed: Record<string, unknown>; fails: string[] }> {
  const observed: Record<string, unknown> = {}; const fails: string[] = [];
  const expectEq = (label: string, got: unknown, want: unknown): void => {
    observed[label] = got;
    if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${label}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
  };
  const state = join(universe, 'state'); const seat = join(universe, 'seat-state');
  const prev = { s: process.env.ELANOUS_STATE_DIR, t: process.env.ELANOUS_SEAT_STATE };
  process.env.ELANOUS_STATE_DIR = state; process.env.ELANOUS_SEAT_STATE = seat;
  try {
    // isolation first: every root the door resolves is inside this universe — else nothing runs
    const roots = { instance: effectiveInstanceRoot(), seat: seatStateRoot() };
    if (!inside(universe, roots.instance) || !inside(universe, roots.seat)) return { observed: { roots }, fails: [`isolation: the door resolves outside the universe ${JSON.stringify(roots)}`] };
    const kinds = parseJobKinds(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = liveDeskStore(roots.instance);
    const now = Date.now();
    const earlier = (head: string, end: 'failed' | 'cancelled'): Job => {
      const j = submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(PR), head, regate: 'host-gone' } }, now - 40 * MIN).job;
      if (end === 'cancelled') return cancel(store, j.key, now - 30 * MIN, undefined, { by: 'OP', why: 'rehome duplicate' })!;
      const failed: Job = { ...j, status: 'failed', host: 'msb1', updatedAt: new Date(now - 30 * MIN).toISOString(), endedAt: new Date(now - 30 * MIN).toISOString(), result: { rc: null, why: 'infra: checkout failed' } };
      store.write(failed);
      return failed;
    };
    const ask = (head: string, extra: string[] = []) => eln(['submit', '--kind', 'pregate-light', '--by', 'COS', '--param', `pr=${PR}`, '--param', `head=${head}`, ...extra.flatMap(p => ['--param', p]), '--json']) as Promise<Record<string, unknown>>;
    const find = liveSameHeadGreen();

    // S1 · infra_retry over a failed earlier ask · GREEN 10 min ago (after the earlier ask, before this one)
    earlier(heads.s1, 'failed'); writeGreen(seat, heads.s1, 10);
    expectEq('S1 the live finder reads the GREEN', !!find(PR, heads.s1), true);
    const s1 = await ask(heads.s1, ['infra_retry=1']);
    expectEq('S1 infra_retry: not answered · requeued · queued', [s1.answered ?? false, s1.requeued, s1.status], [false, true, 'queued']);

    // S2 · regate over a cancelled earlier ask · GREEN 10 min ago
    earlier(heads.s2, 'cancelled'); writeGreen(seat, heads.s2, 10);
    const s2 = await ask(heads.s2, ['regate=receipt-source']);
    expectEq('S2 regate: not answered · requeued · queued', [s2.answered ?? false, s2.requeued, s2.status], [false, true, 'queued']);

    // S3 · tokenless re-ask over a cancelled earlier ask the earlier requester has NOT collected yet (r1 must1) → answered as COS's own
    //      done record · each requester collects its own result once: COS the GREEN answer, land-graph-rehome its cancelled run
    const original = earlier(heads.s3, 'cancelled'); const receipt = writeGreen(seat, heads.s3, 10);
    const s3 = await ask(heads.s3);
    const res = s3.result as { rc?: number; receiptPath?: string } | undefined;
    expectEq('S3 tokenless: answered · done · rc 0 · by COS · the receipt', [s3.answered, s3.status, res?.rc, s3.by, res?.receiptPath], [true, 'done', 0, 'COS', receipt]);
    expectEq('S3 the earlier job is left as it was', [store.read(original.key)?.status, store.read(original.key)?.by], ['cancelled', 'land-graph-rehome']);
    const again = await ask(heads.s3);
    expectEq('S3 the same ask again: the same answer record', again.key, s3.key);
    const mine = (rows: Job[]) => rows.filter(j => j.params.head === heads.s3).map(j => [j.by, j.status, j.result?.rc ?? null]);
    const c1 = (await eln(['collect', '--by', 'COS', '--json'])) as Job[];
    expectEq('S3 collect --by COS: the answer once', mine(c1), [['COS', 'done', 0]]);
    const o1 = (await eln(['collect', '--by', 'land-graph-rehome', '--json'])) as Job[];
    expectEq('S3 collect --by land-graph-rehome: its cancelled run once', mine(o1), [['land-graph-rehome', 'cancelled', null]]);
    const c2 = (await eln(['collect', '--by', 'COS', '--json'])) as Job[];
    const o2 = (await eln(['collect', '--by', 'land-graph-rehome', '--json'])) as Job[];
    expectEq('S3 a second collect: none for either', [mine(c2).length, mine(o2).length], [0, 0]);
    return { observed, fails };
  } finally {
    if (prev.s === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev.s;
    if (prev.t === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = prev.t;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-REREQUEST-TOKEN-STALE-GREEN-FU',
  title: 'eln job submit: a token re-ask runs over a GREEN written before it; a tokenless answer is the asker\'s done job and its collect returns it',
  async run(ctx) {
    const { observed, fails } = await staleGreenScene(join(ctx.universeRoot, 'pregate-token-stale-green'));
    ctx.recorder.event('pregate.rerequest.token-stale-green', { observed, fails });
    return fails.length ? { ok: false, reason: 'pregate token re-ask over a stale GREEN', diff: fails.join('\n').slice(0, 4000) } : { ok: true };
  },
}];
