// LOOP-AGENT v3 executor kind `rights-turn.observe` — a coordinator-grade loop agent: one situation KPI ⊕ a declared rights table
// (BRD-LOOP-AGENT · 대표 12-01 11:3x «BRD 도 루프 에이전트 전환을 하고 실행에 제약이 없도록»).
//
// S: BRD (판·피처 서브 조율자) was an eln tab. Its work — cells added, done criteria rewritten, evidence lines, carry/pull between
//    versions, priorities, ready supply — ran only while the tab had a turn; «준비 칸 0» (12-01 #246003 ready 0→0) and BRD's mail
//    waited for it. A loop's hands were a fixed TS list of actions, so a coordinator's wide work did not fit a loop at all.
// C: a new supervisor is a plugin — an agent.yaml instance on a shared kind, no agent-specific TS (대표 11-28 08:4x) · rights are
//    coordinator-grade and declared as a deny list (OP/대표 cards only for money · security · irreversible — 대표 12-01) · the rights
//    table shape already exists (src/kit/agent-rights · JUDGE-BUTLER-RIGHTS).
// Q: what is the smallest shared body that lets ANY coordinator seat become a loop with the same hands it had as a tab?
// A: this kind. agent.yaml `rights_turn:` names ① `rights:` a policy table (graphs/policies/<file>#rights — kit/agent-rights)
//    ② `measure:` the situation-board number its KPI reads (kit/liaison situation.json · the kpi_tree stage measure) ③ `context:`
//    eln argv whose output rides the turn (read-only facts) ④ `tab:` the seat tab it replaces (while that tab is live the tab works
//    and answers; the loop observes only — the same address, so the hand-over is closing the tab). observe = the KPI vs the card
//    target · plan = one `rights-turn` when the KPI misses (≤ once per turn_every_min) · the turn = ONE LLM call that picks commands
//    from the table → kit runRight (argument kinds checked · no shell · deny row → ONE L0 card). The same table rides the voice
//    (AgentBody.rights): mail / ✋ to the address pick commands from it too (src/loop-agent/runtime.ts default branch).
//
// 세 얼굴: 관측 = the tick report (KPI · facts «turn: n done · m refused · k denied») ⊕ <home>/cases.jsonl kind rights (접수 id) ⊕
//          <home>/rights-turn.json (last turn · its commands) / 판단 근거 = the rights table (the only place an action, an argv or a
//          deny rule lives) ⊕ the card KPI target / 수복과 인계 = a deny row → one L0 card (never run) · a refused step stops that
//          command (earlier refs stay) · no LLM → the action fails → the runtime's breach ladder carries it to the L0 · a live tab
//          → no turn (the tab owns the work).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, VoiceLlm } from '../runtime.js';
import { agentHome } from '../memory.js';
import { pv } from '../policy-context.js';
import { loadRights, rightsPrompt, runRight, type RightOutcome, type RightsPorts, type RightsTable } from '../../kit/agent-rights/index.js';

export const RIGHTS_TURN_KIND = 'rights-turn.observe';
export const RIGHTS_TURN_ACTION = 'rights-turn';
const REPO = resolve(import.meta.dir, '../../..');

export interface RightsTurnSpec {
  /** graphs/policies/<file>#<key> */
  readonly rights: string;
  /** the situation-board number (kit/liaison situation.json key) the KPI reads */
  readonly measure: string;
  /** eln argv lists whose output rides the turn (facts · read only) */
  readonly context: readonly (readonly string[])[];
  /** the seat tab this loop replaces (same address) — while it is live the tab works · null = none */
  readonly tab: string | null;
}

