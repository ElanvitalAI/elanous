// kit/op-mandate/nexus-watch — revival R1 on the HQ nexus (cell ESCALATION-LADDER-FIELD-FIRST · graphs/policies/op-mandate.yaml revival).
//
// S: direction 12-09 09:5x «the final OP is kept alive by the HQ nexus» — the nexus only has to keep OP alive; OP's own tick then
//    revives COS, the guardian and the rest (R2–R4 · scene op/chaos-kong-revival · chaos.extinction.*).
// C: #44532 shipped nexusWatch as a pure function and a scene only: no running process looked at OP's tick, so an OP organ that
//    stopped was noticed by nobody (inc-1119-op-signal-stopped).
// Q: one sweep on the process that already stays up (the nexus daemon · its 5-min schedule sweep) that reads OP's tick freshness,
//    restarts OP through the mandate's nexus door, and hands off to the Director when restarts do not bring it back?
// A: per sweep: OP's think ledger (op_think · its mtime = OP alive) fresh → forget the episode. Stale → nexusWatch(age, restarts):
//    restart = run the nexus door once per revival.tick_every_min (a 5-min sweep must not burn nexus_attempts in 10 minutes) ·
//    fallback = ONE mail to revival.fallback (the Director) per episode. Hosts that do not run the OP organ (revival.op_trigger not
//    registered live) are skipped — the watch never starts an organ that was not installed there.
//
// 세 얼굴: 관측 = <state>/elan/organs/op/nexus-watch.jsonl (one row per act) ⊕ nexus-watch.json (episode state) /
//          판단 근거 = op-mandate.yaml revival (op_stale_min · nexus_attempts · tick_every_min · nexus_door · fallback) /
//          수복과 인계 = the nexus door (restart) → the Director mail (fallback) — never a human card.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { opKnobs } from '../op-decide/knobs.js';
import { loadMandate, nexusWatch, type Mandate } from './index.js';

export interface OpWatchState { readonly staleSince: string | null; readonly restarts: number; readonly lastRestartAt: string | null; readonly fallbackAt: string | null }
const EMPTY: OpWatchState = { staleSince: null, restarts: 0, lastRestartAt: null, fallbackAt: null };
export interface OpWatchPorts {
  readonly now: Date;
  /** minutes since OP's think ledger was written (null = never) */
  opTickAgeMin(): number | null;
  /** the OP organ runs on this host (revival.op_trigger registered live) */
  installed(): boolean;
  restart(argv: readonly string[]): Promise<{ ok: boolean; line: string }>;
  handOff(to: string, body: string): Promise<string | null>;
  readState(): OpWatchState;
  writeState(s: OpWatchState): void;
  ledger(row: Record<string, unknown>): void;
}
export type OpWatchStatus = 'not-installed' | 'ok' | 'recovered' | 'stale' | 'restarted' | 'fallback' | 'unknown';
export interface OpWatchResult { readonly status: OpWatchStatus; readonly line: string }

// 출처: one minute in ms (a time unit, not a tuning bound)
const MIN = 60_000;

/** One sweep. Never throws (a failing port is a line, not a crash of the nexus timer). */
export async function runOpRevivalWatch(m: Mandate, p: OpWatchPorts): Promise<OpWatchResult> {
  try {
    if (!p.installed()) return { status: 'not-installed', line: `${m.revival.op_trigger ?? 'the OP trigger'} not registered live on this host` };
    const age = p.opTickAgeMin();
    const st = p.readState();
    const at = p.now.toISOString(); const nowMs = p.now.getTime();
    const w = nexusWatch(age, st.restarts, m);
    if (w.act === 'none') {
      if (!st.staleSince) return { status: 'ok', line: `OP tick ${Math.round(age!)}m ago` };
      p.writeState(EMPTY);
      p.ledger({ at, act: 'recovered', staleSince: st.staleSince, restarts: st.restarts, ageMin: Math.round(age!) });
      return { status: 'recovered', line: `OP tick ${Math.round(age!)}m ago · stale since ${st.staleSince} recovered after ${st.restarts} restart(s)` };
    }
    const staleSince = st.staleSince ?? at;
    const ago = age === null ? 'never ticked' : `last tick ${Math.round(age)}m ago`;
    if (w.act === 'restart') {
      if (st.lastRestartAt && nowMs - Date.parse(st.lastRestartAt) < m.revival.tick_every_min * MIN) {
        if (!st.staleSince) p.writeState({ ...st, staleSince });
        return { status: 'stale', line: `OP ${ago} · restart ${st.restarts}/${m.revival.nexus_attempts} at ${st.lastRestartAt} — waiting one CEO tick` };
      }
      const next: OpWatchState = { ...st, staleSince, restarts: st.restarts + 1, lastRestartAt: at };
      p.writeState(next); // the mark first: a restart that hangs is not repeated by the next sweep inside the window
      let r: { ok: boolean; line: string };
      try { r = await p.restart(w.argv); } catch (e) { r = { ok: false, line: `restart failed — ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}` }; }
      p.ledger({ at, act: 'restart', attempt: next.restarts, argv: w.argv, ok: r.ok, out: r.line, ageMin: age === null ? null : Math.round(age) });
      return { status: 'restarted', line: `OP ${ago} · restart ${next.restarts}/${m.revival.nexus_attempts} (${w.argv.join(' ')} · ${r.line})` };
    }
    // fallback: restarts did not bring OP back → the Director, once per episode
    if (st.fallbackAt) return { status: 'stale', line: `OP ${ago} · handed off to ${w.to} at ${st.fallbackAt}` };
    const body = `[NEXUS · OP 부활 실패 → Director 승계] OP 기관 틱(${m.op_think ?? 'ceo-ticks'}) ${ago} · 넥서스 재기동 ${st.restarts}회(${m.revival.nexus_door.join(' ')})로 돌아오지 않음 (stale since ${staleSince}). Director 가 OP 를 대행하고 ${m.revival.op_trigger ?? 'OP'} 트리거·설치본을 확인한다. 돌아오면 이 사건은 다음 넥서스 sweep 이 recovered 로 닫는다.`;
    const id = await p.handOff(w.to!, body);
    p.writeState({ ...st, staleSince, fallbackAt: id !== null ? at : null });
    p.ledger({ at, act: 'fallback', to: w.to, mail: id, restarts: st.restarts, ageMin: age === null ? null : Math.round(age) });
    return { status: 'fallback', line: `OP ${ago} · ${st.restarts} restart(s) failed · handed off to ${w.to}${id ? ` (${id})` : ' (mail failed — next sweep retries)'}` };
  } catch (e) {
    return { status: 'unknown', line: `op revival watch failed — ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` };
  }
}

