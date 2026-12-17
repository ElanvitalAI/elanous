// Shared executor kind `yellow-hold.observe` (PLUGIN-FIRST-RATCHET · ELAN-GAP-JUDGE-BUTLER-34A0288CCDC72B03):
// Observes yellow cells, ownerless/expiring HOLDs, and capsule-scale candidates from an agent's home files and
// world ledgers (or injected snapshots), surfaces non-empty observation facts and closed-table choices so the
// brain's table is never blind during a throughput breach, and executes stored brain picks through shared doors.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeGraphOrganFile, type GraphOrganChoice, type GraphOrganFile } from '../../kit/elan-resident/contract.js';
import { takePulseElanPicks } from '../../kit/elan-resident/pulse.js';

export const YELLOW_HOLD_ORGAN_ID = 'yellow-hold-observer';
export const YELLOW_HOLD_ORGAN_FILE = 'organs/yellow-hold-observer.json';
const MAX_TABLE_CHOICES = 8; // not-policy: prompt display cap so brain prompt stays compact

export interface YellowQueueRowLike {
  readonly cell?: string;
  readonly reason?: string;
  readonly why?: string;
  readonly pr?: number;
  readonly head?: string;
  readonly evidenceCommandPresent?: boolean;
}

export interface YellowTickSnapshot {
  readonly at?: string;
  readonly kpi?: Readonly<Record<string, unknown>>;
  readonly queue?: readonly YellowQueueRowLike[];
  readonly scaleQueue?: readonly YellowQueueRowLike[];
  readonly notSigned?: ReadonlyArray<{ readonly cell: string; readonly why: string }>;
  readonly signRefused?: ReadonlyArray<{ readonly cell: string; readonly why: string }>;
  readonly capsuleEvidence?: { readonly candidates?: number; readonly withCommand?: number; readonly blocked?: number };
}

export interface YellowCellLike {
  readonly id: string;
  readonly status?: string;
  readonly owner?: string;
  readonly evidence?: string;
  readonly doneCriterion?: string;
}

export interface HoldLike {
  readonly id: string;
  readonly state: string;
  readonly owner?: string;
  readonly cells: readonly string[];
  readonly reason?: string;
  readonly expiresAt: string;
}

export interface YellowHoldDoors {
  liftHold?(id: string, reason: string): boolean | Promise<boolean>;
  post?(key: string, to: string, body: string, kind: 'request' | 'info' | 'status'): number | string | null;
  enqueueScale?(cell: string): boolean;
  appendCellNote?(cell: string, note: string): boolean;
  onScan?(summary: { readonly yellowCount: number; readonly ownerlessHoldIds: readonly string[]; readonly scaleTargetCells: readonly string[] }): boolean;
}

export interface ObserveYellowHoldOpts {
  readonly agentId: string;
  readonly graph?: string;
  readonly supervisor?: string;
  readonly stateRoot: string;
  /** ELAN-BRAIN-RESULT-WIRING: the picks the shared door took for this tick (absent = take them here) */
  readonly picks?: readonly import('../runtime-types.js').PlannedAction[];
  readonly home: string;
  readonly now: Date;
  readonly maxAgeMin: number;
  readonly lastTick?: YellowTickSnapshot | null;
  readonly lastScale?: { readonly queued?: number; readonly capsules?: number; readonly executed?: number; readonly signed?: number; readonly failed?: number } | null;
  readonly holds?: readonly HoldLike[];
  readonly yellowCells?: readonly YellowCellLike[];
  readonly doors?: YellowHoldDoors;
  readonly writeFile?: boolean;
}

export interface ObserveYellowHoldResult {
  readonly organ: GraphOrganFile;
  readonly summary: {
    readonly yellowCount: number;
    readonly ownerlessHoldCount: number;
    readonly expiredHoldCount: number;
    readonly scaleTargetCount: number;
    readonly executedPicks: number;
  };
}

