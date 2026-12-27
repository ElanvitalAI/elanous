import { join } from 'path';
import type { ExecutionSurfaceHandle, ExecutionSurfaceSpec } from '../../display/index.js';
import { ExecutionHistoryStore, type ExecutionHistoryRecord } from '../../execution-history.js';
import type { PluginTaskContribution, PluginTaskRunOptions } from './task-types.js';
import { prepareLocalModel } from './local-model-task.js';
import type { LLMProvider } from '../../llm/types.js';

type LocalTaskDeps = {
  prepare?: typeof prepareLocalModel;
  provider?: (baseUrl: string, model: string) => Promise<LLMProvider>;
};

export interface PluginTaskRuntime {
  pluginId: string;
  pluginDir: string;
  workspaceDir: string;
  execution?: {
    spawn(spec: ExecutionSurfaceSpec): ExecutionSurfaceHandle | Promise<ExecutionSurfaceHandle>;
  };
}

export type { PluginTaskRunOptions } from './task-types.js';

export class PluginTaskService {
  private tasks = new Map<string, { task: PluginTaskContribution; runtime: PluginTaskRuntime }>();
  private activeRuns = new Map<string, ExecutionSurfaceHandle>();
  private runRecords = new Map<string, string>();
  private localRuns = new Set<string>();

  constructor(private readonly history = new ExecutionHistoryStore(), private readonly localDeps: LocalTaskDeps = {}) {}

  registerPluginTasks(tasks: PluginTaskContribution[], runtime: PluginTaskRuntime): { dispose(): void } {
    const ids: string[] = [];
    for (const task of tasks) {
      const key = scopedTaskId(runtime.pluginId, task.id);
      this.tasks.set(key, { task, runtime });
      ids.push(key);
    }
    return {
      dispose: () => {
        for (const id of ids) {
          const handle = this.activeRuns.get(id);
          if (handle) handle.dispose();
          this.activeRuns.delete(id);
          this.tasks.delete(id);
        }
      },
    };
  }

