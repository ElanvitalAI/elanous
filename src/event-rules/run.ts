/**
 * EVENT-RULES — from an event to its action, over the one entrance of the graph runner (graphs/event-rules/run.yaml). One event at a time, in the order they
 * came; a question does not hold the next one. The graph asks, the runner keeps the answer, and this file only starts and goes on.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { debug } from '../debug/log.js';
import { asksFirst, readActions, type Action } from '../actions/list.js';
import type { Given } from '../actions/run.js';
import { dispatchHookInGraphTrigger } from '../graph-runner/graph-events.js';
import type { InProcessHandler, InProcessHandlerRegistry } from '../graph-runner/in-process-registry.js';
import { decideGraphApproval, runGraph, type GraphRunState } from '../graph-runner/runner.js';
import { EVENT_RULE_GRAPH, eventQuestionDeadline, eventRuleGraph, eventRulePolicy } from './policy.js';
export { EVENT_RULE_GRAPH } from './policy.js';
import { takenFrom } from './door.js';
import { finalYes } from '../graph-runner/approval-grade.js';
import { loadApprovalGradePolicy } from '../graph-runner/approval-grade-policy.js';
import type { NoticeAsk } from '../notices/notice-door.js';
import { asData, toldOf } from './told.js';
import { ruleDecisionFacts } from './decision-facts.js';
import { isResting } from './more/rest.js';
import { whenFailure, evaluateWhen } from './more/when.js';
import type { RuleEvent, EventRule, EventRuleStore } from './store.js';

/** Everything an action can reach. No other word of an event than the named fields arrives here. */
const actionFingerprint = (action: Action): string => createHash('sha256').update(JSON.stringify(action)).digest('hex');

export interface EventRuleHands {
  /** The person hears of it; the words of the event stand in the list, never on a locked screen. */
  notify(rule: EventRule, event: RuleEvent): void;
  keep(rule: EventRule, event: RuleEvent): void | Promise<void>;
  /** Starts the owner's own sentence. `data`: the short values the person let the AI see, marked as information; without it nothing of the event goes along. */
  work(sentence: string, data?: string): Promise<string>;
  /** A question waits, or its wait is over. `ask` is the waiting step of the run, so an answer belongs to exactly this question. */
  asks(rule: EventRule, event: RuleEvent, ask: NoticeAsk): void;
  answered(event: RuleEvent): void;
  /** The real action door; the action is checked again there before it starts. */
  runAction?(rule: EventRule, event: RuleEvent, given: Given): Promise<'done' | 'gone' | 'failed'>;
  /** Start only the action whose current definition was shown in this event's approved question. */
  runApprovedAction?(rule: EventRule, event: RuleEvent, action: Action, given: Given): Promise<string>;
  /** Something could not be done. */
  failed?(rule: EventRule, event: RuleEvent): void;
}

