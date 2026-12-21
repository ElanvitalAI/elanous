// kit/feature-overlap act — what the train manager does with the map in the same tick (no shadow stage · 대표 11-29).
//   medium  → (nothing sent)   recorded on the map only (eln land overlap · fed snapshot) — 대표 11-29 22:3x «알림으로 해결될 일
//                              아님»: the structural moves (claim bundling · hot-area WIP limit · early smart merge · coupling
//                              refactor cells) are the next PRs
//   strong  → serialize-pair   a runtime lane pin (kit/lane-pins) on the first conflicted file in landing order — the land graph
//                              lands the first, the second's merge-conflict refusal goes through the smart refresh ladder
//                              (land-graph SMART-MERGE-REFRESH-ALL) · one `strong:<pair>` case (no mail) for the fed snapshot count
//   clash   → clash-card       two cells citing the same doc / decision with a shared changed symbol or conflict → one incident
//   suspect → abandon-feature  the node's own door: a claimed / wip cell → the cell goes back (checklist swapOwnerIf · expected
//                              owner = the hand · one incident to the hand) · a PR → the PR triage hand-off (a case row, no mail:
//                              c = to-draft · d = close-proposal) — never a close, never a branch delete
//   gone    → overlap-settle   strong cases whose pair is no longer strong · abandon cases whose node is no longer a suspect → resolved
// Ports only (the train manager's live deps fill them) — this file does no I/O of its own.
import type { PinVerdict } from '../pin-liveness/index.js';
import type { FeatureNode, OverlapEdge, OverlapMap, OverlapPolicy } from './index.js';

export const OVERLAP_DOMAIN = 'feature-overlap';
export const OVERLAP_ACTIONS = ['serialize-pair', 'clash-card', 'abandon-feature', 'overlap-settle'] as const;
export type OverlapAction = typeof OVERLAP_ACTIONS[number];

export interface OverlapCase { readonly id: string; readonly open: boolean }
export interface OverlapActPorts {
  /** every case of the feature-overlap domain · open = not resolved (an escalated incident is still open) */
  cases(): readonly OverlapCase[];
  /** kit/incident raise in the feature-overlap domain (one mail to the owner on open · merged = no mail) */
  raise(i: { key: string; owner: string | null; severity: string; clockMin: number; detail: string; refs: readonly string[] }): string;
  /** a case row without mail (kit/case-ledger openCase) · resolve one (moveCase → resolved) */
  openCase(id: string, subject: string, slaMin: number): boolean;
  resolveCase(id: string, why: string): boolean;
  runtimePins(): ReadonlyArray<{ readonly file: string; readonly prs: readonly number[] }>;
  putPin(pin: { file: string; prs: readonly number[] }): void;
  /** the cell door: give the cell back from `owner` (expected) — checklist swapOwnerIf */
  releaseCell(cell: string, owner: string, why: string): { ok: true } | { ok: false; error: string };
}

export interface OverlapItem { readonly action: OverlapAction; readonly target: string; readonly why: string }
const pair = (e: Pick<OverlapEdge, 'a' | 'b'>): string => `${e.a}|${e.b}`;
const prs = (m: OverlapMap, e: OverlapEdge): string => [e.a, e.b].map(id => { const n = m.nodes.find(x => x.id === id); return n?.pr ? `#${n.pr}` : id; }).join(' × ');

