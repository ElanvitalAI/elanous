import { ledgeredComputerUse, tokenUsage, type RunCostDeps, type TokenUsage } from '../../rtcu/run-cost-ledger.js';
import { noteGraphScreen } from '../../rtcu/graph-screen-row.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { openTaskCheckpoint } from '../../rtcu/task-checkpoint.js';
import { openRecipeStore, type Recipe, type RecipeDriver, type RecipeRunDeps, type RecipeStore } from './computer-use-recipe.js';
import { createUnifiedRecipeProvider, type UnifiedRecipeHost } from './unified-recipe.js';
import { createBrowserRecipeProvider, type BrowserRecipeHost } from './browser-recipe.js';
export type { BrowserRecipeHost } from './browser-recipe.js';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { setTimeout as delay } from 'node:timers/promises';
import Ajv2020 from 'ajv/dist/2020.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { McpClient, type McpToolCallResult } from '../../mcp/client.js';
import {
  emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityProvider,
} from '../capabilities.js';
import {
  attachComputerUseSupervisor, type ComputerUseSupervisor, type SupervisorClock, type SupervisorDeps,
  type SupervisorVerdict,
} from './computer-use-supervisor.js';
import { observedFrameHash } from './computer-use-host-native.js';
import { keyboardShortcutPlan } from './computer-use-shortcuts.js';
import { authorComputerUseScenario, authorLiveComputerUseScenario, keepLiveComputerUseScenario, liveScreenAction, type LiveScreenAction } from './computer-use-scenario.js';
import { computerUseExecutionGate } from './computer-use-execution-gate.js';
import { pickRoad, type RoadDecision } from './pick-road.js';

type Fields = Record<string, unknown>;
const revision = '3353e6265c6103ae8f437257df86f4077e17bda8';
// The published package omits test fixtures. Accept only the v1 subset used by
// the dry-run client. The contract test checks both directions against upstream.
const object = (properties: Fields, required: string[]) => ({
  type: 'object', additionalProperties: false, properties, required,
});
const textField = { type: 'string' };
const sequence = { type: 'integer', minimum: 0 };
const identifier = { type: 'string', minLength: 1, maxLength: 128 }; // v1 Envelope
const command = object({
  cmd_id: textField, line: textField, seq: sequence, frame_seq: sequence, ax_only: { type: 'boolean' },
  mode: { enum: ['dry-run', 'background', 'drive', 'guide'] },
  target: object({ x: { type: 'number' }, y: { type: 'number' },
    display: { ...sequence, maximum: 4294967295 } }, ['x', 'y']), // v1 DisplayId
  element: object({ table: textField, n: { type: 'integer', minimum: 1 } }, ['table', 'n']),
}, ['cmd_id', 'line']);
const optionalModel = { type: ['string', 'null'] };
const brainMessage = (type: string, data: Fields) => object({
  type: { const: type }, id: identifier, session: identifier, ts: { type: 'number', minimum: 0 }, data,
}, ['type', 'id', 'session', 'ts', 'data']);
const validate = new Ajv2020({ strict: false }).compile({ oneOf: [
  brainMessage('session.created', object({ session: identifier, brain: textField, provider: optionalModel,
    decider: optionalModel, voice_local: { type: 'boolean' } }, ['session', 'brain'])),
  brainMessage('computer.commands', object({ cmds: { type: 'array', items: command },
    frame_seq: sequence, turn: textField }, ['cmds'])),
] });

const tools = ['freefall_set_mode', 'freefall_observe', 'freefall_run_task', 'freefall_task_status',
  'freefall_stop', 'freefall_act'] as const;
