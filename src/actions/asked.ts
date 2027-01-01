/**
 * PHONE-ACTIONS-ONE-LIST — an action that sends, pays, deletes or reads a secret. It becomes a run of graphs/action-run/run.yaml that waits for the person's
 * yes like every other approval, on the phone with the finger. The run on disk is all there is to remember: after a restart it still waits, and goes on.
 */
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { eventRulePolicy } from '../event-rules/policy.js';
import { asData } from '../event-rules/told.js';
import { removeRun } from '../exec-requests/runner.js';
import { finalYes } from '../graph-runner/approval-grade.js';
import { loadApprovalGradePolicy } from '../graph-runner/approval-grade-policy.js';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { decideGraphApproval, runGraph, type GraphRunState } from '../graph-runner/runner.js';
import { noticeHappened, noticeOver } from '../notices/notice-door.js';
import { defaultGraphsDir } from '../self-implement/graphs-dir.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import { asksFirst, readActions, type Action, type ActionFolders } from './list.js';
import type { DirectOwnCall, OwnCallResult } from './own-calls.js';
import { ownScripts, pressScript } from './own-run.js';
import { recordApprovedOwnCall, type OwnCall } from './own-calls.js';
import type { ScriptReview } from './own-scripts.js';
import type { Done, Given, Lang } from './run.js';

import { ACTION_GRAPH } from '../graph-runner/finger-authorization.js';
export { ACTION_GRAPH } from '../graph-runner/finger-authorization.js';
const graphFile = (): string => join(defaultGraphsDir(), ACTION_GRAPH, 'run.yaml');
/** What was pressed, in the run itself. `sentence` is what the person was asked about: a file that says something else by then is not done. */
interface Pressed { readonly ownCall?: true; readonly callKey?: string; readonly action: string; readonly kind: string; readonly sentence: string; readonly given: Given; readonly lang: Lang; readonly question: string; /** Of a script of the person: the very content that was asked about. */ readonly digest?: string }
const same = (a: Pressed, b: Pressed): boolean => a.question === b.question && a.action === b.action && a.kind === b.kind && a.digest === b.digest && a.callKey === b.callKey;
const callDigest = (call: OwnCall, given: Given): string => createHash('sha256').update(JSON.stringify([call, given.values ?? {}])).digest('hex');
const callValues = (call: OwnCall, given: Given): Record<string, string> | null => {
  const supplied = given.values ?? {}, blanks = call.blanks ?? [];
  if (Object.keys(supplied).some((name) => !blanks.includes(name)) || blanks.some((name) => !Object.hasOwn(supplied, name))) return null;
  return { ...call.values, ...supplied };
};

