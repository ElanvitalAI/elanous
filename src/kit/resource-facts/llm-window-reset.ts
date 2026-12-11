// LLM-WINDOW-RESET-EVENT — a shared resource-facts kit (pure · PLUGIN-FIRST: no supervisor-path TS) (대표 12-10 «codex 가 또 리셋됐다 · 이런 이벤트가 감지되어 바로 반영되게») — the 연료관's reset sense.
// S: a subscription window (codex weekly · 5h · claude · agy pools) resets on its own clock; the usage snapshot carries its
//    `resetsAt`. 12-10 16:37 every codex account reset, yet the levels came back only when the 30-min fuel cadence or a TUI
//    happened to refresh the snapshot, and the L3 → L0 move then still waited out the level dwell (hysteresis for trends).
// C: nobody turned «the window opened again» into one event, and nobody woke up AT the reset time.
// Q: how does a reset reach the router, the hands and OP within a minute — without a new supervisor?
// A: two pure senses here, run inside the guardian supply organ's existing 연료관 tick (no new supervisor):
//    ① `resetWakeDue` — a known `resetsAt` passed (+ wake_after_sec) after the snapshot was taken → the pulse raises world
//       event `fuel-reset` (the pulse ticks every minute) → the 연료관 refreshes the snapshot now (precise wake; the 30-min
//       cadence stays the polling backup).
//    ② `detectWindowResets` — per account: the last observation's `resetsAt` passed and used % went down, or used % fell by
//       ≥ window_reset_recover_min_pct → ONE `llm.window.reset` event (account · provider · window · before/after used %).
//       A read failure (status ≠ ok · used unknown) is never a reset: the last observation holds.
//    The 연료관 then re-levels a reset account fresh (no dwell — a reset is a fact, like exhaustion), so the router's next
//    read routes it again by the pace rubric; the event is journaled, logged (`elanous logs --grep llm.window.reset`) and
//    told to OP in one bus line.
import type { UsageAccount, UsageSnapshot } from '../../guardian-agent/fuel.js';
import { USAGE_TO_PACK_PROVIDER } from '../../guardian-agent/fuel-phase.js';
import { ACP_BRAIN_PROVIDERS, acpAccountKey } from '../../statusline/sources/llm-usage.js';


export interface WindowObs { readonly used: number; readonly resetsAt: number | null; readonly at: number }
export interface WindowReset {
  readonly id: string; readonly provider: string; readonly account: string; readonly window: string | null;
  readonly beforeUsedPercent: number; readonly afterUsedPercent: number;
  readonly resetsAt: number | null; readonly why: 'reset-time-passed' | 'used-drop';
}
export interface WindowResetPolicy {
  /** used % must fall at least this much (percentage points) to count as a reset without a passed resetsAt. */
  readonly recoverMinPct: number;
  /** wake this long after a known resetsAt (the provider needs a moment to open the window). */
  readonly wakeAfterMs: number;
  /** while a refreshed snapshot still names the passed reset (the provider has not rolled the window yet), refresh again
   *  once the snapshot is this old — for as long as it stays so (that snapshot is known-wrong). */
  readonly retryMs: number;
}

/** Memory mark prefix of the last observation per account (guardian memory `sent` — survives pulses). */
export const WINDOW_OBS_MARK = 'llm-window-obs:';

/** The llm-state level id of a usage row: `<pack provider>:<account>` · an ACP pool = `<brain>:<acpAccountKey>` (fuel-phase). */
export const windowId = (u: Pick<UsageAccount, 'provider' | 'account'>): string =>
  (ACP_BRAIN_PROVIDERS as readonly string[]).includes(u.provider) ? `${u.provider}:${acpAccountKey(u.account)}` : `${USAGE_TO_PACK_PROVIDER[u.provider] ?? u.provider}:${u.account}`;

const known = (u: UsageAccount): u is UsageAccount & { usedPercent: number } =>
  u.status === 'ok' && typeof u.usedPercent === 'number' && Number.isFinite(u.usedPercent) && u.provider !== 'openrouter';
const resetOf = (u: UsageAccount): number | null => (typeof u.resetsAt === 'number' && Number.isFinite(u.resetsAt) ? u.resetsAt : null);

