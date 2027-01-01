// ELAN-SIM-SWEEP-TUI (대표 12-12 16:1x «TUI 수준으로도 할 수 있는 것도 · els») — 정본 내부 문서 `ELAN-SIM` §12c.
// S: 12-12 the TC pane said «⚠ 멈춤 의심 · KPI 위반 ⊕ 행동 창 안 0 · 미답 쌓임» on screen for hours; a hand pane sat on
//    «a person is needed» — a person saw it only by opening the tab.
// C: the screens are a second witness (what a person sees) and nobody read them on a clock.
// Q: how does the patrol read every seat / Elan pane like a person, without touching it?
// A: `readTui` = `els ls --json --local` ⊕ `els pane read <pane>` (READ ONLY — never send-keys, never restart: that is the run
//    doctor's door) → `PaneSnapshot[]` → `detectTui` (pure · patterns from elan-sim-sweep.yaml tui.*) → findings. A screen is
//    hashed so «the same screen N minutes while WORKING» is visible next sweep. A saved snapshot replays as a TUI scene.
//
// 세 얼굴: 관측 = the pane snapshot (seat · els state · screen text · hash) / 판단 근거 = tui.patterns · unchanged_min ·
//          stuck_badges · screen_says_ok / 수복과 인계 = findings → sweep ledger → cell · the screen line is the evidence.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { severityOf, TUI_SHAPES, type SweepPolicy } from './policy.js';
import type { Finding } from './findings.js';

export interface PaneSnapshot {
  readonly pane: string;
  /** the seat / Elan the pane shows (els seat · else the title) */
  readonly elan: string;
  readonly kind: string;
  /** els seat state (WORKING · IDLE · BLOCKED · STALLED · WAITING_APPROVAL …) */
  readonly state: string;
  readonly text: string;
}
export interface ScreenMemo { readonly hash: string; readonly since: string }
export interface TuiResult { readonly findings: Finding[]; readonly screens: Record<string, ScreenMemo> }

const CURSOR = /[▏█▌▍▎]/gu;
/** A blinking cursor is not a changed screen: the hash reads the screen without cursor glyphs. */
export const screenHash = (text: string): string => createHash('sha256').update(text.replace(CURSOR, '')).digest('hex').slice(0, 16);

const f = (p: SweepPolicy, elan: string, shape: string, subject: string, evidence: string): Finding =>
  ({ elan, shape, subject, evidence: evidence.slice(0, 400), severity: severityOf(p, shape), source: 'tui' });

/** Pure: snapshots ⊕ last sweep's screen memo ⊕ the live layer's «행동 0» elans → findings and the new memo. */
export function detectTui(snaps: readonly PaneSnapshot[], prev: Readonly<Record<string, ScreenMemo>>, actionlessElans: ReadonlySet<string>, p: SweepPolicy, now: Date): TuiResult {
  const out: Finding[] = [];
  const screens: Record<string, ScreenMemo> = {};
  for (const s of [...snaps].sort((a, b) => a.pane.localeCompare(b.pane))) {
    const lines = s.text.replace(CURSOR, '').split('\n');
    const where = `${s.elan}(${s.pane})`;
    for (const shape of TUI_SHAPES) {
      const hit = lines.find(l => p.tui.patterns[shape].some(r => r.test(l)));
      if (hit) out.push(f(p, s.elan, `tui-${shape}`, s.pane, `${where} 화면: «${hit.trim().slice(0, 160)}»`));
    }
    if (p.tui.stuckBadges.includes(s.state) && !out.some(x => x.subject === s.pane && x.shape === 'tui-stall-suspect')) {
      out.push(f(p, s.elan, 'tui-stall-suspect', s.pane, `${where}: els 상태 ${s.state}`));
    }
    // The next TUI renders its active composer as the last ❯ line; earlier ›
    // lines are submitted conversation, not drafts.
    const nextComposer = lines.filter(line => /^\s*❯(?:\s|$)/u.test(line)).at(-1);
    const inputLines = nextComposer === undefined ? lines : [nextComposer.trimStart()];
    const unsent = inputLines.map(l => p.tui.unsentInput.exec(l)).find(m => m);
    if (unsent) out.push(f(p, s.elan, 'tui-unsent-input', s.pane, `${where} 입력창에 보내지 않은 글: «${unsent[1]!.trim().slice(0, 120)}»`));
    const hash = screenHash(s.text);
    const memo = prev[s.pane]?.hash === hash ? prev[s.pane]! : { hash, since: now.toISOString() };
    screens[s.pane] = memo;
    const sameMin = (now.getTime() - Date.parse(memo.since)) / 60_000;
    if (s.state === 'WORKING' && sameMin >= p.tui.unchangedMin) out.push(f(p, s.elan, 'tui-unchanged', s.pane, `${where}: WORKING 인데 같은 화면 ${Math.round(sameMin)}분 (≥ ${p.tui.unchangedMin})`));
    if (actionlessElans.has(s.elan)) {
      const ok = lines.find(l => p.tui.screenSaysOk.some(r => r.test(l)));
      if (ok) out.push(f(p, s.elan, 'tui-mismatch', s.pane, `${where} 화면은 «${ok.trim().slice(0, 100)}» 인데 원장은 행동 0`));
    }
  }
  return { findings: out, screens };
}

