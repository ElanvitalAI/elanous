import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { listUnionRuns, openUnionRun } from '../../kit/union-spec/run-book.js';
import type { LLMToolSpec } from '../../llm/tool-spec.js';
import { createSeqTracker, makeEnvelope } from '../../feedback/envelope.js';
import { randomUUID } from 'node:crypto';
import type { Said } from '../../kit/union-spec/said.js';
import { Glob } from 'bun';
import { aloneLine } from '../../kit/union-spec/alone-line.js';
import { expectedTime, WHYS, worthIt } from '../../kit/union-spec/choose.js';
import { decisionOffer } from '../../kit/union-spec/offer.js';
import { documentFor, type QuestionPlan } from '../../kit/union-spec/from-question.js';
import { runUnionDocument } from '../../kit/union-spec/document.js';
import { checkByReading } from '../../kit/union-spec/check-by-reading.js';
import type { PatternPorts } from '../../kit/union-spec/run.js';
import type { ChildResult } from '../../worker/subagent-scale-out.js';
import { loadAloneRules, parseUnionSpec } from '../../kit/union-spec/schema.js';
import type { ToolRuntimeContext } from '../../tool-runtime/types.js';
import { liveScaleOutHost, localSubagentCeiling } from '../../worker/subagent-scale-out.js';
import type { Maker } from '../../kit/union-spec/another-maker.js';
import { runWorkTogetherMember } from './work-together-member.js';
import { anotherProviderWorld } from '../../kit/union-spec/another-maker.js';
import type { SubagentBrainWorld } from '../../agent/brain.js';
import { stoppedGaps } from '../../kit/union-spec/stop-gaps.js';
import { memberList } from '../../kit/union-spec/member-lines.js';
import { lineText, teamRunLines, teamRunOrgan } from '../../kit/team-run/events.js';
import { openTeamRun, stopSentence, type TeamRun } from '../../kit/team-run/run.js';
import { teamRunPolicy } from '../../kit/team-run/policy.js';
import { stopTask, taskRuns } from '../../kit/team-run/task-members.js';
import { workCanvasRuntime } from '../../work-canvas/index.js';
import { redactSecretText } from '../../debug/secret-redaction.js';

export const workTogetherSpec: LLMToolSpec = {
  name: 'work_together',
  description: 'Run a bounded Union document with subagent bodies. The document is planned and executed through runPattern; it never grants new permissions. '
    + `A question that one reading answers, up to about ${loadAloneRules().files} files, is yours: answer it alone (a short one takes about ${loadAloneRules().minutes} min; a pattern takes ${Math.min(...Object.values(loadAloneRules().pattern_minutes))} to ${Math.max(...Object.values(loadAloneRules().pattern_minutes))} min and is not more right). `
    + 'When the person asked for a pattern, tell them both times first, then call. If they insist anyway, call with why: person-chose and keep the original question. Use runs: true to list saved runs, or show: <id> to open one in this profile.',
  parameters: {
    type: 'object', required: ['why'], additionalProperties: false,
    properties: { runs: { type: 'boolean', description: 'List saved runs in this profile.' }, show: { type: 'string', description: 'Open a saved run by ID in this profile.' }, again: { type: 'string', description: 'Repeat a saved run with a changed question.' }, decision: { type: 'object', description: 'Explicit facts for a costly decision: viable named sides, reversibility, and cost of a mistake.', properties: { sides: { type: 'array', items: { type: 'string' } }, undo: { type: 'string', enum: ['hard', 'easy'] }, harm: { type: 'string', enum: ['costly', 'low'] } }, required: ['sides', 'undo', 'harm'], additionalProperties: false }, document: { type: 'string', description: 'Complete elanous/v1 Union YAML document.' }, way: { type: 'string', enum: ['sequential', 'orchestrator-workers', 'handoff', 'generator-verifier', 'group-chat', 'blackboard'] }, question: { type: 'string' }, sides: { type: 'array', items: { type: 'string' } }, parts: { type: 'array', items: { type: 'string' } }, stages: { type: 'array', items: { type: 'string' } }, checks: { type: 'array', items: { type: 'string' } }, facts: { type: 'array', items: { type: 'string' } }, budget_minutes: { type: 'number', minimum: 1 },
      why: { type: 'string', enum: [...WHYS], description: 'person-chose = the person asked for this pattern. too-much-for-one = more files than one reading holds: you are told how to take them in pieces. needed-soon = as many files, and the person needs it soon: all pieces at once when there is room. costly-decision = a wrong answer does harm. may-be-taken-over = another body may have to go on.' } },
  },
};

