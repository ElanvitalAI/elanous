// KIT mail-route · block answer lookups E (runner status) and F (canonical board) — BLOCK-ANSWER-RUNNER-STATUS (대표 11-30 09:2x
// «BRD 가 3개가 블록인데 왜 OP 에게 안 갔나» · «원격 손들이 아직 해결 안 됨»).
//
// S: 11-30 00:0x BRD parked 4 cells on TC/JUD asking «the existing runner's owner · host/run/HEAD · raw output · receipt
//    coordinates» (ELANOUS-ENV-ROOTS · SMART-MERGE-APPEND-UNION-CORRUPT · JUD-LOOP-E4 · CLAUDE-SUBSCRIPTION-HANDS-E4) and remote
//    hands asked «which board owns this cell». 27 of 69 overnight ✋ had the same shape. The answers were all in ledgers: two PRs
//    had landed with GREEN receipts, one runner was a 45-hour-old draft, one WIP path no longer existed on any host.
// C: nobody owned «read the ledgers and say what the last runner was»: the table answered OP's blocks only, TC was itself busy.
// A: two pure lookups the block answer table (block-answer.ts patterns E · F) attaches to its answer. Evidence is gathered by the
//    live reader (block-answer-live.ts) from the run doctor's sources: open PRs naming the cell or named by a `pr:` ref · the
//    land ledger · RES PREGATE-GREEN receipts · the run ledger (`run:` refs) · the cell's writer.
// 세 얼굴: 관측 = the answer row text (block-answers.jsonl) carries the line and its paths / 판단 근거 = liveness by the pull
//   policy's own windows (writer.lease_min · door.open_pr_hold_min) / 수복과 인계 = live → the cell goes to the pool · none or
//   stale → the hand runs it (never a duplicate of a live runner).
import type { WriterState } from './block-answer.js';

export interface RunnerPr { readonly number: number; readonly branch: string; readonly updatedAt: string; readonly draft?: boolean }
export interface RunnerLanded { readonly pr: number; readonly at: string; readonly head: string }
export interface RunnerReceipt { readonly pr: number; readonly head: string; readonly host: string; readonly dir: string; readonly status: string; readonly atMs: number }
export interface RunnerRun { readonly runId: string; readonly lastAt: string; readonly terminal: string | null; readonly path: string }

/** Everything the run doctor's ledgers say about the work behind one block. */
export interface RunnerEvidence {
  readonly prs: readonly RunnerPr[];
  readonly landed: readonly RunnerLanded[];
  readonly receipts: readonly RunnerReceipt[];
  readonly runs: readonly RunnerRun[];
  /** The cell's writer when it is another seat than the blocked hand. */
  readonly writer?: { readonly seat: string; readonly at: string } | null;
}

export interface RunnerStatus { readonly state: WriterState; readonly line: string }

const ago = (iso: string | number, nowMs: number): string => {
  const t = typeof iso === 'number' ? iso : Date.parse(iso);
  if (!Number.isFinite(t)) return '?';
  const m = Math.max(0, Math.round((nowMs - t) / 60_000));
  return m < 120 ? `${m}분 전` : `${Math.round(m / 60)}시간 전`;
};
const fresh = (iso: string, nowMs: number, min: number): boolean => { const t = Date.parse(iso); return Number.isFinite(t) && nowMs - t <= min * 60_000; };

/**
 * The runner verdict of one block. Pure. live = a writer within the lease · an open PR updated within the door hold · a run
 * without a terminal row that moved within the lease. Otherwise the last runner's coordinates (stale) or «none».
 */
export function runnerStatus(ev: RunnerEvidence, nowMs: number, o: { readonly leaseMin: number; readonly prHoldMin: number }): RunnerStatus {
  const live: string[] = [];
  if (ev.writer && fresh(ev.writer.at, nowMs, o.leaseMin)) live.push(`writer ${ev.writer.seat}(${ago(ev.writer.at, nowMs)})`);
  for (const pr of ev.prs) if (fresh(pr.updatedAt, nowMs, o.prHoldMin)) live.push(`PR #${pr.number}(${pr.branch} · 갱신 ${ago(pr.updatedAt, nowMs)})`);
  for (const r of ev.runs) if (!r.terminal && fresh(r.lastAt, nowMs, o.leaseMin)) live.push(`런 ${r.runId}(${ago(r.lastAt, nowMs)} · ${r.path})`);
  const facts: string[] = [];
  for (const l of ev.landed) facts.push(`착지 #${l.pr}(head ${l.head.slice(0, 12)} · ${ago(l.at, nowMs)})`);
  for (const pr of ev.prs) if (!fresh(pr.updatedAt, nowMs, o.prHoldMin)) facts.push(`PR #${pr.number}${pr.draft ? ' draft' : ''}(${pr.branch} · 마지막 갱신 ${ago(pr.updatedAt, nowMs)} = 끝난 수행선)`);
  const latest = new Map<number, RunnerReceipt>();
  for (const r of ev.receipts) { const p = latest.get(r.pr); if (!p || p.atMs < r.atMs) latest.set(r.pr, r); }
  for (const r of [...latest.values()].sort((a, b) => a.pr - b.pr)) facts.push(`영수 #${r.pr} ${r.status}(host ${r.host} · head ${r.head.slice(0, 12)} · ${r.dir})`);
  for (const r of ev.runs) if (r.terminal || !fresh(r.lastAt, nowMs, o.leaseMin)) facts.push(`런 ${r.runId}(${r.terminal ?? '중단'} · ${ago(r.lastAt, nowMs)} · ${r.path})`);
  if (ev.writer && !fresh(ev.writer.at, nowMs, o.leaseMin)) facts.push(`writer ${ev.writer.seat}(${ago(ev.writer.at, nowMs)} · lease ${o.leaseMin}분 지남)`);
  if (live.length) return { state: 'live', line: `살아 있는 수행선: ${live.join(' · ')}${facts.length ? ` · 기록: ${facts.join(' · ')}` : ''}` };
  if (facts.length) return { state: 'stale', line: `살아 있는 수행선 없음 — 새로 실행 허용(재발사 아님) · 마지막 기록: ${facts.join(' · ')}` };
  return { state: 'none', line: '기존 수행선 없음 — 새로 실행 허용(재발사 아님) · 열린 PR · 런 원장 · 착지 원장 · PREGATE-GREEN 영수 · writer 모두 0' };
}