// ── the reader (els · read only) ──────────────────────────────────────────────────────────────────────────────────
export interface ElsPort {
  ls(): unknown;
  read(pane: string): string | null;
}
/** The real port: the els CLI on PATH, local socket only, bounded by the policy timeout. */
export function elsCli(timeoutMs: number): ElsPort {
  const run = (args: string[]): string | null => {
    const r = spawnSync('els', args, { encoding: 'utf8', timeout: timeoutMs });
    return r.status === 0 ? r.stdout : null;
  };
  return {
    ls: () => { const t = run(['ls', '--json', '--local']); try { return t ? JSON.parse(t) : null; } catch { return null; } },
    read: pane => run(['pane', 'read', pane]),
  };
}

export interface TuiReading {
  readonly snaps: PaneSnapshot[];
  /** panes whose screen could not be read (named — the layer is partial, never «all clear» for them) */
  readonly failed: string[];
  /** panes past max_panes (not read this sweep) */
  readonly omitted: number;
}
/** Snapshots of every pane (up to max_panes) — null when els does not answer (the layer is skipped, never «all clear»). */
export function readTui(port: ElsPort, p: SweepPolicy, now: Date = new Date(0)): TuiReading | null {
  const ls = port.ls() as { panes?: Array<Record<string, any>> } | null;
  if (!ls || !Array.isArray(ls.panes)) return null;
  const out: PaneSnapshot[] = [];
  const failed: string[] = [];
  // more panes than max_panes: the window rotates by the hour, so every pane is read within ceil(n / max_panes) sweeps
  const n = ls.panes.length;
  const start = n > p.tui.maxPanes ? (Math.floor(now.getTime() / 3_600_000) * p.tui.maxPanes) % n : 0;
  const window = n > p.tui.maxPanes ? [...ls.panes, ...ls.panes].slice(start, start + p.tui.maxPanes) : ls.panes;
  for (const x of window) {
    const pane = typeof x.pane === 'string' ? x.pane : '';
    if (!pane) { failed.push(`(no pane id: ${String(x.title ?? x.address ?? '?').slice(0, 40)})`); continue; }
    const text = port.read(pane);
    if (text === null) { failed.push(pane); continue; }
    const elan = String(x.seat || x.title || pane).trim().toUpperCase();
    out.push({ pane, elan, kind: String(x.kind ?? ''), state: String(x.status?.state ?? x.state ?? '').toUpperCase(), text });
  }
  return { snaps: out, failed, omitted: Math.max(0, ls.panes.length - p.tui.maxPanes) };
}
