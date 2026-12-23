import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import { readCrontab, repoRoot, parseCronLine } from './schedule-registry.js';
import { dispatchScheduleManage } from './schedule-manage-tool.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import { createWatchPromise } from '../kit/watch-promise/index.js';
import { watchPromisePolicy } from '../kit/watch-promise/policy.js';

export const WATCH_PROMISE_SPEC: LLMToolSpec = {
  name: 'watch_promise',
  description: 'Watch a measurable URL for changes, list watches, or stop one in this chat. Ask for a URL when nothing measurable was provided.',
  parameters: { type: 'object', properties: {
    verb: { type: 'string', enum: ['add', 'list', 'stop'] },
    target: { type: 'string', description: 'HTTP(S) URL to watch, or watch ID to stop.' },
    every: { type: 'number', description: 'Interval in minutes.' },
    until: { type: 'string', description: 'End time as an ISO date.' },
  }, required: ['verb'] },
};

// Install the existing patrol, not a second timer. Check the active crontab under a lock so
// concurrent chats cannot create duplicate jobs. An unavailable scheduler is not success.
export async function ensureChatWatchPatrol() {
  const root = join(elanousStateRoot(), 'watch-promises');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const lock = await acquireLockAsync(join(root, 'install.lock'), { breakDeadHolder: true });
  try {
    const quote = (value: string) => {
      if (/[\r\n]/.test(value)) throw new Error('Invalid scheduler path');
      return "'" + value.replaceAll("'", "'\\''").replaceAll('%', '\\%') + "'";
    };
    const command = `cd ${quote(repoRoot())} && ${quote(process.execPath)} src/kit/watch-promise/index.ts tick >> /tmp/watch-promise.log 2>&1`;
    const exists = () => readCrontab().split('\n').some(line => parseCronLine(line)?.command === command);
    if (!exists()) {
      const result = await dispatchScheduleManage({ action: 'create', cron: watchPromisePolicy().cron, command }) as { error?: string };
      if (result.error) throw new Error(result.error);
      if (!exists()) throw new Error('The watch scheduler could not be verified.');
    }
  } finally { lock.release(); }
}

export async function dispatchChatWatch(args: Record<string, unknown>, sessionId?: string) {
  const result = chatWatch(args, sessionId);
  if (args.verb !== 'add' || !('card' in result) || !result.card) return result;
  try { await ensureChatWatchPatrol(); return result; }
  catch {
    chatWatch({ verb: 'stop', target: result.card.id }, sessionId);
    return { error: 'I could not start the watch scheduler. Please help me enable scheduled checks, then try again.' };
  }
}

export function chatWatch(args: Record<string, unknown>, sessionId?: string, deps: { stateDir?: string; now?: () => Date } = {}) {
  if (!sessionId) return { error: 'I cannot watch without a chat session. Please open a chat and try again.' };
  const owner = `chat-${createHash('sha256').update(sessionId).digest('hex')}`;
  const watch = createWatchPromise(deps);
  try {
    if (args.verb === 'list') return { watches: watch.list(owner) };
    if (args.verb === 'stop') {
      if (typeof args.target !== 'string' || !args.target.trim()) return { error: 'Tell me which watch to stop.' };
      return watch.stop(owner, args.target.trim()) ? { message: 'Watch stopped.' } : { error: 'No active watch matches that ID or target in this chat.' };
    }
    if (args.verb !== 'add') return { error: 'Choose add, list, or stop.' };
    if (typeof args.target !== 'string' || !args.target.trim()) return { error: 'There is nothing to measure yet. Please give me a URL to watch.' };
    const target = args.target.trim();
    let url: URL;
    try { url = new URL(target); } catch { return { error: 'I need an HTTP(S) URL to measure. Please provide one.' }; }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return { error: 'I need an HTTP(S) URL without credentials. If it needs a login, please help me access it.' };
    const policy = watchPromisePolicy();
    const now = (deps.now ?? (() => new Date()))();
    const receipt = watch.record({ owner, sessionId, target: { url: url.href }, condition: { kind: 'changed' }, every: args.every === undefined ? policy.minEvery : Number(args.every), until: args.until === undefined ? new Date(now.getTime() + policy.maxLifetime * 60_000) : new Date(String(args.until)) });
    return { card: { target: url.href, interval: `${receipt.every} minutes`, end: receipt.until, id: receipt.id }, message: receipt.message };
  } catch (error) { return { error: error instanceof Error ? error.message : 'Could not set the watch.' }; }
}