/** The actions the map asks for now, strongest first — work already done (a case on the pair · the same pin) is left out. */
export function overlapPlan(map: OverlapMap, ports: Pick<OverlapActPorts, 'cases' | 'runtimePins'>): OverlapItem[] {
  const cases = ports.cases();
  const has = (prefix: string): boolean => cases.some(c => c.id === prefix || c.id.startsWith(`${prefix}:`));
  const openIds = new Set(cases.filter(c => c.open).map(c => c.id));
  const pins = ports.runtimePins();
  const out: OverlapItem[] = [];
  for (const e of map.edges) {
    if (e.next === 'clash-card' && !has(`clash:${pair(e)}`)) out.push({ action: 'clash-card', target: `clash:${pair(e)}`, why: `${prs(map, e)} · ${e.basis}` });
    else if (e.next === 'serialize' && e.order && e.conflict?.length) {
      const file = e.conflict[0]!;
      const pinned = pins.some(p => p.file === file && p.prs.join(',') === e.order!.join(','));
      if (!pinned || !openIds.has(`strong:${pair(e)}`)) out.push({ action: 'serialize-pair', target: `strong:${pair(e)}`, why: `${e.order.map(n => `#${n}`).join('→')} · ${e.basis}` });
    }
  }
  for (const s of map.suspects) if (!openIds.has(`abandon:${s.node.id}`)) out.push({ action: 'abandon-feature', target: `abandon:${s.node.id}`, why: `${s.node.id}[${s.node.stage}] idle ${Math.round(s.live.idleMin ?? 0)} min (${s.live.basis})` });
  const strongNow = new Set(map.edges.filter(e => e.next === 'serialize').map(e => `strong:${pair(e)}`));
  // an abandon case settles once its node is no longer a suspect: alive again (weight back) or gone (handed off · ended)
  const suspectNow = new Set(map.suspects.map(s => `abandon:${s.node.id}`));
  const settle = [...openIds].filter(id => (id.startsWith('strong:') && !strongNow.has(id)) || (id.startsWith('abandon:') && !suspectNow.has(id)));
  if (settle.length) out.push({ action: 'overlap-settle', target: 'map', why: settle.slice(0, 5).join(' · ') });
  const rank: Record<OverlapAction, number> = { 'serialize-pair': 0, 'clash-card': 1, 'abandon-feature': 2, 'overlap-settle': 3 };
  return out.sort((x, y) => rank[x.action] - rank[y.action]);
}

const find = (map: OverlapMap, target: string, prefix: string): OverlapEdge | undefined => map.edges.find(e => `${prefix}:${pair(e)}` === target);
const nodeOf = (map: OverlapMap, id: string): FeatureNode | undefined => map.nodes.find(n => n.id === id);
const label = (n: FeatureNode | undefined, id: string): string => (n?.pr ? `#${n.pr}` : n?.cell ? `칸 ${n.cell}` : id);

/** Run one planned item against the map it was planned from. Returns one journal line. */
export function runOverlapItem(item: OverlapItem, map: OverlapMap, ports: OverlapActPorts, policy: OverlapPolicy): { ok: boolean; line: string; ref?: string } {
  if (item.action === 'serialize-pair') {
    const e = find(map, item.target, 'strong');
    if (!e?.order || !e.conflict?.length) return { ok: false, line: `${item.target}: 강한 겹침이 아니다(지금 지도)` };
    const file = e.conflict[0]!;
    ports.putPin({ file, prs: e.order });
    ports.openCase(item.target, `강한 겹침 ${e.order.map(n => `#${n}`).join('→')} · ${file}`, policy.noticeClockMin);
    return { ok: true, line: `${item.target} 직렬 착지 핀 ${e.order.map(n => `#${n}`).join('→')} · ${file} (merge-tree 충돌 ${e.conflict.length}) · 다음 PR 은 앞 PR 착지 직후 스마트 머지 사다리`, ref: `pin:${file}` };
  }
  if (item.action === 'clash-card') {
    const e = find(map, item.target, 'clash');
    if (!e) return { ok: false, line: `${item.target}: 지도에 없는 쌍` };
    const a = nodeOf(map, e.a); const b = nodeOf(map, e.b);
    const r = ports.raise({ key: item.target, owner: b?.writer ?? a?.writer ?? null, severity: policy.clashSeverity, clockMin: policy.noticeClockMin, refs: [item.target, ...e.concepts.slice(0, 3)],
      detail: `[기차 매니저 · 의미 충돌 의심] 칸 ${a?.cell} «${(a?.doneWhen ?? '').slice(0, 80)}» 와 칸 ${b?.cell} «${(b?.doneWhen ?? '').slice(0, 80)}» 가 같은 근거(${e.concepts.filter(c => !c.startsWith('cell:')).slice(0, 2).join(', ')})를 인용하고 ${e.symbols.length ? `같은 심볼 ${e.symbols.slice(0, 2).join(', ')}` : `같은 파일 충돌 ${e.conflict?.slice(0, 2).join(', ')}`} 을 고친다 — 두 완료 조건이 상충하는지 결정` });
    return { ok: r !== 'refused', line: `${item.target} 의미 충돌 카드 ${r}`, ref: item.target };
  }
  if (item.action === 'abandon-feature') {
    const s = map.suspects.find(x => `abandon:${x.node.id}` === item.target);
    if (!s) return { ok: false, line: `${item.target}: 이탈 의심이 아니다(지금 지도)` };
    return abandon(s.node, s.live, item.target, ports, policy);
  }
  // overlap-settle
  const settled: string[] = [];
  for (const id of item.why.split(' · ')) if (id && ports.resolveCase(id, id.startsWith('strong:') ? 'the pair is no longer a strong overlap' : 'the feature is alive again or left the map')) settled.push(id);
  return { ok: true, line: `정리 ${settled.length} · ${settled.join(' · ') || '없음'}` };
}

function abandon(n: FeatureNode, v: PinVerdict, key: string, ports: OverlapActPorts, policy: OverlapPolicy): { ok: boolean; line: string; ref?: string } {
  const idle = `${Math.round(v.idleMin ?? 0)}분 활동 없음(${v.basis} · 무게 ${v.weight.toFixed(2)})`;
  if (n.pr === undefined && n.cell && n.seat) {
    const r = ports.releaseCell(n.cell, n.seat, `feature-overlap: ${n.seat} left ${n.cell} — ${idle}`);
    ports.raise({ key, owner: n.seat, severity: policy.noticeSeverity, clockMin: policy.noticeClockMin, refs: [`cell:${n.cell}`],
      detail: `[기차 매니저 · 이탈 처리] 칸 ${n.cell} — ${n.seat} ${idle} → 칸 반납${r.ok ? '' : ` 실패(${r.error})`}. 이어서 하려면 eln work next 로 다시 집는다` });
    return { ok: r.ok, line: `${key} 칸 반납 ${r.ok ? 'ok' : r.error}`, ref: `cell:${n.cell}` };
  }
  // A PR is handed to the PR triage as a case row (no mail: 93 idle PRs on 11-29 22:5x would have been 93 mails) — class
  // c = to-draft (still ready for review) · d = close-proposal (already a draft). The triage run (kit/pr-aging cards) reads
  // the case; a push / receipt brings the weight back and overlap-settle resolves it.
  const cls = n.draft ? 'd (close-proposal)' : 'c (to-draft)';
  const ok = ports.openCase(key, `PR 트리아지 ${cls} · ${n.pr ? `#${n.pr}` : n.id} [${n.stage}] · ${n.writer ?? '작성자 ?'} · ${idle}`, policy.noticeClockMin);
  return { ok, line: `${key} 트리아지 ${cls} 로 넘김${ok ? '' : ' 실패(사건 원장)'}`, ref: key };
}
