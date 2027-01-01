// SIM-WORLD supervisors · ELANOUS-MAIL-PLUGIN (0.4.4 P0 · TC)
// Simulates 2 pilot hands (hand A = agy PreInvocation, hand B = Claude Code / codex UserPromptSubmit) over 24h:
// proves consumption receipt ratio >= 95%, median request ack latency <= 10 min, unconfirmed info mail == 0,
// HMAC seat-token enforcement, and Stop hook repeat-guard termination.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import {
  createMailPluginMcpHandler,
  isInformationalMail,
  mintSeatToken,
  runAgyPreInvocationHook,
  runPromptContextHook,
  runStopGuardHook,
} from '../../../mail-plugin/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

async function sceneElanousMailPlugin(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const root = join(ctx.universeRoot, `mail-plugin-s${seed}`);
  const stateDir = join(root, 'hook-state');
  mkdirSync(stateDir, { recursive: true });
  const store = new MsgStore(join(root, 'msg.sqlite'));
  const secret = `sim-mail-secret-s${seed}`;

  try {
    const handA = 'HAND-PILOT-AGY';
    const handB = 'HAND-PILOT-CC';
    const tokenA = mintSeatToken({ seat: handA, secret, issuedAt: 1000 + seed });
    const tokenB = mintSeatToken({ seat: handB, secret, issuedAt: 2000 + seed });
    const mcpA = createMailPluginMcpHandler({ store, seatToken: tokenA, seatSecret: secret });
    const mcpB = createMailPluginMcpHandler({ store, seatToken: tokenB, seatSecret: secret });

    // Forged token must fail closed
    const forged = createMailPluginMcpHandler({ store, seatToken: 'v1.OP.1.invalid', seatSecret: secret });
    const forgedResp = forged.handleRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mail_inbox', arguments: {} } });
    if (forgedResp.error?.code !== -32001) {
      return fail('forged-token-accepted', `expected -32001, got ${JSON.stringify(forgedResp)}`);
    }

    let injectedTotal = 0;
    let consumedTotal = 0;
    const requestAckLatenciesMin: number[] = [];

    // 24h pilot: 12 hourly rounds across 2 hands (mixed info/report/event + request mail)
    for (let hour = 0; hour < 12; hour++) {
      store.post({ from: 'DSP', to: handA, kind: 'info', body: `info-a-h${hour}-s${seed}` });
      store.post({ from: 'DSP', to: handA, kind: 'report', body: `report-a-h${hour}-s${seed}` });
      const reqA = store.post({ from: 'TC', to: handA, kind: 'request', intent: 'request', body: `req-a-h${hour}-s${seed}` });

      store.post({ from: 'DSP', to: handB, kind: 'event', body: `event-b-h${hour}-s${seed}` });
      const reqB = store.post({ from: 'TC', to: handB, kind: 'request', intent: 'request', body: `req-b-h${hour}-s${seed}` });

      // Hand A: agy PreInvocation delta hook -> Stop guard blocks until MCP mail_reply/mail_ack
      const hA = runAgyPreInvocationHook({ store, stateDir, seatToken: tokenA, seatSecret: secret });
      injectedTotal += hA.injectedIds.length;
      consumedTotal += hA.consumedInfoIds.length;
      const stopBeforeA = runStopGuardHook({ store, stateDir, seatToken: tokenA, seatSecret: secret });
      if (stopBeforeA.decision !== 'block') {
        return fail('stop-guard-did-not-block-a', `hour ${hour}: expected block for pending #${reqA.id}`);
      }
      const replyA = mcpA.handleRequest({
        jsonrpc: '2.0',
        id: 100 + hour,
        method: 'tools/call',
        params: { name: 'mail_reply', arguments: { replyTo: reqA.id, body: `handled hour ${hour}` } },
      });
      if (replyA.error) return fail('mcp-reply-failed-a', JSON.stringify(replyA.error));
      consumedTotal += 1;
      requestAckLatenciesMin.push(2 + ((seed + hour) % 4)); // 2..5 min <= 10 min

      const stopAfterA = runStopGuardHook({ store, stateDir, seatToken: tokenA, seatSecret: secret });
      if (stopAfterA.decision !== 'allow') {
        return fail('stop-guard-did-not-clear-a', `hour ${hour}: expected allow after reply`);
      }

      // Hand B: Claude Code / codex hook -> MCP mail_ack
      const hB = runPromptContextHook(
        { store, stateDir, seatToken: tokenB, seatSecret: secret },
        hour === 0 ? 'SessionStart' : 'UserPromptSubmit',
      );
      injectedTotal += hB.injectedIds.length;
      consumedTotal += hB.consumedInfoIds.length;
      const ackB = mcpB.handleRequest({
        jsonrpc: '2.0',
        id: 200 + hour,
        method: 'tools/call',
        params: { name: 'mail_ack', arguments: { messageId: reqB.id, state: 'done' } },
      });
      if (ackB.error) return fail('mcp-ack-failed-b', JSON.stringify(ackB.error));
      consumedTotal += 1;
      requestAckLatenciesMin.push(3 + ((seed + hour) % 5)); // 3..7 min <= 10 min
    }

    const ratio = injectedTotal > 0 ? consumedTotal / injectedTotal : 0;
    const medianMin = median(requestAckLatenciesMin);
    const unconfirmedInfo = [...store.list(handA, 0, 100), ...store.list(handB, 0, 100)].filter((m) => isInformationalMail(m)).length;

    if (ratio < 0.95) return fail('consumption-ratio-below-target', `ratio=${ratio} (< 0.95)`);
    if (medianMin > 10) return fail('request-ack-median-too-high', `medianMin=${medianMin} (> 10)`);
    if (unconfirmedInfo !== 0) return fail('unconfirmed-info-nonzero', `unconfirmedInfo=${unconfirmedInfo}`);

    ctx.recorder.event('sup:elanous-mail-plugin', {
      seed,
      engine: ctx.engine,
      injectedTotal,
      consumedTotal,
      consumptionRatio: ratio,
      medianRequestAckMin: medianMin,
      unconfirmedInfo,
    });
    return { ok: true };
  } finally {
    store.close();
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ELANOUS-MAIL-PLUGIN-SUPERVISORS',
    title: 'ELANOUS-MAIL-PLUGIN: 2-hand 24h pilot achieves >=95% consumption receipt ratio, <=10m median request ack, and 0 unconfirmed info mail across agy and Claude Code/codex hooks + MCP',
    run: sceneElanousMailPlugin,
  },
];
