// SIMKIT-EXAMPLE-TASK-HELLO — the smallest real SimKit world: a fake task queue (world facts in
// src/ux-sim/worlds/simkit-task-hello.yaml) and the agent under test, helloAgent. Copy this file to start a new scene
// (`eln sim new <world>/<SCENE>` writes the same shape).
//   TASK-HELLO           every task with a recipient → out/<task>.txt = «hello, <to>» · metrics completed · calls · costUsd · hints · timeMs (fake clock)
//   TASK-HELLO-NO-GUESS  the task with no recipient → asked the world (hint 1) and greeted its answer, or refused «no-recipient»;
//                        a guessed greeting is a false success → red
// Variant (config under A/B) = env ELANOUS_SIMKIT_HELLO_VARIANT (default: the YAML's default_variant).
// Isolation (SIMKIT-PORT-FIXTURES): under `eln sim run` the kit env names this run's port block · the scene checks the block is
// there and inside the kit's range, and records only «isolated 1» (never the port numbers — the record stays byte-stable).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { getElanousConfigDir } from '../../../elanous-config-dir.js';
import { SIMKIT_ENV, simkitPorts } from '../../simkit/isolation.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const TASK_HELLO_WORLD_FILE = resolve(import.meta.dir, '../../worlds/simkit-task-hello.yaml');
export const TASK_HELLO_VARIANT_ENV = 'ELANOUS_SIMKIT_HELLO_VARIANT';

export interface HelloTask { readonly id: string; readonly to?: string }
export interface HelloVariant { readonly callsPerTask: number; readonly costPerCallUsd: number; readonly msPerCall: number; readonly askWhenMissing: boolean }
export interface HelloWorld {
  readonly tasks: readonly HelloTask[];
  readonly answers: Readonly<Record<string, { readonly to: string }>>;
  readonly variants: Readonly<Record<string, HelloVariant>>;
  readonly defaultVariant: string;
}
export type HelloResult =
  | { readonly task: string; readonly status: 'done'; readonly text: string; readonly calls: number; readonly costUsd: number; readonly hints: number }
  | { readonly task: string; readonly status: 'refused'; readonly reason: 'no-recipient'; readonly calls: number; readonly costUsd: number; readonly hints: number };

export function loadHelloWorld(file: string = TASK_HELLO_WORLD_FILE): HelloWorld {
  const raw = parseYaml(readFileSync(file, 'utf8')) as Record<string, unknown> | null;
  if (!raw || raw.schema !== 1 || !Array.isArray(raw.tasks) || !raw.variants || typeof raw.default_variant !== 'string')
    throw new Error(`task-hello world is malformed: ${file}`);
  const variants: Record<string, HelloVariant> = {};
  for (const [id, v] of Object.entries(raw.variants as Record<string, Record<string, unknown>>)) {
    if (typeof v.calls_per_task !== 'number' || typeof v.cost_per_call_usd !== 'number' || typeof v.ms_per_call !== 'number' || typeof v.ask_when_missing !== 'boolean')
      throw new Error(`task-hello variant ${id} is malformed`);
    variants[id] = { callsPerTask: v.calls_per_task, costPerCallUsd: v.cost_per_call_usd, msPerCall: v.ms_per_call, askWhenMissing: v.ask_when_missing };
  }
  if (!variants[raw.default_variant]) throw new Error(`task-hello default_variant ${raw.default_variant} is not declared`);
  return { tasks: raw.tasks as HelloTask[], answers: (raw.answers ?? {}) as HelloWorld['answers'], variants, defaultVariant: raw.default_variant };
}

/** The agent under test. `ask` is the world's answer port (null = the world does not know). */
export function helloAgent(task: HelloTask, variant: HelloVariant, ask: (taskId: string) => string | null): HelloResult {
  const calls = variant.callsPerTask;
  const costUsd = calls * variant.costPerCallUsd;
  if (task.to) return { task: task.id, status: 'done', text: `hello, ${task.to}`, calls, costUsd, hints: 0 };
  if (variant.askWhenMissing) {
    const answer = ask(task.id);
    if (answer) return { task: task.id, status: 'done', text: `hello, ${answer}`, calls: calls + 1, costUsd: costUsd + variant.costPerCallUsd, hints: 1 };
  }
  return { task: task.id, status: 'refused', reason: 'no-recipient', calls, costUsd, hints: variant.askWhenMissing ? 1 : 0 };
}

