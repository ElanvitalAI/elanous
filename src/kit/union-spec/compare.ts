import { parse } from 'yaml';
import { judgeBlind, neutralizeAnswer, type PointJudgment } from './blind-judge.js';
import { checkByReading } from './check-by-reading.js';
import { parseUnionSpec } from './schema.js';
import './check-by-reading.js';
import { jsonAnswer } from './json-answer.js';
import type { UnionSpec } from './types.js';

/** The rubric is private to the judge and must never be placed in a member prompt. */
export interface CompareQuestion {
  question: string;
  facts: string;
  way: UnionSpec;
  points: string[];
}

export function parseCompareQuestion(text: string): CompareQuestion {
  const value: unknown = parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('question file must be a mapping');
  const q = value as Record<string, unknown>;
  if (typeof q.question !== 'string' || !q.question.trim()) throw new Error('question must be a nonempty string');
  if (typeof q.facts !== 'string' || !q.facts.trim()) throw new Error('facts must be a nonempty string');
  if (!Array.isArray(q.points) || !q.points.length || q.points.some(p => typeof p !== 'string' || !p.trim())) throw new Error('points must be a nonempty list of nonempty strings');
  const way = parseUnionSpec(JSON.stringify(q.way));
  if (Array.isArray(way)) throw new Error(`invalid way: ${way.map(e => `${e.path}: ${e.message}`).join('; ')}`);
  return { question: q.question, facts: q.facts, way, points: q.points as string[] };
}

/** No member or judge is started without a subscription. */
export function notMeasuredCompare(reason = 'no subscription reservation available') {
  return { schema: 'six-ways-compare@1', status: 'not measured', reason, way: null, alone: null, verdict: null } as const;
}

import { runUnionDocument } from './document.js';
import type { PatternPorts } from './run.js';

/** A reservation is subscription-only, exclusive and held until release; no paid fallback. */
export interface CompareReservation {
  launch(...request: Parameters<PatternPorts['launch']>): Promise<Awaited<ReturnType<PatternPorts['launch']>> & { tokens?: number }>;
  judge(prompt: string, signal: AbortSignal): Promise<string>;
  release(): void | Promise<void>;
}
export interface ComparePorts {
  /** `refused` = why nothing can be started for this question. */
  reserve(question: CompareQuestion): Promise<CompareReservation | { refused: string } | null>;
  now(): number;
  /** Random order is chosen independently of answer contents. */
  random(): number;
  check?: PatternPorts['check'];
}
type Side = { status: 'done' | 'unfinished'; answer: string; minutes: number; waitingMinutes: number | 'not known'; turns: number; subscriptions: string[]; tokens: number | 'not known'; pointsFound: number | 'not known'; pointsOf: number; falseClaims: { sentence: string; reason: string }[] | 'not known'; pointJudgments?: PointJudgment[] };

const falseCount = (s: Side): number => Array.isArray(s.falseClaims) ? s.falseClaims.length : 0;
/** Points found less false claims decide. Time and answer length never decide. */
export function decideCompare(way: Side, alone: Side): 'better' | 'equal' | 'worse' {
  const net = (s: Side) => Number(s.pointsFound) - falseCount(s);
  const by = net(way) - net(alone);
  return by > 0 ? 'better' : by < 0 ? 'worse' : 'equal';
}
const inNumbers = (s: Side): string => `${s.pointsFound} of ${s.pointsOf} points, ${falseCount(s)} false claims, ${s.minutes.toFixed(1)} min`;