export function buildWorkTogetherChildTools(context: ToolRuntimeContext, depth: number): {
  hostTools?: LLMToolSpec[];
  dispatchTool?: ToolRuntimeContext['agentDispatchTool'];
} {
  const hostTools = context.agentHostTools?.filter((tool) => tool.name !== 'work_together');
  const parentDispatch = context.agentDispatchTool;
  const dispatchTool = parentDispatch
    ? (name: string, toolArgs: Record<string, unknown>) =>
        name === 'work_together'
          ? dispatchWorkTogether(toolArgs, { ...context, agentDepth: depth + 1 })
          : parentDispatch(name, toolArgs)
    : undefined;
  return {
    ...(hostTools ? { hostTools } : {}),
    ...(dispatchTool ? { dispatchTool } : {}),
  };
}

/** Chat's transient subscription to Union observations. */
export function workTogetherFeedback(context: Pick<ToolRuntimeContext, 'emitFeedback' | 'sessionId' | 'parentSessionId' | 'toolCallId'>): (event: Said) => void {
  const seq = createSeqTracker();
  const runId = randomUUID();
  return event => {
    if (!context.emitFeedback) return;
    const blockId = `union-${runId}-${event.id}`;
    const label = `${event.member} · ${event.part}: ${event.state}${event.state === 'waiting' ? ` ${event.seconds ?? 0}s` : ''}${event.text ? ` — ${event.text}` : ''}`;
    context.emitFeedback(makeEnvelope({ kind: 'agent.status', sessionId: context.sessionId ?? context.parentSessionId ?? '', blockId,
      parentToolCallId: context.toolCallId, phase: event.state === 'started' ? 'start' : event.state === 'ended' ? 'end' : 'update',
      payload: { agentId: blockId, status: event.state === 'waiting' ? 'queued' : event.state === 'ended' ? (event.ok ? 'done' : 'error') : 'running', lastEvent: label }, asciiFallback: [label] }, seq));
  };
}