  list(pluginId?: string): PluginTaskContribution[] {
    return [...this.tasks.entries()]
      .filter(([id]) => !pluginId || id.startsWith(`${pluginId}:`))
      .map(([, entry]) => entry.task)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  get(id: string, pluginId?: string): PluginTaskContribution | undefined {
    return this.resolve(id, pluginId)?.task;
  }

  async run(id: string, opts: PluginTaskRunOptions = {}, pluginId?: string): Promise<ExecutionSurfaceHandle> {
    const entry = this.resolve(id, pluginId);
    if (!entry) throw new Error(`plugin task not found: ${id}`);
    if (entry.task.local) return this.runLocal(entry.task, entry.runtime, opts);
    if (!entry.runtime.execution) throw new Error(`plugin task "${id}" requires execution service`);

    const key = scopedTaskId(entry.runtime.pluginId, entry.task.id);
    const previous = this.activeRuns.get(key);
    if (previous?.terminal.isAlive && entry.task.allowConcurrentRuns !== true) {
      throw new Error(`plugin task "${entry.task.id}" is already running`);
    }

    const spec = taskToExecutionSpec(entry.task, entry.runtime, opts);
    const record = this.history.start({
      pluginId: entry.runtime.pluginId,
      taskId: entry.task.id,
      spec,
    });
    const handle = await entry.runtime.execution.spawn(spec);
    this.activeRuns.set(key, handle);
    this.runRecords.set(record.id, key);
    handle.start();
    return handle;
  }

  private async runLocal(task: PluginTaskContribution, runtime: PluginTaskRuntime, opts: PluginTaskRunOptions): Promise<ExecutionSurfaceHandle> {
    const key = scopedTaskId(runtime.pluginId, task.id);
    if (this.localRuns.has(key)) throw new Error(`plugin task "${task.id}" is already running`);
    this.localRuns.add(key);
    try {
      const { model, baseUrl } = await (this.localDeps.prepare ?? prepareLocalModel)(task);
      const provider = this.localDeps.provider ? await this.localDeps.provider(baseUrl, model.id) : (await import('../../llm.js')).makeOnDeviceProvider(baseUrl, model.id);
      const spec: ExecutionSurfaceSpec = { id: `execution:${key}`, mode: 'batch', cwd: runtime.workspaceDir, title: task.label ?? task.id };
      const record = this.history.start({ pluginId: runtime.pluginId, taskId: task.id, spec });
      try {
        let text = '';
        const prompt = task.localModel!.prompt + (opts.input ? `\n\n${opts.input}` : '');
        let finishReason: string | undefined;
        if (!provider.streamChat) throw new Error('On-device model does not support streaming');
        for await (const event of provider.streamChat([{ role: 'user', content: prompt }], { signal: AbortSignal.timeout(120_000), onFinishReason: reason => { finishReason = reason; } })) {
          if (event.type === 'text') text += event.delta;
          if (event.type === 'finish') finishReason = event.reason;
        }
        if (!text.trim()) throw new Error('On-device model returned an empty answer');
        if (finishReason !== 'stop') throw new Error(`On-device model did not finish: ${finishReason ?? 'unknown'}`);
        this.history.finish(record.id, 'done', { stdout: text });
        return localResultHandle(spec.id!, runtime.pluginId, text);
      } catch (error) {
        this.history.finish(record.id, 'failed', { stderr: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    } finally {
      this.localRuns.delete(key);
    }
  }

  executionList(limit = 50): ExecutionHistoryRecord[] {
    return this.history.list(limit);
  }

  executionGet(id: string): ExecutionHistoryRecord | null {
    return this.history.get(id);
  }

  executionCancel(id: string): ExecutionHistoryRecord {
    const record = this.history.get(id);
    if (!record) throw new Error(`execution record not found: ${id}`);
    const key = this.runRecords.get(id);
    const handle = key ? this.activeRuns.get(key) : undefined;
    if (handle?.terminal.isAlive) handle.stop();
    if (key) this.activeRuns.delete(key);
    return this.history.finish(id, 'cancelled');
  }

  async executionRerun(id: string): Promise<ExecutionSurfaceHandle> {
    const record = this.history.get(id);
    if (!record?.taskId) throw new Error(`execution record not found or not rerunnable: ${id}`);
    return this.run(record.taskId, {}, record.pluginId);
  }

  private resolve(id: string, pluginId?: string): { task: PluginTaskContribution; runtime: PluginTaskRuntime } | undefined {
    if (pluginId) return this.tasks.get(scopedTaskId(pluginId, id));
    if (this.tasks.has(id)) return this.tasks.get(id);
    const matches = [...this.tasks.entries()].filter(([key, entry]) => key.endsWith(`:${id}`) || entry.task.id === id);
    return matches.length === 1 ? matches[0]![1] : undefined;
  }
}

function localResultHandle(id: string, pluginId: string, text: string): ExecutionSurfaceHandle {
  const lines = text.split('\n');
  const terminal = { start() {}, stop() {}, resize() {}, write() {}, render: () => text, isAlive: false };
  const surface: ExecutionSurfaceHandle['surface'] = { id, kind: 'execution', owner: `plugin:${pluginId}`, focus: 'none', priority: 0, render: () => lines };
  return { id, surface, terminal, start() {}, stop() {}, resize() {}, write() {}, render: () => lines, dispose() {} };
}

export function taskToExecutionSpec(
  task: PluginTaskContribution,
  runtime: PluginTaskRuntime,
  opts: PluginTaskRunOptions = {},
): ExecutionSurfaceSpec {
  const vars = {
    plugin: runtime.pluginDir,
    workspace: runtime.workspaceDir,
  };
  const cwd = interpolate(opts.cwd ?? task.cwd ?? '${workspace}', vars);
  const args = [...(task.args ?? []), ...(opts.args ?? [])].map(arg => interpolate(arg, vars));
  const command = [interpolate(task.command, vars), ...args.map(shellQuote)].join(' ').trim();
  return {
    id: `execution:${runtime.pluginId}:${task.id}`,
    mode: executionModeForTask(task),
    title: task.label ?? task.id,
    cwd,
    command,
    env: { ...(task.env ?? {}), ...(opts.env ?? {}) },
    focus: opts.focus ?? ((opts.reveal ?? task.reveal ?? 'always') === 'always'),
    placement: opts.placement ?? task.placement ?? 'preview',
  };
}

function executionModeForTask(task: PluginTaskContribution): ExecutionSurfaceSpec['mode'] {
  if (task.kind === 'background') {
    throw new Error(`plugin task "${task.id}" uses unsupported background execution`);
  }
  return task.kind ?? 'pty';
}

function scopedTaskId(pluginId: string, taskId: string): string {
  return `${pluginId}:${taskId}`;
}

function interpolate(value: string, vars: { plugin: string; workspace: string }): string {
  return value
    .replace(/\$\{plugin\}/g, vars.plugin)
    .replace(/\$\{workspace\}/g, vars.workspace)
    .replace(/\$\{plugin:([^}]+)\}/g, (_m, rel) => join(vars.plugin, rel));
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