// ── live ports (the nexus 5-min sweep · src/nexus/index.ts next to the trigger clock) ─────────────────────────────────────────
export const opWatchDir = (stateRoot: string): string => join(stateRoot, 'elan', 'organs', 'op');

export async function sweepOpRevival(o: { stateRoot: string; spawn(command: string): Promise<{ code: number; error?: string }>; now?: Date }): Promise<OpWatchResult> {
  let m: Mandate;
  try { m = loadMandate(undefined, opKnobs(o.stateRoot)); } catch (e) { return { status: 'unknown', line: `op-mandate unreadable — ${e instanceof Error ? e.message : String(e)}` }; }
  const now = o.now ?? new Date();
  const dir = opWatchDir(o.stateRoot);
  const statePath = join(dir, 'nexus-watch.json');
  const ticks = join(o.stateRoot, m.op_think ?? 'elan/organs/op/ceo-ticks.jsonl');
  return runOpRevivalWatch(m, {
    now,
    opTickAgeMin: () => (existsSync(ticks) ? (now.getTime() - statSync(ticks).mtimeMs) / MIN : null),
    installed: () => {
      const db = join(o.stateRoot, 'graph-trigger-registry.db');
      if (!existsSync(db)) return false;
      try {
        const reg = require('../../loops/trigger-registry.js') as typeof import('../../loops/trigger-registry.js');
        const h = reg.openTriggerRegistry(o.stateRoot);
        try { return !!m.revival.op_trigger && reg.listLiveTriggers(h).some(t => t.graphId === m.revival.op_trigger); } finally { h.close(); }
      } catch { return false; }
    },
    restart: async (argv) => {
      const { installedBin } = await import('../../instance/cli-bin.js');
      const r = await o.spawn([installedBin('elanous'), ...argv, '--state-root', o.stateRoot].map(a => JSON.stringify(a)).join(' '));
      return { ok: r.code === 0, line: `rc=${r.code}${r.error ? ` ${r.error.slice(0, 80)}` : ''}` };
    },
    handOff: async (to, body) => {
      try {
        const { openMsgStore } = await import('../../msg/msg-store.js');
        const store = openMsgStore(join(o.stateRoot, 'msg', 'messages.db'));
        try { return `msg#${store.post({ from: 'NEXUS', to, kind: 'incident', body } as Parameters<typeof store.post>[0]).id}`; } finally { store.close(); }
      } catch { return null; }
    },
    readState: () => { try { return { ...EMPTY, ...(JSON.parse(readFileSync(statePath, 'utf8')) as Partial<OpWatchState>) }; } catch { return EMPTY; } },
    writeState: (s) => { try { mkdirSync(dirname(statePath), { recursive: true }); writeFileSync(`${statePath}.${process.pid}.tmp`, JSON.stringify(s)); renameSync(`${statePath}.${process.pid}.tmp`, statePath); } catch { /* fail-open */ } },
    ledger: (row) => { try { mkdirSync(dir, { recursive: true }); appendFileSync(join(dir, 'nexus-watch.jsonl'), `${JSON.stringify(row)}\n`); } catch { /* fail-open */ } },
  });
}
