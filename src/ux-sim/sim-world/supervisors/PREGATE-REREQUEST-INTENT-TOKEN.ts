// PREGATE-REREQUEST-INTENT-TOKEN (0.4.17 P1 · OP 12-16 04:1x–04:3x · #46480 head 2c8efc16): a pregate re-ask says WHY it wants a new run.
//   C1 · a re-ask of a pregate-light the desk already knows, carrying none of the kind's reask_tokens (regate · infra_retry), is answered
//        by a same-head GREEN whose focused raw is readable here — whatever the GREEN's time, for every requester (no requester branch):
//        the desk closes it done «answered», launched 0.
//   C2 · a token re-ask (regate · infra_retry) still runs over a same-head GREEN (RECEIPT-SOURCE-REGATE · JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL
//        keep working) — once; the security re-gate always runs.
//   C3 · the cause: OP cancelled the rehome duplicate (04:13) and COS asked the same key again (04:3x) with no token, so the desk ran a
//        second pregate of a head that already had a GREEN. The requester's door (`eln job submit` → receiptAnswersAsk) now reads the
//        same-head receipt before it asks: nothing is queued; a token ask goes through.
//   E1 · a same-head GREEN whose raw is not readable here (stranded twin · LAND-RECEIPT-REHOME) does not answer a tokenless re-ask.
//   E2 · a tokenless re-ask of a head whose newest receipt is RED (no GREEN) runs (unmeasured-red retry rules unchanged).
//   U1 · test universe — the #46480 replay over the shipped graphs/policies/job-kinds.yaml and the product desk; only the clock, the
//        guardian's room, the runner launch and the receipt finder are faked.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { answeredBySameHead, cancel, dispatchOnce, fileDeskStore, parseJobKinds, receiptAnswersAsk, submit, type DeskStore, type SameHeadReceipt } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const MIN = 60_000; // 출처: scene unit · one minute in ms
const PR = 46480; // 출처: OP 12-16 · the PR of the #46480 replay
const HEAD = '2c8efc16'.padEnd(40, '0'); // 출처: OP 12-16 · #46480 head 2c8efc16 (padded to a full sha)
const GREEN_AT = Date.parse('2026-12-15T18:55:00Z'); // 출처: scene clock · the GREEN of the head (03:55 KST)
const CANCEL_AT = Date.parse('2026-12-15T19:13:00Z'); // 출처: OP 12-16 · 04:13 KST rehome duplicate cancelled
const REASK_AT = Date.parse('2026-12-15T19:35:00Z'); // 출처: OP 12-16 · 04:3x KST the COS re-ask
const FIRST_AT = Date.parse('2026-12-15T19:05:00Z'); // 출처: scene clock · the rehome duplicate ask

const green = (over: Partial<SameHeadReceipt> = {}): SameHeadReceipt => ({ dir: `/seat-state/RES/evidence/PREGATE-GREEN/${PR}-${HEAD.slice(0, 12)}-msb1`, mtimeMs: GREEN_AT, localRaw: true, ...over });
const finder = (r: SameHeadReceipt | null) => (pr: number, h: string): SameHeadReceipt | null => (pr === PR && h === HEAD ? r : null);