/** Pure: the agent.yaml `rights_turn:` block → spec (errors returned). */
export function parseRightsTurnSpec(raw: unknown): { spec: RightsTurnSpec | null; errors: string[] } {
  const errors: string[] = [];
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  if (!o) return { spec: null, errors: ['rights_turn: must be an object { rights, measure, context?, tab? }'] };
  const rights = typeof o.rights === 'string' ? o.rights.trim() : '';
  if (!/^graphs\/policies\/[a-z0-9][a-z0-9/_-]*\.yaml#[a-z][a-z0-9_]*$/u.test(rights)) errors.push('rights_turn.rights must be graphs/policies/<file>.yaml#<key>');
  const measure = typeof o.measure === 'string' ? o.measure.trim() : '';
  if (!/^[a-zA-Z][a-zA-Z0-9]{0,63}$/u.test(measure)) errors.push('rights_turn.measure must be a situation key (e.g. readyCells)');
  const context: string[][] = [];
  (Array.isArray(o.context) ? o.context : []).forEach((a, i) => {
    if (!Array.isArray(a) || !a.length || a.some(x => typeof x !== 'string' || !x.trim())) errors.push(`rights_turn.context[${i}] must be an eln argv list`);
    else context.push(a.map(x => String(x)));
  });
  const tab = o.tab === undefined || o.tab === null ? null : String(o.tab).trim().toUpperCase();
  if (tab !== null && !/^[A-Z][A-Z0-9_-]{0,63}$/u.test(tab)) errors.push('rights_turn.tab must be a seat address');
  return { spec: errors.length ? null : { rights, measure, context, tab }, errors };
}

/** The spec of agent `id` (graphs/loop-agents/<id>/agent.yaml `rights_turn:`) — throws when absent or refused. */
export function rightsTurnSpecOf(id: string, defsRoot = join(REPO, 'graphs', 'loop-agents')): RightsTurnSpec {
  const doc = (require('yaml') as typeof import('yaml')).parse(readFileSync(join(defsRoot, id, 'agent.yaml'), 'utf8')) as { rights_turn?: unknown } | null;
  const r = parseRightsTurnSpec(doc?.rights_turn);
  if (!r.spec) throw new Error(`${id} rights_turn refused: ${r.errors.join(' · ')}`);
  return r.spec;
}

/** The seat tab agent `id` replaces while that tab is live (agent.yaml rights_turn.tab ⊕ the msg wake probe) — null = none / gone.
 *  The shared tick door (src/loop-agent/cli.ts) skips the own-inbox pass then: one address, one reader. Never throws. */
export function liveReplacedTab(id: string, live?: (address: string) => boolean): string | null {
  try {
    const tab = rightsTurnSpecOf(id).tab;
    if (!tab) return null;
    const probe = live ?? (require('../../msg/dormant-reroute.js') as typeof import('../../msg/dormant-reroute.js')).liveByWake();
    return probe(tab) ? tab : null;
  } catch { return null; }
}

export interface RightsTurnDeps {
  spec(): RightsTurnSpec;
  table(ref: string): RightsTable;
  /** the situation number · null = unread / not a number */
  measure(key: string): number | null;
  /** the shared situation line(s) for the turn · '' = unread */
  situation(): string;
  tabLive(seat: string): boolean;
  /** one eln argv → its output (bounded) · null = failed */
  context(argv: readonly string[]): string | null;
  llm(): VoiceLlm | null;
  readonly ports: RightsPorts;
  /** one L0 card (deduped by key) · null = already sent · false = failed */
  post(key: string, to: string, body: string, kind: string): number | string | null | false;
}

interface TurnState { lastTurnAt: string | null; turns: Array<{ at: string; done: number; refused: number; denied: number; lines: string[] }> }
const readTurnState = (home: string): TurnState => {
  try { const j = JSON.parse(readFileSync(join(home, 'rights-turn.json'), 'utf8')) as TurnState; return { lastTurnAt: j.lastTurnAt ?? null, turns: Array.isArray(j.turns) ? j.turns : [] }; }
  catch { return { lastTurnAt: null, turns: [] }; }
};
const writeTurnState = (home: string, s: TurnState): void => {
  try { mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'rights-turn.json'), JSON.stringify({ ...s, turns: s.turns.slice(-20) })); } catch { /* the cases are the record */ }
};

