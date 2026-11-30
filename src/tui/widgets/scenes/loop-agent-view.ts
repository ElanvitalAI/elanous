// LOOP-AGENT-SPACE — the pure screen of `eln loop view <agent|address>` (one loop agent's live tab · collection in
// src/loop-agent/v3/loop-view.ts · the terminal loop in src/tui/board-terminal.ts — the same split as the Release Board).
// Header (address · name · space · L0 · level) · liveness («살아 있음» / «멈춤» / «틱 없음» / «꺼짐») with the tick age against its
// own cadence · KPI · recent actions · unread to it · sent by it · lessons. Every line is at most `width` cells.
import type { LoopViewSnapshot } from '../../../loop-agent/v3/loop-view.js';
import { cells, clean, fit } from '../text.js';

const LIVENESS_LABEL: Readonly<Record<LoopViewSnapshot['liveness'], string>> = { alive: '살아 있음', stalled: '멈춤', never: '틱 없음', off: '꺼짐' };
const LIVENESS_GLYPH: Readonly<Record<LoopViewSnapshot['liveness'], string>> = { alive: '●', stalled: '✕', never: '○', off: '○' };

const age = (min: number | null): string => (min === null ? '—' : min < 60 ? `${min}분 전` : min < 48 * 60 ? `${Math.round(min / 60)}시간 전` : `${Math.round(min / 1440)}일 전`);
const stamp = (iso: string): string => (Number.isFinite(Date.parse(iso)) ? iso.slice(5, 16).replace('T', ' ') : iso);
const one = (text: string): string => clean(text).replace(/\s+/gu, ' ').trim();

export function renderLoopAgentView(s: LoopViewSnapshot, width: number, height: number): string[] {
  const w = Math.max(20, width);
  const line = (text: string): string => fit(text, w);
  const head = (title: string): string => line(`── ${title} ${'─'.repeat(Math.max(0, w - cells(title) - 4))}`);
  const out: string[] = [
    line(`${LIVENESS_GLYPH[s.liveness]} ${s.address} · ${one(s.name)}${s.address !== s.id.toUpperCase() ? ` (${s.id})` : ''} · 공간 ${s.space}${s.spaceDeclared ? '' : ' (L0 기본)'} · L0 ${s.l0} · level ${s.level}`),
    line(`  ${LIVENESS_LABEL[s.liveness]} · 마지막 틱 ${age(s.ageMin)} · 주기 ${Math.round(s.cadenceMin)}분 · ${Math.round(s.staleAfterMin)}분 넘으면 멈춤 · 틱 ${s.ticks}${s.liveness === 'stalled' ? ` · → L0 ${s.l0} 확인` : ''}`),
    ...(s.refused ? [line(`  ⚠ agent.yaml 거부: ${one(s.refused)}`)] : []),
    ...(s.kpis.length ? s.kpis.map(k => line(`  KPI ${k.ok === false ? '✕' : k.ok ? '✓' : '?'} ${one(k.line)}`)) : [line('  KPI ? (from: 없음)')]),
  ];
  const sections: string[][] = [];
  sections.push([head(`최근 행동 ${s.recent.length}`), ...(s.recent.length ? s.recent.map(r => line(`  ${stamp(r.at)} ${r.kind.padEnd(6)} ${one(r.subject)} — ${one(r.why)}`)) : [line('  (기록 없음)')])]);
  sections.push([head(`내 앞 우편 · 미읽음 ${s.unread ? s.unread.count : '모름'}`),
    ...(s.unread === null ? [line('  (우편 원장을 읽지 못함)')] : s.unread.rows.length ? s.unread.rows.map(m => line(`  #${m.id} ${stamp(m.at)} ${m.peer} → ${s.address}${m.kind ? ` [${m.kind}]` : ''}: ${one(m.body)}`)) : [line('  (미읽음 없음)')])]);
  sections.push([head('보낸 우편'),
    ...(s.sent === null ? [line('  (우편 원장을 읽지 못함)')] : s.sent.length ? s.sent.map(m => line(`  #${m.id} ${stamp(m.at)} → ${m.peer}${m.kind ? ` [${m.kind}]` : ''}: ${one(m.body)}`)) : [line('  (보낸 우편 없음)')])]);
  sections.push([head(`교훈 · active ${s.lessons.active} · candidate ${s.lessons.candidate} · 노하우 ${s.knowhow ?? '?'}`),
    ...(s.lessons.rows.length ? s.lessons.rows.map(l => line(`  ${l.id} [${l.status}] ${one(l.text)}`)) : [line('  (교훈 없음)')])]);
  const foot = line('q 나가기 · r 새로 읽기 · 파일 변화(틱·우편 초인종)마다 갱신');
  // Height goes to every section heading first, then one row each, then the rest in order — the footer always stays.
  let left = Math.max(0, height - out.length - 1);
  const take = sections.map(() => 0);
  for (const pass of [1, 2]) sections.forEach((sec, k) => { if (left > 0 && take[k]! < Math.min(pass, sec.length)) { take[k]! += 1; left -= 1; } });
  sections.forEach((sec, k) => { const extra = Math.min(sec.length - take[k]!, left); take[k]! += extra; left -= extra; });
  sections.forEach((sec, k) => out.push(...sec.slice(0, take[k])));
  out.push(foot);
  return out.slice(0, Math.max(1, height));
}

/** The no-data screen (unknown agent · unreadable pack). */
export function renderLoopAgentViewNoData(target: string, reason: string, width: number, height: number): string[] {
  const w = Math.max(20, width);
  return [fit(`○ ${clean(target)} · 보기 없음`, w), fit(clean(reason), w), '─'.repeat(w), fit('q 나가기 · eln loop agent list 로 루프 에이전트 확인', w)].slice(0, Math.max(1, height));
}
