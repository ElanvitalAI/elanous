// SIM-WORLD worker · STOP-* (WORKER-UNIFY §2-7 · ONE-STOP-DOOR): a stop from the TUI, from els and from Telegram is ONE
// request shape ({who, target, reason}) in ONE id space (`<kind>:<id>`), judged by judgeStop at the target's own door,
// and leaves ONE ledger row. Real parts: requestStop · parseStopTarget · recordStop (JSONL in the scene universe) ·
// dispatchAgentStop · dispatchShellKill · stopDetachedShellCapsuleOutcome · judgeStop. Fakes: the registries' contents
// (an agent task / a shell handle) — and Telegram is the signal only (no bot transport in a scene).
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchAgentStop } from '../../../agent/agent-stop-tool.js';
import { AgentRegistry } from '../../../agent/registry.js';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { parseStopTarget, requestStop, stopLedgerPath, type StopDoor } from '../../../agent/stop-request.js';
import { createNextTuiBackgroundBridge } from '../../../repl/index.js';
import type { StopTargetKind } from '../../../agent/stop-door.js';
import { dispatchShellKill } from '../../../skills/tools/shell-runner.js';
import { stopDetachedShellCapsuleOutcome } from '../../../turn-capsule/shell-capsule.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

type Outcome = SimWorldScenarioOutcome;
const fail = (reason: string, diff: unknown): Outcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

/** A universe with an agent registry holding one task and a shell registry holding one handle, both owned by `owner`. */
function world(ctx: SimWorldScenarioContext, name: string, state: { agent: string; shell: string }) {
  const tag = `s${ctx.seed}-${ctx.engine}`;
  const root = join(ctx.universeRoot, `stop-${name}-${tag}`);
  mkdirSync(root, { recursive: true });
  const ledgerPath = join(root, 'stop-ledger.jsonl');
  const owner = `sess-${tag}`;
  const taskId = `task_${tag}`;
  const shellId = `sh-${ctx.seed}${ctx.engine === 'graph' ? 'g' : 'l'}`;
  const signals: string[] = [];
  const registry = new AgentRegistry();
  const task = { id: taskId, state: state.agent, parentSessionId: owner } as unknown as NonNullable<ReturnType<AgentRegistry['get']>>;
  registry.get = (id: string) => (id === taskId ? task : undefined);
  registry.abort = (id: string) => { signals.push(`agent:${id}`); return true; };
  const handle = { id: shellId, status: state.shell, kill: (sig: string) => { signals.push(`shell:${shellId}:${sig}`); } };
  const shells = { get: (id: string) => (id === shellId ? handle : undefined) } as never;
  const agentDoor: StopDoor = async (id, req) =>
    (await dispatchAgentStop({ taskId: id, reason: req.reason }, { registry, ...(req.requester ? { requester: req.requester } : {}), ledger: false })).stop!;
  const doors: Partial<Record<StopTargetKind, StopDoor>> = {
    agent: agentDoor, task: agentDoor,
    shell: async (id, req) => (await dispatchShellKill({ id }, shells, req.requester, { ledger: false })).stop!,
    capsule: (id, req) => stopDetachedShellCapsuleOutcome(id, req.requester, { ledger: false }),
  };
  const ledger = () => { try { return readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>); } catch { return []; } };
  return { owner, taskId, shellId, signals, doors, ledgerPath, ledger };
}