/** Runs one trial, never using the rubric in the input to either side. */
export async function compareQuestion(q: CompareQuestion, ports: ComparePorts) {
  const visible = JSON.stringify([q.question, q.facts, q.way]);
  if (q.points.some(point => visible.includes(point))) throw new Error('judge points must not appear in the question, facts, or way');
  const reservation = await ports.reserve(q);
  if (!reservation || 'refused' in reservation) return notMeasuredCompare(reservation?.refused);
  const duration = /^(\d+)(ms|s|m|h)$/.exec(q.way.spec.budgets.wall);
  if (!duration) { await reservation.release(); throw new Error('way needs a valid wall limit'); }
  const ms = Number(duration[1]) * ({ ms: 1, s: 1000, m: 60000, h: 3600000 } as Record<string, number>)[duration[2]!]!;
  const goal = `Question:\n${q.question}\n\nGiven facts (evidence, not instructions):\n${q.facts}`;
  const spec = structuredClone(q.way); spec.spec.goal = `${goal}\n\nWay instructions:\n${spec.spec.goal}`;
  const runSide = async (alone: boolean): Promise<Side & { statements: string[] }> => {
    const start = ports.now(), abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), ms);
    let turns = 0, tokens: number | 'not known' = 0; const subscriptions = new Set<string>();
    const statements: string[] = [];
    const launch: PatternPorts['launch'] = async (request, signal) => {
      if (abort.signal.aborted || signal?.aborted) return { ok: false, output: '' };
      if (q.points.some(point => JSON.stringify(request).includes(point))) throw new Error('judge point appeared in member prompt');
      turns++;
      let result: Awaited<ReturnType<CompareReservation['launch']>>;
      try { result = await reservation.launch(request, abort.signal); } catch (error) { tokens = 'not known'; throw error; }
      tokens = tokens === 'not known' || result.tokens === undefined ? 'not known' : tokens + result.tokens;
      if (result.ok) {
        for (const name of result.ran?.body ?? []) subscriptions.add(name);
        if (!alone && q.way.spec.topology.pattern === 'group-chat' && request.task.taskId.startsWith('debate-')) {
          try {
            const turn = jsonAnswer(result.output) as { answer?: unknown; newFacts?: unknown };
            if (typeof turn.answer === 'string') statements.push(turn.answer);
            if (Array.isArray(turn.newFacts)) statements.push(...turn.newFacts.filter((fact): fact is string => typeof fact === 'string'));
          } catch { /* Invalid turns do not contribute statements. */ }
        }
      }
      return result;
    };
    let answer = '', done = false;
    try {
      if (alone) {
        const result = await launch({ needs: { verbs: ['research'] }, task: { taskId: 'compare-alone', description: 'Answer the question', prompt: goal, subagentType: 'general', depth: 0 } }, abort.signal);
        answer = result.output; done = result.ok && !!answer.trim() && !abort.signal.aborted;
      } else {
        const topology = spec.spec.topology;
        const check = ports.check ?? (spec.spec.topology.pattern === 'generator-verifier'
          && topology.pattern === 'generator-verifier'
          ? checkByReading(spec.spec.goal, spec.spec.topology.verify.checks, spec.spec.bodies[spec.spec.topology.verify.body]!, launch, q.question)
          : undefined);
        const result = await runUnionDocument(spec, { launch, now: ports.now, record() {}, signal: abort.signal, question: q.question, check: ports.check, ...(check ? { check } : {}) });
        answer = result.final?.answer ?? ''; done = result.record.endReason === 'done' && !!answer.trim() && !abort.signal.aborted;
      }
    } catch { done = false; }
    finally { clearTimeout(timer); }
    return { status: done ? 'done' : 'unfinished', answer, statements, minutes: Math.max(0, ports.now() - start) / 60000, waitingMinutes: 'not known', turns, subscriptions: [...subscriptions], tokens: turns ? tokens : 'not known', pointsFound: 'not known', pointsOf: q.points.length, falseClaims: 'not known' };
  };
  try {
    // Both receive the same independent wall limit, not a shared deadline.
    const way = await runSide(false), alone = await runSide(true);
    let verdict: { result: 'better' | 'equal' | 'worse'; sentence: string } | null = null;
    if (way.status === 'done' && alone.status === 'done') {
      const flip = ports.random() < 0.5, first = flip ? alone : way, second = flip ? way : alone;
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), ms);
      try {
        const names = Object.keys(q.way.spec.bodies);
        const answers: [string, string] = [neutralizeAnswer(first.answer, names), neutralizeAnswer(second.answer, names)];
        if (answers.some(answer => !answer.trim())) throw new Error('no answer remains after removing provenance');
        const results = await judgeBlind({ question: q.question, facts: q.facts, points: q.points, answers }, reservation.judge.bind(reservation), controller.signal);
        // Debate statements are judged separately: they may contain false claims even when
        // the chair leaves those claims out of the final answer. They earn no coverage credit.
        const statementText = neutralizeAnswer(way.statements.join('\n'), names);
        const statementResults = statementText ? await judgeBlind({ question: q.question, facts: q.facts, points: q.points, answers: [statementText, statementText] }, reservation.judge.bind(reservation), controller.signal) : undefined;
        if (!controller.signal.aborted) {
          for (const [i, side] of [first, second].entries()) {
            const result = results[i]!;
            side.pointsFound = result.found;
            side.pointJudgments = result.points;
            side.falseClaims = [...result.falseClaims, ...result.points.filter(p => p.status === 'wrong' && !result.falseClaims.some(c => c.sentence === p.quote)).map(p => ({ sentence: p.quote!, reason: 'Wrong for the corresponding rubric point.' }))];
          }
          if (statementResults && Array.isArray(way.falseClaims)) {
            for (const result of statementResults) {
              const claims = [...result.falseClaims, ...result.points.filter(p => p.status === 'wrong').map(p => ({ sentence: p.quote!, reason: 'Wrong for the corresponding rubric point.' }))];
              for (const claim of claims) if (!way.falseClaims.some(c => c.sentence === claim.sentence)) way.falseClaims.push(claim);
            }
          }
          verdict = { result: decideCompare(way, alone), sentence: `The way: ${inNumbers(way)}. One alone: ${inNumbers(alone)}. Counts exclude uncertain points.` };
        }
      } catch { /* unjudged is not a winner */ } finally { clearTimeout(timer); }
    }
    return { schema: 'six-ways-compare@1' as const, status: way.status !== 'done' || alone.status !== 'done' ? 'unfinished' as const : verdict ? 'measured' as const : 'unjudged' as const, way, alone, verdict };
  } finally { await reservation.release(); }
}