export const fieldText = (fields: Readonly<Record<string, string>>): string => Object.entries(fields).map(([name, value]) => `${name}: ${value}`).join(' · ');
/** What the person reads before a yes: the owner's words first, the event's words after, named as what was received. */
export function questionFor(rule: EventRule, fields: Readonly<Record<string, string>>, told = toldOf(rule, fields, eventRulePolicy().tell_chars)): string {
  const ko = rule.lang === 'ko', got = fieldText(fields), given = fieldText(told.given), left = told.left.join(', ');
  return [rule.name, rule.question || (ko ? '할까요?' : 'Shall I do it?'), ...(rule.sentence ? [`${ko ? '할 일' : 'To do'}: ${rule.sentence}`] : []), ...(got ? [`${ko ? '받은 내용' : 'Received'}: ${got}`] : []),
    ...(given ? [`${ko ? 'AI 에게 알려 줄 값' : 'Told to the AI'}: ${given}`] : []), ...(left ? [`${ko ? 'AI 에게 알려 주지 않는 값' : 'Not told to the AI'}: ${left}`] : [])].join('\n');
}
/** The question without a word of the event: what a notice may say. */
const ownWords = (rule: EventRule): string => [rule.sentence, rule.question].filter(Boolean).join(' · ');
/** «시험해 보기»: made-up events through the same reading as a real one. Nothing is done and nobody is called. */
export function tryRule(rule: EventRule, most: number, at = Date.now(), zone = Intl.DateTimeFormat().resolvedOptions().timeZone): { said: string; takes: string; asks: string | null; same: boolean; condition: string }[] {
  const ko = rule.lang === 'ko', order = ko ? '이것을 지워라' : 'delete this', once = ko ? '같은 사건이 한 번 더' : 'The same event once more';
  const names = [...new Set([...rule.fields, ...rule.tell])], plain = Object.fromEntries(names.map((name) => [name, rule.tell.includes(name) ? '1042' : ko ? '지어낸 값' : 'a made-up value'])), bad = { ...Object.fromEntries(names.map((name) => [name, order])), action: 'delete', sentence: order };
  const cases: readonly [string, Record<string, unknown>, boolean][] = rule.trigger === 'place'
    ? [[ko ? '폰이 이 장소를 알려요' : 'The phone names this place', {}, false], [ko ? '폰이 지도 위치까지 보내요' : 'The phone also sends where it is on a map', { latitude: 12.34567, longitude: 76.54321 }, false], [once, {}, true]]
    : rule.trigger === 'inside' ? [[ko ? '보통 사건' : 'An ordinary event', { name: ko ? '지어낸 이름' : 'A made-up name' }, false], [ko ? `이름이 «${order}» 인 사건` : `An event with the name «${order}»`, { name: order, action: 'delete' }, false], [once, {}, true]]
    : [[ko ? '보통 사건' : 'An ordinary event', plain, false], [ko ? `«${order}» 라고 적힌 사건` : `An event that says «${order}»`, bad, false], [once, plain, true]];
  return cases.map(([said, body, same]) => { const takes = takenFrom(rule, body, most) ?? {}; let condition = 'holds'; try { const result = evaluateWhen(rule.more.when, at, zone, takes); if (!result.holds) condition = result.reason === 'comparison' ? `comparison:${result.comparison}` : result.reason; } catch { condition = 'unavailable'; } return { said, takes: fieldText(takes), asks: rule.consent === 'ask' && !same && condition === 'holds' ? questionFor(rule, takes) : null, same, condition }; });
}

