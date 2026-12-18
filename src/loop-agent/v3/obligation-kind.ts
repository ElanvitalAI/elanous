// LOOP-AGENT v3 executor kind `obligation-ledger.observe` — a deadline ledger read on a calendar (ADMIN-STEWARD-LOOP · 대표 11-30
// 10:5x «ADMIN 은 2번 — 루프 에이전트로»).
//
// S: the ADMIN tab kept an obligations ledger (filings · registrations · renewals · tax) but nothing read it on a clock; every
//    item was `due: unknown` and a confirmed date would have reached a person only if the tab happened to look.
// C: a new supervisor is a plugin — an agent.yaml instance on a shared kind, no agent-specific TS (대표 11-28 08:4x). Any agent.yaml
//    whose body entry node is this kind gets this body (src/loop-agent/registry.ts registerKindBody); its vocabulary is
//    graphs/policies/<agent.yaml obligations.pack | id>.yaml and its numbers are its policies:. Another deadline ledger (a
//    renewal calendar · a kingdom's own) is another agent.yaml ⊕ pack on the same kind.
// A: observe = the instance setting (<home>/<pack.ledger.instance_file> → <instance_key>: <path> · instance side, never the repo)
//    → the ledger read only (a symlink <home>/<pack.ledger.link> → the ledger is kept so the wake condition sees an edit) → kit
//    decide (rung due per confirmed item · overdue · weekly question batch for unknown dates) · KPI deadline_missed ⊕ d7_ready_pct
//    in <home>/obligations.json · plan = one card per step · actions = `prep-card` · `overdue-card` · `questions` — each ONE mail
//    to the L0 seat with the pack's card kind (a router decision kind → the COS door ② important lane · never a mirrored kind).
//
// 세 얼굴: 관측 = <home>/obligations.json (carded keys · last question batch · KPI · counts) ⊕ the tick report / 판단 근거 = days
//          left vs the rungs (kit/obligation-ledger decideObligations) · the pack's status words / 수복과 인계 = the card names the
//          evidence paths and the human steps in order; the person acts and records it in the ledger; the next tick reads it.
//          The ledger and the source documents are never written (no door for it) · the only outbound door is mail to the L0.
// LAND100-10H-CHALLENGE: when graphs/policies/land-challenge.yaml names this agent its `carrier`, observe also runs one challenge
//          step (board first line ⊕ jsonl receipt ⊕ 10:00/18:00 reviews · src/loop-agent/v3/land-challenge-door.ts) — the board
//          and its ledger are the only files it writes, and only at the instance paths land_board · land_ledger.
import { existsSync, lstatSync, readFileSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import { agentHome } from '../memory.js';
import { pn } from '../policy-context.js';
import {
  decideObligations, obligationPolicy, overdueCard, parseLedger, parseObligationPack, prepCard, questionsCard, readObligationState, writeObligationState,
  type ObligationItem, type ObligationKpi, type ObligationPack, type ObligationPolicy, type ObligationState, type ObligationStep,
} from '../../kit/obligation-ledger/index.js';

export const OBLIGATION_KIND = 'obligation-ledger.observe';
const REPO = resolve(import.meta.dir, '../../..');

export interface ObligationDeps {
  /** The pack (throws when unreadable or refused — the runtime records observe-error, subject-lost after N). */
  pack(): ObligationPack;
  /** One instance setting value from <home>/<file> · null = no file / no key. */
  instance(home: string, file: string, key: string): string | null;
  /** The ledger text · null = unreadable. Read only. */
  readLedger(path: string): string | null;
  /** Keep <home>/<link> pointing at the ledger (the wake condition watches it) · false = could not. */
  link(home: string, link: string, target: string): boolean;
  /** Mail to the L0 (deduped by key · null = already sent · false = failed). */
  post(key: string, to: string, body: string, kind: string): number | string | null | false;
  /** LAND100-10H-CHALLENGE: one challenge step on this tick when graphs/policies/land-challenge.yaml names this agent its carrier
   *  (src/loop-agent/v3/land-challenge-door.ts runLandChallenge) — returns facts for the tick report · absent = none.
   *  `post` = this body's mail door (MAIN-OUT-OF-TRAIN-MERGE-DETECT alerts through it). */
  land?(now: Date, post: ObligationDeps['post']): string[];
}

/** The pack name of an agent on this kind: agent.yaml `obligations.pack`, else its id. */
export function obligationPackOf(id: string, defsRoot = join(REPO, 'graphs', 'loop-agents')): string {
  try {
    const doc = (require('yaml') as typeof import('yaml')).parse(readFileSync(join(defsRoot, id, 'agent.yaml'), 'utf8')) as { obligations?: { pack?: unknown } } | null;
    const n = doc?.obligations?.pack;
    return typeof n === 'string' && /^[a-z][a-z0-9-]{0,62}$/u.test(n) ? n : id;
  } catch { return id; }
}

export function createObligationBody(env: BodyEnv, deps: ObligationDeps = liveObligationDeps(env)): AgentBody {
  const home = agentHome(env.stateRoot, env.card.id);
  let pack: ObligationPack | null = null; let policy: ObligationPolicy | null = null;
  let st: ObligationState = readObligationState(home);
  let steps: ObligationStep[] = []; let kpi: ObligationKpi | null = null;

  // LAND100-10H-CHALLENGE rides this tick (no runner of its own): its facts join whatever the obligations observe returns —
  // it runs first and never throws, so a refused pack or a missing ledger does not stop the board update.
  const observe = (ctx: { now: Date }): Observation => {
    const land = deps.land ? deps.land(ctx.now, (key, to, body, kind) => deps.post(key, to, body, kind)) : [];
    const o = observeObligations(ctx);
    return land.length ? { ...o, facts: [...o.facts, ...land] } : o;
  };
  const observeObligations = (ctx: { now: Date }): Observation => {
    pack = deps.pack(); policy = obligationPolicy(pn);
    st = readObligationState(home);
    steps = []; kpi = null;
    const where = deps.instance(home, pack.ledger.instanceFile, pack.ledger.instanceKey);
    if (!where) return { kpi: null, subjects: [], facts: [`원장 위치 설정 없음 — 인스턴스 설정 ${pack.ledger.instanceFile} 의 ${pack.ledger.instanceKey} 를 채운다(저장소에는 경로를 두지 않는다)`] };
    const text = deps.readLedger(where);
    const parsed = text === null ? null : parseLedger(text);
    if (!parsed) return { kpi: null, subjects: [], facts: [`원장을 ${text === null ? '읽지 못했다' : '해석하지 못했다(items 목록 없음)'} — 인스턴스 설정 ${pack.ledger.instanceKey} 가 가리키는 파일 확인`] };
    const linked = deps.link(home, pack.ledger.link, where);
    const d = decideObligations(parsed.items, st, pack, policy, ctx.now);
    steps = d.steps; kpi = d.kpi;
    const done = parsed.items.filter(it => pack!.doneStatuses.has(it.status)).length;
    const confirmed = parsed.items.filter(it => it.due !== null && !pack!.doneStatuses.has(it.status)).length;
    const unknown = parsed.items.filter(it => it.due === null && !pack!.doneStatuses.has(it.status)).length;
    st.kpi = kpi; st.lastRead = { at: ctx.now.toISOString(), items: parsed.items.length, confirmed, unknown, done };
    writeObligationState(home, st);
    // ids only — titles, bases, paths and steps stay in the cards (mail to the L0), never in the journal or the facts
    const subjects: Subject[] = steps.map(s => ({ id: s.target, kind: s.action, summary: s.action === 'questions' ? `미확정 ${s.items.length}건 확인 질문` : `${s.item.id} ${s.action === 'prep-card' ? `D-${s.rung}` : '기한 지남'}` }));
    return {
      kpi: kpi.deadline_missed, subjects,
      facts: [
        `오늘 ${d.today} · 원장 ${parsed.items.length}건 (기한 확정 ${confirmed} · 미확정 ${unknown} · 끝남 ${done})${parsed.errors.length ? ` · 원장 오류 ${parsed.errors.length}` : ''}${linked ? '' : ' · 원장 링크 갱신 실패(변경 깨움 없음 — 하루 1회만)'}`,
        `기한 지남 ${kpi.deadline_missed} · D-${policy.midDays} 준비율 ${kpi.d7_ready_pct}% · 이번 틱 카드 ${steps.map(s => s.target.split(':').slice(0, 2).join(':')).join(', ') || '없음'}`,
      ],
    };
  };

  const plan: AgentBody['plan'] = (): PlannedAction[] => steps.map(s => ({
    action: s.action, target: s.target,
    why: s.action === 'questions' ? `기한 미확정 ${s.items.length}건 — 주 1회 확인 질문` : s.action === 'prep-card' ? `기한 D-${s.left} — D-${s.rung} 준비물 카드` : `기한 ${-s.left}일 지남`,
  }));

  const send = (target: string, body: (s: ObligationStep) => string, now: Date): ActionResult => {
    const s = steps.find(x => x.target === target);
    if (!s || !pack) return { ok: false, line: `${target}: 방금 판정의 카드가 아니다` };
    const id = deps.post(`${env.card.id}:${target}`, env.card.supervisor, body(s), pack.cardKind);
    if (id === false) return { ok: false, line: `${env.card.supervisor} 우편 실패` };
    st = readObligationState(home);
    if (!st.carded.includes(target)) st.carded.push(target);
    if (s.action === 'questions') st.lastQuestionsAt = now.toISOString();
    writeObligationState(home, st);
    return { ok: true, line: `${env.card.supervisor} 카드 ${id === null ? '이미 있음' : `#${id}`}`, ...(typeof id === 'number' ? { ref: `msg:${id}` } : {}), undo: '없음 — 카드 한 장(원장·원본 서류는 손대지 않음)' };
  };

  const actions: AgentBody['actions'] = {
    'prep-card': {
      describe: '기한 확정 항목의 D-30·D-7·D-1 준비물 카드 한 장(근거 경로 ⊕ 사람 단계 순서) — L0 에 결정 종류 우편(COS ② 중요 차선) · 항목×기한×단계당 1회',
      run: (target, ctx) => send(target, s => (s.action === 'prep-card' ? prepCard(env.card.name, s.item, s.rung, s.left) : ''), ctx.now),
    },
    'overdue-card': {
      describe: '기한이 지났는데 원장이 끝나지 않은 항목 — 실제 처리 여부 확인 카드 한 장(항목×기한당 1회)',
      run: (target, ctx) => send(target, s => (s.action === 'overdue-card' ? overdueCard(env.card.name, s.item, s.left) : ''), ctx.now),
    },
    questions: {
      describe: '기한 미확정 항목의 확인 질문 묶음 한 장(question_every_days 에 1회) — 날짜를 추측하지 않는다',
      run: (target, ctx) => send(target, s => (s.action === 'questions' ? questionsCard(env.card.name, s.items as readonly ObligationItem[], policy?.questionEveryDays ?? 0) : ''), ctx.now),
    },
  };
  return { observe, plan, actions };
}

// ── live doors ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const expandHome = (p: string): string => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);

export function liveObligationDeps(env: BodyEnv): ObligationDeps {
  const d: ObligationDeps = {
    pack() {
      const name = obligationPackOf(env.card.id);
      const r = parseObligationPack(readFileSync(join(REPO, 'graphs', 'policies', `${name}.yaml`), 'utf8'));
      if (!r.pack) throw new Error(`obligation pack ${name} refused: ${r.errors.slice(0, 3).join(' · ')}`);
      return r.pack;
    },
    instance(home, file, key) {
      try {
        const doc = (require('yaml') as typeof import('yaml')).parse(readFileSync(join(home, file), 'utf8')) as Record<string, unknown> | null;
        const v = doc && typeof doc === 'object' ? doc[key] : undefined;
        if (typeof v !== 'string' || !v.trim()) return null;
        const p = expandHome(v.trim());
        return isAbsolute(p) ? p : null;
      } catch { return null; }
    },
    readLedger(path) { try { return existsSync(path) ? readFileSync(path, 'utf8') : null; } catch { return null; } },
    link(home, link, target) {
      const at = join(home, link);
      try {
        let current: string | null = null;
        try { if (lstatSync(at).isSymbolicLink()) current = readlinkSync(at); else return false; } catch { current = null; }
        if (current === target) return true;
        if (current !== null) unlinkSync(at);
        symlinkSync(target, at);
        return true;
      } catch { return false; }
    },
    land: (now, post) => [
      ...(require('./land-challenge-door.js') as typeof import('./land-challenge-door.js')).runLandChallenge(env.card.id,
        key => d.instance(agentHome(env.stateRoot, env.card.id), 'instance.yaml', key), now),
      // MAIN-OUT-OF-TRAIN-MERGE-DETECT rides the same slot: main vs the landing ledgers → alert ⊕ ratchet re-gate
      ...(require('./out-of-train-merge-door.js') as typeof import('./out-of-train-merge-door.js')).runOutOfTrainMergeDetect(env.card.id,
        { stateRoot: env.stateRoot, home: agentHome(env.stateRoot, env.card.id), post }, now),
    ],
    post: (key, to, body, kind) => (require('../live.js') as typeof import('../live.js')).livePostResult(env.stateRoot, env.card, env.card.id)(key, to, body, kind),
  };
  return d;
}