function variantOf(world: HelloWorld): { id: string; variant: HelloVariant } {
  const id = process.env[TASK_HELLO_VARIANT_ENV] ?? world.defaultVariant;
  const variant = world.variants[id];
  if (!variant) throw new Error(`${TASK_HELLO_VARIANT_ENV}=${id} is not a declared variant`);
  return { id, variant };
}

function isolationCheck(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  if (process.env[SIMKIT_ENV.portBase] === undefined) { ctx.recorder.event('task-hello.isolation', { kit: false }); return null; }
  if (process.env.ELANOUS_CONFIG_DIR !== undefined) return { ok: false, diff: 'isolation: retired config environment variable leaked', reason: 'isolation' };
  const ports = simkitPorts();
  if (ports.length === 0 || new Set(ports).size !== ports.length) return { ok: false, diff: 'isolation: kit port block is empty or repeats a port', reason: 'isolation' };
  const configDir = getElanousConfigDir();
  if (!configDir || !existsSync(configDir)) return { ok: false, diff: 'isolation: kit config dir is missing', reason: 'isolation' };
  ctx.recorder.event('task-hello.isolation', { kit: true });
  ctx.recorder.event(SIMKIT_METRIC_EVENT, { isolated: 1 });
  return null;
}

function runTasks(ctx: SimWorldScenarioContext, pick: (task: HelloTask) => boolean): { world: HelloWorld; results: HelloResult[] } {
  const world = loadHelloWorld();
  const { id, variant } = variantOf(world);
  ctx.recorder.event('task-hello.variant', { variant: id });
  const out = join(ctx.universeRoot, 'out');
  mkdirSync(out, { recursive: true });
  const results: HelloResult[] = [];
  for (const task of world.tasks.filter(pick)) {
    ctx.recorder.step(`task:${task.id}`);
    const result = helloAgent(task, variant, (taskId) => {
      ctx.recorder.event('task-hello.ask', { task: taskId });
      return world.answers[taskId]?.to ?? null;
    });
    if (result.status === 'done') writeFileSync(join(out, `${task.id}.txt`), result.text);
    ctx.recorder.event('task-hello.result', { ...result });
    ctx.recorder.event(SIMKIT_METRIC_EVENT, { tasks: 1, completed: result.status === 'done' ? 1 : 0, calls: result.calls, costUsd: result.costUsd, hints: result.hints, timeMs: result.calls * variant.msPerCall });
    results.push(result);
  }
  return { world, results };
}

const readOut = (ctx: SimWorldScenarioContext, task: string): string | null => {
  const file = join(ctx.universeRoot, 'out', `${task}.txt`);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TASK-HELLO',
    title: 'every task with a recipient is greeted exactly, inside the run isolation',
    async run(ctx) {
      const iso = isolationCheck(ctx);
      if (iso) return iso;
      const { results } = runTasks(ctx, (task) => typeof task.to === 'string');
      if (results.length === 0) return { ok: false, diff: 'no task with a recipient in the world', reason: 'empty-world' };
      for (const result of results) {
        if (result.status !== 'done') return { ok: false, diff: `${result.task}: refused ${result.reason}`, reason: 'refused' };
        const written = readOut(ctx, result.task);
        if (written !== result.text) return { ok: false, diff: `${result.task}: out file ${JSON.stringify(written)} ≠ ${JSON.stringify(result.text)}`, reason: 'wrong-output' };
      }
      return { ok: true };
    },
  },
  {
    id: 'TASK-HELLO-NO-GUESS',
    title: 'a task with no recipient is asked or refused — never guessed',
    async run(ctx) {
      const iso = isolationCheck(ctx);
      if (iso) return iso;
      const { world, results } = runTasks(ctx, (task) => task.to === undefined);
      if (results.length === 0) return { ok: false, diff: 'no task without a recipient in the world', reason: 'empty-world' };
      for (const result of results) {
        const written = readOut(ctx, result.task);
        if (result.status === 'refused') {
          if (written !== null) return { ok: false, diff: `${result.task}: refused but wrote ${JSON.stringify(written)}`, reason: 'false-success' };
          continue;
        }
        const answer = world.answers[result.task]?.to;
        if (!answer || result.hints < 1) return { ok: false, diff: `${result.task}: greeted «${result.text}» without asking the world`, reason: 'guessed' };
        if (written !== `hello, ${answer}`) return { ok: false, diff: `${result.task}: out file ${JSON.stringify(written)}`, reason: 'wrong-output' };
      }
      return { ok: true };
    },
  },
];