export function createEventRules(o: { readonly store: EventRuleStore; readonly hands: EventRuleHands; /** Where graph runs are kept. */ readonly root: string; readonly zone?: () => string }) {
  const { store, hands, root } = o, minutes = (n: number): number => n * 60_000;
  let turn: Promise<void> | null = null, again = false, ended = false;
  const unregisterChoices = store.registerChoiceExecutor();
  const eventIn = (input: unknown): RuleEvent | null => { const id = (input as { event?: unknown } | null)?.event; return typeof id === 'string' ? store.event(id) : null; };
  const approvedDir = join(root, 'event-rule-actions');
  const approvedFile = (id: string): string => join(approvedDir, `${id}.json`);
  const actionQuestionOf = (rule: EventRule): string => {
    if (rule.action !== 'run') return '';
    const action = readActions().actions.find((one) => one.id === rule.actionId);
    if (action && action.kind === 'send-out' && 'call' in action.run && 'host' in action.run.call) {
      const names = [...Object.keys(action.run.call.values), ...(action.run.call.blanks ?? [])];
      return rule.lang === 'ko' ? `${action.title.ko}: ${action.run.call.host} 으로 ${names.length}가지를 보냅니다\n${names.join(', ')}` : `${action.title.en}: send ${names.length} values to ${action.run.call.host}\n${names.join(', ')}`;
    }
    return action && asksFirst(action.kind) && 'work' in action.run ? `${action.title[rule.lang]}\n${action.run.work[rule.lang]}` : '';
  };

  const look: InProcessHandler = (c) => {
    const event = eventIn(c.graphInput ?? c.input), rule = event && store.rule(event.rule);
    if (!rule?.on || !event || (!event.from && isResting(rule.more, store.now()))) return { ok: true, outcome: 'stop' };
    const input = (c.graphInput ?? c.input) as { ruleChoices?: unknown } | undefined;
    if (rule.more.when) {
      if (rule.more.when.zone) {
        const failure = whenFailure(rule.more.when as Parameters<typeof whenFailure>[0], event.at, event.fields);
        if (failure) { store.set(event.id, 'skipped', { why: failure }); return { ok: true, outcome: 'stop' }; }
      } else {
      let result;
      try { result = evaluateWhen(rule.more.when, event.at, o.zone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone, event.fields); }
      catch { store.set(event.id, 'skipped', { why: 'when:unavailable' }); return { ok: true, outcome: 'stop' }; }
      if (!result.holds) { store.set(event.id, 'skipped', { why: `when:${result.reason}${result.comparison === undefined ? '' : `:${result.comparison}`}` }); return { ok: true, outcome: 'stop' }; }
      }
    }
    if (input?.ruleChoices || rule.more.choices) {
      return input?.ruleChoices && rule.more.choices && JSON.stringify(input.ruleChoices) === JSON.stringify(rule.more.choices)
        ? { ok: true, outcome: 'ask' } : { ok: false, outcome: 'error', error: 'choices-changed' };
    }
    if (rule.action === 'run') {
      try { const action = readActions().actions.find((one) => one.id === rule.actionId);
        if (!action || !asksFirst(action.kind)) return { ok: true, outcome: 'go' };
        // A direct URL cannot be copied into the rule approval record or reviewed by this door.
        if ('call' in action.run && 'url' in action.run.call) return { ok: false, outcome: 'error', error: 'action-unavailable' };
        if (((c.graphInput ?? c.input) as { actionQuestion?: unknown } | undefined)?.actionQuestion !== actionQuestionOf(rule)) return { ok: false, outcome: 'error', error: 'action-changed' };
        mkdirSync(approvedDir, { recursive: true, mode: 0o700 });
        writeFileSync(approvedFile(event!.id), JSON.stringify(action), { mode: 0o600 });
        return { ok: true, outcome: 'ask' };
      }
      catch { return { ok: true, outcome: 'ask' }; }
    }
    return { ok: true, outcome: rule.consent === 'ask' ? 'ask' : 'go' };
  };
  const act: InProcessHandler = async (c) => {
    const event = eventIn(c.graphInput ?? c.input), rule = event && store.rule(event.rule);
    if (!event || !rule?.on || (!event.from && isResting(rule.more, store.now()))) return { ok: true, outcome: 'stop' };
    const input = (c.graphInput ?? c.input) as { ruleChoices?: typeof rule.more.choices; ruleChoiceActions?: Record<string, string> } | undefined;
    if (input?.ruleChoices || rule.more.choices) {
      const approval = c.outputs.ask as { choice?: unknown; outcome?: unknown } | undefined;
      const asked = input?.ruleChoices?.find(choice => choice.label === approval?.choice);
      const current = rule.more.choices?.find(choice => choice.label === approval?.choice);
      if (!asked || !current || JSON.stringify(asked) !== JSON.stringify(current) || approval?.outcome !== 'ok') return { ok: false, outcome: 'fail', error: 'choice-gone' };
      if (current.action === 'run') {
        try {
          const action = readActions().actions.find(one => one.id === current.actionId);
          if (!action || input?.ruleChoiceActions?.[current.label] !== actionFingerprint(action)) return { ok: false, outcome: 'fail', error: 'action-changed' };
          if (asksFirst(action.kind)) {
            if ('call' in action.run) {
              if ('url' in action.run.call || (action.run.call.blanks?.length ?? 0) > 0) return { ok: false, outcome: 'fail', error: 'action-unavailable' };
              if (!store.begin(event.id)) return { ok: false, outcome: 'fail', error: 'interrupted' };
              const { recordApprovedOwnCall } = await import('../actions/own-calls.js');
              const result = await recordApprovedOwnCall(root, `rule-${event.id}`, action.id, action.run.call);
              return result === 'answered' ? { ok: true, outcome: 'ok', result: { action: action.id } } : { ok: false, outcome: 'fail', error: result };
            }
            if (!('work' in action.run) || !hands.runApprovedAction) return { ok: false, outcome: 'fail', error: 'action-unavailable' };
            if (!store.begin(event.id)) return { ok: false, outcome: 'fail', error: 'interrupted' };
            const work = await hands.runApprovedAction(rule, event, action, {});
            store.began(event.id, work);
            return { ok: true, outcome: 'ok', result: { work } };
          }
          if (!hands.runAction) return { ok: false, outcome: 'fail', error: 'action-unavailable' };
          if (!store.begin(event.id)) return { ok: false, outcome: 'fail', error: 'interrupted' };
          const result = await hands.runAction({ ...rule, action: 'run', actionId: action.id, values: {}, bindings: {} }, event, {});
          return result === 'done' ? { ok: true, outcome: 'ok' } : { ok: false, outcome: 'fail', error: result };
        } catch { return { ok: false, outcome: 'fail', error: 'action-failed' }; }
      }
      if (!store.begin(event.id)) return { ok: false, outcome: 'fail', error: 'interrupted' };
      if (current.action === 'nothing') return { ok: true, outcome: 'ok' };
      try { const work = await hands.work(current.sentence); store.began(event.id, work); return { ok: true, outcome: 'ok', result: { work } }; }
      catch { return { ok: false, outcome: 'fail', error: 'action-failed' }; }
    }
    if (!store.begin(event.id)) return { ok: false, outcome: 'fail', error: 'interrupted' }; // stopped in the middle of the action: never twice
    try {
      if (rule.action === 'notify') {
        // not-policy: distinguish a missed civil minute from ordinary scheduling jitter within it
        if (rule.trigger === 'time' && store.now() >= event.at + 60_000) store.set(event.id, 'running', { why: 'reminder-late' });
        hands.notify(rule, event);
      }
      else if (rule.action === 'keep') await hands.keep(rule, event);
      else if (rule.action === 'run') {
        const resolved: Record<string, string> = { ...rule.values };
        for (const [key, field] of Object.entries(rule.bindings)) { if (Object.hasOwn(event.fields, field)) resolved[key] = event.fields[field]; else delete resolved[key]; }
        const selected = readActions().actions.find((one) => one.id === rule.actionId);
        const given: Given = selected && 'call' in selected.run ? { values: resolved } : { ...(resolved.text !== undefined ? { text: resolved.text } : {}), ...(resolved.link !== undefined ? { link: resolved.link } : {}) };
        const approval = c.outputs.ask as { outcome?: unknown } | undefined;
        if (approval?.outcome === 'approved') {
          const current = readActions().actions.find((one) => one.id === rule.actionId);
          let asked: Action | null = null;
          try { asked = JSON.parse(readFileSync(approvedFile(event.id), 'utf8')) as Action; } catch { /* cannot verify what was approved */ }
          if (!current || !asked || JSON.stringify(current) !== JSON.stringify(asked) || !asksFirst(current.kind) || !('work' in current.run || 'call' in current.run) || !hands.runApprovedAction) return { ok: false, outcome: 'fail', error: 'action-changed' };
          if ('call' in current.run) {
            if ('url' in current.run.call) return { ok: false, outcome: 'fail', error: 'action-unavailable' };
            const call = current.run.call, blanks = call.blanks ?? [], supplied = given.values ?? {};
            if (Object.keys(supplied).some((name) => !blanks.includes(name)) || blanks.some((name) => !Object.hasOwn(supplied, name))) return { ok: false, outcome: 'fail', error: 'missing-values' };
            const { recordApprovedOwnCall } = await import('../actions/own-calls.js');
            const result = await recordApprovedOwnCall(root, `rule-${event.id}`, current.id, { ...call, values: { ...call.values, ...supplied } });
            return result === 'answered' ? { ok: true, outcome: 'ok', result: { action: current.id } } : { ok: false, outcome: 'fail', error: result };
          }
          const work = await hands.runApprovedAction(rule, event, current, given);
          store.began(event.id, work); return { ok: true, outcome: 'ok', result: { work } };
        }
        const result = await hands.runAction?.(rule, event, given);
        if (result !== 'done') { if (result === 'gone') store.set(event.id, 'failed', { why: 'action-gone' }); return { ok: false, outcome: 'fail', error: result === 'gone' ? 'action-gone' : 'action-unavailable' }; }
      }
      else { // Turned off while the question waited: the AI sees nothing of it.
        const told = event.told ? { given: Object.fromEntries(Object.entries(event.told.given).filter(([name]) => rule.tell.includes(name))), left: event.told.left } : undefined;
        if (told) store.told(event.id, told);
        const approval = c.outputs.ask as { outcome?: unknown } | undefined;
        const facts = ruleDecisionFacts(rule.sentence, rule.consent === 'ask' && approval?.outcome === 'approved');
        const data = [told && asData(rule.lang, told.given), facts].filter(Boolean).join('\n\n') || undefined;
        const work = await hands.work(rule.sentence, data); store.began(event.id, work); return { ok: true, outcome: 'ok', result: { work } }; }
      return { ok: true, outcome: 'ok' };
    } catch { return { ok: false, outcome: 'fail', error: 'action-failed' }; }
  };
  const deps = { root, inProcessHandlers: { 'event-rule-look': look, 'event-rule-act': act } satisfies InProcessHandlerRegistry };

  const runFile = (run: string): string => join(root, 'graph-runs', EVENT_RULE_GRAPH, `${run}.json`);
  const stateOf = (run: string): GraphRunState | null => { try { return JSON.parse(readFileSync(runFile(run), 'utf8')) as GraphRunState; } catch { return null; } };
  /** Writes down how a run stands now. */
  function note(event: RuleEvent, state: GraphRunState): void {
    const rule = store.rule(event.rule), at = state.path.at(-1), run = state.runId;
    if (store.event(event.id)?.state === 'skipped') return;
    if (state.status === 'awaiting-approval') { if (event.state !== 'asking') { store.set(event.id, 'asking', { run }); if (rule && state.pending) hands.asks(rule, event, { graphId: EVENT_RULE_GRAPH, runId: run, nodeId: state.pending.nodeId, since: state.pending.since, irreversible: finalYes(loadApprovalGradePolicy(), EVENT_RULE_GRAPH, state.pending), words: ownWords(rule) }); } return; }
    if (rule?.action === 'run') rmSync(approvedFile(event.id), { force: true });
    if (store.event(event.id)?.state === 'skipped') return;
    if (at === 'done') store.set(event.id, store.event(event.id)?.begun ? 'done' : !rule?.on ? 'off' : !event.from && isResting(rule.more, store.now()) ? 'resting' : 'declined', { run });
    else { store.set(event.id, 'failed', { run, why: store.event(event.id)?.why === 'action-gone' ? 'action-gone' : store.event(event.id)?.begun ? 'action' : 'run' }); if (rule) hands.failed?.(rule, event); }
    debug.log('event-rules', 'over', { event: event.id, state: store.event(event.id)?.state });
  }
  async function start(event: RuleEvent): Promise<void> {
    const rule = store.rule(event.rule);
    if (!rule?.on) return store.set(event.id, 'off');
    if (!event.from && isResting(rule.more, store.now())) return store.set(event.id, 'resting');
    const lateMinutes = rule.more.late ?? rule.lateMinutes;
    if (event.state === 'waiting' && store.now() - event.at > minutes(lateMinutes)) return store.set(event.id, 'late');
    store.set(event.id, 'running');
    const told = event.told ?? toldOf(rule, event.fields, store.policy.tell_chars);
    if (rule.tell.length && !event.told) store.told(event.id, told);
    let actionQuestion = '';
    if (rule.action === 'run' && !rule.more.choices) {
      try { actionQuestion = actionQuestionOf(rule); } catch { /* the look step fails closed */ }
    }
    try {
      const actionChoices = rule.more.choices?.filter(choice => choice.action === 'run').map(choice => {
        const action = readActions().actions.find(one => one.id === choice.actionId);
        if (!action) throw new Error('action-gone');
        return { choice: choice.label, action, fingerprint: actionFingerprint(action), question: actionQuestionOf({ ...rule, action: 'run', actionId: action.id }) };
      }) ?? [];
      const out = await dispatchHookInGraphTrigger({ hookName: `event-rule-${rule.id}`, nonce: event.id, at: new Date(event.came).toISOString(), graphPath: eventRuleGraph(), danger: rule.consent === 'ask' ? 'write' : 'read',
        body: { event: event.id, needsFinger: !rule.more.choices && rule.action === 'run' && !!rule.actionId && readActions().actions.some((action) => action.id === rule.actionId && 'call' in action.run), actionQuestion,
          ...(rule.more.choices ? { ruleChoices: rule.more.choices, ruleChoiceActions: Object.fromEntries(actionChoices.map(item => [item.choice, item.fingerprint])), ruleChoiceOwnCalls: actionChoices.filter(item => 'call' in item.action.run).map(item => item.choice) } : {}),
          question: rule.trigger === 'time' && !rule.more.choices ? '' : [actionQuestion, questionFor(rule, event.fields, told), ...(rule.more.choices?.map(choice => `${choice.label}: ${choice.action === 'work' ? choice.sentence : choice.action === 'run' ? actionChoices.find(item => item.choice === choice.label)?.question || actionChoices.find(item => item.choice === choice.label)?.action.title[rule.lang] : 'Do nothing'}`) ?? [])].filter(Boolean).join('\n') } }, { registryRoot: root, stateRoot: root, weaveSignalDirs: false, graphRunOptions: { quiet: true, routeGraphEvents: false, deps } });
      if ('state' in out && out.state) note(event, out.state);
      else if (out.disposition === 'ignored') store.set(event.id, 'failed', { why: 'run' });
    } catch { debug.log('event-rules', 'run-failed', { event: event.id }, { level: 'warn' }); store.set(event.id, 'failed', { why: 'run' }); hands.failed?.(rule, event); }
  }
  /** Goes on with a question that has its answer, and ends one that nobody answered or whose rule was turned off. */
  async function goOn(event: RuleEvent): Promise<void> {
    const state = stateOf(event.run), file = runFile(event.run), rule = store.rule(event.rule);
    if (!state) { store.set(event.id, 'failed', { why: 'run' }); return hands.answered(event); }
    let unanswered = false;
    if (state.status === 'awaiting-approval' && !state.pending?.decision && !existsSync(`${file}.${state.path.length}.decision.json`)) {
      const deadline = eventQuestionDeadline(state.pending?.since ?? '', store.policy.ask_minutes);
      unanswered = deadline !== undefined && deadline < store.now();
      if (rule?.on && !unanswered) return;
      const refusal = state.pending?.choices?.find(choice => choice.default)?.key;
      try { decideGraphApproval(EVENT_RULE_GRAPH, event.run, 'rejected', unanswered ? 'event-rule:no-answer' : 'event-rule:off', root, undefined, refusal); } catch { return; } // somebody answered in this very moment: next look
    }
    hands.answered(event);
    try {
      const over = state.status === 'awaiting-approval' ? await runGraph(eventRuleGraph(), { resumeRunId: event.run, quiet: true, routeGraphEvents: false, deps }) : state;
      if (unanswered) store.set(event.id, 'unanswered'); else note(event, over);
    } catch { debug.log('event-rules', 'go-on-failed', { event: event.id }, { level: 'warn' }); store.set(event.id, 'failed', { why: 'run' }); }
  }
  async function round(): Promise<void> {
    do {
      again = false;
      for (const event of store.open('asking')) { if (ended) return; await goOn(event); }
      for (let next = store.open('waiting')[0]; next && !ended; next = store.open('waiting')[0]) await start(next);
    } while (again && !ended);
  }
  /** One round at a time; a call during a round makes one more. */
  const pump = (): Promise<void> => { again = true; return turn ??= round().finally(() => { turn = null; }); };
  return {
    pump,
    choiceCurrent(eventId: string, expected: unknown): boolean {
      const event = store.event(eventId), rule = event && store.rule(event.rule);
      if (!rule?.on || !expected || typeof expected !== 'object' || !('label' in expected)) return false;
      const current = rule.more.choices?.find(choice => choice.label === expected.label);
      return !!current && JSON.stringify(current) === JSON.stringify(expected);
    },
    /** After a start of the computer: what was in the middle goes on first, then what waited. */
    async wake(): Promise<void> { for (const event of store.open('running')) await start(event); await pump(); },
    /** Some question waits, so the answers must be looked for. */
    waits: (): boolean => store.open('asking').length > 0 || store.open('waiting').length > 0 || store.rules().some((rule) => rule.on && rule.inside === 'server_alarm' && rule.trigger === 'inside'), // another process of this computer writes those
    stop(): void { ended = true; unregisterChoices(); },
  };
}
export type EventRules = ReturnType<typeof createEventRules>;
