// OP-ELAN-VIEW-FU (crown 12-09 14:3x «/status 를 입력하면 빠른 명령으로 즉시 로컬 실행돼야 하는데 COS 에 우편으로 나감»).
//
// S: the talk panel listed six quick commands (/status /why-stuck /kpi /retro /memory /handoff) but Enter mailed them to the agent
//    like any line (#344878 «답 기다림 · 다음 틱에 깨움») — a status question waited for the next tick of an agent that may be stuck.
// C: every fact those answers need is already on the tab: the snapshot (liveness · KPI · unread · lessons), the history entries and,
//    on an organ tab, the organ snapshot (members · blocker).
// A: quickCommandOf (is this line a quick command?) ⊕ quickAnswer (pure: the facts → one answer in the answer shape — conclusion ·
//    up to three «근거» · one «할 일» · the rest folded). The tab shows it at once as a local answer block; no mail, no wake.
//
// 세 얼굴: 관측 = the answer block in the tab (marked «로컬») / 판단 근거 = the same snapshot the header draws (no second reader) /
//   수복과 인계 = a plain sentence still goes to the agent's doors; a quick command never does.
import type { LoopViewSnapshot } from './loop-view.js';
import type { HistoryEntry } from './loop-history.js';
import type { OrganViewSnapshot } from './organ-view.js';

export const QUICK_COMMANDS = ['/status', '/why-stuck', '/kpi', '/retro', '/memory', '/handoff'] as const;
export type QuickCommand = (typeof QUICK_COMMANDS)[number];

/** The quick command a typed line is (the first word · case-insensitive) · null = a plain sentence (it goes to the agent). */
export function quickCommandOf(text: string): QuickCommand | null {
  const word = text.trim().split(/\s+/u)[0]?.toLowerCase() ?? '';
  return (QUICK_COMMANDS as readonly string[]).includes(word) ? word as QuickCommand : null;
}

/** One answer computed on the tab (never mailed). */
export interface LocalAnswer { readonly at: string; readonly cmd: QuickCommand; readonly body: string }

const age = (min: number | null | undefined): string => (min === null || min === undefined ? '—' : min < 60 ? `${min}분 전` : `${Math.round(min / 60)}시간 전`);
const LIVE: Readonly<Record<string, string>> = { alive: '살아 있음', stalled: '멈춤', never: '틱 없음', off: '꺼짐', unlanded: '아직 착지 전' };
const strip = (l: string): string => l.replace(/\s*\(from: [^)]*\)/gu, '').replace(/^\d\d-\d\d \d\d:\d\d /u, '');

/**
 * Pure: the tab's facts → one answer (lines: conclusion · «근거 …» · «할 일 …» · other lines folded under ctrl+o).
 * `s` = the agent (on an organ tab: the captain) · `organ` = the organ snapshot on an organ tab · `entries` = the history (oldest first).
 */