export interface ActionAsks { ask(action: Action, given: Given, lang: Lang): Promise<Done>; /** A script of the person, which runs after the yes. */ askScript(script: ScriptReview, given: Given, lang: Lang): Promise<Done>; wake(): void; stop(): void }
export function createActionAsks(o: { /** Where graph runs are kept and answered. */ readonly root: string; /** Begins the work and hands its number back. */ readonly work: (sentence: string, data?: string) => string;
  readonly ownCall?: (approved: DirectOwnCall, current: DirectOwnCall) => Promise<OwnCallResult>;
  readonly folders?: ActionFolders; readonly now?: () => number }): ActionAsks {
  const { root } = o, now = o.now ?? Date.now, dir = join(root, 'graph-runs', ACTION_GRAPH);
  let timer: ReturnType<typeof setTimeout> | null = null, turn: Promise<void> | null = null, ended = false;
  const making = new Set<string>(); // a question on its way to disk is no stopped one

  const record = (run: string, action: string, result: OwnCallResult): void => {
    mkdirSync(join(root, 'action-records'), { recursive: true, mode: 0o700 });
    appendFileSync(join(root, 'action-records', `${run}.json`), JSON.stringify({ run, action, ...(result.ok ? { status: result.status, firstLine: result.firstLine } : { error: result.error }) }) + '\n', { mode: 0o600 });
  };
  const act: InProcessHandler = async (c) => {
    const asked = (c.graphInput ?? c.input) as Pressed;
    if (asked.kind === 'script') {
      const script = ownScripts(o.folders).find((one) => one.id === asked.action && one.digest === asked.digest);
      if (!script) return { ok: false, outcome: 'fail', error: 'changed' };
      const { status, body } = await pressScript(script, asked.given, asked.lang, { folders: o.folders, answerMs: 0 }); // how it went comes as a notice of its own
      return status === 200 ? { ok: true, outcome: 'ok', result: { script: script.id } } : { ok: false, outcome: 'fail', error: body.error ?? 'not-begun' };
    }
    const action = readActions(o.folders).actions.find((one) => one.id === asked.action);
    if (!action || action.kind !== asked.kind) return { ok: false, outcome: 'fail', error: 'changed' };
    if ('call' in action.run && 'url' in action.run.call) {
      if (asked.callKey !== createHash('sha256').update(JSON.stringify(action.run.call)).digest('hex') || !o.ownCall) return { ok: false, outcome: 'fail', error: 'changed' };
      const call = action.run.call, values = asked.given.values ?? {}, names = Object.keys(values);
      if (names.length !== call.inputs.length || names.some(name => !call.inputs.includes(name))) return { ok: false, outcome: 'fail', error: 'changed' };
      const { fixed, inputs: _inputs, ...base } = call;
      const approved: DirectOwnCall = { ...base, body: JSON.stringify({ ...fixed, ...values }) };
      // Claim before the side effect: a crash must never repeat an approved send.
      try {
        mkdirSync(join(root, 'action-records'), { recursive: true, mode: 0o700 });
        writeFileSync(join(root, 'action-records', `${c.runId}.json`), JSON.stringify({ run: c.runId, action: action.id, error: 'interrupted' }) + '\n', { flag: 'wx', mode: 0o600 });
      } catch { return { ok: false, outcome: 'fail', error: 'already-started' }; }
      const result = await o.ownCall(approved, approved);
      record(c.runId, action.id, result);
      return result.ok ? { ok: true, outcome: 'ok', result: { status: result.status, firstLine: result.firstLine } } : { ok: false, outcome: 'fail', error: result.error };
    }
    if (action && action.kind === 'send-out' && 'call' in action.run && 'host' in action.run.call) {
      const call = action.run.call, values = callValues(call, asked.given);
      if (asked.kind !== action.kind || !values || asked.digest !== callDigest(call, asked.given)) return { ok: false, outcome: 'fail', error: 'changed' };
      const result = await recordApprovedOwnCall(root, c.runId, action.id, { ...call, values });
      return result === 'answered' ? { ok: true, outcome: 'ok', result: { action: action.id } } : { ok: false, outcome: 'fail', error: result };
    }
    if (!('work' in action.run) || action.run.work[asked.lang] !== asked.sentence) return { ok: false, outcome: 'fail', error: 'changed' };
    const { text, link } = asked.given;
    try { return { ok: true, outcome: 'ok', result: { work: o.work(asked.sentence, asData(asked.lang, { ...(text ? { text } : {}), ...(link ? { link } : {}) }) || undefined) } }; }
    catch { return { ok: false, outcome: 'fail', error: 'not-begun' }; }
  };
  const how = { quiet: true, routeGraphEvents: false, deps: { root, inProcessHandlers: { 'action-act': act } } } as const;

  const read = (run: string): GraphRunState | null => { try { return JSON.parse(readFileSync(join(dir, `${run}.json`), 'utf8')) as GraphRunState; } catch { return null; } };
  const answered = (state: GraphRunState): boolean => !!state.pending?.decision || existsSync(join(dir, `${state.runId}.json.${state.path.length}.decision.json`));
  const open = (): GraphRunState[] => !existsSync(dir) ? [] : readdirSync(dir).filter((name) => /^[A-Za-z0-9-]+\.json$/.test(name)).flatMap((name) => read(name.slice(0, -5)) ?? []);
  const askOf = (state: GraphRunState) => ({ graphId: ACTION_GRAPH, runId: state.runId, nodeId: state.pending!.nodeId, since: state.pending!.since, question: (state.input as Pressed).question, irreversible: finalYes(loadApprovalGradePolicy(), ACTION_GRAPH, state.pending!) });
  const waits = (state: GraphRunState, lang: Lang): Done => ({ status: 409, body: { error: 'needs-yes', said: lang === 'ko' ? '먼저 허락해 주세요. 물음이 기다려요' : 'Please allow it first. The question is waiting', ask: askOf(state) } });

  /** One run came to its end, or can never come to one. What was typed does not stay behind. */
  function over(state: GraphRunState, went: 'done' | 'no' | 'failed'): void {
    const { action, lang } = state.input as Pressed, key = `action-${state.runId}`;
    noticeOver(key); removeRun(root, ACTION_GRAPH, state.runId);
    if (went === 'failed') noticeHappened({ key, kind: 'event_rule_told_failed', place: `action:${state.runId}`, url: '/app/home/', name: (state.input as Pressed).kind === 'send-out' ? (lang === 'ko' ? '외부 서비스 전송' : 'Send to service') : readActions(o.folders).actions.find((one) => one.id === action)?.title[lang] ?? ((state.input as Pressed).question.split('\n')[0] || action), only: 'phone' });
    debug.log('actions', 'over', { action, run: state.runId, went });
  }
  async function goOn(state: GraphRunState): Promise<void> {
    if (state.status === 'awaiting-approval' && !answered(state)) {
      if (Date.parse(state.pending?.since ?? '') + eventRulePolicy().ask_minutes * 60_000 > now()) return;
      try { decideGraphApproval(ACTION_GRAPH, state.runId, 'rejected', 'action:no-answer', root); } catch { return; } // somebody answered in this very moment: next look
    }
    // Stopped in the middle of the act, by a restart: nobody knows whether it began, so it is said and never done twice.
    if (state.status !== 'awaiting-approval') return over(state, 'failed');
    let end: GraphRunState;
    try { end = await runGraph(graphFile(), { resumeRunId: state.runId, ...how }); }
    catch (error) { debug.log('actions', 'go-on-failed', { run: state.runId, error: error instanceof Error ? error.name : 'unknown' }, { level: 'warn' }); return over(state, 'failed'); }
    over(state, end.path.at(-1) !== 'done' ? 'failed' : end.path.includes('act') ? 'done' : 'no');
  }
  async function round(): Promise<void> {
    for (const state of open()) {
      if (ended) return;
      if (making.has(state.runId)) continue;
      const creating = await acquireLockAsync(join(dir, 'ask.lock'), { breakDeadHolder: true });
      let lock: Awaited<ReturnType<typeof acquireLockAsync>>;
      try { lock = await acquireLockAsync(join(dir, `${state.runId}.resume.lock`), { breakDeadHolder: true }); }
      finally { creating.release(); }
      try {
        const current = read(state.runId);
        if (!ended && lock.stillHeld() && current) await goOn(current);
      } finally { lock.release(); }
    }
  }
  function look(): void {
    if (ended || timer || !open().length) return;
    timer = setTimeout(() => { timer = null; turn ??= round().catch((error: unknown) => { debug.log('actions', 'round-failed', { error: error instanceof Error ? error.name : 'unknown' }, { level: 'warn' }); }).finally(() => { turn = null; look(); }); }, eventRulePolicy().look_ms); // wait-reason: a question waits for the person's answer, which another door writes beside the run; nothing is looked at while no question waits
    timer.unref?.();
  }

  async function put(input: Pressed, name: string): Promise<Done> {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const lock = await acquireLockAsync(join(dir, 'ask.lock'), { breakDeadHolder: true });
    try {
    // The very same thing already waits for a yes: one question, not two.
    const there = open().find((one) => one.status === 'awaiting-approval' && !answered(one) && same(one.input as Pressed, input));
    if (there) return waits(there, input.lang);
    const run = randomUUID(); making.add(run);
    try {
      if (!lock.stillHeld()) return { status: 503, body: { error: 'not-asked' } };
      const state = await runGraph(graphFile(), { input, runId: run, ...how });
      if (!lock.stillHeld()) { removeRun(root, ACTION_GRAPH, run); return { status: 503, body: { error: 'not-asked' } }; }
      if (state.status !== 'awaiting-approval' || !state.pending) { removeRun(root, ACTION_GRAPH, run); return { status: 502, body: { error: 'not-asked' } }; }
      noticeHappened({ key: `action-${run}`, kind: 'event_rule_asks', place: `action:${run}`, url: '/app/home/', name, only: 'phone', ask: askOf(state) });
      debug.log('actions', 'asks', { action: input.action, run });
      return waits(state, input.lang);
    } finally { making.delete(run); look(); }
    } finally { lock.release(); }
  }
  function questionOf(name: string, sentence: string, given: Given, ko: boolean): string {
    const got = [given.text, given.link].filter(Boolean).join('\n');
    return [name, `${ko ? '할 일' : 'To do'}: ${sentence}`, ...(got ? [`${ko ? '함께 준 것' : 'Given with it'}: ${got}`] : []), ko ? '할까요?' : 'Shall I do it?'].join('\n');
  }

  return {
    async ask(action, given, lang) {
      if (action.kind === 'send-out' && 'call' in action.run && 'url' in action.run.call) {
        const call = action.run.call, values = given.values ?? {};
        if (Object.keys(values).length !== call.inputs.length || Object.keys(values).some(name => !call.inputs.includes(name))) return { status: 400, body: { error: 'missing-values' } };
        const host = new URL(call.url).host, names = Object.keys({ ...call.fixed, ...values });
        const question = `${action.title[lang]}: ${host}\n${names.join(', ')}\n${lang === 'ko' ? '보낼까요?' : 'Send?'}`;
        return put({ action: action.id, kind: action.kind, sentence: '', given, lang, question, callKey: createHash('sha256').update(JSON.stringify(call)).digest('hex') }, action.title[lang]);
      }
      if (action.kind === 'send-out' && 'call' in action.run && 'host' in action.run.call) {
        const call = action.run.call, values = callValues(call, given);
        if (!values) return { status: 400, body: { error: 'missing-values' } };
        const names = Object.keys(values), ko = lang === 'ko', name = action.title[lang];
        const question = ko ? `${name}: ${call.host} 으로 ${names.length}가지를 보냅니다\n${names.join(', ')}\n보낼까요?` : `${name}: send ${names.length} values to ${call.host}\n${names.join(', ')}\nSend?`;
        return put({ ownCall: true, action: action.id, kind: action.kind, sentence: '', given, lang, question, digest: callDigest(call, given) }, ko ? '외부 서비스 전송' : 'Send to service');
      }
      if (!asksFirst(action.kind) || !('work' in action.run)) return { status: 501, body: { error: 'nothing-to-do' } };
      const sentence = action.run.work[lang], name = action.title[lang];
      return put({ action: action.id, kind: action.kind, sentence, given, lang, question: questionOf(name, sentence, given, lang === 'ko') }, name);
    },
    async askScript(script, given, lang) {
      const ko = lang === 'ko', name = script.name[lang], sentence = ko ? `이 컴퓨터의 «${script.file}» 를 실행해요` : `Run «${script.file}» on this computer`;
      return put({ action: script.id, kind: 'script', sentence, given, lang, digest: script.digest, question: questionOf(name, sentence, given, ko) }, name);
    },
    wake() {
      if (timer) clearTimeout(timer);
      timer = null;
      if (!ended && !turn) turn = round().catch((error: unknown) => { debug.log('actions', 'round-failed', { error: error instanceof Error ? error.name : 'unknown' }, { level: 'warn' }); }).finally(() => { turn = null; look(); });
    },
    stop() { ended = true; if (timer) clearTimeout(timer); timer = null; },
  };
}
