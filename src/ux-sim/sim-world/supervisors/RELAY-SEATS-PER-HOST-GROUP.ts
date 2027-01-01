import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LLMProvider, LLMStreamEvent } from '../../../llm/types.js';
import { relayAuditPath, startBrainRelay } from '../../../llm/brain-relay/serve.js';
import type { RelayAuditRow } from '../../../llm/brain-relay/server.js';
import { resRoot } from '../../../res-graphs/burst.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, value: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(value) });
const TOKEN = 'sim-relay-token-0123456789abcdef';
const SPOT_PEERS = ['100.64.10.1', '100.64.10.2', '100.64.10.3', '100.64.10.4', '100.64.10.5'] as const;
const FIXED_PEERS = ['100.64.20.1', '100.64.20.2', '100.64.20.3'] as const;
const UNKNOWN_PEERS = ['100.64.99.1', '100.64.99.2', '100.64.99.3', '100.64.99.4'] as const;

function writeStubLedgers(root: string): { seatState: string; missingWorldLedger: string } {
  const seatState = join(root, 'seat-state');
  const fleetDir = join(resRoot(seatState), 'spot-workers');
  mkdirSync(fleetDir, { recursive: true });
  const now = new Date().toISOString();
  const mkWorker = (host: string, tailnetIp: string, market: 'spot' | 'on-demand') => ({
    host, market, provider: 'aws', region: 'us-east-1', zone: 'us-east-1a', type: 'c7i.large',
    instanceId: `i-${host}`, publicIp: null, tailnetIp, hourlyUsd: 0.1, state: 'ready', launchedAt: now, stateAt: now,
  });
  writeFileSync(join(fleetDir, 'fleet.json'), JSON.stringify({
    schema: 1,
    workers: [
      ...SPOT_PEERS.map((ip, i) => mkWorker(`spot-${i + 1}`, ip, 'spot')),
      ...FIXED_PEERS.map((ip, i) => mkWorker(`fixed-${i + 1}`, ip, 'on-demand')),
    ],
  }));
  return { seatState, missingWorldLedger: join(root, 'no-world-ledger.jsonl') };
}

let activeRuns = 0;
let sharedStub: { root: string; seatState: string; missingWorldLedger: string; prevSeatState: string | undefined; prevWorldLedger: string | undefined } | null = null;