/** Pure: the accounts whose known reset time (+ wake) has passed since the snapshot was taken — the snapshot no longer
 *  tells the truth about them; refresh it now. Empty = nothing due (unknown reset times are never guessed). */
export function resetWakeDue(snap: UsageSnapshot | null, nowMs: number, pol: Pick<WindowResetPolicy, 'wakeAfterMs' | 'retryMs'>): string[] {
  if (!snap) return [];
  const out: string[] = [];
  for (const u of snap.accounts) {
    const r = resetOf(u);
    if (r === null || !known(u)) continue;
    const due = r + pol.wakeAfterMs;
    if (nowMs < due) continue;
    // the snapshot predates the reset — or it was refreshed after it but the provider still names the passed reset
    // (window not rolled yet, a known-wrong reading): refresh again every retryMs until the provider rolls it.
    if (snap.ts < due || nowMs - snap.ts >= pol.retryMs) out.push(windowId(u));
  }
  return out;
}

/** Pure: compare this pass's usage with the last observations. Returns the resets (each once — the next observation is
 *  the current one) and the observations to keep. An account with no readable fact keeps its last observation. */
export function detectWindowResets(prev: Readonly<Record<string, WindowObs>>, usage: readonly UsageAccount[] | null, nowMs: number, pol: WindowResetPolicy): { resets: WindowReset[]; next: Record<string, WindowObs> } {
  const next: Record<string, WindowObs> = { ...prev };
  const resets: WindowReset[] = [];
  for (const u of usage ?? []) {
    if (!known(u)) continue; // read failure / unknown used — never a reset, the last observation holds
    const id = windowId(u);
    const p = prev[id];
    const cur: WindowObs = { used: u.usedPercent, resetsAt: resetOf(u), at: nowMs };
    // an unchanged reading keeps the old observation (no memory write per pass)
    next[id] = p && p.used === cur.used && p.resetsAt === cur.resetsAt ? p : cur;
    if (!p) continue;
    const drop = p.used - u.usedPercent;
    // the reset time is consumed once: it counts only when the provider has rolled the window (names a later reset, or
    // none) — a provider still naming the passed reset with a small dip is noise, never a second event.
    // a provider that names a LATER reset after the passed one has rolled the window — a reset even when this reading's
    // used equals the last one (90 → 89 on the old reset, then 89 on the new); a reading with no reset time counts only
    // with a drop.
    const passed = p.resetsAt !== null && nowMs >= p.resetsAt;
    const timePassed = passed && (cur.resetsAt !== null ? cur.resetsAt > p.resetsAt! : drop > 0);
    const bigDrop = drop >= pol.recoverMinPct;
    if (!timePassed && !bigDrop) continue;
    resets.push({ id, provider: u.provider, account: u.account, window: (u as { window?: string }).window ?? null,
      beforeUsedPercent: p.used, afterUsedPercent: u.usedPercent, resetsAt: p.resetsAt, why: timePassed ? 'reset-time-passed' : 'used-drop' });
  }
  return { resets, next };
}

/** Marks ⇄ observations (JSON per account under WINDOW_OBS_MARK). A bad mark is dropped, never thrown. */
export function readWindowObs(sent: Readonly<Record<string, string>>): Record<string, WindowObs> {
  const out: Record<string, WindowObs> = {};
  for (const [k, v] of Object.entries(sent)) {
    if (!k.startsWith(WINDOW_OBS_MARK)) continue;
    try {
      const o = JSON.parse(v) as WindowObs;
      if (typeof o.used === 'number' && typeof o.at === 'number') out[k.slice(WINDOW_OBS_MARK.length)] = { used: o.used, resetsAt: typeof o.resetsAt === 'number' ? o.resetsAt : null, at: o.at };
    } catch { /* a bad mark is a missing one */ }
  }
  return out;
}

/** One OP line for the resets of a pass. */
export function resetLine(resets: readonly WindowReset[]): string {
  return `[수호자·연료관 · llm.window.reset] ${resets.map(r => `${r.id}${r.window ? `(${r.window})` : ''} 사용 ${r.beforeUsedPercent}% → ${r.afterUsedPercent}%`).join(' · ')}`
    + ' — 소진 표시 해제 · 라우터가 pace 루브릭대로 다시 쓴다 · 멈춘 손은 정식 재개 사다리로 복귀.';
}