function readJsonFile<T>(path: string): T | null {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as T : null; } catch { return null; }
}

const isOwnerless = (owner: string | undefined): boolean => {
  const s = (owner ?? '').trim().toLowerCase();
  return !s || s === '-' || s === 'none' || s === 'unknown' || s === 'unassigned';
};

function loadDefaultHolds(stateRoot: string, home: string, now: Date): readonly HoldLike[] {
  const fixture = readJsonFile<readonly HoldLike[]>(join(home, 'holds.json'));
  if (Array.isArray(fixture)) return fixture;
  try {
    const ledgerPath = join(stateRoot, 'hold-ledger', 'events.jsonl');
    if (!existsSync(ledgerPath)) return [];
    const { readHolds } = require('../../hold-ledger/hold-ledger.js') as typeof import('../../hold-ledger/hold-ledger.js');
    return readHolds(stateRoot, now);
  } catch { return []; }
}

function loadDefaultYellowCells(stateRoot: string, home: string): readonly YellowCellLike[] {
  const fixture = readJsonFile<readonly YellowCellLike[]>(join(home, 'yellow-cells.json'));
  if (Array.isArray(fixture)) return fixture;
  try {
    if (process.env.ELANOUS_STATE_DIR !== stateRoot) return [];
    if (!existsSync(join(stateRoot, 'release', 'features.sqlite'))) return [];
    const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
    const { activeBoardVersion } = require('../../ops-dashboard/current-version.js') as typeof import('../../ops-dashboard/current-version.js');
    return listChecklist(activeBoardVersion()).items.filter(c => c.status === 'yellow');
  } catch { return []; }
}

function liveDefaultDoors(stateRoot: string, actor: string, supervisor: string): YellowHoldDoors {
  return {
    liftHold(id, reason) {
      try {
        const ledgerPath = join(stateRoot, 'hold-ledger', 'events.jsonl');
        if (!existsSync(ledgerPath)) return false;
        const { liftHold } = require('../../hold-ledger/hold-ledger.js') as typeof import('../../hold-ledger/hold-ledger.js');
        liftHold(stateRoot, id, { by: actor, reason });
        return true;
      } catch { return false; }
    },
    post(key, to, body, kind) {
      try {
        const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        const { appendOnce } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
        const store = m.openMsgStore(m.defaultMsgStorePath());
        try {
          const w = appendOnce(store, key, () => ({ from: actor, to: to || supervisor, kind, intent: kind === 'request' ? 'decision' : 'info', refs: [key], body }));
          return w.fresh ? w.mail.id : 0;
        } finally { store.close(); }
      } catch { return null; }
    },
  };
}

function pushChoice(choices: GraphOrganChoice[], seen: Set<string>, choice: GraphOrganChoice): void {
  if (choices.length >= MAX_TABLE_CHOICES) return;
  const key = `${choice.action}:${choice.target}`;
  if (seen.has(key)) return;
  seen.add(key);
  choices.push(choice);
}