async function fromTui(ctx: SimWorldScenarioContext): Promise<Outcome> {
  // The REAL TUI door: the Next TUI background bridge's task-stop IPC (repl/index.ts createNextTuiBackgroundBridge) with a
  // background task in the global agent registry — the same path a person's Esc on a task row takes.
  const tag = `s${ctx.seed}-${ctx.engine}`;
  const session = `tui-sess-${tag}`;
  const taskId = `tui-task-${tag}-${Math.floor(ctx.random() * 1e6).toString(36)}`;
  const prev = process.env.ELANOUS_NEXT_TUI_BG_STATUS;
  const prevLedger = process.env.ELANOUS_STOP_LEDGER;
  process.env.ELANOUS_NEXT_TUI_BG_STATUS = '1';
  // The real bridge writes the real ledger path — pointed at this scene's universe, never the operating ledger.
  mkdirSync(join(ctx.universeRoot, `stop-tui-${tag}`), { recursive: true });
  process.env.ELANOUS_STOP_LEDGER = join(ctx.universeRoot, `stop-tui-${tag}`, 'stop-ledger.jsonl');
  const task = globalAgentRegistry.register({ name: 'sim-stop' } as never, 'sim', { id: taskId });
  Object.assign(task, { state: 'running', background: true, parentSessionId: session });
  const bridge = createNextTuiBackgroundBridge(session, () => 0);
  try {
    if (!bridge) return fail('TUI background bridge not created', '');
    process.emit('message' as never, { type: 'elanous.next-tui.task-stop', sessionId: session, taskId, reason: 'person pressed Esc on the task row' } as never);
    if (!task.controller.signal.aborted) return fail('TUI task-stop did not abort the task', task.state);
    const rows = readFileSync(stopLedgerPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((r) => r.target === `task:${taskId}`);
    if (rows.length !== 1 || rows[0]!.who !== `tui:${session}` || rows[0]!.stopped !== true || rows[0]!.reason !== 'person pressed Esc on the task row')
      return fail('TUI stop ledger row wrong', rows);
    // The id space reads the bare id as the same agent registry task.
    if (parseStopTarget(taskId)?.target !== `agent:${taskId}`) return fail('bare id not read in the id space', taskId);
    return { ok: true };
  } finally {
    bridge?.dispose();
    Object.assign(task, { state: 'aborted', background: false }); // leaves no live row for other scenes
    if (prev === undefined) delete process.env.ELANOUS_NEXT_TUI_BG_STATUS; else process.env.ELANOUS_NEXT_TUI_BG_STATUS = prev;
    if (prevLedger === undefined) delete process.env.ELANOUS_STOP_LEDGER; else process.env.ELANOUS_STOP_LEDGER = prevLedger;
  }
}

async function fromEls(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = world(ctx, 'els', { agent: 'running', shell: 'running' });
  const pane = `p${ctx.seed}`;
  const r = await requestStop({ who: `els:${pane}`, target: w.shellId, reason: 'stop from the els tab', requester: w.owner }, w.doors, { ledgerPath: w.ledgerPath });
  if (r.target?.kind !== 'shell' || !r.outcome.stopped || w.signals.join(',') !== `shell:${w.shellId}:SIGTERM`)
    return fail('els stop did not reach the shell door', { r, signals: w.signals });
  // A pane of another session asking for this session's task is refused, and that refusal is a ledger row too.
  const stranger = await requestStop({ who: `els:${pane}`, target: `agent:${w.taskId}`, reason: 'stranger', requester: 'someone-else' }, w.doors, { ledgerPath: w.ledgerPath });
  const rows = w.ledger();
  if (stranger.outcome.refused !== 'not-owner' || w.signals.length !== 1) return fail('foreign els stop was not refused', { stranger, signals: w.signals });
  if (rows.map((x) => `${x.who}|${x.target}|${x.stopped}|${x.refused ?? ''}`).join(',') !== `els:${pane}|shell:${w.shellId}|true|,els:${pane}|agent:${w.taskId}|false|not-owner`)
    return fail('els ledger rows wrong', rows);
  return { ok: true };
}

async function fromTelegram(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = world(ctx, 'telegram', { agent: 'running', shell: 'running' });
  const chat = `chat-${ctx.seed}`;
  const r = await requestStop({ who: `telegram:${chat}`, target: `agent:${w.taskId}`, reason: '대표 /stop', requester: w.owner }, w.doors, { ledgerPath: w.ledgerPath });
  const rows = w.ledger();
  if (!r.outcome.stopped || w.signals.length !== 1) return fail('Telegram stop signal not sent once', { r, signals: w.signals });
  if (rows[0]?.who !== `telegram:${chat}` || rows[0]?.reason !== '대표 /stop') return fail('Telegram ledger row wrong', rows);
  // A kind no door holds and an empty target are answers, not throws.
  const unknownKind = await requestStop({ who: `telegram:${chat}`, target: 'pod:job-1', reason: 'x' }, w.doors, { ledgerPath: w.ledgerPath });
  const empty = await requestStop({ who: `telegram:${chat}`, target: '  ', reason: 'x' }, w.doors, { ledgerPath: w.ledgerPath });
  if (unknownKind.outcome.stopped || unknownKind.outcome.refused !== 'not-found' || empty.outcome.refused !== 'missing-id' || empty.row.target !== '(empty)')
    return fail('unknown target answers wrong', { unknownKind, empty });
  return { ok: true };
}

async function alreadyFinished(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = world(ctx, 'finished', { agent: 'done', shell: 'completed' });
  const a = await requestStop({ who: `tui:${w.owner}`, target: `agent:${w.taskId}`, reason: 'late', requester: w.owner }, w.doors, { ledgerPath: w.ledgerPath });
  const s = await requestStop({ who: `els:p1`, target: `shell:${w.shellId}`, reason: 'late', requester: w.owner }, w.doors, { ledgerPath: w.ledgerPath });
  const c = await requestStop({ who: `telegram:c1`, target: `capsule:shell-zz${ctx.seed}-9`, reason: 'late', requester: w.owner }, w.doors, { ledgerPath: w.ledgerPath });
  if (w.signals.length !== 0) return fail('a finished target was signalled', w.signals);
  if (!a.outcome.alreadyEnded || !s.outcome.alreadyEnded || a.outcome.stopped || s.outcome.stopped) return fail('finished targets not alreadyEnded', { a, s });
  if (c.outcome.refused !== 'not-found') return fail('gone capsule not answered not-found', c);
  const rows = w.ledger();
  if (rows.length !== 3 || rows.some((x) => x.stopped !== false)) return fail('finished-target ledger rows wrong', rows);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'STOP-FROM-TUI', title: 'stop from the TUI through the real background-bridge task-stop IPC: the task aborts, one tui:<session> ledger row', run: fromTui },
  { id: 'STOP-FROM-ELS', title: 'stop from els reaches the shell door; a foreign pane is refused and recorded', run: fromEls },
  { id: 'STOP-FROM-TELEGRAM', title: 'stop from Telegram (signal only): one signal, one row; unknown kind / empty target are answers', run: fromTelegram },
  { id: 'STOP-ALREADY-FINISHED', title: 'stopping an already-finished id: no signal, alreadyEnded, still one ledger row each', run: alreadyFinished },
];