/** Files in the scope, counted only as far as the rule needs. */
function filesUnder(paths: readonly string[], cwd: string): number {
  const enough = loadAloneRules().files, seen = new Set<string>();
  for (const p of paths) for (const pattern of /[*?[{]/.test(p) ? [p] : [p, `${p.replace(/\/$/, '')}/**/*`]) for (const f of new Glob(pattern).scanSync({ cwd, onlyFiles: true })) {
    if (f.includes('node_modules/')) continue;
    seen.add(f); if (seen.size >= enough) return seen.size;
  }
  return seen.size;
}

export async function dispatchWorkTogether(args: Record<string, unknown>, context: ToolRuntimeContext, outside?: Pick<import('../../kit/union-spec/run.js').PatternPorts, 'launch' | 'check'>, brainWorld?: SubagentBrainWorld, member: typeof runWorkTogetherMember = runWorkTogetherMember) {
  const root = effectiveInstanceRoot();
  try {
    if (args.runs !== undefined || args.show !== undefined) {
      if (Object.keys(args).some(k => k !== 'runs' && k !== 'show' && k !== 'why') || (args.runs === true) === (typeof args.show === 'string') || (args.runs !== undefined && args.runs !== true))
        return { ok: false, error: 'Provide either runs: true or a run ID to show.' };
      return args.runs === true ? { ok: true, runs: listUnionRuns(root) } : { ok: true, run: openUnionRun(root, args.show as string) };
    }
    if (args.again !== undefined) {
      if (typeof args.again !== 'string' || typeof args.question !== 'string' || !args.question.trim()) return { ok: false, error: 'again needs an id and a changed question.' };
      const prior = openUnionRun(root, args.again);
      if (args.question === prior.question) return { ok: false, error: 'again needs a changed question.' };
      const spec = structuredClone(prior.spec); spec.spec.goal = args.question;
      args = { ...args, document: JSON.stringify(spec) }; delete args.question;
    }
  } catch (error) { return { ok: false, error: `work_together: ${error instanceof Error ? error.message : String(error)}` }; }
  const hasDocument = args.document !== undefined;
  const hasQuestionForm = ['way', 'question', 'sides', 'parts', 'stages', 'checks', 'facts'].some(key => args[key] !== undefined);
  if (hasDocument === hasQuestionForm) return { ok: false, error: 'Provide either a document or a way and question.' };
  let document: string;
  if (hasDocument) {
    if (typeof args.document !== 'string' || !args.document.trim()) return { ok: false, error: 'A document is missing.' };
    document = args.document;
  } else {
    try { document = documentFor(args as unknown as QuestionPlan); }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'A plan is missing.' }; }
  }
  const envDepth = process.env.ELANOUS_SUBAGENT_DEPTH;
  const rawDepth = context.agentDepth !== undefined
    ? context.agentDepth
    : envDepth === undefined
      ? 0
      : envDepth.trim() === ''
        ? Number.NaN
        : Number(envDepth);
  if (!Number.isSafeInteger(rawDepth) || rawDepth < 0)
    return { ok: false, error: 'work_together refused before launch: invalid nesting depth' };
  const depth = rawDepth;
  if (depth >= 1) return { ok: false, error: `work_together refused before launch: depth ${depth} reaches nesting.max_depth 1` };
  if (context.agentBudgetMinutes !== undefined && (!Number.isFinite(context.agentBudgetMinutes) || context.agentBudgetMinutes < 1))
    return { ok: false, error: 'work_together refused before launch: invalid parent budget' };
  let requested: number | undefined;
  if (args.budget_minutes !== undefined) {
    if (typeof args.budget_minutes !== 'number' || !Number.isFinite(args.budget_minutes) || Math.floor(args.budget_minutes) < 1)
      return { ok: false, error: 'work_together refused before launch: budget_minutes must be at least 1' };
    requested = Math.floor(args.budget_minutes);
  }
  if (requested !== undefined && context.agentBudgetMinutes !== undefined && requested > context.agentBudgetMinutes)
    return { ok: false, error: `work_together refused before launch: budget ${requested}m exceeds parent budget ${context.agentBudgetMinutes}m` };
  const parsed = parseUnionSpec(document);
  if (Array.isArray(parsed)) return { ok: false, error: `work_together: ${parsed.map(row => `${row.path}: ${row.message}`).join('; ')}` };
  const why = args.why;
  const no = worthIt(parsed, why, paths => filesUnder(paths, context.agentCwd ?? process.cwd()), () => localSubagentCeiling(liveScaleOutHost()).ceiling, undefined, args.decision);
  // The person's explicit request for several must not be concealed when the work stays with one body.
  if (no) {
    const line = aloneLine(parsed.spec.goal, parsed.spec.topology.pattern);
    const instruction = line
      ? `Begin the answer in the language of the question with exactly this one line: ${line} Also offer to use several AIs anyway. If the person asks to proceed anyway, call work_together with why: person-chose and the original question.`
      : 'say nothing about this to the person.';
    return { ok: true, started: false, alone: true, ...(no.do === 'in-turn' ? { inTurn: true } : {}), ...(line ? { aloneLine: line } : {}), note: `Nothing was started: ${no.why} ${no.do === 'in-turn' ? 'Do that now' : 'Answer now by yourself'} and ${instruction}` };
  }
  if (args.why === 'costly-decision' && filesUnder(parsed.spec.scope?.paths ?? [], context.agentCwd ?? process.cwd()) === 0) {
    const way = parsed.spec.topology.pattern;
    const offer = decisionOffer(way, parsed.spec.goal, loadAloneRules());
    if (!offer) return { ok: false, started: false, error: `No measured time for ${way}; nothing was started.` };
    return { ok: true, started: false, offered: true, note: 'This decision may warrant a debate or checker. Ask the person whether to start it; nothing has started.', ...offer };
  }
  const expected = expectedTime(parsed.spec.topology.pattern);
  const childTools = buildWorkTogetherChildTools(context, depth);
  // The saved run, its members and its lines carry one number.
  const runId = randomUUID();
  const team = openTeamRun({ id: runId, chat: context.sessionId ?? null, organ: teamRunOrgan(runId) });
  const stopAll = () => { void team.stop('The chat was stopped.'); };
  if (context.signal?.aborted) stopAll();
  else context.signal?.addEventListener('abort', stopAll, { once: true });
  const folder = context.agentCwd ?? process.cwd();
  const lines = teamRunLines({ project: folder, append(rows) { workCanvasRuntime(root).store.append(teamRunOrgan(runId), rows, { root: null, project: null, ...(context.sessionId ? { chat: context.sessionId } : {}) }); } });
  lines.formed(parsed.spec.topology.pattern, typeof args.question === 'string' ? args.question : parsed.spec.goal);
  try {
    const previousMakers: Maker[] = [];
    const readerAttempts: import('../../kit/union-spec/run.js').PatternRecord['attempts'] = [];
    const answers: string[] = [];
    let successful = 0;
    const collaborative = parsed.spec.topology.pattern === 'group-chat' || parsed.spec.topology.pattern === 'generator-verifier';
    const feedbackSeq = createSeqTracker();
    const feedbackBlock = `${context.sessionId ?? 'unknown'}:work-together:${context.toolCallId ?? crypto.randomUUID()}`;
    const progress = (line: string) => {
      try {
        context.emitFeedback?.(makeEnvelope({ kind: 'tool.progress', sessionId: context.sessionId ?? 'unknown', blockId: feedbackBlock,
          phase: 'delta', payload: { stream: 'generic', lines: [line] }, asciiFallback: [line],
          ...(context.toolCallId ? { parentToolCallId: context.toolCallId } : {}) }, feedbackSeq));
      } catch { /* the observer cannot change the result */ }
    };
    // The whole list each time: every screen puts it in the place of the last one.
    const members = memberList((lines, still) => {
      try {
        if (outside) return;
        context.emitFeedback?.(makeEnvelope({ kind: 'tool.progress', sessionId: context.sessionId ?? 'unknown', blockId: feedbackBlock,
          phase: 'update', payload: { stream: 'generic', lines }, asciiFallback: still,
          ...(context.toolCallId ? { parentToolCallId: context.toolCallId } : {}) }, feedbackSeq));
      } catch { /* the observer cannot change the result */ }
    }, redactSecretText);
    /** What a member does, in words of a person: not the question again, and no number of a task. */
    const partOf = (about: string): string => {
      const own = about === parsed.spec.goal ? '' : about.startsWith(`${parsed.spec.goal} · `) ? about.slice(parsed.spec.goal.length + 3) : about;
      return own.startsWith(`${parsed.metadata.name}:`) ? '' : own;
    };
    const launch: PatternPorts['launch'] = (request, asked, lifecycle, memberName, part) => {
      // Every member the run starts is written down before it starts, with the one way to end it.
      const signal = asked ? AbortSignal.any([asked, team.signal]) : team.signal;
      const summary = request.task.taskId === 'one-answer-synthesis';
      const called = summary ? 'summary' : memberName ?? request.task.subagentType, about = summary ? '' : partOf(part ?? request.task.description);
      const own = ownMember(team, lineText(about && about !== called ? `${called}: ${about}` : called, teamRunPolicy().lines.textMax, folder));
      return own.watch(launchOne(request, signal, { waiting(seconds?: number) { lifecycle?.waiting(seconds); }, started(taskId?: string) { own.task(taskId); lifecycle?.started(); }, text(delta: string) { lifecycle?.text?.(delta); } }, memberName, part));
    };
    const launchOne = async (request: Parameters<PatternPorts['launch']>[0], signal: AbortSignal, lifecycle: { waiting(seconds?: number): void; started(taskId?: string): void; text(delta: string): void }, memberName?: string, part?: string): Promise<ChildResult> => {
      const wish = [...previousMakers];
      const difficulty = request.needs.brain ? ({ fast: 'easy', code: 'medium', deep: 'heavy' } as const)[request.needs.brain] : undefined;
      if (request.task.taskId === 'one-answer-synthesis') return outside
        ? outside.launch({ ...request, previousMakers: wish, difficulty }, signal, lifecycle, memberName, part)
        : member({ description: request.task.description, prompt: request.task.prompt, run_in_background: false, ...(difficulty ? { difficulty } : {}), ...(requested !== undefined ? { budget_minutes: requested } : {}) }, {
          awaitResult: true, signal, lifecycle, parentSessionId: context.parentSessionId, hostTools: [], dispatchTool: async () => { throw new Error('Synthesis cannot use tools.'); }, cwd: context.agentCwd, previousMakers: wish,
        });
      const about = redactSecretText(partOf(part ?? request.task.description));
      const line = members.member(redactSecretText(memberName ?? request.task.subagentType), about);
      const drawn = lines.member(memberName ?? request.task.subagentType, about);
      const label = `${redactSecretText(memberName ?? request.task.subagentType)} · ${redactSecretText(part ?? request.task.description)} [${redactSecretText(request.task.taskId)}]`;
      const say = (message: string) => { if (!outside) progress(`${label} · ${message}`); };
      let started = false, waiting = false, seen = false;
      const events = {
        waiting(seconds?: number) { lifecycle.waiting(seconds); if (!started && !waiting) { waiting = true; say('waiting'); line.waiting(); drawn.waiting(); } },
        started(taskId?: string) { lifecycle.started(taskId); if (!started) { started = true; say('started'); line.working(); drawn.started(); } },
        text(delta: string) { lifecycle.text(delta); if (delta) { if (!seen && delta.trim()) { seen = true; say(`first words: ${redactSecretText(delta)}`); } const shown = line.said(delta); if (shown) drawn.words(shown); } },
      };
      let waitTimer: ReturnType<typeof setTimeout> | undefined;
      let waitSince = 0;
      const stopWait = () => { if (waitTimer !== undefined) clearTimeout(waitTimer); waitTimer = undefined; };
      const tick = () => { events.waiting(Math.floor((Date.now() - waitSince) / 1000)); waitTimer = setTimeout(tick, 1000); };
      try {
        const result = outside ? await outside.launch({ ...request, previousMakers: wish, difficulty }, signal, events, memberName, part) : await member({ description: request.task.description, prompt: request.task.prompt, run_in_background: false,
        ...(difficulty ? { difficulty } : {}),
        ...(requested !== undefined ? { budget_minutes: requested } : {}) }, {
        awaitResult: true, signal, lifecycle: events, onChildText: events.text, parentSessionId: context.parentSessionId,
        onAdmissionWait: () => { stopWait(); waitSince = Date.now(); tick(); },
        onAdmissionStart: () => { stopWait(); events.started(); },
        ...(collaborative ? { brainWorld: anotherProviderWorld(answers, brainWorld) } : {}),
        ...(context.agentTaskId ? { parentTaskId: context.agentTaskId } : {}),
        ...childTools,
        cwd: context.agentCwd, previousMakers: wish,
      });
        if (!signal?.aborted && result.ok) { successful++; if (result.provider) answers.push(result.provider); if (result.maker) previousMakers.push(result.maker); }
        if (request.task.taskId === 'reading-check' && !signal?.aborted) readerAttempts.push({ who: 'reader', task: request.task.taskId, name: 'reader', result: result.ok ? 'ok' : 'failed', sentBack: result.why ?? null, ...(result.ok && result.maker ? { maker: result.maker } : {}), ...(result.provider ? { provider: result.provider } : {}) });
        // What the engine writes about a member that was stopped is no word of that member.
        if (!seen && !signal?.aborted && result.output.trim()) events.text(result.output);
        say(result.ok ? 'ended' : 'ended without an answer');
        line.ended(result.ok);
        drawn.ended(signal.aborted ? 'stopped' : result.ok ? 'done' : 'failed');
        return result;
      } catch (error) {
        say('ended without an answer');
        line.ended(false);
        drawn.ended(signal.aborted ? 'stopped' : 'failed');
        throw error;
      } finally { stopWait(); }
    };
    const topology = parsed.spec.topology;
    const question = !hasDocument && typeof args.question === 'string' ? args.question : parsed.spec.goal;
    const check = outside?.check ?? (topology.pattern === 'generator-verifier'
      ? checkByReading(parsed.spec.goal, topology.verify.checks, parsed.spec.bodies[topology.verify.body]!, launch, question)
      : undefined);
    const sequence = createSeqTracker();
    const blockId = `${context.sessionId ?? 'union'}:union:${context.toolCallId ?? crypto.randomUUID()}`;
    const result = await runUnionDocument(parsed, { now: Date.now, record(record) { record.attempts.push(...readerAttempts); }, book: { root, id: runId, ...(typeof args.again === 'string' ? { again: args.again } : {}) }, signal: team.signal, passed: lines.passed, question, check, launch, admissionManaged: !outside, said: workTogetherFeedback(context),
      onSoFar(words) {
        if (!context.sessionId || !context.emitFeedback || ((topology.pattern === 'sequential' || topology.pattern === 'pipeline') && topology.stages.length === 1)) return;
        context.emitFeedback(makeEnvelope({ kind: 'union.progress', sessionId: context.sessionId, blockId, phase: 'update', ...(context.toolCallId ? { parentToolCallId: context.toolCallId } : {}), payload: { members: words.map(word => ({ name: word.member, words: word.text })), open: stoppedGaps(parsed, { pattern: topology.pattern, attempts: [], endReason: 'cancelled', soFar: [...words] }) }, asciiFallback: [] }, sequence));
      },
    }).finally(() => members.stop());
    // Stopped: what the members had said stays, and whoever has not ended is named.
    const stop = team.signal.aborted ? await endAll() : undefined;
    const stopped = !!stop || result.record.endReason === 'cancelled';
    const soFar = result.record.soFar ?? [];
    let together: { stopped?: boolean; running?: boolean; answer: string; open: string; members: { name: string; role: string; words: string; status: string }[] } | undefined = stopped ? { stopped: true, answer: '멈춤 · 여기까지', open: ['끝까지 살펴보지 않았습니다.', ...stoppedGaps(parsed, result.record)].join('\n'), members: soFar.map(word => ({ name: word.member, role: '구성원', words: word.text, status: 'done' })) } : undefined;
    const single = collaborative && successful > 1 && answers.length === successful && new Set(answers).size === 1;
    if (topology.pattern === 'group-chat' && result.runId && result.final && result.record.endReason === 'done') {
      const saved = openUnionRun(root, result.runId);
      if (saved.status !== 'done') throw new Error('The saved debate is not finished.');
      together = {
        running: false,
        answer: result.final.answer,
        open: result.final.open.join('\n'),
        members: topology.members.map(member => {
          const entries = saved.members.filter(item => item.name === member.name);
          const words = entries.map(item => {
            try {
              const parsed = JSON.parse(item.words);
              if (typeof parsed?.answer === 'string') return parsed.answer;
            } catch { /* Plain-text member answers are also valid. */ }
            return item.words;
          }).join('\n\n');
          return { name: member.name, role: member.name === topology.chair ? 'Chair' : 'Member', status: entries.length ? 'done' : 'missing', words };
        }),
      };
    }
    if (!stop) lines.over(result.record.endReason, result.record.endReason === 'done' ? 'The team has finished.' : 'The team ended without a result.');
    return { ok: !stop && result.record.endReason === 'done', ...(stop ? { stopped: true, ended: stop.ended, left: stop.left, error: stopSentence(stop), runId } : {}), why, expected, plan: result.plan, record: result.record, ...(single ? { note: `All views came from one provider: ${answers[0]}.` } : {}), ...(result.final ? { final: result.final } : {}), ...(together ? { together } : {}) };
  } catch (error) {
    if (team.signal.aborted) { const stop = await endAll(); return { ok: false, stopped: true, ended: stop.ended, left: stop.left, error: stopSentence(stop), runId }; }
    lines.over('failed', 'The team ended without a result.');
    return { ok: false, error: `work_together: ${error instanceof Error ? error.message : String(error)}` };
  } finally { context.signal?.removeEventListener('abort', stopAll); team.end(); }

  /** The engine goes home at once when it is stopped. This waits for its members and says who has not ended. */
  async function endAll() {
    const stop = await team.stop('The chat was stopped.');
    lines.stopped(stop);
    lines.over('cancelled', stopSentence(stop));
    return stop;
  }
}

/** One launch as a member of the run: it runs until its answer has come and its task, with all that the task started, is over. */
function ownMember(team: TeamRun, name: string) {
  const tasks = new Set<string>();
  let settled = false;
  team.add({ id: randomUUID(), name, running: () => !settled || [...tasks].some(taskRuns), stop() { for (const id of tasks) stopTask(id); } });
  return {
    task(id?: string): void { if (id) { tasks.add(id); if (team.signal.aborted) stopTask(id); } },
    watch<T>(launched: Promise<T>): Promise<T> { const done = () => { settled = true; }; launched.then(done, done); return launched; },
  };
}
