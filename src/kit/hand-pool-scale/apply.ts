// HAND-POOL-LEDGER-SCALE — apply one tick's plan through injected doors (the live doors are in live.ts · the sims pass fakes
// for the outside only: the seat door, els close, the first-turn readback, the mail store, the clock). Every effect is a
// fed-state row through `record`; a row that fails to write is named in the result lines (never silent).
import type { Fact } from '../../fed-state/ledger.js';
import { HAND_POOL_SOURCE, lastIncidentAt, openedHands, type OpenedHand, type PoolTick } from './index.js';

export interface HandPoolDoors {
  /** Did the hand take its first turn since it was opened? true · false · undefined = unknown (never closes on unknown). */
  firstTurn(o: OpenedHand): boolean | undefined;
  /** Open up to `count` hands (the burst seat door): the exact pane ids and seats it opened, plus a note when fewer. */
  open(count: number, now: Date): Promise<{ units: ReadonlyArray<{ id: string; host?: string; provider?: string }>; note?: string }>;
  /** Close one pane by its exact id (throws on failure). */
  close(pane: string): Promise<void>;
  /** The live pane id of a seat (els) when the ledger does not know it · undefined = unknown. */
  paneOf(seat: string): Promise<string | undefined>;
  /** One incident mail from the guardian; returns its id. */
  postIncident(to: string, body: string): number | string;
  /** Append one ledger row; false = not written. */
  record(fact: Fact): boolean;
}

const short = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 120);

/** Apply the plan (live stage). Returns one line per action (also in the snapshot). */
export async function applyHandPoolPlan(tick: PoolTick, doors: HandPoolDoors, opts: { now?: number } = {}): Promise<string[]> {
  const now = opts.now ?? Date.now();
  const at = new Date(now).toISOString();
  const lines: string[] = [];
  const rec = (f: Omit<Fact, 'ts'>) => {
    let ok = false;
    try { ok = doors.record({ ...f, ts: at, source: HAND_POOL_SOURCE } as Fact); } catch { ok = false; }
    if (!ok) lines.push(`기록 실패: hand ${f.state} ${f.seat ?? ''} ${f.ref ?? ''} — 원장에 없음(다음 틱이 같은 판단을 다시 한다)`);
    return ok;
  };
  // ① first-turn readback (the #40819 rule · the same readback_min): no `work next` row since the open → close ⊕ quarantine.
  for (const o of tick.plan.firstTurnCheck) {
    let pulled: boolean | undefined;
    try { pulled = doors.firstTurn(o); } catch { pulled = undefined; }
    if (pulled !== false) continue;
    rec({ type: 'hand', seat: o.seat, state: 'first-turn-failed', ref: o.pane });
    try { await doors.close(o.pane); rec({ type: 'hand', seat: o.seat, state: 'closed', ref: o.pane, result: 'first-turn-failed' }); lines.push(`격리 ${o.seat}: 첫 턴 없음 ${tick.policy.readbackMin}분 — 닫음 · ${tick.policy.quarantineH}h 격리`); }
    catch (e) { lines.push(`격리 ${o.seat}: 첫 턴 없음 — 닫기 실패 ${short(e)}`); }
  }
  // ② up through the seat door.
  if (tick.plan.up > 0) {
    try {
      const r = await doors.open(tick.plan.up, new Date(now));
      for (const u of r.units.slice(0, tick.plan.up)) {
        const seat = (u.host ?? '').toUpperCase();
        // HAND-BUDGET-PER-PROVIDER-COST: the provider the door launched it on (the day budget prices it) — unknown = not written.
        rec({ type: 'hand', seat, state: 'opened', ref: u.id, ...(u.provider ? { provider: u.provider } : {}) });
        // A quarantined name the door picked again: close it at once (the door has no exclude list — FU HAND-POOL-DOOR-EXCLUDE).
        if (tick.plan.quarantined.includes(seat)) {
          try { await doors.close(u.id); rec({ type: 'hand', seat, state: 'closed', ref: u.id, result: 'quarantined' }); lines.push(`늘림: 격리 손 ${seat} 다시 열림 — 바로 닫음`); }
          catch (e) { lines.push(`늘림: 격리 손 ${seat} 다시 열림 — 닫기 실패 ${short(e)}`); }
          continue;
        }
        lines.push(`늘림 ${seat} (${u.id})`);
      }
      if (r.note) lines.push(`늘림: ${r.note}`);
      if (!r.units.length) lines.push(`늘림 0/${tick.plan.up}${r.note ? '' : ' — 문이 아무것도 열지 않음'}`);
    } catch (e) { lines.push(`늘림 실패: ${short(e)}`); }
  }
  // ③ close (low use · the ritual's released row already seen).
  if (tick.plan.close.length) {
    const opened = openedHands(tick.facts);
    for (const seat of tick.plan.close) {
      let pane = [...opened].reverse().find((o) => o.seat === seat && o.closedAt === undefined)?.pane || undefined;
      if (!pane) { try { pane = await doors.paneOf(seat); } catch { pane = undefined; } }
      if (!pane) { lines.push(`닫기 ${seat}: 탭 id 모름 — 건너뜀`); continue; }
      try { await doors.close(pane); rec({ type: 'hand', seat, state: 'closed', ref: pane, result: 'low-use' }); lines.push(`닫기 ${seat} (${pane}) — 저가동 · 반납 의식 뒤`); }
      catch (e) { lines.push(`닫기 ${seat}: ${short(e)}`); }
    }
  }
  // Working-without-cell feeds the stall ladder. Multi-writer incidents still go to the coordinator.
  const last = lastIncidentAt(tick.facts);
  for (const a of tick.usage.anomalies.filter((x) => (x.rule === 'working-without-cell' || (x.to && x.to !== '?')) && now - (last.get(x.key) ?? 0) >= tick.policy.incidentEveryMin * 60_000)) {
    try {
      if (a.rule === 'working-without-cell') {
        if (rec({ type: 'hand', seat: a.hands[0] ?? '', state: 'incident', kind: a.rule, ref: a.key, result: new Date(a.since ?? now).toISOString() }))
          lines.push(`Stall reported: ${a.hands[0]} is working without a claimed cell`);
        continue;
      }
      const id = doors.postIncident(a.to, `[수호자 · 손 풀] ${a.rule}: ${a.why} (eln seat pool)`);
      rec({ type: 'hand', seat: a.hands[0] ?? '', ...(a.cell ? { cell: a.cell } : {}), state: 'incident', ref: a.key, to: a.to, kind: a.rule });
      lines.push(`사건 #${id} → ${a.to}: ${a.rule}${a.cell ? ` ${a.cell}` : ''}`);
    } catch (e) { lines.push(`사건 ${a.rule} → ${a.to}: ${short(e)}`); }
  }
  return lines;
}
