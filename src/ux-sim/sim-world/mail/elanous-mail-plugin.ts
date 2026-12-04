import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { createMailPluginMcpHandler, isInformationalMail, mintSeatToken, runAgyPreInvocationHook, runPromptContextHook } from '../../../mail-plugin/index.js';
import type { SimWorldScenario } from '../types.js';

export function requestAckMedianMs(latencies: number[]): number {
  const sorted = [...latencies].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length ? (sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2) : Infinity;
}

export function requestAckMedianPasses(latencies: number[]): boolean {
  return latencies.length > 0 && requestAckMedianMs(latencies) <= 600000;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-MAIL-PLUGIN',
  title: 'Two pilot hands meet mail receipt and acknowledgement targets over 24 hours',
  async run(ctx) {
    let now = Date.parse('2026-12-01T00:00:00.000Z');
    const store = new MsgStore(join(ctx.universeRoot, 'mail.sqlite'), { now: () => new Date(now) });
    const secret = 'simulated-seat-secret';
    const hands = ['HAND-AGY-1', 'HAND-CC-1'] as const;
    const tokens = hands.map(seat => mintSeatToken({ seat, secret, issuedAt: 1000 }));
    const injected: Array<{ id: number; seat: string }> = [];
    const requests: Array<{ id: number; seat: string; createdAt: string }> = [];
    let infoCount = 0;
    try {
      for (let hour = 0; hour < 24; hour++) {
        now = Date.parse('2026-12-01T00:00:00.000Z') + hour * 3600000;
        for (let i = 0; i < hands.length; i++) {
          const seat = hands[i]!;
          const deps = { store, stateDir: join(ctx.universeRoot, 'hooks'), seatToken: tokens[i]!, seatSecret: secret };
          const info = store.post({ from: 'DSP', to: seat, kind: 'info', body: `pilot info ${hour} ${seat}` });
          const request = store.post({ from: 'TC', to: seat, kind: 'request', intent: 'request', body: `pilot request ${hour} ${seat}` });
          infoCount++;
          requests.push({ id: request.id, seat, createdAt: request.createdAt });
          const hook = i === 0 ? runAgyPreInvocationHook(deps) : runPromptContextHook(deps, hour === 0 ? 'SessionStart' : 'UserPromptSubmit');
          const text = 'injectSteps' in hook.output ? hook.output.injectSteps?.[0]?.systemMessage : 'hookSpecificOutput' in hook.output ? hook.output.hookSpecificOutput?.additionalContext : undefined;
          if (!hook.authorized || !text || !hook.injectedIds.includes(info.id) || !hook.injectedIds.includes(request.id)) {
            return { ok: false, reason: 'hook-injection-missing', diff: `missing hook injection for ${seat} hour ${hour}` };
          }
          injected.push(...hook.injectedIds.map(id => ({ id, seat })));
          const delta = i === 0 ? runAgyPreInvocationHook(deps) : runPromptContextHook(deps, 'UserPromptSubmit');
          if (delta.injectedIds.length !== 0) return { ok: false, reason: 'hook-delta-repeated', diff: `repeated injection for ${seat} hour ${hour}` };
          const mcp = createMailPluginMcpHandler(deps);
          const inbox = mcp.handleRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mail_inbox', arguments: {} } });
          if (inbox.error) return { ok: false, reason: 'mcp-inbox-error', diff: JSON.stringify(inbox.error) };
          now += 300000;
          const response = mcp.handleRequest({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: i === 0 ? 'mail_reply' : 'mail_ack', arguments: i === 0 ? { replyTo: request.id, body: `handled ${hour}` } : { messageId: request.id, state: 'done' } } });
          if (response.error) return { ok: false, reason: 'mcp-action-error', diff: JSON.stringify(response.error) };
          ctx.recorder.event('mail.pilot', { hour, seat, injectedIds: hook.injectedIds, infoId: info.id, requestId: request.id, inbox: inbox.result, action: response.result });
        }
      }
      const observations = injected.map(({ id, seat }) => ({ id, seat, receipts: store.listReceipts({ messageId: id }).filter(r => r.recipient === seat) }));
      const consumed = observations.filter(o => o.receipts.some(r => r.source === 'tool-ack' && (r.state === 'seen' || r.state === 'accepted' || r.state === 'done'))).length;
      const ratio = injected.length ? consumed / injected.length : 0;
      const latencies = requests.map(request => {
        const receipt = store.listReceipts({ messageId: request.id }).find(r => r.recipient === request.seat && r.source === 'tool-ack' && (r.state === 'accepted' || r.state === 'done'));
        return receipt ? Date.parse(receipt.at) - Date.parse(request.createdAt) : Infinity;
      }).sort((a, b) => a - b);
      const median = requestAckMedianMs(latencies);
      const unconfirmed = hands.flatMap(seat => store.list(seat, 0, 100).filter(isInformationalMail).map(m => ({ seat, id: m.id })));
      const checks = [
        { name: 'consumption', ok: injected.length > 0 && ratio >= 0.95, actual: ratio, expected: '>= 0.95' },
        { name: 'request-ack-median-ms', ok: requestAckMedianPasses(latencies), actual: Number.isFinite(median) ? median : null, expected: '<= 600000' },
        { name: 'unconfirmed-info', ok: infoCount > 0 && unconfirmed.length === 0, actual: unconfirmed.length, expected: '0' },
      ];
      ctx.recorder.event('mail.receipts', { observations, latencies: latencies.map(n => Number.isFinite(n) ? n : null), unconfirmed, checks });
      for (const check of checks) ctx.recorder.event('mail.check', check);
      const failed = checks.find(check => !check.ok);
      if (failed) return { ok: false, reason: failed.name === 'consumption' ? 'hook auto-consumes informational mail before MCP can record consumption' : failed.name, diff: `${failed.name}: actual=${failed.actual} expected ${failed.expected}` };
      return { ok: true };
    } finally {
      store.close();
    }
  },
}];
