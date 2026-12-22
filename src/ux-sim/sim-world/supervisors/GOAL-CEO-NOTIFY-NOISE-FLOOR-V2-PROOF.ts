import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sendTelegramReport } from '../../../telegram-report.js';
import { flushDeferred, sendOutbound, sendTelegramDirect } from '../../../domains/outbound-alert.js';
import { setOpsRootsForTesting, TestOpsWriteRefusedError } from '../../../instance/test-write-guard.js';
import type { UserConfig } from '../../../user-config/types.js';
import type { SimWorldScenario } from '../types.js';

const config = { telegram: { enabled: true, botToken: '123:synthetic', homeChannel: 1, allowedUsers: [1] } } as UserConfig;
const routine = '[self-update] Update approved';
// Lifecycle edges are n/a: this repair creates no processes or inherited descriptors.
export async function replayUnmatched(root: string) {
  const bodies: string[] = [];
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body));
    return new Response(JSON.stringify({ ok: true, result: { message_id: bodies.length, chat: { id: 1 } } }));
  }) as typeof fetch;
  const opts = { kind: 'ops-alert', fetchImpl, notifyContext: { root }, markdown: false };
  const empty = await sendTelegramReport(config, '', opts);
  await sendTelegramReport(config, 'Capacity changed on an unknown subsystem', opts);
  // Actionable text quoting a routine approval must survive classification.
  await sendTelegramReport(config, `[incident] ${routine}`, opts);
  await sendTelegramReport(config, `[hourly summary] ${routine}`, opts);
  await sendTelegramReport(config, `Decision required: ${routine}`, opts);
  await sendTelegramReport(config, '[homeostasis · synthetic] Watcher synthetic: Decision needed: restore?', opts);
  await sendTelegramReport(config, routine, opts);
  const queue = join(root, 'mixed.jsonl');
  writeFileSync(queue, ['ops-alert', 'op-report'].map(kind => JSON.stringify({
    ts: new Date().toISOString(), kind, text: 'Unknown operational event', origin: { channel: 'telegram', chatId: 1 },
  })).join('\n') + '\n');
  const kinds: string[] = [];
  const flushed = flushDeferred(queue, { sendBatch: (_text, kind) => { kinds.push(kind); return true; } });
  return { empty, sends: bodies.length, flushed, kinds };
}
export async function replayGuard(root: string) {
  const refused: string[] = [];
  const probe = async (name: string, run: () => unknown) => {
    try { await run(); } catch (error) {
      if (!(error instanceof TestOpsWriteRefusedError)) throw error;
      refused.push(name);
    }
  };
  await probe('direct', () => sendTelegramDirect(routine, 'ops-alert', { config, notifyContext: { root } }));
  await probe('outbound', () => sendOutbound(routine, 'ops-alert'));
  const queue = join(root, 'guarded.jsonl');
  writeFileSync(queue, JSON.stringify({ ts: new Date().toISOString(), kind: 'ops-alert', text: routine }) + '\n');
  await probe('deferred', () => flushDeferred(queue));
  const protectedRoot = join(root, 'synthetic-ops');
  setOpsRootsForTesting([protectedRoot]);
  try {
    await probe('ledger', () => sendTelegramReport(config, routine, { kind: 'ops-alert', notifyContext: { root: protectedRoot } }));
    return { refused, ledgerExists: existsSync(join(protectedRoot, 'notify-noise')) };
  } finally { setOpsRootsForTesting(null); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-CEO-NOTIFY-NOISE-FLOOR-V2-PROOF', title: 'L2 empty and unmatched input, actionable overlap, mixed deferred kinds', async run(ctx) {
    const r = await replayUnmatched(ctx.universeRoot);
    ctx.recorder.event('notification-edge', r);
    return !r.empty && r.sends === 5 && r.flushed === 2 && r.kinds.join() === 'mixed'
      ? { ok: true } : { ok: false, reason: 'Notification edge mismatch', diff: JSON.stringify(r) };
  } },
  { id: 'GOAL-CEO-NOTIFY-NOISE-FLOOR-V2-GUARD', title: 'L2 unfaked transport and protected ledger root', async run(ctx) {
    const r = await replayGuard(ctx.universeRoot);
    ctx.recorder.event('notification-guard', r);
    return r.refused.join() === 'direct,outbound,deferred,ledger' && !r.ledgerExists
      ? { ok: true } : { ok: false, reason: 'Notification edge mismatch', diff: JSON.stringify(r) };
  } },
];
