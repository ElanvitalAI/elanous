// Registry lifecycle and live progress become child requests in the parent ELS workspace.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { AgentRegistry } from '../agent/registry.js';
import type { AgentTask } from '../agent/types.js';
import { redactSecrets, redactSecretText } from '../debug/secret-redaction.js';
import { requestEls } from './client.js';
import type { ElsResult } from './core.js';
import type { ElsRequest } from './server.js';

export interface ElsChildProducerOpts {
  readonly registry: Pick<AgentRegistry, 'onTaskStart' | 'onTaskProgress' | 'onTaskDone'>;
  readonly ws: string;
  readonly socketPath: string;
  readonly cwd?: string;
  readonly request?: (socketPath: string, request: ElsRequest) => Promise<ElsResult>;
}

const policy = parse(readFileSync(new URL('../../graphs/policies/els-child-progress.yaml', import.meta.url), 'utf8')) as {
  interval_ms: number;
  max_line_length: number;
};
type Progress = Parameters<Parameters<AgentRegistry['onTaskProgress']>[0]>[1];

interface ActiveChild {
  latest?: Progress | undefined;
  timer?: ReturnType<typeof setTimeout> | undefined;
  sent: Promise<boolean>;
  lastSentAt?: number;
}

const labelOf = (task: AgentTask): string => task.label?.trim() || task.definition.name || task.id.slice(0, 8);
const singleLine = (text: string): string =>
  redactSecretText(text).replace(/[\r\n\t]+/gu, ' ').replace(/[\x00-\x1F\x7F-\x9F]/gu, '').trim();
const clip = (text: string): string => text.length <= policy.max_line_length
  ? text : text.slice(0, policy.max_line_length - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…';

const progressLine = (event: Progress): string => {
  if (event.type === 'text') {
    const text = redactSecretText(event.accumulated).trimEnd();
    return clip(singleLine(text.slice(Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1)));
  }
  let args = '';
  try { args = JSON.stringify(redactSecrets(event.args)); } catch { /* the tool name is still useful */ }
  return clip(singleLine(`${event.name} ${args}`));
};

export function wireElsChildProducer(opts: ElsChildProducerOpts): { dispose(): void } {
  const send = opts.request ?? requestEls;
  const active = new Map<string, ActiveChild>();
  let disposed = false;

  const post = async (request: ElsRequest): Promise<boolean> => {
    try { return !disposed && (await send(opts.socketPath, request)).exitCode === 0; }
    catch { return false; } // ELS is optional. Socket errors never reach the agent.
  };
  const flush = async (id: string, child: ActiveChild): Promise<boolean> => {
    if (!await child.sent) return false;
    const latest = child.latest;
    child.latest = undefined;
    if (latest) {
      const line = progressLine(latest);
      if (line) {
        // Completion may arrive just after a scheduled send. Keep the same limit for its final line.
        if (child.lastSentAt !== undefined) {
          const remaining = child.lastSentAt + policy.interval_ms - performance.now();
          if (remaining > 0) await Bun.sleep(Math.ceil(remaining));
        }
        child.lastSentAt = performance.now();
        await post({ op: 'child', action: 'progress', id, line });
      }
    }
    return true;
  };
  const started = opts.registry.onTaskStart((task) => {
    active.set(task.id, { sent: post({ op: 'child', action: 'start', id: task.id, ws: opts.ws, source: 'subagent', label: labelOf(task),
      ...(opts.cwd ? { cwd: opts.cwd } : {}), ...(task.background ? { immediateTab: true } : {}),
      ...(task.parentTaskId ? { parent: task.parentTaskId } : {}) }) });
  });
  const schedule = (id: string, child: ActiveChild): void => {
    if (child.timer !== undefined) return;
    child.timer = setTimeout(() => {
      child.sent = flush(id, child).then((started) => {
        child.timer = undefined;
        if (started && child.latest && active.get(id) === child) schedule(id, child);
        return started;
      });
    }, policy.interval_ms);
    child.timer.unref?.();
  };
  const progress = opts.registry.onTaskProgress((id, event) => {
    const child = active.get(id);
    if (!child) return;
    child.latest = event;
    schedule(id, child);
  });
  const done = opts.registry.onTaskDone((task) => {
    const child = active.get(task.id);
    if (!child) return;
    active.delete(task.id);
    clearTimeout(child.timer);
    const ok = task.state === 'done';
    const text = (ok ? task.result : task.error ?? task.result ?? task.state) ?? task.state;
    void flush(task.id, child).then(() => post({
      op: 'child', action: 'end', id: task.id, ok, summary: clip(singleLine(text)),
    }));
  });
  return { dispose: () => {
    disposed = true;
    started.dispose();
    progress.dispose();
    done.dispose();
    for (const child of active.values()) clearTimeout(child.timer);
    active.clear();
  } };
}