export function quickAnswer(cmd: QuickCommand, s: LoopViewSnapshot, organ: OrganViewSnapshot | null, entries: readonly HistoryEntry[] | null, now: Date): string {
  const name = organ ? organ.title : s.address;
  const kpis = organ ? organ.kpis : s.kpis;
  const bad = kpis.filter(k => k.ok === false);
  const stuckMembers = organ ? organ.members.filter(m => m.state === 'stalled' || m.state === 'never') : [];
  const recent = (entries ?? []).filter(e => now.getTime() - Date.parse(e.at) <= 60 * 60_000);
  const blocker = organ?.blocker ?? null;
  const owner = blocker ? /주인 (\S+)/u.exec(blocker)?.[1] ?? null : null;
  const due = blocker ? /기한 (\d\d:\d\d(?: 지남)?)/u.exec(blocker)?.[1] ?? null : null;
  const lines: string[] = [];
  switch (cmd) {
    case '/status': {
      if (organ) {
        const alive = organ.members.filter(m => m.state === 'alive').length;
        const cap = organ.members.find(m => m.ref === `resident:${organ.captain.agent}`);
        lines.push(`${name} ${LIVE[organ.state]} · 멤버 ${alive}/${organ.members.length} 살아 있음 · 캡틴 ${organ.captain.label} 마지막 틱 ${age(cap?.ageMin)}`);
        for (const m of stuckMembers.slice(0, 2)) lines.push(`근거 ${m.label} ${LIVE[m.state]}${m.ageMin !== null ? ` · 마지막 ${age(m.ageMin)}` : ''}`);
      } else {
        lines.push(`${name} ${LIVE[s.liveness]} · 마지막 틱 ${age(s.ageMin)} · 주기 ${Math.round(s.cadenceMin)}분 · 틱 ${s.ticks}`);
        lines.push(`근거 우편 미답 ${s.unread ? s.unread.count : '모름'}`);
      }
      lines.push(`근거 KPI 위반 ${bad.length} / ${kpis.length}`);
      break;
    }
    case '/why-stuck': {
      if (blocker) {
        lines.push(strip(blocker).replace(/^✕ /u, ''));
        for (const m of stuckMembers.slice(0, 2)) lines.push(`근거 멤버 ${m.label} ${LIVE[m.state]}`);
        if (owner) lines.push(`할 일: ${owner}${due ? ` · ${due}` : ''}`);
      } else if (!organ && s.liveness === 'stalled') {
        lines.push(`${name} 멈춤 — 마지막 틱 ${age(s.ageMin)} (${Math.round(s.staleAfterMin)}분 넘으면 멈춤)`, `할 일: L0 ${s.l0} 확인`);
      } else {
        const worst = [...(entries ?? [])].reverse().find(e => e.tone === 'error');
        lines.push(worst ? `막힘 처방 없음 · 최근 실패: ${strip(worst.lines[0] ?? '')}` : '지금 막힘 없음');
        if (stuckMembers.length) lines.push(...stuckMembers.slice(0, 3).map(m => `근거 멤버 ${m.label} ${LIVE[m.state]}`));
      }
      break;
    }
    case '/kpi': {
      lines.push(`KPI 위반 ${bad.length} / ${kpis.length}`);
      for (const k of bad.slice(0, 3)) lines.push(`근거 ✕ ${strip(k.line)}`);
      for (const k of kpis.filter(k => !bad.slice(0, 3).includes(k))) lines.push(`${k.ok === false ? '✕' : k.ok ? '✓' : '?'} ${strip(k.line)}`);
      break;
    }
    case '/retro': {
      const err = recent.filter(e => e.tone === 'error'); const warn = recent.filter(e => e.tone === 'warn');
      lines.push(`최근 60분 사실 ${recent.length} · ✕ ${err.length} · ⚠ ${warn.length}`);
      for (const e of [...err, ...warn].slice(-3)) lines.push(`근거 ${strip(e.lines[0] ?? '')}`);
      for (const e of recent.filter(e => e.tone !== 'error' && e.tone !== 'warn').slice(-5)) lines.push(strip(e.lines[0] ?? ''));
      break;
    }
    case '/memory': {
      lines.push(`${s.address} 교훈 active ${s.lessons.active} · candidate ${s.lessons.candidate} · 노하우 ${s.knowhow ?? '?'}`);
      for (const l of s.lessons.rows.slice(0, 3)) lines.push(`근거 ${l.id} [${l.status}] ${l.text.replace(/\s+/gu, ' ')}`);
      break;
    }
    case '/handoff': {
      const state = organ ? LIVE[organ.state] : LIVE[s.liveness];
      lines.push(`인계 — ${name} ${state} · KPI 위반 ${bad.length} · 우편 미답 ${s.unread ? s.unread.count : '모름'}`);
      if (blocker) lines.push(`근거 ${strip(blocker).replace(/^✕ /u, '')}`);
      for (const k of bad.slice(0, blocker ? 2 : 3)) lines.push(`근거 ✕ ${strip(k.line)}`);
      lines.push(owner ? `할 일: ${owner}${due ? ` · ${due}` : ''} — 처방 확인` : bad.length ? '할 일: 위반 KPI 주인 소집' : '할 일: 없음');
      for (const m of stuckMembers) lines.push(`멤버 ${m.label} ${LIVE[m.state]}`);
      break;
    }
  }
  return lines.join('\n');
}

/**
 * Pure: when the agent will likely answer a line sent now — the median of its recent request→reply gaps in the thread (≥ 2 pairs),
 * else one wake cadence. Returns the expected time and why.
 */
export function expectedReply(thread: ReadonlyArray<{ id: number; at: string; replyTo: number | null }> | null, cadenceMin: number, now: Date): { at: Date; why: string } {
  const byId = new Map((thread ?? []).map(r => [r.id, r]));
  const gaps = (thread ?? []).filter(r => r.replyTo !== null && byId.has(r.replyTo!))
    .map(r => (Date.parse(r.at) - Date.parse(byId.get(r.replyTo!)!.at)) / 60_000).filter(g => Number.isFinite(g) && g >= 0).sort((a, b) => a - b);
  if (gaps.length >= 2) {
    const mid = gaps[Math.floor(gaps.length / 2)]!;
    return { at: new Date(now.getTime() + Math.max(1, Math.round(mid)) * 60_000), why: `최근 답 중앙값 ${Math.max(1, Math.round(mid))}분 · ${gaps.length}건` };
  }
  return { at: new Date(now.getTime() + Math.max(1, Math.round(cadenceMin)) * 60_000), why: `주기 ${Math.round(cadenceMin)}분 안` };
}
