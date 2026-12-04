// kit/liaison agent-situation — SITUATION-AWARE (대표 12-01 07:4x «그 상황판은 OP 포함 기존 루프 에이전트가 볼 수 있는 것이죠? 그 사실
// 자체를 모르면 안 된다» · 07:5x «턴마다 들어가면 캐시율이 떨어지는 문제는 없나»).
//
// S: 상황판(situation.json · situationBlock)은 OP WORLD 와 루프 목소리(우편 답)에만 들어갔다 — 틱 판단(v3 smart judge · kpi-voice ·
//    판정 집사 제안)엔 없었고, 11개 에이전트 soul/knowhow 어디에도 «상황판이 있고 내 줄이 무엇인지» 가 없었다.
// C: 줄 뜻·주인이 코드(situationLine)와 사람 머리에만 있었다. 그대로 턴마다 넣으면 분 단위 시각·날 숫자가 캐시를 깬다.
// Q: 모든 판단 경로가 같은 상황판 ⊕ «너의 영역» 을 보고, 캐시는 지키려면?
// A: 두 조각 — ① 고정 앞부분(`situationPrimer`): 공용 지식 graphs/loop-agents/_shared/knowhow.md ⊕ liaison-map.yaml situation_board
//    줄 정의(한 곳) — 같은 판에선 바이트 동일 → 캐시됨 ② 바뀌는 꼬리(`agentSituationTail`): stable 상황판(10분 버킷 · 구간 숫자 ·
//    순서 고정) ⊕ 가장 모자란 단계 → 주인 ⊕ «너(X)의 영역 줄». 프롬프트 맨 끝에만 붙인다. 읽기 실패 = '' (fail-open).
//
// 세 얼굴: 관측 = 틱 판단 프롬프트의 «## 연방 상황» 꼬리 / 판단 근거 = situation.json ⊕ liaison-map(kpi_tree · situation_board · rnr) /
//          수복과 인계 = 내 영역이 가장 모자라면 «⚠ 네가 A» — 그 에이전트의 다음 행동이 그 단계를 향한다(행동권은 각자 agent.yaml).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aExecutionSituationLine, gapLine, loadLiaisonMap, readLoopAgentFacts, REPO_ROOT, SITUATION_FILE, situationLine, weakestOwner, type LiaisonMap, type Situation } from './index.js';

export const SHARED_KNOWHOW_PATH = join(REPO_ROOT, 'graphs', 'loop-agents', '_shared', 'knowhow.md');

const up = (s: string): string => s.trim().toUpperCase();
let addrCache: Map<string, string> | null = null;
/** A loop agent id (train-manager) or address → its main address (agent.yaml identity.address · else the upper-cased id). */
export function agentAddress(idOrAddress: string, facts?: readonly { id: string; address: string }[]): string {
  if (!addrCache || facts) {
    addrCache = new Map();
    try { for (const f of facts ?? readLoopAgentFacts()) { addrCache.set(f.id.toLowerCase(), f.address); addrCache.set(f.address.toLowerCase(), f.address); } } catch { /* fail-open */ }
  }
  return addrCache.get(idOrAddress.trim().toLowerCase()) ?? up(idOrAddress);
}

/** «너(X)의 영역 줄» — the stages / board rows whose owner is `address` · ⚠ when the weakest stage is yours. */
export function yourAreaLine(map: LiaisonMap, s: Situation | null, address: string): string {
  const me = up(address);
  const stages = map.kpiTree.stages.filter(x => x.owner === me).map(x => x.stage);
  const rows = (map.board ?? []).filter(b => b.owner === me && !(b.stage && stages.includes(b.stage))).map(b => b.label);
  const mine = [...new Set([...stages, ...rows])];
  const weak = s ? weakestOwner(map, s) : null;
  const head = weak && weak.owner === me ? `⚠ 가장 모자란 단계 «${weak.stage}» 의 주인(A)이 너다 — 이번 틱 판단은 이 단계를 먼저 본다 · ` : '';
  return mine.length
    ? `너(${me})의 영역 줄: ${head}${mine.slice(0, 8).join(' · ')}${mine.length > 8 ? ` 외 ${mine.length - 8}` : ''} · 자세히 eln rnr show ${me}`
    : `너(${me})의 영역 줄: ${head || ''}상황판에서 네가 A 인 단계 없음 — 네 행동이 어느 줄을 움직이는지는 eln rnr show ${me}`;
}