async function run(): Promise<SimWorldScenarioOutcome> {
  if (activeRuns === 0) {
    const root = mkdtempSync(join(tmpdir(), 'relay-seats-group-'));
    const { seatState, missingWorldLedger } = writeStubLedgers(root);
    sharedStub = {
      root,
      seatState,
      missingWorldLedger,
      prevSeatState: process.env.ELANOUS_SEAT_STATE,
      prevWorldLedger: process.env.RESOURCE_FACTS_LEDGER,
    };
    process.env.ELANOUS_SEAT_STATE = seatState;
    process.env.RESOURCE_FACTS_LEDGER = missingWorldLedger;
  }
  activeRuns++;

  const tag = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const gates: Array<() => void> = [];
  let relay: Awaited<ReturnType<typeof startBrainRelay>> | null = null;

  try {
    const provider = (): LLMProvider => ({
      name: 'acp:agy',
      defaultModel: 'agy:',
      available: () => true,
      async *streamChat(): AsyncGenerator<LLMStreamEvent> {
        await new Promise<void>(resolve => gates.push(resolve));
        yield { type: 'text', delta: 'ok' };
        yield { type: 'finish', reason: 'stop' };
      },
    } as unknown as LLMProvider);

    relay = await startBrainRelay({
      hostname: '127.0.0.1',
      port: 0,
      allowLoopback: true,
      token: TOKEN,
      advertise: null,
      peerAddress: (req) => req.headers.get('x-sim-peer'),
      provider,
    });

    const agy = relay.policy().backends.agy;
    if (!agy || agy.maxSessions !== 6 || agy.maxSessionsByHostGroup?.spot !== 3) {
      return fail('agy-policy-mismatch', agy);
    }

    const ask = async (peer: string, capsule: string) => {
      const res = await relay!.handle(new Request('http://127.0.0.1/v1/brain/relay', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'x-sim-peer': peer },
        body: JSON.stringify({ capsule, backend: 'agy', waits: true, messages: [{ role: 'user', content: 'hi' }] }),
      }));
      const reader = res.body?.getReader();
      if (reader) await reader.read();
      return { status: res.status, finish: async () => { while (reader && !(await reader.read()).done) { /* drain */ } } };
    };

    const auditStart = existsSync(relayAuditPath()) ? readFileSync(relayAuditPath(), 'utf8').split('\n').filter(Boolean).length : 0;

    // 5 concurrent spot requests + 3 concurrent fixed requests through real startBrainRelay + liveHostGroup.
    const spotReqs = await Promise.all(SPOT_PEERS.map((p, i) => ask(p, `${tag}-spot-${i}`)));
    const fixedReqs = await Promise.all(FIXED_PEERS.map((p, i) => ask(p, `${tag}-fixed-${i}`)));

    const statusRes = await relay.handle(new Request('http://127.0.0.1/v1/brain/relay/status', {
      headers: { authorization: `Bearer ${TOKEN}`, 'x-sim-peer': FIXED_PEERS[0] },
    }));
    const statusJson = await statusRes.json() as { slots: Array<{ backend: string; running: number; max: number }> };
    const agySlot = statusJson.slots.find(s => s.backend === 'agy');

    while (gates.length) gates.shift()!();
    await Promise.all([...spotReqs, ...fixedReqs].map(r => r.finish()));

    const allRows = readFileSync(relayAuditPath(), 'utf8').split('\n').filter(Boolean).slice(auditStart)
      .map(line => JSON.parse(line) as RelayAuditRow);
    const spotOnAgy = allRows.filter(r => r.capsule.startsWith(`${tag}-spot-`) && r.outcome === 'ok' && r.backend === 'agy').length;
    const fixedOnAgy = allRows.filter(r => r.capsule.startsWith(`${tag}-fixed-`) && r.outcome === 'ok' && r.backend === 'agy').length;

    const checks = { spotOnAgy, fixedOnAgy, agyRunning: agySlot?.running ?? -1 };
    if (checks.spotOnAgy !== 3 || checks.fixedOnAgy !== 3 || checks.agyRunning !== 6) {
      return fail('concurrent-spot-and-fixed', checks);
    }

    // Unknown/unregistered peers must not bypass the spot cap (at most 3 of 4 admitted to agy, leaving 3 for fixed).
    const unknownAuditStart = readFileSync(relayAuditPath(), 'utf8').split('\n').filter(Boolean).length;
    const unknownReqs = await Promise.all(UNKNOWN_PEERS.map((p, i) => ask(p, `${tag}-unknown-${i}`)));
    const fixedAfterReqs = await Promise.all(FIXED_PEERS.map((p, i) => ask(p, `${tag}-fixed2-${i}`)));
    while (gates.length) gates.shift()!();
    await Promise.all([...unknownReqs, ...fixedAfterReqs].map(r => r.finish()));

    const unknownRows = readFileSync(relayAuditPath(), 'utf8').split('\n').filter(Boolean).slice(unknownAuditStart)
      .map(line => JSON.parse(line) as RelayAuditRow);
    const unknownOnAgy = unknownRows.filter(r => r.capsule.startsWith(`${tag}-unknown-`) && r.outcome === 'ok' && r.backend === 'agy').length;
    const fixed2OnAgy = unknownRows.filter(r => r.capsule.startsWith(`${tag}-fixed2-`) && r.outcome === 'ok' && r.backend === 'agy').length;
    if (unknownOnAgy !== 3 || fixed2OnAgy !== 3) {
      return fail('unregistered-peers-bypassed-cap', { unknownOnAgy, fixed2OnAgy });
    }

    return { ok: true };
  } finally {
    relay?.stop();
    activeRuns--;
    if (activeRuns === 0 && sharedStub) {
      if (sharedStub.prevSeatState === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = sharedStub.prevSeatState;
      if (sharedStub.prevWorldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = sharedStub.prevWorldLedger;
      rmSync(sharedStub.root, { recursive: true, force: true });
      sharedStub = null;
    }
  }
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'RELAY-SEATS-PER-HOST-GROUP',
  title: 'Spot hosts are capped at 3 of 6 agy relay seats via startBrainRelay + liveHostGroup while fixed hosts are not blocked',
  run,
}];