/** Pure: the turn's JSON answer → commands (each `{cmd, …args}`) ⊕ a one-line summary. */
export function parseTurn(text: string): { summary: string; commands: Record<string, unknown>[] } {
  const m = /\{[\s\S]*\}/u.exec(text);
  if (!m) return { summary: text.trim().slice(0, 200), commands: [] };
  try {
    const j = JSON.parse(m[0]) as { summary?: unknown; commands?: unknown };
    const commands = Array.isArray(j.commands) ? j.commands.filter((c): c is Record<string, unknown> => !!c && typeof c === 'object' && !Array.isArray(c) && typeof (c as { cmd?: unknown }).cmd === 'string') : [];
    return { summary: typeof j.summary === 'string' ? j.summary.trim().slice(0, 300) : '', commands };
  } catch { return { summary: text.trim().slice(0, 200), commands: [] }; }
}

const met = (dir: string, v: number, target: number): boolean => (dir === 'at_most' ? v <= target : v >= target);

export function createRightsTurnBody(env: BodyEnv, deps: RightsTurnDeps = liveRightsTurnDeps(env)): AgentBody {
  const card = env.card; const home = agentHome(env.stateRoot, card.id);
  let table: RightsTable | null = null; let spec: RightsTurnSpec | null = null;
  let value: number | null = null; let tabLive = false;
  try { spec = deps.spec(); table = deps.table(spec.rights); } catch { table = null; }

  const card0 = (why: string, cmd: string, from: string): string => {
    const id = deps.post(`${card.id}:deny:${cmd}:${from}:${why.length}`, card.supervisor, `[${card.name} → L0 ${card.supervisor}] 거부 목록 ${cmd} — ${why} (요청 ${from}) · 실행하지 않았다 · 결정해 주면 그대로 한다`, 'request');
    return id === false ? '→ L0 카드 실패' : `→ L0 ${card.supervisor} 카드${typeof id === 'number' ? ` #${id}` : ' (이미 올림)'}`;
  };
  const run1 = async (cmd: Record<string, unknown>, from: string): Promise<RightOutcome | null> => {
    if (!table) return null;
    const r = await runRight(table, cmd, deps.ports);
    if (r?.status === 'denied') return { ...r, line: `${r.line} ${card0(r.why, r.id, from)}` };
    return r;
  };

  const observe = (ctx: { now: Date }): Observation => {
    try { spec = deps.spec(); table = deps.table(spec.rights); }
    catch (e) { return { kpi: null, subjects: [], facts: [`행동권 표·rights_turn 읽기 실패 — ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`], unreadable: `rights-turn spec: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` }; }
    value = deps.measure(spec.measure);
    tabLive = !!spec.tab && deps.tabLive(spec.tab);
    const st = readTurnState(home);
    const facts = [`상황판 ${spec.measure} = ${value ?? '?'} · 목표 ${card.kpi.dir === 'at_most' ? '≤' : '≥'} ${card.kpi.target} · 행동권 ${table.actions.length} · 거부 목록 ${table.deny.length}`,
      ...(tabLive ? [`${spec.tab} 탭이 살아 있다 — 탭이 일하고 답한다 · 루프는 관측만(탭을 닫으면 같은 주소로 루프가 받는다)`] : []),
      ...(st.turns.length ? [`마지막 턴 ${st.turns.at(-1)!.at.slice(5, 16)}Z · 행동 ${st.turns.at(-1)!.done} · 거절 ${st.turns.at(-1)!.refused} · 거부 ${st.turns.at(-1)!.denied}`] : [])];
    void ctx;
    if (value === null || tabLive || met(card.kpi.dir, value, card.kpi.target)) return { kpi: value, subjects: [], facts };
    return { kpi: value, subjects: [{ id: `kpi:${card.kpi.name}`, kind: 'kpi-gap', summary: `${spec.measure} ${value} / 목표 ${card.kpi.target}` }], facts };
  };

  const plan = (obs: Observation, ctx: { now: Date }): PlannedAction[] => {
    if (!obs.subjects.length) return [];
    const last = readTurnState(home).lastTurnAt;
    if (last && ctx.now.getTime() - Date.parse(last) < pv('turn_every_min', 30) * 60_000) return [];
    return [{ action: RIGHTS_TURN_ACTION, target: obs.subjects[0]!.id, why: `${obs.subjects[0]!.summary} — 행동권 표에서 고르는 한 턴` }];
  };

  const turn = async (target: string, now: Date): Promise<ActionResult> => {
    if (!table || !spec) return { ok: false, line: `${target}: 행동권 표 없음` };
    const llm = deps.llm();
    if (!llm) return { ok: false, line: `${target}: LLM 없음 — 턴 못 함(KPI 어김은 L0 사다리로)` };
    const cap = pv('context_chars_max', 4000);
    const ctxText = spec.context.map(argv => { const out = deps.context(argv); return `$ eln ${argv.join(' ')}\n${out === null ? '(실패)' : out.slice(0, cap)}`; }).join('\n\n');
    const system = [`# ${card.name} (주소 ${card.address} · L0 ${card.supervisor})`, card.role && `역할: ${card.role}`, card.values.length ? `가치: ${card.values.join(' · ')}` : '', card.soulText,
      '## 행동권', rightsPrompt(table),
      '## 답 형식', `오직 JSON 한 덩어리: {"summary":"<한국어 한 줄 · 무엇을 왜>","commands":[<위 명령 0~${pv('turn_commands_max', 6)}개>]}. KPI ${card.kpi.name} 를 목표로 되돌리는 명령만 · 겹침·중복이면 만들지 않는다(삭제>병합>유지>신규) · 할 것이 없으면 commands 를 비우고 이유를 summary 에.`].filter(Boolean).join('\n\n');
    const user = [`## 지금 ${now.toISOString().slice(0, 16)}Z`, `KPI ${card.kpi.name} = ${value ?? '?'} (목표 ${card.kpi.dir === 'at_most' ? '≤' : '≥'} ${card.kpi.target})`, deps.situation(), ctxText].filter(Boolean).join('\n\n');
    let text: string;
    try { text = (await llm.complete(system, user)).text; } catch (e) { return { ok: false, line: `${target}: LLM 오류 ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}` }; }
    const t = parseTurn(text);
    const lines: string[] = []; const refs: string[] = []; let done = 0; let refused = 0; let denied = 0;
    for (const c of t.commands.slice(0, pv('turn_commands_max', 6))) {
      const r = await run1(c, `${card.address}:turn`);
      if (!r) { refused += 1; lines.push(`${String(c.cmd).slice(0, 30)}: 표에 없는 명령 — 실행 안 함`); continue; }
      if (r.status === 'done') done += 1; else if (r.status === 'denied') denied += 1; else refused += 1;
      lines.push(r.line); refs.push(...r.refs);
    }
    const st = readTurnState(home);
    st.lastTurnAt = now.toISOString(); st.turns.push({ at: now.toISOString(), done, refused, denied, lines: lines.map(l => l.slice(0, 240)) });
    writeTurnState(home, st);
    return { ok: true, line: `${target}: ${t.summary || '(요약 없음)'} — 행동 ${done} · 거절 ${refused} · 거부 ${denied}${lines.length ? ` · ${lines.join(' · ').slice(0, 600)}` : ''}`,
      ...(refs[0] ? { ref: refs[0] } : {}), undo: '같은 표의 반대 행동(이월↔당김 · 우선순위·완료조건 재설정 · 닫힌 칸 status yellow)' };
  };

  const body: AgentBody = {
    observe, plan,
    actions: {
      [RIGHTS_TURN_ACTION]: {
        describe: 'KPI 가 목표를 어기면 한 LLM 턴 — 행동권 표(rights_turn.rights)에서 명령을 골라 실행(인자 꼴 검사 · 셸 없음 · 거부 목록 = L0 카드 1장)',
        run: (target, ctx) => turn(target, ctx.now),
      },
    },
  };
  if (table) {
    const t = table;
    Object.assign(body, { rights: { text: rightsPrompt(t), run: (cmd: Record<string, unknown>, from: string) => run1(cmd, from) } });
  }
  return body;
}