/** The changing tail (prompt END only): stable situation ⊕ weakest → owner ⊕ your area. '' = unread. */
export function agentSituationTail(dir: string, idOrAddress: string, map: LiaisonMap | null = loadLiaisonMap(), o: { recipe?: boolean } = {}): string {
  try {
    const s = JSON.parse(readFileSync(join(dir, SITUATION_FILE), 'utf8')) as Situation;
    if (!s || typeof s.at !== 'string' || !s.targets) return '';
    const me = agentAddress(idOrAddress);
    const lines = [situationLine(s, { stable: true })];
    if (map) lines.push(gapLine(map, s, { stable: true }), yourAreaLine(map, s, me));
    // HQ-STANDBY-READINESS-GRAPH — «대기 본부 준비됨 / 안 됨(빨강 칸)» (no minutes · byte-stable) · only when the row was read.
    const hq = (require('../../hq/standby-readiness.js') as typeof import('../../hq/standby-readiness.js')).hqStandbyStableLine(s.hqStandby);
    if (hq) lines.push(hq);
    const aExec = aExecutionSituationLine(s.aExecutionKpi, { stable: true });
    if (aExec) lines.push(aExec);
    // OPS-WORK (대표 12-01 12:5x «누가 관리하고 소속은 어떻게»): the ops graphs this agent owns (graph ops.owner) — one line, '' when none.
    try { const w = (require('../ops-work/index.js') as typeof import('../ops-work/index.js')).opsWorkLine(me); if (w) lines.push(w); } catch { /* fail-open */ }
    // LOOP-V5-RECEPTOR-AUTOWIRE: the Elan signals this agent owns or hears (board = kit/incident domain elan-signals) — '' when none.
    try { const r = (require('../../nexus/world/guide/live.js') as typeof import('../../nexus/world/guide/live.js')).receptorTailLine(me); if (r) lines.push(r); } catch { /* fail-open */ }
    if (o.recipe !== false) try { const r = (require('../recipe-book/live.js') as typeof import('../recipe-book/live.js')).liveRecipeReachLine({ dir }); if (r) lines.push(r); } catch { /* fail-open */ }
    return lines.join('\n');
  } catch { return ''; }
}

/** The tail as a prompt section (header ⊕ lines) · '' = unread. */
export const situationSection = (tail: string): string => (tail ? `## 연방 상황 (상황판 · 모두가 같은 숫자 · 10분 버킷 · 구간 숫자)\n${tail}` : '');

/** The board rows as glossary lines — the ONE definition (liaison-map.yaml situation_board) every agent reads. */
export function boardGlossary(map: LiaisonMap | null): string {
  const rows = map?.board ?? [];
  return rows.map(b => `- ${b.label}: ${b.means}${b.owner ? ` (주인 ${b.owner})` : ''}`).join('\n');
}

let primerCache: { key: string; text: string } | null = null;
/** The fixed head part (system prompt · byte-identical while the files do not change → cached): shared knowhow ⊕ board glossary. */
export function situationPrimer(map: LiaisonMap | null = loadLiaisonMap(), path: string = SHARED_KNOWHOW_PATH): string {
  let text = '';
  try { text = readFileSync(path, 'utf8').trim(); } catch { text = ''; }
  const gl = boardGlossary(map);
  const key = `${text}\u0000${gl}`;
  if (primerCache && primerCache.key === key) return primerCache.text;
  const out = [text, gl ? `줄(liaison-map situation_board):\n${gl}` : ''].filter(Boolean).join('\n\n');
  primerCache = { key, text: out };
  return out;
}

/** Live: the snapshots dir tail for `idOrAddress` ('' = unread). */
export function liveAgentSituationTail(idOrAddress: string, o: { recipe?: boolean } = {}): string {
  try {
    const { snapshotDir } = require('../../fed-observe/fed-observe-cli.js') as typeof import('../../fed-observe/fed-observe-cli.js');
    return agentSituationTail(snapshotDir(), idOrAddress, loadLiaisonMap(), o);
  } catch { return ''; }
}