// Check act is part of the pinned surface, but never expose it to a planning turn.
type Tool = Exclude<typeof tools[number], 'freefall_act'>;
function record(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export interface ComputerUseTransport {
  start(): Promise<void>;
  listTools(): Promise<readonly { name: string }[]>;
  callTool(name: Tool, args: Fields): Promise<McpToolCallResult>;
  dispose(): Promise<void>;
}

// MCP does not expose session.create, app binding or the command stream. The
// host owns an exclusive v1 session on the same brain and the catalog route.
// Never accept these capabilities, paths, credentials or budgets from YAML input.
export interface ComputerUseHost {
  gateway: { key: string; baseUrl: string; model: string };
  policy: { timeoutMs: number; pollMs: number };
  nativeExecution?: boolean;
  bind(request: Fields, signal: AbortSignal, execution?: 'drive' | 'background'): Promise<{
    revision: string; protocolVersion: number; created: unknown;
    targetApp: string; confirmations: boolean; capture: string;
    commands(taskId: number): Promise<readonly unknown[]>;
    /** Protocol v1 client side: the host executes one computer.commands entry and answers its
     *  computer.command.results entry. The adapter hands over one admitted command at a time, only after the
     *  supervisor judged it — this is the single execution boundary. */
    execute(cmd: Fields, signal: AbortSignal): Promise<unknown>;
    /** Clocks the brain measured itself (app response · feedback). Optional; adapter seams fill the rest. */
    clocks?(taskId: number): Promise<Partial<Record<SupervisorClock, number>>>;
    close(): Promise<void>;
  }>;
  /** Ledger root, clock and policy file of the supervisor elan (RTCU-ELAN-SUPERVISOR). Never from YAML input. */
  supervisor?: SupervisorDeps;
  /** The screen ledger writer (RTCU-NATIVE-SCREEN-LEDGER · apps/desktop computer-use-ledger.ts). */
  screenLedger?: { canWrite(): boolean };
  /** The native input engine (RTCU-NATIVE-INPUT-ENGINE). */
  inputEngine?: object;
  timeoutSignal?: (ms: number) => AbortSignal;
  transport?: () => ComputerUseTransport;
  /** Trusted host-supplied approved composition; never constructed from graph input. */
  approvedRecipe?: UnifiedRecipeHost;
  /** Trusted host-supplied signed recipe store for recipe@1 nodes. */
  recipeStore?: RecipeStore;
  /** Trusted host-supplied screen driver for recipe@1 replay. */
  recipeDriver?: RecipeDriver;
  /** Trusted host-supplied Mac shortcut runtime for API-first recipe@1 replay. */
  mac?: RecipeRunDeps['mac'] | ((recipe: Recipe, context: { graphId: string; runId: string; nodeId: string; signal?: AbortSignal; stateRoot?: string }) => RecipeRunDeps['mac'] | undefined);
}

function stdio({ key, baseUrl }: ComputerUseHost['gateway']): ComputerUseTransport {
  return new McpClient({
    id: 'freefall', command: ['freefall', 'mcp'], reconnectBackoffMs: [],
    spawn: (cmd, args) => spawn(cmd, args, { env: {
      PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: process.env.NODE_ENV,
      OPENAI_COMPATIBLE_API_KEY: key, FREEFALL_OPENAI_COMPATIBLE_BASE_URL: baseUrl,
      FREEFALL_CONFIRMATIONS: 'true', FREEFALL_MODE: 'dry-run',
    } }),
  });
}

function unpack(reply: McpToolCallResult): Fields {
  if (reply.isError) throw new Error('tool error');
  const value = reply.structuredContent ?? JSON.parse(reply.content?.find(c => c.type === 'text')?.text ?? '');
  if (!record(value)) throw new Error('malformed reply');
  return value;
}

function recipeKeyFromRequest(recipe: unknown): string | undefined {
  if (typeof recipe === 'string' && /^recipe-[0-9a-f]+$/.test(recipe)) return recipe;
  if (record(recipe) && typeof recipe.key === 'string' && /^recipe-[0-9a-f]+$/.test(recipe.key)) return recipe.key;
  return undefined;
}

export function createComputerUseProvider(host?: ComputerUseHost | BrowserRecipeHost | UnifiedRecipeHost, costs?: RunCostDeps): GraphCapabilityProvider {
  if (host && 'sequence' in host) return ledgeredComputerUse(createUnifiedRecipeProvider(host), costs);
  if (!host || !('recipe' in host)) {
    const standard = standardProvider(host);
    const approved = host?.approvedRecipe && createUnifiedRecipeProvider(host.approvedRecipe);
    return ledgeredComputerUse(async context => {
      const request = context.nodeInput ?? context.input;
      const wantsRecipe = record(request) && 'recipe' in request
        && (Boolean(approved || host?.recipeStore || host?.mac || host?.recipeDriver) || !('goal' in request));
      if (wantsRecipe) {
        if (approved) return approved(context);
        const key = recipeKeyFromRequest(request.recipe);
        if (!key) {
          const evidence = { runId: context.runId, lines: [], completed: [], stopAt: 0, reason: 'Approved recipe@1 required' };
          return { ok: true, outcome: 'rejected', result: { outcome: 'rejected', ...evidence }, evidence };
        }
        const root = context.stateRoot ?? host?.supervisor?.stateRoot ?? effectiveInstanceRoot();
        const store = host?.recipeStore ?? await openRecipeStore(join(root, 'rtcu', 'recipes'));
        const loaded = store.load(key);
        if (!loaded) {
          const evidence = { runId: context.runId, lines: [], completed: [], stopAt: 0, reason: 'Signed screen recipe unavailable' };
          return { ok: true, outcome: 'rejected', result: { outcome: 'rejected', ...evidence }, evidence };
        }
        const mac = typeof host?.mac === 'function' ? host.mac(loaded, context) : host?.mac;
        const driver: RecipeDriver = host?.recipeDriver ?? (mac
          ? { mode: 'drive', observe: mac.runtime.observe, async perform() { throw new Error('screen used'); } }
          : { mode: 'dry-run', observe: async () => ({ app: loaded.target_app, title: '', elements: [] }), async perform() {} });
        return createUnifiedRecipeProvider({
          sequence: { schema: 'recipe@1', name: key, steps: [{ kind: 'screen', key }] },
          screen: {
            store,
            ...(mac && { mac }),
            scenario: context.graphId,
            now: Date.now,
            planner: async () => ({ ok: false, reason: 'Review the screen recipe before retrying' }),
            driver,
          },
        })({ ...context, nodeInput: { type: 'computer-use', recipe: key } });
      }
      return standard(context);
    }, costs ?? host?.supervisor);
  }
  return ledgeredComputerUse(createBrowserRecipeProvider(host), costs);
}

function standardProvider(host?: ComputerUseHost): GraphCapabilityProvider {
  return async ({ nodeInput, input, signal, graphId, runId, nodeId, stateRoot }) => {
    const startedAt = new Date().toISOString();
    const request = nodeInput ?? input;
    let execution: 'drive' | 'background' | undefined;
    const lines: string[] = [];
    const liveActions: LiveScreenAction[] = [];
    let liveActionsComplete = true;
    const captureLiveAction = (line: string) => {
      const action = liveScreenAction(line);
      if (action) liveActions.push(action);
      else liveActionsComplete = false;
    };
    const layerCounts = { api: 0, dom: 0, a11y: 0, screen: 0 };
    // Only expose the bounded recipe protocol, never arbitrary brain command IDs.
    const recipeIds: (string | null)[] = [];
    const frameHashes: string[] = [];
    let usage: TokenUsage | null = null;
    const frames: string[] = [];
    let road: RoadDecision | undefined;
    const finish = (outcome: 'rejected' | 'needs-human' | 'failed' | 'done', stopReason: string,
      supervision?: Fields) => {
      const evidence = { mode: execution ?? 'dry-run', confirmations: true,
        confirmationsOverridden: record(request) && request.confirmations === false,
        lines, layerCounts: { ...layerCounts }, frameHashes, tokenUsage: usage, stopReason, startedAt, endedAt: new Date().toISOString(),
        ...(road && { road }), ...(supervision && { supervisor: supervision }) };
      let scenario = outcome === 'done' && record(request)
        ? execution
          ? liveActionsComplete && liveActions.length
            ? authorLiveComputerUseScenario({ graphId, runId, nodeId, targetApp: String(request.target_app).trim(), actions: liveActions })
            : undefined
          : authorComputerUseScenario({ graphId, runId, nodeId, targetApp: String(request.target_app).trim(), lines, frames })
        : undefined;
      if (scenario && 'mode' in scenario && scenario.mode === 'live') {
        try { keepLiveComputerUseScenario(stateRoot ?? host?.supervisor?.stateRoot ?? effectiveInstanceRoot(), scenario); }
        catch { scenario = undefined; }
      }
      noteGraphScreen(stateRoot ?? host?.supervisor?.stateRoot ?? effectiveInstanceRoot(), runId, { status: outcome, part: nodeId,
        ...(road?.road && { road: road.road, roadReason: road.reason }) });
      // A handled domain outcome must reach the graph's outcome map, including rejection.
      return { ok: true, outcome, result: { outcome, ...evidence, ...(scenario && { scenario }), ...(recipeIds.some(Boolean) && { recipeIds }) }, evidence };
    };
    if (!record(request)) return finish('rejected', 'invalid request');
    if (request.mode !== undefined && request.mode !== 'dry-run') {
      // Execution modes need a writable screen ledger ⊕ the supervisor elan ⊕ an input engine.
      const gate = computerUseExecutionGate({
        ledger: host?.screenLedger, supervisor: host?.supervisor, inputEngine: host?.inputEngine });
      if (!gate.open) return finish('rejected', gate.reason);
      if (!host?.nativeExecution || (request.mode !== 'drive' && request.mode !== 'background'))
        return finish('rejected', 'native execution unavailable');
      // The brain only plans. The client hand alone receives the requested execution mode.
      execution = request.mode;
    }
    const { goal, target_app, irreversible = [] } = request;
    const expectedTarget = request.screen_target;
    if (expectedTarget !== undefined && (!execution || !record(expectedTarget)
      || !Number.isSafeInteger(expectedTarget.x) || !Number.isSafeInteger(expectedTarget.y)))
      return finish('rejected', 'invalid recorded screen target');
    if (typeof goal !== 'string' || !goal.trim() || typeof target_app !== 'string' || !target_app.trim()
      || !Array.isArray(irreversible) || !irreversible.every(item => typeof item === 'string'))
      return finish('rejected', 'goal, target app or irreversible list invalid');
    if (['provider', 'model', 'decider', 'base_url'].some(key => Object.hasOwn(request, key)))
      return finish('rejected', 'host gateway only');
    const create = { type: 'session.create', data: { mode: 'dry-run', modes: ['dry-run'],
      capture: 'app', target_app, confirmations: true, drive_consent: false } };
    if ([...target_app].length > 256) return finish('rejected', 'invalid target app'); // v1 SessionCreate
    if (!host?.gateway.key.trim()) return finish('needs-human', 'Guardian gateway key required. No screen picture is available.');
    const { model, key, baseUrl } = host.gateway;
    if (!model.trim() || /chatgpt\s*:/i.test(model) || !URL.canParse(baseUrl)
      || !['127.0.0.1', '[::1]', 'localhost'].includes(new URL(baseUrl).hostname)
      || !/^https?:/.test(baseUrl)) return finish('rejected', 'local guardian gateway required');
    const { timeoutMs, pollMs } = host.policy;
    const { cleanup_timeout_ms: cleanupMs } = parseYaml(readFileSync(
      new URL('../../../graphs/policies/computer-use.yaml', import.meta.url), 'utf8'));
    const timeout = host.timeoutSignal ?? ((ms: number) => AbortSignal.timeout(ms));
    if (![timeoutMs, pollMs, cleanupMs].every(n => Number.isSafeInteger(n) && n > 0))
      return finish('rejected', 'invalid host budget');
    // Every run carries its supervisor elan. A supervisor that cannot attach fails the run closed.
    let supervisor: ComputerUseSupervisor;
    let preblock: SupervisorVerdict | undefined;
    try {
      supervisor = attachComputerUseSupervisor({ graphId, runId, nodeId, goal, targetApp: target_app, irreversible },
        host.supervisor);
      preblock = supervisor.preflight();
    } catch {
      return finish('failed', 'supervisor failed');
    }
    if (preblock) {
      try {
        const { card } = supervisor.close('needs-human', preblock);
        return finish('needs-human', 'supervisor: ' + preblock.kind, { stop: preblock.kind, card });
      } catch {
        return finish('failed', 'supervisor failed');
      }
    }
    let supervisorFault = false;
    const watch = <T>(observe: () => T): T => {
      try { return observe(); } catch (error) { supervisorFault = true; throw error; }
    };
    const clockNow = host.supervisor?.now ?? Date.now;
    const timed = async <T>(name: SupervisorClock, operation: () => Promise<T>): Promise<T> => {
      const began = clockNow();
      try { return await operation(); } finally { watch(() => supervisor.clock(name, clockNow() - began)); }
    };
    let reported: Partial<Record<SupervisorClock, number>> = {};
    const deadline = timeout(timeoutMs);
    // The supervisor's own deadline cuts any stalled wait (bind · tool call · poll), not only the gaps between polls.
    const abort = AbortSignal.any([...signal ? [signal] : [], deadline, supervisor.deadline]);
    let checkpoint: ReturnType<typeof openTaskCheckpoint> | undefined;
    let session: Awaited<ReturnType<ComputerUseHost['bind']>> | undefined;
    let client: ComputerUseTransport | undefined;
    let running = false;
    // The command being executed. Cleanup drains it first, so nothing is applied after stop and close.
    let inflight: Promise<unknown> | undefined;
    let securityCard: Fields | undefined;
    // A stalled peer may ignore cancellation. Bound each wait, including stop.
    const wait = async <T>(operation: Promise<T>, signal = abort): Promise<T> => {
      let cancel!: () => void;
      const cancelled = new Promise<never>((_, reject) => {
        cancel = () => reject(signal.reason);
        if (signal.aborted) cancel();
        else signal.addEventListener('abort', cancel, { once: true });
      });
      try { return await Promise.race([operation, cancelled]); }
      finally { signal.removeEventListener('abort', cancel); }
    };
    const decision = (outcome: Parameters<typeof finish>[0], stopReason: string,
      verdict?: SupervisorVerdict) => ({ outcome, stopReason, verdict });
    const halt = (verdict: SupervisorVerdict) => decision('needs-human', 'supervisor: ' + verdict.kind, verdict);
    const run = async () => {
      abort.throwIfAborted();
      if (execution) {
        try {
          checkpoint = openTaskCheckpoint(host.supervisor?.stateRoot,
            [graphId, runId, nodeId, goal, target_app, irreversible, execution], request.resume === true);
        } catch { return decision('needs-human', 'Screen task checkpoint unavailable; inspect before resuming'); }
        // Checkpoints do not retain target metadata; a resumed prefix cannot be reconstructed safely.
        if (checkpoint.count) liveActionsComplete = false;
        if (checkpoint.done) {
          if (expectedTarget !== undefined) {
            const prior = liveScreenAction(checkpoint.prefix[0] ?? '');
            if (!record(expectedTarget) || checkpoint.count !== 1 || prior?.kind !== 'click'
              || prior.x !== expectedTarget.x || prior.y !== expectedTarget.y)
              return decision('needs-human', 'Recorded screen target differs from the completed task');
          }
          return decision('done', 'Screen task already completed');
        }
      }
      const transportBegan = clockNow();
      const binding = host.bind(create, abort, execution);
      binding.then(late => { if (abort.aborted && !session) return late.close(); }).catch(() => {});
      session = await wait(binding);
      const { created } = session;
      if (session.revision !== revision || session.protocolVersion !== 1
        || !validate(created) || !record(created) || created.type !== 'session.created'
        || !record(created.data) || created.data.brain !== 'freefall/0.2'
        || !created.session || created.session !== created.data.session)
        return decision('rejected', 'Freefall version or protocol mismatch');
      if (session.targetApp !== target_app || session.confirmations !== true || session.capture !== 'app'
        || typeof session.execute !== 'function')
        return decision('rejected', 'unsafe session binding');
      abort.throwIfAborted();
      client = host.transport?.() ?? stdio(host.gateway);
      await wait(client.start());
      const names = new Set((await wait(client.listTools())).map(t => t.name));
      watch(() => supervisor.clock('transport', clockNow() - transportBegan));
      if (!tools.every(name => names.has(name))) return decision('rejected', 'incompatible MCP tools');
      const connected = client;
      const call = (name: Tool, args: Fields) => {
        abort.throwIfAborted();
        return wait(connected.callTool(name, args));
      };
      const mode = unpack(await call('freefall_set_mode', { mode: 'dry-run' }));
      if (mode.mode !== 'dry-run') return decision('rejected', 'unsafe mode');
      const observed = await timed('observe', () => call('freefall_observe', {}));
      const image = observed.content?.find(c => c.type === 'image' && c.mimeType === 'image/jpeg');
      const seen = unpack(observed);
      if (seen.mode !== 'dry-run' || typeof image?.data !== 'string' || !image.data)
        return decision('failed', 'missing dry-run frame');
      const frame = Buffer.from(image.data, 'base64');
      if (!frame.length || frame.toString('base64') !== image.data) return decision('failed', 'invalid frame');
      const frameHash = createHash('sha256').update(frame).digest('hex');
      frameHashes.push(frameHash);
      frames.push(image.data);
      // This host exposes no API or browser preflight; a valid frame confirms only the screen road.
      road = pickRoad({ signedApiForStep: 'unknown' }, { apiCheck: 'unknown', browser: 'unknown', screen: 'available' });
      watch(() => supervisor.frame(Number.isSafeInteger(seen.seq) ? seen.seq as number : undefined, frameHash));
      const provider = 'openai-compatible:' + model;
      abort.throwIfAborted();
      running = true;
      const inferenceBegan = clockNow();
      const initialTask = unpack(await call('freefall_run_task', {
        text: JSON.stringify({ goal, target_app, irreversible,
          keyboard_shortcuts: keyboardShortcutPlan(record(host.inputEngine) ? host.inputEngine.platform : undefined), ...(checkpoint?.count ? {
          resume: { completedCommands: checkpoint.count, completedPrefix: checkpoint.prefix,
            instruction: 'Restate completedPrefix exactly (keep redacted placeholders), then plan the remaining work from the current screen. The client skips the acknowledged prefix. Do not repeat completed work in the tail.' },
        } : {}) }), mode: 'dry-run', provider, decider: provider,
      }));
      if (typeof initialTask.task_id !== 'number' || !Number.isSafeInteger(initialTask.task_id)) throw new Error('bad task');
      let task_id: number = initialTask.task_id;
      const bound = session;
      let replanned = false;
      let recoveryRequested = false;
      let actionsAfterReplan = 0;
      // The command boundary: every command the brain emits is judged while the task still runs, before it is
      // admitted to the plan. A stop sends freefall_stop (running) and the offending command is never admitted.
      let reviewed = 0;
      const review = () => timed('dispatch', async () => {
        const commands: unknown[] = [];
        for (const envelope of await wait(bound.commands(task_id))) {
          if (!validate(envelope) || !record(envelope) || envelope.type !== 'computer.commands'
            || envelope.session !== created.session || !record(envelope.data) || !Array.isArray(envelope.data.cmds))
            return decision('failed', 'invalid command envelope');
          commands.push(...envelope.data.cmds);
        }
        if (commands.length < reviewed) return decision('failed', 'command stream rewound');
        for (const cmd of commands.slice(reviewed) as { cmd_id: string; line: string; mode?: string; frame_seq?: number }[]) {
          const index = reviewed++;
          if (!replanned && checkpoint && index < checkpoint.count) {
            if (!checkpoint.matches(index, cmd.line)) return decision('needs-human', 'Screen task resume prefix differs');
            continue;
          }
          abort.throwIfAborted();
          if (cmd.mode !== undefined && cmd.mode !== 'dry-run') return decision('rejected', 'unsafe command');
          if (!cmd.line.trim() || /[\r\n]/.test(cmd.line)) return decision('failed', 'invalid command line');
          if (expectedTarget !== undefined) {
            const action = liveScreenAction(cmd.line);
            if (!record(expectedTarget) || checkpoint?.completedPrefix().length || action?.kind !== 'click'
              || action.x !== expectedTarget.x || action.y !== expectedTarget.y
              || ('target' in cmd && cmd.target !== undefined) || ('element' in cmd && cmd.element !== undefined))
              return decision('needs-human', 'Recorded screen target did not match the proposed action');
          }
          // Plan → supervisor verdict → single delivery. A command the supervisor stops or cannot judge never
          // reaches the executor; the stop also sends freefall_stop while the task runs.
          const next = { ...cmd };
          const verdict = watch(() => supervisor.command(next, execution && { mode: execution, signal: abort }));
          if (verdict) return halt(verdict);
          recipeIds.push(cmd.cmd_id.startsWith('recipe:')
            ? (/^recipe:(tail|restate):[1-9]\d{0,15}$/.test(cmd.cmd_id) ? cmd.cmd_id : 'invalid') : null);
          lines.push(execution ? '[supervised action]' : redactSecretText(cmd.line.replaceAll(key, '[redacted]')));
          // Dry-run records the admitted line and delivers nothing, including an allowed click.
          // Drive and background still hand the command to the executor. A missing executor is refused above.
          // The run's abort signal (caller · host deadline · supervisor deadline) cancels the execution itself.
          checkpoint?.begin();
          const outcome = request.mode === 'dry-run'
            ? { cmd_id: cmd.cmd_id, ok: true, at: 0, observed: { via: 'dry-run', planned: [cmd.line] } }
            : await wait(inflight = bound.execute(next, abort));
          if (record(outcome) && outcome.recorded === true && outcome.reason === 'needs-human:security-module' && record(outcome.card)) {
            securityCard = outcome.card;
            return decision('needs-human', 'needs-human:security-module');
          }
          if (record(outcome) && outcome.reason === 'needs-human:dialog') return decision('needs-human', 'Dialog requires human attention');
          if (record(outcome) && outcome.reobserve === true && outcome.status === 'applied' && outcome.recorded === true) {
            checkpoint?.cancelPending();
            recoveryRequested = true;
            return undefined;
          }
          if (!record(outcome) || outcome.ok !== true) return decision('failed', 'command failed');
          const observed = record(outcome.observed) ? outcome.observed : undefined;
          const nextFrame = (observed && typeof observed.frameHash === 'string' && observed.frameHash)
            ? observed.frameHash
            : observedFrameHash(outcome as object);
          if (nextFrame) {
            watch(() => supervisor.frame(observed && Number.isSafeInteger(observed.seq) ? observed.seq as number : undefined, nextFrame));
          }
          checkpoint?.acknowledge(cmd.line);
          if (execution) {
            if (('target' in cmd && cmd.target !== undefined) || ('element' in cmd && cmd.element !== undefined)) liveActionsComplete = false;
            else captureLiveAction(cmd.line);
          }
          if (replanned) actionsAfterReplan++;
          layerCounts.screen++;
        }
        return undefined;
      });
      for (;;) {
        abort.throwIfAborted();
        const late = watch(() => supervisor.tick());
        if (late) return halt(late);
        if (!recoveryRequested) {
          const early = await review();
          if (early) return early;
        }
        if (recoveryRequested) {
          const stoppedTask = unpack(await call('freefall_stop', {}));
          if (stoppedTask.stopped !== true) return decision('failed', 'could not stop stale plan');
          const fresh = await timed('observe', () => call('freefall_observe', {}));
          const freshImage = fresh.content?.find(c => c.type === 'image' && c.mimeType === 'image/jpeg');
          const freshSeen = unpack(fresh);
          if (freshSeen.mode !== 'dry-run' || typeof freshImage?.data !== 'string' || !freshImage.data)
            return decision('failed', 'missing fresh frame');
          const bytes = Buffer.from(freshImage.data, 'base64');
          if (!bytes.length || bytes.toString('base64') !== freshImage.data) return decision('failed', 'invalid fresh frame');
          const hash = createHash('sha256').update(bytes).digest('hex');
          frameHashes.push(hash);
          frames.push(freshImage.data);
          watch(() => supervisor.frame(Number.isSafeInteger(freshSeen.seq) ? freshSeen.seq as number : undefined, hash));
          const nextTask = unpack(await call('freefall_run_task', { text: JSON.stringify({ goal, target_app, irreversible,
            completed: checkpoint?.completedPrefix() ?? [],
            instruction: 'An expected error dialog was dismissed. Use the fresh screen to plan only the remaining work; do not replay completed actions or the previous plan.',
            keyboard_shortcuts: keyboardShortcutPlan(record(host.inputEngine) ? host.inputEngine.platform : undefined),
          }), mode: 'dry-run', provider, decider: provider }));
          if (typeof nextTask.task_id !== 'number' || !Number.isSafeInteger(nextTask.task_id)) throw new Error('bad task');
          task_id = nextTask.task_id;
          reviewed = 0;
          replanned = true;
          recoveryRequested = false;
          actionsAfterReplan = 0;
          continue;
        }
        const task = unpack(await call('freefall_task_status', { id: task_id }));
        if (task.task_id !== task_id) throw new Error('wrong task');
        // Optional cumulative task usage. Replace snapshots; never sum repeated polls.
        // The pinned runner may omit this extension: keep unknown instead of estimating.
        usage = tokenUsage(task.tokenUsage);
        if (task.state === 'done') {
          const last = await review();
          if (last) return last;
          if (recoveryRequested) continue;
          break;
        }
        if (task.state !== 'active' && task.state !== 'queued') return decision('failed', 'task stopped');
        await delay(pollMs, undefined, { signal: abort });
      }
      running = false;
      watch(() => supervisor.clock('inference', clockNow() - inferenceBegan));
      if (bound.clocks) reported = await wait(bound.clocks(task_id)).catch(() => ({}));
      abort.throwIfAborted();
      if (!replanned && checkpoint && reviewed < checkpoint.count) return decision('needs-human', 'Screen task resume prefix incomplete');
      if (expectedTarget !== undefined && checkpoint?.completedPrefix().length !== 1)
        return decision('needs-human', 'Recorded screen target was not applied');
      if (replanned && actionsAfterReplan === 0) return decision('failed', 'missing fresh plan');
      if (checkpoint && (lines.length || checkpoint.count)) {
        return decision('done', 'task completed');
      }
      return lines.length ? decision('done', 'task completed') : decision('failed', 'missing plan');
    };
    let result: ReturnType<typeof decision>;
    let incomplete = false;
    try {
      result = await run();
    } catch {
      result = supervisorFault ? decision('failed', 'supervisor failed')
        : supervisor.deadline.aborted ? halt({ kind: 'time-limit', reason: 'run time limit exceeded' })
        : decision('failed', abort.aborted ? 'cancelled or timed out' : 'Freefall unavailable');
    } finally {
      // A cancelled run still owns its resources. Share one independent budget across all stages.
      const cleanup = timeout(cleanupMs);
      const stage = async (name: string, operation: () => Promise<unknown>) => {
        try {
          await wait(operation(), cleanup);
        } catch {
          incomplete = true;
          lines.push(`cleanup: ${name} ${cleanup.aborted ? 'timeout' : 'error'}`);
        }
      };
      if (inflight) await stage('execute', () => inflight!.then(() => {}, () => {}));
      if (running && client) await stage('stop', async () => {
        const reply = await client!.callTool('freefall_stop', {});
        if (reply.isError || (record(reply.structuredContent) && reply.structuredContent.stopped === false)) throw new Error('stop failed');
      });
      if (client) await stage('dispose', () => client!.dispose());
      if (session) await stage('close', () => session!.close());
      try {
        if (incomplete) checkpoint?.begin();
        else if (result!.outcome === 'done') checkpoint?.finish();
      } catch { incomplete = true; }
      finally { try { checkpoint?.close(); } catch { incomplete = true; } }
    }
    const settled = incomplete && result.outcome === 'done'
      ? decision('failed', '정리 미완') : result;
    try {
      const { card, clocks } = supervisor.close(settled.outcome, settled.verdict, reported);
      return finish(settled.outcome, settled.stopReason, { ...(settled.verdict && { stop: settled.verdict.kind, card }),
        ...(securityCard && { stop: 'security-module', card: securityCard }), clocks });
    } catch {
      return finish('failed', 'supervisor failed');
    }
  };
}

export function createComputerUseCapabilityRegistry(host?: ComputerUseHost | BrowserRecipeHost | UnifiedRecipeHost, base = emptyGraphCapabilityRegistry()) {
  const id = 'computer-use.run@1';
  const registry = registerGraphCapabilityContract(base, {
    id, input: { type: 'object' }, output: { type: 'object', required: ['outcome', 'lines'] },
  });
  return registerGraphCapabilityProviderDeclaration(registry, {
    id: 'computer-use', provides: [id], tier: 'byok', invoke: createComputerUseProvider(host),
  });
}
