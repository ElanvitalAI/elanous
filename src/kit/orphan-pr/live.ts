// kit/orphan-pr live — the DSP tick node `dsp.orphan-adopt` (ORPHAN-FAIL-PR-ADOPTION). The pure decision is index.ts; this file owns the
// reads (open-PR snapshot · review ledger · release boards · conductor ledger · owner-body facts) and the writes (the conductor ledger
// under its lock · the adopted-heads map · the adoption ledger · a «대행 요청» row when nobody can receive). Fail-open: never blocks
// the tick — an unreadable source = `unmeasured` with the reason.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isAdopted, loadOrphanPolicy, planOrphans, type AdoptedMap, type AuthorActs, type OrphanDecision, type OrphanPolicy, type OrphanPrFacts } from './index.js';
import type { OwnerBodyFacts, OwnerBodyPolicy } from '../owner-body/index.js';

export interface OrphanWorld {
  /** open PRs (number · head · branch · title · createdAt · draft) · null = unreadable */
  openPrs(): ReadonlyArray<{ number: number; headRefOid: string; headRefName?: string; title?: string; createdAt?: string; isDraft?: boolean }> | null;
  /** the newest completed review of `head` when it is a FAIL · null = none */
  failOf(pr: number, head: string): { at: string; verdict: string } | null;
  /** the repair cell's writer on the release boards · null = none · 'unknown' = a board could not be read */
  writerOf(cell: string): { seat: string; at: string } | null | 'unknown';
  /** read-only conductor goals (the decision reads them before the lock) */
  conductorGoals(): Record<string, { status?: string }> | null;
  body: OwnerBodyFacts;
  bodyPolicy: OwnerBodyPolicy;
  /** does the author address act now (a loop's body verdict · a seat's live pane) */
  authorActs: AuthorActs;
  /** the «대행 요청» card port (absent = ledger row only) */
  proxyCard?: import('../owner-body/index.js').ProxyCardPort;
}

export interface OrphanTick { readonly status: 'ok' | 'unmeasured'; readonly why: string; readonly decisions: readonly OrphanDecision[] }

const readJson = <T>(f: string, d: T): T => { try { return JSON.parse(readFileSync(f, 'utf8')) as T; } catch { return d; } };
const writeJson = (f: string, v: unknown): void => { mkdirSync(dirname(f), { recursive: true }); const t = `${f}.tmp-${process.pid}`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, f); };

/** One tick: facts → decisions → the acting ones written. */
export function runOrphanAdopt(stateRoot: string, w: OrphanWorld, p: OrphanPolicy, now: Date): OrphanTick {
  const prs = w.openPrs();
  if (!prs) return { status: 'unmeasured', why: 'open-PR snapshot unreadable', decisions: [] };
  const goals = w.conductorGoals();
  if (!goals) return { status: 'unmeasured', why: 'conductor ledger unreadable', decisions: [] };
  const adoptedFile = join(stateRoot, p.adopted);
  const adopted = readJson<AdoptedMap>(adoptedFile, {});
  const facts: OrphanPrFacts[] = prs.map(x => {
    const cell = `${p.cellPrefix}${x.number}`;
    const g = goals[cell];
    return { pr: x.number, head: x.headRefOid, branch: x.headRefName ?? '', title: x.title ?? '', createdAt: x.createdAt ?? null, draft: x.isDraft === true,
      fail: w.failOf(x.number, x.headRefOid), writer: w.writerOf(cell), goal: g ? { status: String(g.status ?? '') } : null,
      adoptedHead: isAdopted(adopted, x.number, x.headRefOid), adoptions: (adopted[String(x.number)] ?? []).length };
  });
  const decisions = planOrphans(facts, p, w.body, w.bodyPolicy, now, w.authorActs);
  const ob = require('../owner-body/index.js') as typeof import('../owner-body/index.js');
  const ledger = join(stateRoot, p.ledger);
  mkdirSync(dirname(ledger), { recursive: true });
  const seen = new Set<string>();
  if (existsSync(ledger)) for (const l of readFileSync(ledger, 'utf8').split('\n')) { try { const r = JSON.parse(l) as { key?: string }; if (r.key) seen.add(r.key); } catch { /* torn */ } }
  const row = (x: OrphanDecision, extra: Record<string, unknown> = {}): void => {
    const key = `${x.kind}:${x.pr}@${x.head.slice(0, 12)}`;
    if (seen.has(key)) return;
    // r1d: a torn last line (a write cut short) never swallows this row — a newline first when the file does not end with one
    const torn = existsSync(ledger) && (() => { const t = readFileSync(ledger); return t.length > 0 && t[t.length - 1] !== 0x0a; })();
    appendFileSync(ledger, `${torn ? '\n' : ''}${JSON.stringify({ at: now.toISOString(), key, kind: x.kind, pr: x.pr, head: x.head, cell: x.cell, why: x.why, ...(x.resolved ? ob.resolvedBodyField(x.resolved) : {}), ...extra })}\n`);
    seen.add(key);
  };
  // no receiver acts → the stand-in row ⊕ OP card (retried until it went out) · the head is NOT adopted: the next tick judges it again
  // and adopts it once a receiver acts (r1)
  for (const x of decisions) {
    if (x.kind !== 'no-receiver' || !x.resolved) continue;
    ob.recordProxyRequest(stateRoot, ob.proxyRequestRow({ key: `orphan-fail:${x.pr}@${x.head.slice(0, 12)}`, door: 'orphan-fail-pr', resolved: x.resolved,
      ask: `#${x.pr} 리뷰 FAIL 수리(${x.cell}) — 작성 몸 끝남 · 받을 행동 몸 없음`, now }, w.bodyPolicy), w.bodyPolicy, w.proxyCard);
    row(x);
  }
  for (const x of decisions) if (x.kind === 'close-candidate') row(x);
  const adopts = decisions.filter(x => x.kind === 'adopt');
  const n = (k: string) => decisions.filter(x => x.kind === k).length;
  if (!adopts.length) return { status: 'ok', why: `orphan-adopt: adopt 0 · no-receiver ${n('no-receiver')} · close-candidate ${n('close-candidate')} · unmeasured ${n('unmeasured')}`, decisions };
  // r5 CORE scope (OP 결정): an adoption = one DSP supply row (the adoption ledger) ⊕ the adopted head. The conductor's own row, the PR
  // and its branch stay as they are — removing / archiving the conductor row and moving the push right is the EDGE cell
  // ORPHAN-ADOPT-ARCHIVE-ATOMIC (atomicity · crash recovery). The supply row is written first; the adopted mark only after it.
  for (const x of adopts) row(x, { supply: { cell: x.cell, pr: x.pr, head: x.head, receiver: x.resolved?.resolved_body ?? null } });
  for (const x of adopts) { const h = x.head.slice(0, 12); const l = (adopted[String(x.pr)] ??= []); if (!l.includes(h)) l.push(h); }
  writeJson(adoptedFile, adopted);
  return { status: 'ok', why: `orphan-adopt: adopt ${adopts.length} · no-receiver ${n('no-receiver')} · close-candidate ${n('close-candidate')} · unmeasured ${n('unmeasured')}`, decisions };
}