/** The canonical board answer (F). Pure: `active` = activeBoardVersion (HQ) · the cell as HQ's board holds it. */
export function boardCanonLine(input: { readonly active: string; readonly blockVersion: string; readonly cellId: string;
  readonly cell?: { readonly status: string; readonly owner?: string; readonly writer?: { readonly seat: string; readonly at: string } } | null }): string {
  const c = input.cell;
  const where = input.blockVersion === input.active ? `HQ ${input.active}` : `HQ ${input.blockVersion}(진행 판 ${input.active})`;
  if (!c) return `정본 판 = ${where} · ${input.cellId} 은 그 판에 없음`;
  return `정본 판 = ${where} · ${input.cellId} = ${c.status} · owner ${c.owner ?? '없음'} · writer ${c.writer?.seat ?? '없음'}`;
}

/** `pr:<n>` · `run:<id>` refs of a block (structured · anything else is ignored). Pure. */
export function blockRefIds(refs: readonly string[] | undefined): { readonly prs: number[]; readonly runs: string[] } {
  const prs: number[] = []; const runs: string[] = [];
  for (const r of refs ?? []) {
    const [k, ...rest] = r.split(':'); const v = rest.join(':').trim();
    if (k === 'pr' && /^\d+$/u.test(v)) prs.push(Number(v));
    else if (k === 'run' && /^[\w.-]+$/u.test(v)) runs.push(v);
  }
  return { prs: [...new Set(prs)], runs: [...new Set(runs)] };
}

/**
 * `eln work block` without --about (77% of blocks · QA retro 11-30 09): the topic from structure — another seat writes the cell
 * or an open PR names it → `policy.whenHeld` (the runner lookup answers it) · else `policy.otherwise`. A receipt / approval /
 * decision / hold kind is never inferred (B and the crown kinds keep their own rules). Pure.
 */
export function inferBlockAbout(input: { readonly kind: string; readonly about: string; readonly otherWriter: boolean; readonly cellPr: boolean },
  policy: { readonly kinds: ReadonlySet<string>; readonly whenHeld: string; readonly otherwise: string }): string {
  if (input.about) return input.about;
  if (!policy.kinds.has(input.kind.trim().toLowerCase())) return '';
  return input.otherWriter || input.cellPr ? policy.whenHeld : policy.otherwise;
}

/** `eln work who <cell>` — the one-line door (QA-WRITER-STATE-DOOR): the writer · lease age · PR/HEAD · last raw/receipt paths ⊕
 *  the verdict line and the successor rule. Pure over the evidence. */
export function workWhoLines(cell: string, version: string, ev: RunnerEvidence, status: RunnerStatus, nowMs: number, successor: string): string[] {
  const w = ev.writer ? `${ev.writer.seat}(${ago(ev.writer.at, nowMs)})` : '없음';
  const prs = ev.prs.map((p) => `#${p.number}${p.draft ? ' draft' : ''} ${p.branch}(갱신 ${ago(p.updatedAt, nowMs)})`).join(' · ') || '없음';
  const landed = ev.landed.map((l) => `#${l.pr} head ${l.head.slice(0, 12)}(${ago(l.at, nowMs)})`).join(' · ') || '없음';
  const receipts = ev.receipts.map((r) => `#${r.pr} ${r.status} ${r.host} head ${r.head.slice(0, 12)} ${r.dir}`).join(' · ') || '없음';
  const runs = ev.runs.map((r) => `${r.runId} ${r.terminal ?? '진행/중단'}(${ago(r.lastAt, nowMs)}) ${r.path}`).join(' · ') || '없음';
  return [`${cell} (${version}) — ${status.state === 'live' ? '수행선 살아 있음' : status.state === 'stale' ? '수행선 끝남(stale)' : '수행선 없음'}`,
    `  writer: ${w}`, `  열린 PR: ${prs}`, `  착지: ${landed}`, `  영수(PREGATE-GREEN): ${receipts}`, `  런: ${runs}`,
    `  → ${status.line}`, ...(status.state === 'live' ? [] : [`  → ${successor}`])];
}

/** The structured ref shapes `eln work block --ref` accepts. */
export const BLOCK_REF_SHAPE = /^(pr:\d+|run:[\w.-]+|cell:[A-Za-z0-9][A-Za-z0-9_-]*)$/u;
