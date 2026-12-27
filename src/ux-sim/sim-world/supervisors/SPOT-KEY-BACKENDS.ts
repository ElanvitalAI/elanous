import { strict as assert } from 'node:assert';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { _resetKeyCacheForTests } from '../../../config.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveBrainDoor, thisHost } from '../../../kit/brain-door/index.js';
import { liveCapsulePin, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { liveRelayBackends } from '../../../kit/fleet-conductor/mission-brain.js';
import { liveRelayReach, relayShut, spotKeyBackends } from '../../../kit/fleet-conductor/named-relay-pin.js';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { parseRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { liveRelayPinFacts, writeRelayUrl } from '../../../llm/brain-relay/serve-facts.js';
import { spotKeyOf } from '../../../llm/brain-relay/spot-key.js';
import { emptyFleet, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { issueStaticLease, readStaticLeaseRecords, renewStaticLease, type StaticLeaseDeps } from '../../../secret/static-lease.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = join(import.meta.dir, '../../../..');
const MIX = join(ROOT, 'graphs/policies/llm/mix.yaml');
const IP = '100.64.0.1';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-KEY-BACKENDS',
  title: 'Adding and removing codex in ops-values changes the spot brain along with its key',
  async run(ctx) {
    const state = mkdtempSync(join(ctx.universeRoot, `spot-key-s${ctx.seed}-`));
    const pack = join(state, 'llm-pack');
    const ledger = join(state, 'facts.jsonl');
    const keyCache = join(state, 'hq-keys');
    mkdirSync(keyCache, { recursive: true });
    writeFileSync(join(keyCache, 'elanous_brain_relay_token'), 'hq-relay-secret');
    const keep = Object.fromEntries(['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'LLM_POLICY_PACK_DIR', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_KEY_CACHE_DIR'].map(k => [k, process.env[k]]));

    cpSync(dirname(MIX), pack, { recursive: true });
    writeFileSync(join(pack, 'mix.yaml'), readFileSync(MIX, 'utf8').replace('order: [agy, codex,', 'order: [codex, agy,'));
    writeFileSync(ledger, `${JSON.stringify({
      event: 'world-actor',
      at: new Date().toISOString(),
      by: 'GUARDIAN',
      actor: {
        id: 'host:rented',
        kind: 'host',
        mode: 'owner',
        registered: true,
        host: 'rented',
        meta: { preemptible: true, roles: ['hand'], health: 'ready' },
      },
    })}\n`);

    Object.assign(process.env, {
      ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit',
      LLM_POLICY_PACK_DIR: pack,
      RESOURCE_FACTS_LEDGER: ledger,
      ELANOUS_KEY_CACHE_DIR: keyCache,
    });
    _resetKeyCacheForTests();
    setElanousConfigDir(state);
    resetResourceFactsCache();
    resetOpsValuesMemo();

    const policyFor = (enabled: boolean, backends: string[]) => {
      const doc = parse(readFileSync(MIX, 'utf8'));
      Object.assign(doc.hq_relay.spot_key, { enabled, backends });
      return parseRelayPolicy(doc).policy;
    };

    try {
      let currentPolicy = policyFor(true, ['agy']);
      let issuedKey = '';
      const leaseDeps: StaticLeaseDeps = {
        configDir: () => state,
        policy: () => ({ allowedHosts: ['rented'] }),
        log() {},
        now: () => Date.now(),
        spotHost: h => h === 'rented',
        spotKey: () => currentPolicy.spotKey ?? null,
        tailnetStatus: () => ({ BackendState: 'Running', Peer: { rented: { HostName: 'rented', DNSName: 'rented.sim.invalid.', TailscaleIPs: [IP], Online: true } } }),
        ssh: (_d, _s, stdin) => {
          const msg = JSON.parse(stdin) as { op?: string; value?: string };
          if (msg.op === 'install' && msg.value) issuedKey = msg.value;
          return { status: 0 };
        },
      };

      const setSpotKey = async (key: string, value: string) => {
        resetOpsValuesMemo();
        const res = await setOpsValue({ key: `llm/mix.yaml#hq_relay.spot_key.${key}`, value, by: 'OP', why: 'scene' }, { stateRoot: state });
        assert.equal(res.ok, true);
        resetOpsValuesMemo();
      };

      await setSpotKey('enabled', 'true');
      const issued = await issueStaticLease({ id: 'brain-relay', to: 'rented' }, leaseDeps);
      assert.equal(issued.ok, true);
      writeRelayUrl('http://100.64.0.9:7777');

      const door = liveBrainDoor();
      for (const b of liveRelayBackends(door)) door.signin(thisHost(), b.provider, true, 'scene');

      const fleet = loadFleetConductorPolicy();
      const allBackends = Object.keys(currentPolicy.backends).map(id => ({ id }));
      const spotWorkers = { ...emptyFleet(), workers: [{ host: 'rented', market: 'spot', state: 'ready', tailnetIp: IP } as SpotWorker] };

      const snapshot = (full: string[] = []) => {
        const cap = liveCapsulePin(fleet, 'rented', false, () => null, () => null, { busy: [], full });
        return {
          backends: spotKeyBackends('rented', allBackends).map(b => b.id).sort(),
          shutCodex: relayShut('codex', { ...liveRelayReach('rented', 'codex', true), facts: { url: 'x', backend: 'codex', why: '' } }),
          pin: liveRelayPinFacts({ kind: 'spot-capsule', onHq: false, host: 'rented' }).backend,
          capsule: cap.wait ? null : cap.env?.ELANOUS_LLM_MODEL ?? null,
          keyOpens: spotKeyOf(issuedKey, IP, currentPolicy, readStaticLeaseRecords(state), spotWorkers, Date.now())?.backends.sort() ?? [],
        };
      };

      // 1. Initially only agy is enabled in ops-values.
      const s1 = snapshot(['agy']);
      ctx.recorder.event('spot-key.initial-agy', s1);
      if (JSON.stringify(s1.backends) !== JSON.stringify(['agy']) || s1.pin !== 'agy' || s1.capsule !== null) {
        return simWorldFailure(`initial agy-only state mismatch: ${JSON.stringify(s1)}`);
      }

      // 2. Add codex in ops-values: old key still opens agy only until renewed.
      await setSpotKey('backends', 'agy,codex');
      currentPolicy = policyFor(true, ['agy', 'codex']);
      const s2BeforeRenew = snapshot(['agy']);
      ctx.recorder.event('spot-key.codex-added-before-renew', s2BeforeRenew);
      if (JSON.stringify(s2BeforeRenew.backends) !== JSON.stringify(['agy']) || s2BeforeRenew.capsule !== null) {
        return simWorldFailure(`old key opened codex before renewal: ${JSON.stringify(s2BeforeRenew)}`);
      }

      // 3. Renew the static lease: new key opens both agy and codex, and spot picks codex when agy is full.
      const renewed = await renewStaticLease({ id: 'brain-relay', to: 'rented' }, leaseDeps);
      assert.equal(renewed.ok, true);
      assert.equal(renewed.action, 'renewed');
      const s3AfterRenew = snapshot(['agy']);
      ctx.recorder.event('spot-key.codex-added-after-renew', s3AfterRenew);
      if (JSON.stringify(s3AfterRenew.backends) !== JSON.stringify(['agy', 'codex'])
        || s3AfterRenew.pin !== 'codex'
        || s3AfterRenew.capsule !== 'hq:codex'
        || JSON.stringify(s3AfterRenew.keyOpens) !== JSON.stringify(['agy', 'codex'])) {
        return simWorldFailure(`renewed key did not pick codex: ${JSON.stringify(s3AfterRenew)}`);
      }

      // 3b. E1: A brain present in policy (grok) but not opened by the spot key is never selected.
      const policyBrains = liveRelayBackends(door).map(b => b.id);
      const s3Authorized = spotKeyBackends('rented', liveRelayBackends(door)).map(b => b.id).sort();
      const s3ShutGrok = relayShut('grok', { ...liveRelayReach('rented', 'grok', true), facts: { url: 'x', backend: 'grok', why: '' } });
      const s3BothFull = snapshot(['agy', 'codex']);
      ctx.recorder.event('spot-key.policy-brain-outside-key', { policyBrains, s3Authorized, s3ShutGrok, s3BothFull });
      if (!policyBrains.includes('grok')
        || JSON.stringify(s3Authorized) !== JSON.stringify(['agy', 'codex'])
        || s3ShutGrok === null
        || s3BothFull.capsule !== null) {
        return simWorldFailure(`policy brain outside spot key was not excluded: ${JSON.stringify({ policyBrains, s3Authorized, s3ShutGrok, s3BothFull })}`);
      }

      // 4. Remove codex in ops-values: even with the same key, spot immediately drops codex and falls back to agy only.
      await setSpotKey('backends', 'agy');
      currentPolicy = policyFor(true, ['agy']);
      const s4Removed = snapshot(['agy']);
      const s4Open = snapshot([]);
      const s4Authorized = spotKeyBackends('rented', liveRelayBackends(door)).map(b => b.id);
      const s4ShutGrok = relayShut('grok', { ...liveRelayReach('rented', 'grok', true), facts: { url: 'x', backend: 'grok', why: '' } });
      ctx.recorder.event('spot-key.codex-removed', { s4Removed, s4Open, s4Authorized, s4ShutGrok });
      if (JSON.stringify(s4Removed.backends) !== JSON.stringify(['agy'])
        || s4Removed.pin !== 'agy'
        || s4Removed.capsule !== null
        || s4Removed.shutCodex === null
        || s4Open.capsule !== 'hq:agy'
        || JSON.stringify(s4Removed.keyOpens) !== JSON.stringify(['agy'])
        || JSON.stringify(s4Authorized) !== JSON.stringify(['agy'])
        || s4ShutGrok === null) {
        return simWorldFailure(`removing codex in ops-values did not restrict spot brain/key: ${JSON.stringify({ s4Removed, s4Open, s4Authorized, s4ShutGrok })}`);
      }

      return { ok: true };
    } finally {
      for (const [k, v] of Object.entries(keep)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      resetElanousConfigDir();
      _resetKeyCacheForTests();
      resetOpsValuesMemo();
      resetResourceFactsCache();
      rmSync(state, { recursive: true, force: true });
    }
  },
}];
