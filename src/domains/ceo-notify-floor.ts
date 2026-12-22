// One floor at every operational Telegram transport; routine is accepted into the COS ledger, never sent.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { assertNotTestWritingOps } from '../instance/test-write-guard.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { debug, redactSecretText } from '../debug/log.js';
import { readGraphRunEvents } from '../graph-runner/graph-run-event-ledger.js';
import { loadAgentHomeostasis } from '../kit/homeostasis/spec.js';

export type NotifyClass = 'decision-needed' | 'incident' | 'summary' | 'routine' | 'unmatched';
export interface NotifyContext { root?: string; now?: Date }
export function notifyFloorPolicy() {
  const p = parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/ceo-notify-floor.yaml'), 'utf8'));
  const clamp = (v: number) => Math.min(p.max_window_min, Math.max(p.min_window_min, Number.isFinite(v) ? v : p.max_window_min));
  return { ...p, down_after_min: clamp(p.down_after_min), human_after_down_min: clamp(p.human_after_down_min) } as {
    kinds: string[]; down_after_min: number; human_after_down_min: number;
    routine: string[]; watcher: string[]; decision: string[]; incident: string[]; summary: string[];
  };
}
function json(path: string): Record<string, string> {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; }
}
/** Reconcile from node activity, not tick finish time. Runner heartbeats alone are not progress. */
export function reconcileNotifyLiveness(root: string, watcher: string, now: Date, p = notifyFloorPolicy()) {
  const spec = loadAgentHomeostasis(watcher.toLowerCase()).spec;
  const dir = spec?.trigger ? join(root, 'graph-runs', spec.trigger) : '';
  let progress = NaN;
  try { if (dir && existsSync(dir)) {
    const file = readdirSync(dir).filter(f => f.endsWith('.events.jsonl'))
      .sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs)[0];
    if (file) {
      const times = readGraphRunEvents(join(dir, file))
        .filter(e => e.source.nodeId && e.type !== 'node-heartbeat').map(e => Date.parse(e.emittedAt)).filter(Number.isFinite);
      if (times.length) progress = Math.max(...times);
    }
  }
  } catch { progress = NaN; } // Unreadable progress is unmeasured, never a human escalation.
  const downSince = progress + p.down_after_min * 60_000;
  return { state: !Number.isFinite(progress) || progress > now.getTime() ? 'UNMEASURED' : now.getTime() > downSince ? 'DOWN' : 'UP', downSince, progress };
}
function homeostasisDecision(text: string, root: string, now: Date, p: ReturnType<typeof notifyFloorPolicy>): boolean {
  const m = /\[homeostasis · ([\w-]+)\].*?(?:Watcher|감시자) ([\w-]+)/iu.exec(text);
  if (!m) return false;
  const marks = json(join(root, 'homeostasis', 'outer-marks', `${m[1]!.toUpperCase()}.json`));
  const watcher = m[2]!.toUpperCase();
  const kick = Date.parse(marks[`kick:${watcher}`] ?? '');
  const live = reconcileNotifyLiveness(root, watcher, now, p);
  return live.state === 'DOWN' && now.getTime() - live.downSince > p.human_after_down_min * 60_000
    && kick >= live.progress && kick < now.getTime() && !!marks[`cause:${watcher}`]?.trim()
    && !!marks[`kick-result:${watcher}`]?.trim();
}
export function classifyCeoNotice(text: string, kind: string | undefined, ctx: NotifyContext = {}): NotifyClass | null {
  const p = notifyFloorPolicy();
  if (!kind || !p.kinds.includes(kind)) return null;
  const matches = (patterns: string[]) => patterns.some(pattern => new RegExp(pattern, 'iu').test(text));
  // Explicit actionable notices always pass, even when they quote routine text.
  if (matches(p.incident)) return 'incident';
  if (matches(p.summary)) return 'summary';
  if (matches(p.decision)) return 'decision-needed';
  if (matches(p.watcher)) return homeostasisDecision(text, ctx.root ?? effectiveInstanceRoot(), ctx.now ?? new Date(), p) ? 'decision-needed' : 'routine';
  return matches(p.routine) ? 'routine' : 'unmatched';
}
function record(text: string, kind: string, classification: NotifyClass, outcome: 'dropped' | 'sent', ctx: NotifyContext) {
  const at = (ctx.now ?? new Date()).toISOString();
  const dir = join(ctx.root ?? effectiveInstanceRoot(), 'notify-noise');
  const file = join(dir, `${at.slice(0, 10)}.jsonl`);
  assertNotTestWritingOps(file, 'record the CEO notification ledger');
  mkdirSync(dir, { recursive: true });
  appendFileSync(file, JSON.stringify({ at, kind, classification, outcome, to: 'COS', text: redactSecretText(text) }) + '\n');
  debug.log('notify_noise', outcome, { kind, classification });
}
/** null means handled by the ledger. A completion callback records only confirmed transport sends. */
export function ceoNotifyFloor(text: string, kind?: string, ctx: NotifyContext = {}): ((sent: boolean) => void) | null {
  const classification = classifyCeoNotice(text, kind, ctx);
  if (classification === 'routine') { record(text, kind!, classification, 'dropped', ctx); return null; }
  return sent => { if (sent && classification) {
    try { record(text, kind!, classification, 'sent', ctx); } catch (error) { debug.log('notify_noise', 'ledger-failed', { kind, error: String(error) }); }
  } };
}
export function notifyNoise(now = new Date(), root = effectiveInstanceRoot()) {
  const day = now.toISOString().slice(0, 10);
  const file = join(root, 'notify-noise', `${day}.jsonl`);
  const byKind: Record<string, { dropped: number; sent: number }> = {};
  for (const line of existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []) {
    let row; try { row = JSON.parse(line); } catch { debug.log('notify_noise', 'unreadable-row', { day }); continue; }
    const counts = byKind[row.kind] ??= { dropped: 0, sent: 0 };
    if (row.outcome === 'dropped' || row.outcome === 'sent') counts[row.outcome as 'dropped' | 'sent']++;
  }
  return { day, byKind };
}
