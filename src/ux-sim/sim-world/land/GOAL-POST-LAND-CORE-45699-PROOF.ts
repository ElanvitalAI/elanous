import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { livePacing, resetLivePacing } from '../../../kit/resource-facts/llm-mix.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { liveRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { liveRelayPinFacts, writeRelayUrl } from '../../../llm/brain-relay/serve-facts.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import type { LLMProvider } from '../../../llm/types.js';
import { STATIC_LEASE_RECORD_FORMAT, writeStaticLeaseRecord } from '../../../secret/static-lease.js';
import { llmUsageCachePath } from '../../../statusline/sources/llm-usage.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-POST-LAND-CORE-45699-PROOF';

export async function replayRelayPin(root: string) {
  const fixture = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/land', id + '.yaml'), 'utf8')).fixture;
  const mix = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/llm/mix.yaml'), 'utf8'));
  const scratch = mkdtempSync(join(root, 'relay-pin-'));
  const previousPack = process.env.LLM_POLICY_PACK_DIR;
  const previousState = process.env.ELANOUS_STATE_DIR;
  const previousConfig = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  try {
    const pack = join(scratch, 'pack');
    mkdirSync(pack);
    writeFileSync(join(pack, 'mix.yaml'), stringify({
      ...mix, ...fixture.mix, hq_relay: { ...mix.hq_relay, ...fixture.mix.hq_relay },
    }));
    process.env.LLM_POLICY_PACK_DIR = pack;
    const { policy, errors } = liveRelayPolicy();
    deepStrictEqual(errors, []);
    const [agy, codex, claude] = policy.order;
    ok(agy && codex && claude);
    const first = policy.backends[agy]!;
    const url = `http://${fixture.peer}:${policy.listenPort}`;
    const token = 'synthetic-relay-lease';
    const body = { kind: 'spot-capsule', onHq: false, host: fixture.host };
    const now = Date.now();

    function enterWorld(state: string) {
      process.env.ELANOUS_STATE_DIR = state;
      setElanousConfigDir(state);
      writeRelayUrl(url);
      writeStaticLeaseRecord(state, {
        format: STATIC_LEASE_RECORD_FORMAT, kind: 'static', leaseId: token,
        id: 'brain-relay', envName: 'ELANOUS_BRAIN_RELAY_TOKEN', cacheName: token,
        target: body.host, targetType: 'host', fingerprint8: 'fixture',
        issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + policy.turnTimeoutSec * 1000).toISOString(),
        ttlMs: policy.turnTimeoutSec * 1000,
      });
    }

    resetLivePacing();
    enterWorld(join(scratch, 'open'));
    const openPin = liveRelayPinFacts(body);
    deepStrictEqual([openPin.url, openPin.backend], [url, agy], 'unknown pacing preserves the configured first backend');
    deepStrictEqual(liveRelayPinFacts({ ...body, onHq: true }).backend, null, 'remote-only pin keeps HQ local');

    enterWorld(join(scratch, 'capped'));
    const usage = llmUsageCachePath();
    mkdirSync(dirname(usage), { recursive: true });
    writeFileSync(usage, JSON.stringify({
      ts: now,
      accounts: [{ provider: first.payer.split(':')[0], account: first.payer.split(':')[1] ?? 'fixture', status: 'ok', usedPercent: fixture.usage_percent }],
    }));

    const pin = liveRelayPinFacts(body);
    deepStrictEqual([pin.url, pin.backend], [url, codex], 'capped payer must be skipped by the live pin');
    const payerFactor = (payer: string) => livePacing()?.factors[payer] ?? null;
    deepStrictEqual(payerFactor(first.payer), 0);
    const admission = new RelayAdmission(policy, { payerFactor });
    const audit: RelayAuditRow[] = [];
    const started: string[] = [];
    const fallbackCalls: string[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let onSeat: (() => void) | undefined;

    function provider(name: string, model: string, isFallback = false): LLMProvider {
      return {
        name, defaultModel: model, available: () => true,
        async *chat() {},
        async *streamChat() {
          if (isFallback) fallbackCalls.push(name);
          else { started.push(name); onSeat?.(); await held; }
          yield { type: 'text', delta: name };
        },
      };
    }

    const relay = makeBrainRelayHandler({
      policy: () => policy, admission, token: () => token, tailnetPeer: () => fixture.peer,
      refOf: backend => {
        const route = policy.backends[backend]?.route;
        return route ? { ref: route, provider: backend } : null;
      },
      provider: (ref, backend) => provider(backend, ref),
      endSession: () => 0, record: row => audit.push(row),
      // the brain door's answer stands in: the relay moves a turn only where it says
      next: tried => { const id = policy.order.find(x => !tried.some(y => y.id === x)); return id ? { id, why: 'door order' } : null; },
    });
    // The substitute fallback has no catalog model of its own.
    const fallback = provider(policy.fallbackProvider, policy.fallbackProvider, true);
    const turn = async (capsule: string) => {
      const client = makeHqRelayProvider(pin.backend!, {
        url: () => pin.url!, token: () => token, capsuleBase: () => capsule,
        fetch: ((input, init) => relay.handle(new Request(input, init))) as typeof fetch,
        fallback: async () => ({ provider: fallback, model: fallback.defaultModel }),
        log: () => {},
      });
      let output = '';
      for await (const delta of client.chat([{ role: 'user', content: 'go' }], {})) output += delta;
      return output;
    };

    const expectedSeats = [codex, claude].flatMap(backend =>
      Array<string>(policy.backends[backend]!.maxSessions).fill(backend));
    const turns: Promise<string>[] = [];
    try {
      for (const [index, expected] of expectedSeats.entries()) {
        const seated = new Promise<void>(resolve => { onSeat = resolve; });
        const active = turn(`seat-${index}`);
        turns.push(active);
        await Promise.race([seated, active.then(output => { throw new Error(`Turn finished before admission: ${output} (${audit.at(-1)?.code ?? 'no relay error'})`); })]);
        deepStrictEqual(started.at(-1), expected);
      }
      deepStrictEqual(fallbackCalls, [], 'seated clients must use the relay');
      deepStrictEqual(await turn('overflow'), fallback.name);
      deepStrictEqual(fallbackCalls, [fallback.name]);
      deepStrictEqual(audit.filter(row => row.outcome === 'refused').map(row => row.code), ['saturated']);
    } finally {
      release();
      await Promise.allSettled(turns);
    }
    deepStrictEqual(await Promise.all(turns), expectedSeats);
    deepStrictEqual(audit.filter(row => row.outcome === 'ok').map(row => row.backend).sort(), [...expectedSeats].sort());
    return { openPin: openPin.backend, cappedPin: pin.backend, seats: started, fallbackCalls };
  } finally {
    if (previousPack === undefined) delete process.env.LLM_POLICY_PACK_DIR;
    else process.env.LLM_POLICY_PACK_DIR = previousPack;
    if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousState;
    if (previousConfig === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previousConfig, previousSource);
    resetLivePacing();
    rmSync(scratch, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Live relay pin skips capped agy, seats codex and claude, then calls fallback',
  async run(ctx) {
    try {
      ctx.recorder.event('relay-pace.result', await replayRelayPin(ctx.universeRoot));
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error), reason: 'Live relay pin or turn routing differs' };
    }
  },
}];