/** Live wiring (the DSP tick · HQ — the conductor ledger and the review ledger are the HQ's). */
export async function liveOrphanAdopt(stateRoot: string, now = new Date()): Promise<string> {
  const p = loadOrphanPolicy(undefined, stateRoot);
  const ob = await import('../owner-body/index.js');
  const bodyPolicy = ob.loadOwnerBodyPolicy();
  const { readOpenPrSnapshotFile } = await import('../gh-governor/open-pr-snapshot.js');
  const { createReviewIndex, loadReviewHoldPolicy } = await import('../../land-graph/review-hold.js');
  const { acceptReviewRecord } = await import('../resource-facts/index.js');
  const { getElanousConfigDir } = await import('../../elanous-config-dir.js');
  const { releaseBoards } = await import('../../release-loop/release-line.js');
  const { listChecklist } = await import('../../release-loop/checklist.js');
  const { readBoardPointer } = await import('../../ops-dashboard/current-version.js');
  const conductorDir = join(stateRoot, 'loop-agents', 'fleet-conductor');
  const fv = (() => { try { return loadReviewHoldPolicy().failVerdicts.map(v => v.toLowerCase()); } catch { return ['fail']; } })();
  const reviews = createReviewIndex(getElanousConfigDir(), r => acceptReviewRecord(r).ok);
  const writers = new Map<string, { seat: string; at: string }>();
  // r1: a board that cannot be read makes every writer «unknown» (held) — never «no writer»
  let boardsRead = true;
  let versions: string[] = [];
  try { versions = [...new Set([readBoardPointer(), ...releaseBoards(3)].filter((v): v is string => !!v))]; } catch { boardsRead = false; }
  if (!versions.length) boardsRead = false;
  for (const v of versions) {
    try { for (const i of listChecklist(v).items) if (i.id.startsWith(p.cellPrefix) && i.writer?.seat && !writers.has(i.id)) writers.set(i.id, { seat: i.writer.seat, at: i.writer.at }); }
    catch { boardsRead = false; }
  }
  // the author's body: a loop → the owner-body verdict (acts ⊕ ticks) · a seat (a hand tab) → a live pane / tab (the reader probe)
  const { readerLiveProbe } = await import('../mail-door/loop-liveness.js');
  const pane = readerLiveProbe(stateRoot, { now: () => now });
  const body = ob.liveOwnerBodyFacts(stateRoot, now, bodyPolicy);
  const r = runOrphanAdopt(stateRoot, {
    openPrs: () => { try { return readOpenPrSnapshotFile(stateRoot, { slug: null, cwd: process.cwd() })?.prs ?? null; } catch { return null; } },
    failOf: (pr, head) => {
      const rows = reviews(pr).filter(x => x.head === head);
      const last = rows.at(-1);
      return last && fv.includes(last.verdict.toLowerCase()) ? { at: last.at, verdict: last.verdict } : null;
    },
    writerOf: cell => (boardsRead ? writers.get(cell) ?? null : 'unknown'),
    conductorGoals: () => { try { return (JSON.parse(readFileSync(join(conductorDir, 'ledger.json'), 'utf8')) as { goals?: Record<string, { status?: string }> }).goals ?? {}; } catch { return null; } },
    body, bodyPolicy, proxyCard: ob.liveProxyCardPort(),
    authorActs: a => {
      if (body.act(a) !== 'not-a-loop') { const v = ob.bodyVerdictOf(a, body, bodyPolicy); return { acting: v.verdict === 'acting', why: v.why }; }
      return pane(a) ? { acting: true, why: `${a} 탭·패널 살아 있음` } : { acting: false, why: `${a} 탭·패널 없음` };
    },
  }, p, now);
  return `[orphan-adopt] ${r.status} · ${r.why}`;
}
