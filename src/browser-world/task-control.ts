import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';

export type BrowserTaskStatus = 'running' | 'stopped' | 'completed';

export interface BrowserTaskRecord {
  readonly taskId: string;
  readonly prompt: string;
  readonly status: BrowserTaskStatus;
  readonly steers: readonly string[];
  readonly queue: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TaskControlLimits {
  readonly maxQueueItems: number;
  readonly maxSteerHistory: number;
  readonly maxTasksStored: number;
}

function defaultPolicyPath(): string {
  return join(policiesDir(), 'aside-abilities.yaml');
}

export function loadTaskControlLimits(policyPath: string = defaultPolicyPath()): TaskControlLimits {
  const raw = parse(readFileSync(policyPath, 'utf8')) as {
    limits?: { task_control?: { max_queue_items?: number; max_steer_history?: number; max_tasks_stored?: number } };
  } | null;
  const tc = raw?.limits?.task_control;
  return {
    maxQueueItems: typeof tc?.max_queue_items === 'number' && tc.max_queue_items > 0 ? tc.max_queue_items : 20,
    maxSteerHistory: typeof tc?.max_steer_history === 'number' && tc.max_steer_history > 0 ? tc.max_steer_history : 20,
    maxTasksStored: typeof tc?.max_tasks_stored === 'number' && tc.max_tasks_stored > 0 ? tc.max_tasks_stored : 100,
  };
}

interface TaskStoreData {
  tasks: BrowserTaskRecord[];
}

export function browserTaskControl(rootDir: string, policyPath?: string) {
  const storePath = join(rootDir, 'browser-tasks.json');
  const limits = loadTaskControlLimits(policyPath);

  const readStore = (): TaskStoreData => {
    if (!existsSync(storePath)) return { tasks: [] };
    try {
      const parsed = JSON.parse(readFileSync(storePath, 'utf8')) as Partial<TaskStoreData>;
      return { tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [] };
    } catch {
      return { tasks: [] };
    }
  };

  const writeStore = (data: TaskStoreData): void => {
    mkdirSync(dirname(storePath), { recursive: true });
    const trimmed = data.tasks.slice(-limits.maxTasksStored);
    writeFileSync(storePath, JSON.stringify({ tasks: trimmed }, null, 2));
  };

  const findIndex = (data: TaskStoreData, taskId: string): number =>
    data.tasks.findIndex((t) => t.taskId === taskId);

  return {
    start(prompt: string): BrowserTaskRecord {
      const clean = prompt.trim();
      if (!clean) throw new Error('Task prompt must not be empty.');
      const now = new Date().toISOString();
      const record: BrowserTaskRecord = {
        taskId: `bt_${randomUUID().slice(0, 8)}`,
        prompt: clean,
        status: 'running',
        steers: [],
        queue: [],
        createdAt: now,
        updatedAt: now,
      };
      const data = readStore();
      data.tasks.push(record);
      writeStore(data);
      return record;
    },

    steer(taskId: string, instruction: string): BrowserTaskRecord {
      const clean = instruction.trim();
      if (!clean) throw new Error('Steer instruction must not be empty.');
      const data = readStore();
      const idx = findIndex(data, taskId);
      if (idx < 0) throw new Error(`Unknown browser task: ${taskId}`);
      const current = data.tasks[idx]!;
      if (current.status !== 'running') {
        throw new Error(`Cannot steer task ${taskId} because its status is ${current.status}.`);
      }
      const next: BrowserTaskRecord = {
        ...current,
        steers: [...current.steers, clean].slice(-limits.maxSteerHistory),
        updatedAt: new Date().toISOString(),
      };
      data.tasks[idx] = next;
      writeStore(data);
      return next;
    },

    queue(taskId: string, instruction: string): BrowserTaskRecord {
      const clean = instruction.trim();
      if (!clean) throw new Error('Queued instruction must not be empty.');
      const data = readStore();
      const idx = findIndex(data, taskId);
      if (idx < 0) throw new Error(`Unknown browser task: ${taskId}`);
      const current = data.tasks[idx]!;
      if (current.queue.length >= limits.maxQueueItems) {
        throw new Error(`Queue limit (${limits.maxQueueItems}) reached for task ${taskId}.`);
      }
      const next: BrowserTaskRecord = {
        ...current,
        queue: [...current.queue, clean],
        updatedAt: new Date().toISOString(),
      };
      data.tasks[idx] = next;
      writeStore(data);
      return next;
    },

    stop(taskId: string): BrowserTaskRecord {
      const data = readStore();
      const idx = findIndex(data, taskId);
      if (idx < 0) throw new Error(`Unknown browser task: ${taskId}`);
      const current = data.tasks[idx]!;
      const next: BrowserTaskRecord = {
        ...current,
        status: 'stopped',
        updatedAt: new Date().toISOString(),
      };
      data.tasks[idx] = next;
      writeStore(data);
      return next;
    },

    resume(taskId: string): BrowserTaskRecord {
      const data = readStore();
      const idx = findIndex(data, taskId);
      if (idx < 0) throw new Error(`Unknown browser task: ${taskId}`);
      const current = data.tasks[idx]!;
      const next: BrowserTaskRecord = {
        ...current,
        status: 'running',
        updatedAt: new Date().toISOString(),
      };
      data.tasks[idx] = next;
      writeStore(data);
      return next;
    },

    status(taskId?: string): BrowserTaskRecord | readonly BrowserTaskRecord[] {
      const data = readStore();
      if (!taskId) return data.tasks;
      const found = data.tasks.find((t) => t.taskId === taskId);
      if (!found) throw new Error(`Unknown browser task: ${taskId}`);
      return found;
    },
  };
}