/** Shared observer & pick executor for yellow cells, ownerless HOLDs, and capsule-scale candidates. */
export async function observeYellowHold(o: ObserveYellowHoldOpts): Promise<ObserveYellowHoldResult> {
  const nowMs = o.now.getTime();
  const at = o.now.toISOString();
  const supervisor = o.supervisor ?? 'OP';
  const tick = o.lastTick !== undefined ? o.lastTick : readJsonFile<YellowTickSnapshot>(join(o.home, 'last-tick.json'));
  const scale = o.lastScale !== undefined ? o.lastScale : readJsonFile<ObserveYellowHoldOpts['lastScale']>(join(o.home, 'last-scale.json'));
  const holds = (o.holds ?? loadDefaultHolds(o.stateRoot, o.home, o.now)).filter(h => h.state === 'active');
  const boardYellow = o.yellowCells ?? loadDefaultYellowCells(o.stateRoot, o.home);
  const doors = o.doors ?? liveDefaultDoors(o.stateRoot, o.agentId.toUpperCase(), supervisor);

  const queueRows = (tick?.queue ?? []).filter(r => !!r.cell);
  const scaleRows = (tick?.scaleQueue ?? []).filter(r => !!r.cell);
  const notSigned = tick?.notSigned ?? [];
  const signRefused = tick?.signRefused ?? [];

  const knownCells = new Map<string, { cell: string; reason: string; why: string }>();
  for (const c of boardYellow) {
    if (c.status && c.status !== 'yellow') continue;
    knownCells.set(c.id, { cell: c.id, reason: 'yellow', why: c.doneCriterion?.slice(0, 80) ?? '노랑 칸' });
  }
  for (const q of queueRows) {
    if (q.cell) knownCells.set(q.cell, { cell: q.cell, reason: q.reason ?? 'queued', why: q.why ?? q.reason ?? '' });
  }
  for (const ns of notSigned) {
    if (!knownCells.has(ns.cell)) knownCells.set(ns.cell, { cell: ns.cell, reason: 'not-signed', why: ns.why });
  }
  for (const sr of signRefused) {
    if (!knownCells.has(sr.cell)) knownCells.set(sr.cell, { cell: sr.cell, reason: 'refused', why: sr.why });
  }

  const queuedIds = new Set(queueRows.map(q => q.cell!));
  const unindexed = boardYellow.filter(c => (!c.status || c.status === 'yellow') && !queuedIds.has(c.id));
  const ownerlessHolds = holds.filter(h => isOwnerless(h.owner));
  const expiredHolds = holds.filter(h => { const exp = Date.parse(h.expiresAt); return Number.isFinite(exp) && exp <= nowMs; });
  const heldCellIds = new Set(holds.flatMap(h => h.cells));
  const ownedBlockingHolds = holds.filter(h => !isOwnerless(h.owner) && h.cells.some(c => knownCells.has(c)));

  const scaleTargets = scaleRows.length > 0
    ? scaleRows
    : queueRows.filter(q => q.reason === 'sign' || q.reason === 'signable' || q.reason === 'security' || (q.reason === 'missing' && q.evidenceCommandPresent === true));

  const signableCount = queueRows.filter(q => q.reason === 'sign' || q.reason === 'signable').length;
  const missingCount = queueRows.filter(q => q.reason === 'missing').length;
  const heldCount = new Set([...queueRows.filter(q => q.reason === 'held').map(q => q.cell!), ...[...knownCells.keys()].filter(c => heldCellIds.has(c))]).size;
  const yellowCount = knownCells.size;

  // Execute any pending picks stored by runPulseElan on the previous tick.
  const acted: Array<{ target: string; ok: boolean; line: string }> = [];
  const pickResults: Record<string, { ok: boolean; line: string }> = {};
  // ELAN-BRAIN-RESULT-WIRING: the shared door hands over the picks it took once · a direct call takes its own
  const pendingPicks = o.picks ?? takePulseElanPicks(o.stateRoot, o.agentId, nowMs, o.maxAgeMin);
  for (const pick of pendingPicks) {
    const key = `${pick.action}:${pick.target}`;
    let ok = false;
    let line = '지원 포트 없음';
    try {
      if (pick.action === YELLOW_HOLD_ORGAN_ID) {
        const scanned = doors.onScan?.({ yellowCount, ownerlessHoldIds: ownerlessHolds.map(h => h.id), scaleTargetCells: scaleTargets.map(s => s.cell!) }) ?? true;
        if (pick.target.startsWith('hold:')) {
          const hid = pick.target.slice('hold:'.length);
          const lifted = ownerlessHolds.some(h => h.id === hid) ? await doors.liftHold?.(hid, pick.why) : undefined;
          if (lifted) { ok = true; line = `주인 없는 HOLD ${hid} 해제 및 재관측 완료`; }
        } else if (pick.target.startsWith('cell:')) {
          const cid = pick.target.slice('cell:'.length);
          const enq = doors.enqueueScale?.(cid);
          if (enq) { ok = true; line = `노랑 칸 ${cid} capsule-scale 대상 상정 완료`; }
        }
        if (!ok && scanned) { ok = true; line = `노랑 칸 ${yellowCount} · 주인 없는 HOLD ${ownerlessHolds.length} · scale 대상 ${scaleTargets.length} 관측/정리`; }
      } else if (pick.action === 'hold-lift' && pick.target.startsWith('hold:')) {
        const hid = pick.target.slice('hold:'.length);
        ok = Boolean(await doors.liftHold?.(hid, pick.why));
        line = ok ? `HOLD ${hid} 해제 완료` : `HOLD ${hid} 해제 포트 없음`;
      } else if (pick.action === 'escalate-l0') {
        const id = doors.post?.(`yellow-hold-esc:${pick.target}:${at.slice(0, 13)}`, supervisor, `[${o.agentId.toUpperCase()} · yellow-hold-observer] ${pick.target}: ${pick.why}`, 'request');
        ok = id !== null && id !== undefined;
        line = ok ? `${supervisor} 올림 완료` : `${supervisor} 올림 실패`;
      } else if (pick.action === 'mail') {
        const [to, ...rest] = pick.target.split(':');
        const id = doors.post?.(`yellow-hold-mail:${pick.target}:${at.slice(0, 13)}`, to || supervisor, `[${o.agentId.toUpperCase()}] ${rest.join(':') || pick.target}: ${pick.why}`, 'request');
        ok = id !== null && id !== undefined;
        line = ok ? `${to} 요청 발송 완료` : `${to} 요청 발송 실패`;
      } else if (pick.action === 'capsule-scale' && pick.target.startsWith('cell:')) {
        const cid = pick.target.slice('cell:'.length);
        ok = Boolean(doors.enqueueScale?.(cid));
        line = ok ? `capsule-scale 대상 ${cid} 투입` : `capsule-scale 투입 보류`;
      } else if (pick.action === 'cell-note' && pick.target.startsWith('cell:')) {
        const cid = pick.target.slice('cell:'.length);
        ok = Boolean(doors.appendCellNote?.(cid, pick.why));
        line = ok ? `${cid} 근거 보완 완료` : `${cid} 근거 보완 포트 없음`;
      }
    } catch (err) {
      ok = false;
      line = `실행 실패: ${err instanceof Error ? err.message : String(err)}`.slice(0, 160);
    }
    pickResults[key] = { ok, line };
    if (ok) acted.push({ target: pick.target, ok: true, line });
  }

  // Build non-empty observation lines and closed choice table entries.
  const emptyScaleReasons: string[] = [];
  if (heldCount > 0) emptyScaleReasons.push(`HOLD 묶임 ${heldCount}`);
  if (tick?.capsuleEvidence?.blocked) emptyScaleReasons.push(`증거명령 누락 ${tick.capsuleEvidence.blocked}`);
  if (unindexed.length > 0) emptyScaleReasons.push(`대기열 미상정 ${unindexed.length}`);
  if (scale?.queued) emptyScaleReasons.push(`scale 큐 ${scale.queued}`);
  if (!emptyScaleReasons.length) emptyScaleReasons.push(yellowCount === 0 ? '노랑 대기열 비어 있음(공급 대기)' : 'merged PR/증거 미충족');

  const facts: string[] = [
    `노랑 칸 ${yellowCount}건 (서명대기 ${signableCount} · 증거대기 ${missingCount} · HOLD묶임 ${heldCount} · 미상정 ${unindexed.length})${yellowCount ? `: ${[...knownCells.keys()].slice(0, 3).join(', ')}` : ''}`,
    `HOLD ${holds.length}건 (주인 없는 HOLD ${ownerlessHolds.length}건 · 만료 대기 ${expiredHolds.length}건)${ownerlessHolds.length ? `: ${ownerlessHolds.slice(0, 3).map(h => `${h.id}[${h.cells.join(',')}]`).join(' · ')}` : ''}`,
    `capsule-scale 대상 ${scaleTargets.length}건${scaleTargets.length ? `: ${scaleTargets.slice(0, 3).map(s => s.cell).join(', ')}` : ` (${emptyScaleReasons.join(' · ')})`}`,
  ];

  const choices: GraphOrganChoice[] = [];
  const seenChoices = new Set<string>();
  const primaryFocus = ownerlessHolds[0]
    ? `hold:${ownerlessHolds[0].id}`
    : scaleTargets[0]?.cell
      ? `cell:${scaleTargets[0].cell}`
      : unindexed[0]
        ? `cell:${unindexed[0].id}`
        : yellowCount > 0
          ? `cell:${[...knownCells.keys()][0]!}`
          : 'board:yellow-hold';

  pushChoice(choices, seenChoices, {
    action: YELLOW_HOLD_ORGAN_ID,
    target: primaryFocus,
    why: `노랑 칸 ${yellowCount} · 주인 없는 HOLD ${ownerlessHolds.length} · capsule-scale 대상 ${scaleTargets.length} 관측·조치`,
  });
  for (const h of ownerlessHolds.slice(0, 2)) {
    pushChoice(choices, seenChoices, { action: 'hold-lift', target: `hold:${h.id}`, why: `주인 없는 HOLD ${h.id} (${h.cells.join(',') || '범위 없음'}) 해제해 노랑 칸 진행` });
    pushChoice(choices, seenChoices, { action: 'escalate-l0', target: `hold:${h.id}`, why: `주인 없는 HOLD ${h.id} 정리 ${supervisor} 결정 요청` });
  }
  for (const h of ownedBlockingHolds.slice(0, 2)) {
    pushChoice(choices, seenChoices, { action: 'mail', target: `${h.owner}:hold:${h.id}`, why: `HOLD ${h.id} 주인 ${h.owner}에게 좁히기/해제 요청` });
  }
  for (const s of scaleTargets.slice(0, 2)) {
    pushChoice(choices, seenChoices, { action: 'capsule-scale', target: `cell:${s.cell}`, why: `greens_per_hour 해소 — ${s.why ?? s.reason ?? 'capsule-scale 후보'}` });
  }
  for (const u of unindexed.slice(0, 2)) {
    pushChoice(choices, seenChoices, { action: 'cell-note', target: `cell:${u.id}`, why: `대기열 미상정 노랑 칸 ${u.id} 증거/PR 보완` });
  }
  if (choices.length === 1) {
    pushChoice(choices, seenChoices, { action: 'escalate-l0', target: 'board:empty-supply', why: `노랑 칸 0·주인 없는 HOLD 0·scale 대상 0 — 판정 공급 부족 ${supervisor} 보고` });
  }

  const declined = acted.length > 0
    ? null
    : `관측 완료(노랑 칸 ${yellowCount} · 주인 없는 HOLD ${ownerlessHolds.length} · scale 대상 ${scaleTargets.length} · 후보 ${choices.length}개 적재)`;

  const organ: GraphOrganFile = {
    at,
    graph: o.graph ?? o.agentId,
    acted,
    declined,
    facts,
    choices,
    ...(Object.keys(pickResults).length ? { pickResults } : {}),
  };
  if (o.writeFile !== false) writeGraphOrganFile(o.home, YELLOW_HOLD_ORGAN_FILE, organ);

  return {
    organ,
    summary: {
      yellowCount,
      ownerlessHoldCount: ownerlessHolds.length,
      expiredHoldCount: expiredHolds.length,
      scaleTargetCount: scaleTargets.length,
      executedPicks: acted.length,
    },
  };
}
