import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sendTelegramReport, sendReportPhotoBuffer } from '../../../telegram-report.js';
import { notifyFloorPolicy } from '../../../domains/ceo-notify-floor.js';
import { fedKpi } from '../../../fed-state/kpi.js';
import { opApprovedBotText } from '../../../cli/self-update-catch-up.js';
import { loadAgentHomeostasis } from '../../../kit/homeostasis/spec.js';
import type { UserConfig } from '../../../user-config/types.js';
import type { SimWorldScenario } from '../types.js';

// No subprocess lifecycle changes: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are n/a.
export async function replayNotifyFloor(root: string) {
  const now = new Date('2026-12-21T12:00:00Z');
  const p = notifyFloorPolicy();
  const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
  const cfg = { telegram: { enabled: true, botToken: '123:synthetic', homeChannel: 1, allowedUsers: [1] } } as UserConfig;
  const requests: string[] = [];
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    requests.push(String(init?.body));
    return new Response(JSON.stringify({ ok: true, result: { message_id: requests.length, chat: { id: 1 } } }));
  }) as typeof fetch;
  const opts = { kind: 'op-report', markdown: false, fetchImpl, notifyContext: { root, now } };
  const send = (text: string) => sendTelegramReport(cfg, text, opts);
  await send(opApprovedBotText('OP approved on its terminal. installed abc123, desired def456'));
  await send('[self-update] installed abc123, desired abc123');
  // Generic update text is unmatched and must send; only a listed approval is routine.
  await sendReportPhotoBuffer(cfg, Buffer.from('synthetic'), { ...opts, caption: '[self-update] Update approved' });
  const afterApproved = requests.length;
  const graph = loadAgentHomeostasis('guardian').spec!.trigger!;
  const dir = join(root, 'graph-runs', graph); mkdirSync(dir, { recursive: true });
  const event = (at: string) => writeFileSync(join(dir, 'scene.events.jsonl'), JSON.stringify({ eventId: 'progress-1', sequence: 1, emittedAt: at,
    graphId: graph, runId: 'scene', type: 'node-progress', source: { kind: 'node', nodeId: graph } }) + '\n');
  const marksDir = join(root, 'homeostasis', 'outer-marks'); mkdirSync(marksDir, { recursive: true });
  const marks = (cause: string) => writeFileSync(join(marksDir, 'RUN-DOCTOR.json'), JSON.stringify({
    'kick:GUARDIAN': ago(p.human_after_down_min + 1), 'kick-result:GUARDIAN': 'started: synthetic revive', 'cause:GUARDIAN': cause,
  }));
  // Explicit decisions always pass; this fixture models an automatic watcher notice.
  const text = '[homeostasis · RUN-DOCTOR] Watcher GUARDIAN recovery pending.';
  marks('Progress did not resume after automatic revive');
  event(ago(2)); // A slow tick made progress two minutes ago, regardless of its old finish timestamp.
  await send(text);
  const afterRecovered = requests.length;
  event(ago(p.down_after_min + p.human_after_down_min)); // Exact boundary is still routine.
  await send(text);
  event(ago(p.down_after_min + p.human_after_down_min + 1));
  appendFileSync(join(dir, 'scene.events.jsonl'), JSON.stringify({ eventId: 'heartbeat-2', sequence: 2, emittedAt: now.toISOString(),
    graphId: graph, runId: 'scene', type: 'node-heartbeat', source: { kind: 'node', nodeId: graph } }) + '\n');
  marks(''); await send(text); // No recorded cause, no escalation.
  const beforeCause = requests.length;
  marks('Progress did not resume after automatic revive'); await send(text);
  const afterDown = requests.length;
  await send('[hourly summary] Scheduled federation summary');
  await send('[incident] Service outage');
  await send('Decision required: approve the expenditure');
  return { afterApproved, afterRecovered, beforeCause, afterDown, total: requests.length, noise: fedKpi({ path: join(root, 'facts.jsonl'), now, notifyRoot: root }).notify_noise! };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CEO-NOTIFY-NOISE-FLOOR-PROOF', title: 'Routine silence and evidenced progress-based escalation',
  async run(ctx) {
    const r = await replayNotifyFloor(ctx.universeRoot);
    ctx.recorder.event('notify-floor', r);
    return r.afterApproved === 0 && r.afterRecovered === 0 && r.beforeCause === 0 && r.afterDown === 1 && r.total === 4
      && r.noise.byKind['op-report']?.dropped === 6 && r.noise.byKind['op-report']?.sent === 4
      ? { ok: true } : { ok: false, reason: 'CEO notification floor mismatch', diff: JSON.stringify(r) };
  },
}];