// ── live doors ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function liveRightsTurnDeps(env: BodyEnv): RightsTurnDeps {
  const card = env.card;
  return {
    spec: () => rightsTurnSpecOf(card.id),
    table: ref => loadRights(ref, REPO),
    measure(key) {
      try {
        const { situationDir } = require('../../kit/liaison/live.js') as typeof import('../../kit/liaison/live.js');
        const { SITUATION_FILE } = require('../../kit/liaison/index.js') as typeof import('../../kit/liaison/index.js');
        const p = join(situationDir(), SITUATION_FILE);
        if (!existsSync(p)) return null;
        const v = (JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>)[key];
        return typeof v === 'number' && Number.isFinite(v) ? v : null;
      } catch { return null; }
    },
    situation() {
      try { const a = require('../../kit/liaison/agent-situation.js') as typeof import('../../kit/liaison/agent-situation.js'); return a.situationSection(a.liveAgentSituationTail(card.address)); }
      catch { return ''; }
    },
    tabLive: seat => { try { return (require('../../msg/dormant-reroute.js') as typeof import('../../msg/dormant-reroute.js')).liveByWake()(seat); } catch { return false; } },
    context(argv) {
      try {
        const { spawnElanousSync } = require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js');
        const r = spawnElanousSync([...argv], { encoding: 'utf8', timeout: 60_000 });
        return r.status === 0 ? String(r.stdout ?? '') : null;
      } catch { return null; }
    },
    llm: () => { try { return (require('../role-llm.js') as typeof import('../role-llm.js')).roleLlm(card.voice.role || 'coordinator', { maxTokens: 1_200, site: `loop-agent:${card.id}`, timeoutMs: 120_000 }); } catch { return null; } },
    ports: {
      record(kind, subject, why, refs) {
        const at = new Date().toISOString();
        const { fileAgentMemory } = require('../memory.js') as typeof import('../memory.js');
        fileAgentMemory(env.stateRoot, card.id, card.supervisor).appendCase({ at, kind: 'rights', subject, why, refs: [...refs], decidedBy: card.address, supervisedBy: card.supervisor, extra: { action: kind } });
        return `case:rights:${at}`;
      },
      receipt(msgId, state) {
        try {
          const { openLiveStore } = require('../live.js') as typeof import('../live.js');
          const store = openLiveStore();
          try { store.recordReceipt({ messageId: msgId, recipient: card.address, state, source: 'loop-agent' }); return true; } finally { store.close(); }
        } catch { return false; }
      },
      mail(to, body, kind) {
        const id = (require('../live.js') as typeof import('../live.js')).livePostResult(env.stateRoot, card, card.id)(`rights:${card.id}:${to}:${Bun.hash(body).toString(36)}`, to, body, kind);
        return typeof id === 'number' ? id : null;
      },
      eln(argv) {
        const { spawnElanousSync } = require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js');
        const r = spawnElanousSync([...argv], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELANOUS_TRACK: card.address } });
        return { ok: r.status === 0, out: `${String(r.stdout ?? '')}${String(r.stderr ?? '')}` };
      },
    },
    post: (key, to, body, kind) => (require('../live.js') as typeof import('../live.js')).livePostResult(env.stateRoot, card, card.id)(key, to, body, kind),
  };
}