export async function intentTokenScene(dir: string): Promise<{ observed: Record<string, unknown>; fails: string[] }> {
  const kinds = parseJobKinds(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8'));
  const tokens = kinds.kinds.get('pregate-light')?.reaskTokens ?? [];
  const fails: string[] = [];
  const observed: Record<string, unknown> = { tokens };
  const expectEq = (label: string, got: unknown, want: unknown): void => {
    observed[label] = got;
    if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${label}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
  };
  let n = 0;
  const fresh = (): DeskStore => fileDeskStore(mkdtempSync(join(dir, `desk-${n++}-`)), () => REASK_AT);
  const tick = (store: DeskStore, find: (pr: number, h: string) => SameHeadReceipt | null, at = REASK_AT + MIN) => dispatchOnce(store, kinds, {
    nowMs: at, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 4242, room: (lane: string) => (lane === 'pregate' ? [{ host: 'msb1', free: 1 }] : []), // 출처: scene · one free pregate slot · any pid
    answered: (j) => answeredBySameHead(j, find, kinds.kinds.get(j.kind)?.reaskTokens ?? []),
  });
  const key = (store: DeskStore): string => store.list()[0]!.key;
  expectEq('pregate-light declares tokens', tokens, ['regate', 'infra_retry']);

  // ── U1 · #46480 replay: the rehome duplicate is cancelled by OP, COS asks the same key again with no token ──
  const replay = (extra: Record<string, string>, find: ReturnType<typeof finder>) => {
    const store = fresh();
    submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(PR), head: HEAD, regate: 'host-gone' } }, FIRST_AT);
    cancel(store, key(store), CANCEL_AT, undefined, { by: 'OP', why: 'rehome duplicate of a head with a GREEN' });
    const again = submit(store, kinds, { kind: 'pregate-light', by: 'COS', params: { pr: String(PR), head: HEAD, ...extra } }, REASK_AT);
    return { store, again, report: tick(store, find) };
  };
  const tokenless = replay({}, finder(green()));
  expectEq('U1 tokenless: requeued by COS', [tokenless.again.requeued, tokenless.again.job.by], [true, 'COS']);
  expectEq('U1 tokenless: answered 1 · launched 0', [tokenless.report.answered?.length, tokenless.report.launched.length], [1, 0]);
  expectEq('U1 tokenless: job closed done rc 0 with the receipt', [tokenless.store.read(key(tokenless.store))?.status, tokenless.store.read(key(tokenless.store))?.result?.rc, tokenless.store.read(key(tokenless.store))?.result?.receiptPath], ['done', 0, `${green().dir}/receipt.json`]);
  const withToken = replay({ regate: 'receipt-source' }, finder(green()));
  expectEq('U1 token: answered 0 · launched once', [withToken.report.answered, withToken.report.launched.length], [undefined, 1]);

  // ── C1 · whatever the GREEN's time and whoever asks ──
  const times = [GREEN_AT - 30 * MIN, REASK_AT + 5 * MIN]; // 출처: scene clock · a GREEN before the first ask / after the re-ask
  for (const by of ['COS', 'OP', 'land-graph-rehome']) {
    for (const t of times) {
      const s = fresh();
      submit(s, kinds, { kind: 'pregate-light', by, params: { pr: String(PR), head: HEAD } }, FIRST_AT);
      cancel(s, key(s), CANCEL_AT, undefined, { by: 'OP' });
      submit(s, kinds, { kind: 'pregate-light', by, params: { pr: String(PR), head: HEAD } }, REASK_AT);
      const r = tick(s, finder(green({ mtimeMs: t })));
      expectEq(`C1 ${by} GREEN@${t - GREEN_AT}`, [r.answered?.length, r.launched.length], [1, 0]);
    }
  }
  // a re-ask after a finished run (desk requeue by a red retry window is not a token either)
  const infraNoToken = replay({ infra_retry: '' }, finder(green()));
  expectEq('C1 empty token value is no token', [infraNoToken.report.answered?.length, infraNoToken.report.launched.length], [1, 0]);

  // ── C2 · tokens still run · the security re-gate always runs ──
  for (const token of ['regate', 'infra_retry']) {
    const r = replay({ [token]: 'why-1' }, finder(green()));
    expectEq(`C2 ${token}: launched once`, [r.report.answered, r.report.launched.length], [undefined, 1]);
    const store = r.store; const k = key(store);
    const second = submit(store, kinds, { kind: 'pregate-light', by: 'COS', params: { pr: String(PR), head: HEAD, [token]: 'why-1' } }, REASK_AT + 2 * MIN);
    expectEq(`C2 ${token}: the same token twice is one run`, [second.reused, store.read(k)?.status], [true, 'running']);
  }
  const security = replay({ regate: 'security' }, finder(green({ mtimeMs: REASK_AT + 5 * MIN })));
  expectEq('C2 security re-gate: answered 0 · launched 1', [security.report.answered, security.report.launched.length], [undefined, 1]);

  // ── E1 · a stranded twin (no raw here) answers nothing · E2 · RED only (no GREEN) runs ──
  const stranded = replay({}, finder(green({ localRaw: false })));
  expectEq('E1 stranded GREEN: launched 1', [stranded.report.answered, stranded.report.launched.length], [undefined, 1]);
  const redOnly = replay({}, finder(null));
  expectEq('E2 RED only: launched 1', [redOnly.report.answered, redOnly.report.launched.length], [undefined, 1]);

  // ── C3 · the requester's door reads the same-head receipt before it asks ──
  const door = fresh();
  const ask = (params: Record<string, string>, find = finder(green())) => receiptAnswersAsk(door, kinds, { kind: 'pregate-light', by: 'COS', params: { pr: String(PR), head: HEAD, ...params } }, find, REASK_AT);
  expectEq('C3 first ask (no job yet): normal submit', ask({}) === null, true);
  submit(door, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(PR), head: HEAD, regate: 'host-gone' } }, FIRST_AT);
  expectEq('C3 open job: normal submit (reused)', ask({}) === null, true);
  cancel(door, key(door), CANCEL_AT, undefined, { by: 'OP' });
  const known = ask({});
  expectEq('C3 COS tokenless after OP cancel: answered by the GREEN', [known?.receipt, known?.job.status], [`${green().dir}/receipt.json`, 'cancelled']);
  expectEq('C3 nothing queued by the door', [door.list().length, door.read(key(door))?.status], [1, 'cancelled']);
  expectEq('C3 token ask goes through', ask({ regate: 'receipt-source' }) === null, true);
  expectEq('C3 security ask goes through', ask({ regate: 'security' }) === null, true);
  expectEq('C3 stranded GREEN: goes through', ask({}, finder(green({ localRaw: false }))) === null, true);
  expectEq('C3 RED only: goes through', ask({}, finder(null)) === null, true);
  return { observed, fails };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-REREQUEST-INTENT-TOKEN',
  title: 'A pregate re-ask carries a reason token; a tokenless re-ask of a head with a readable same-head GREEN is answered, a token re-ask still runs',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'pregate-reask-token-'));
    try {
      const { fails, observed } = await intentTokenScene(dir);
      ctx.recorder.event('pregate.rerequest.intent-token', { observed, fails });
      return fails.length ? { ok: false, reason: 'pregate re-ask intent token', diff: fails.join('\n').slice(0, 4000) } : { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
