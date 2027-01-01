// B1–B4 launch dev --implement through the production headless driver.
// The child uses the real model router, relay client, goal loop and tools.
import { GLM_MODEL } from '../../kit/resource-facts/glm-model.js';
import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { runHeadlessGoalLoopPty } from '../../self-implement/headless-elanous-driver';
import { hostPlacement, liveRelayBodyEnv, ownBrainFor, placementWithInheritedPin, relayBodyEnv } from './body-door';
import { resolveBrain } from '../../kit/brain-supply/live';
import { makeHqRelayProvider } from './client';
import { RELAY_OFF, type RelayPolicy } from './policy';

// A preload substitutes only HTTP at the child boundary. No live credentials or
// host access are needed, and no child model router or tool dispatch is replaced.
const URL = 'http://relay.invalid:7841';
// The worker's own brain is one the shipped mix serves: a capsule with a brain the policy does not know boots with the fake one.
const OWN_MODEL = resolveBrain('glm')!.model;
const ROOT = resolve(import.meta.dir, '../../..');
const BACKENDS = ['fixture-a', 'fixture-b', 'fixture-c'];
const policy: RelayPolicy = {
  ...RELAY_OFF,
  enabled: true,
  order: BACKENDS,
  // Source: 내부 문서 `WORKER-UNIFY` §20-7. Fixture capacity for a child and its tool-result turn.
  backends: Object.fromEntries(BACKENDS.map(id => [id, { id, route: id, payer: id, maxSessions: 2, enabled: true }])),
  bodies: { 'self-implement': 'remote' },
};

async function launch(relayPolicy: RelayPolicy, onHq: boolean, url: string | null, hasToken: boolean, down = false,
  door?: (kind: string, prior: string | null | undefined) => Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'brain-door-sim-'));
  const workdir = join(root, 'checkout');
  // A capsule on a worker keeps its config and its state in one derived `.elanous-test` root. Any other test root boots with the fake brain.
  const universe = join(root, '.elanous-test');
  mkdirSync(workdir);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  // Background host probes must fail closed rather than querying GitHub.
  const fakeGh = join(bin, 'gh');
  writeFileSync(fakeGh, '#!/bin/sh\nexit 1\n');
  chmodSync(fakeGh, 0o755);
  writeFileSync(join(workdir, 'evidence.txt'), 'checkout fixture evidence\n');
  const auditPath = join(root, 'audit.jsonl');
  writeFileSync(auditPath, '');
  const preloadPath = join(root, 'http.ts');
  writeFileSync(preloadPath, httpFixture(auditPath, relayPolicy, onHq, down));

  const asked: string[] = [];
  const { ELANOUS_STATE_DIR, ELANOUS_LLM_MODEL, PATH } = process.env;
  process.env.PATH = [bin, PATH].filter(Boolean).join(delimiter);
  process.env.ELANOUS_STATE_DIR = universe;
  process.env.ELANOUS_LLM_MODEL = OWN_MODEL;
  try {
    // Host probes run in this process as well as in the child; neither may reach a real gh.
    expect(Bun.which('gh', { PATH: process.env.PATH })).toBe(fakeGh);
    const result = await runHeadlessGoalLoopPty({
      binRoot: ROOT, cwd: workdir, configDir: universe,
      stateDir: process.env.ELANOUS_STATE_DIR,
      featurePrompt: 'Read evidence.txt in this checkout and report its contents.',
      // The driver counts polls, not seconds: with pollMs 100 the 35 below were 3.5 s, less than the boot, and the scene was red on slower servers.
      // Source: 내부 문서 `MANUAL-tui-live-verification-2026-08-03`. Local child boots in about 4 s; allow for CI startup.
      maxWaitSec: 35, maxHardWaitSec: 40, pollMs: 1_000,
      childEnv: {
        // The deterministic gate gives the test a synthetic home with no Bun installation.
        PATH: [bin, dirname(process.execPath), PATH].filter(Boolean).join(delimiter),
        HOME: root,
        BUN_OPTIONS: `--preload=${preloadPath}`,
        NODE_ENV: 'development',
        ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness',
        ELANOUS_STATE_DIR_SOURCE: 'derived',
        ELANOUS_LLM_MODE: 'real',
        ELANOUS_TEST_FAKE_LLM: '0',
        ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '0',
        ELANOUS_SIM_UNIVERSE: '0',
        ELANOUS_UX_SIM_RUN_ID: '',
        ELANOUS_KEEP_ENV_KEYS: '1',
        ELANOUS_LLM_PROVIDER: 'glm',
        ELANOUS_LLM_MODEL: OWN_MODEL,
        // Capsule provenance checks the catalog's canonical key before the GLM client uses its alias.
        ZHIPU_API_KEY: 'fixture-key',
        ZAI_API_KEY: 'fixture-key',
        ELANOUS_BRAIN_RELAY_URL: '',
        ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: '',
        ELANOUS_BRAIN_RELAY_TOKEN: hasToken ? 'fixture-relay-token' : '',
      },
      relayBodyEnv: (kind, prior) => {
        asked.push(kind);
        if (door) return door(kind, prior);
        return relayBodyEnv({ policy: relayPolicy, kind, onHq, url, hasToken, priorModel: prior ?? null }).env;
      },
    });
    expect(result.reachedCompletion, `${result.transcript}\naudit: ${readFileSync(auditPath, 'utf8')}\nexit: ${result.exitCode} ${result.exitReason} timedOut=${result.timedOut}`).toBe(true);
    expect(result.timedOut, result.transcript).toBe(false);
    // The driver can observe a declared completion before the PTY publishes its exit code.
    expect(result.exitCode === 0 || (result.exitCode === null && result.exitReason === 'completion-marker'),
      result.transcript).toBe(true);
    const audit = readFileSync(auditPath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    return { audit, asked };
  } finally {
    for (const [key, value] of Object.entries({ ELANOUS_STATE_DIR, ELANOUS_LLM_MODEL, PATH })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
}

function httpFixture(auditPath: string, relayPolicy: RelayPolicy, onHq: boolean, down: boolean): string {
  return `
import { appendFileSync } from 'node:fs';
import { RelayAdmission } from ${JSON.stringify(join(import.meta.dir, 'admission.ts'))};
import { makeBrainRelayHandler } from ${JSON.stringify(join(import.meta.dir, 'server.ts'))};

const policy = ${JSON.stringify(relayPolicy)};
const log = (row) => appendFileSync(${JSON.stringify(auditPath)}, JSON.stringify(row) + '\\n');
const relay = makeBrainRelayHandler({
  policy: () => policy,
  admission: new RelayAdmission(policy),
  token: () => 'fixture-relay-token',
  tailnetPeer: () => ${JSON.stringify(onHq ? '100.64.0.1' : '100.64.0.20')},
  refOf: (id) => ({ ref: id, provider: id }),
  provider: (id) => ({
    name: id, defaultModel: id, available: () => true,
    async *streamChat(messages) {
      const result = messages.flatMap(m => typeof m.content === 'string' ? [] : m.content)
        .find(block => block.type === 'tool_result');
      if (!result) {
        yield { type: 'tool_call', id: 'read-evidence', name: 'Bash', args: { command: 'cat evidence.txt' } };
        yield { type: 'finish', reason: 'tool_calls' };
        return;
      }
      log({ evidence: String(result.content) });
      yield { type: 'text', delta: id + ' read the checkout.' };
      yield { type: 'tool_call', id: 'complete', name: 'update_goal', args: { status: 'complete', evidence: 'Read evidence.txt.' } };
      yield { type: 'finish', reason: 'tool_calls' };
    },
  }),
  endSession: () => 0,
  record: ({ backend, outcome, peer }) => log({ backend, outcome, peer }),
});
let downAsks = 0;
const realNow = Date.now;
let skewMs = 0;
Date.now = () => realNow() + skewMs; // in place before the relay client keeps its own reference to it
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.hostname === 'relay.invalid') {
    if (${down}) {
      log({ transport: 'unreachable' });
      if (++downAsks === 2) skewMs = 151_000; // the wait for a swapped relay is over (client.ts RELAY-RESTART-WAIT)
      throw new TypeError('simulated relay connection refused');
    }
    return relay.handle(new Request(url, init));
  }
  if (url.hostname === 'api.z.ai' && url.pathname.endsWith('/chat/completions')) {
    skewMs = 0; // only the wait is shortened, not the clock of the whole body
    log({ fallback: JSON.parse(init.body).model });
    const events = [
      { choices: [{ index: 0, delta: { content: 'Own brain completed the goal.' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'complete', type: 'function', function: { name: 'update_goal', arguments: '{"status":"complete","evidence":"Own brain completed the goal."}' } }] }, finish_reason: 'tool_calls' }] },
    ];
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\\n\\n').join('') + 'data: [DONE]\\n\\n',
      { headers: { 'content-type': 'text/event-stream' } });
  }
  throw new TypeError('unexpected external HTTP in the brain-door scene: ' + url.origin);
};
`;
}

describe('BRAIN-DOOR core scenes', () => {
  test('B1–B2 remote implementation uses each HQ backend and runs the tool in the child checkout', async () => {
    for (const backend of BACKENDS) {
      const scene = await launch({ ...policy, order: [backend, ...BACKENDS.filter(id => id !== backend)] }, false, URL, true);
      expect(scene.asked).toEqual(['self-implement']);
      expect(scene.audit).toEqual([
        { backend, outcome: 'ok', peer: '100.64.0.20' },
        { evidence: expect.stringContaining('checkout fixture evidence') },
        { backend, outcome: 'ok', peer: '100.64.0.20' },
      ]);
    }
  }, 130_000);

  test('B3 HQ uses the relay with all and its own brain with remote', async () => {
    const relayed = await launch({ ...policy, bodies: { 'self-implement': 'all' } }, true, URL, true);
    expect(relayed.audit).toContainEqual({ backend: 'fixture-a', outcome: 'ok', peer: '100.64.0.1' });
    const own = await launch(policy, true, URL, true);
    expect(own.audit).toEqual([{ fallback: GLM_MODEL }]);
  }, 90_000);

  test('B4 unavailable at launch preserves the own brain; a connection failure falls back during the turn', async () => {
    for (const [p, url, hasToken] of [
      [policy, null, true],
      [policy, URL, false],
      [{ ...policy, bodies: { 'self-implement': 'off' } }, URL, true],
    ] as const) {
      const scene = await launch(p, false, url, hasToken);
      expect(scene.audit).toEqual([{ fallback: GLM_MODEL }]);
    }
    const failed = await launch(policy, false, URL, true, true);
    expect(failed.audit).toEqual([{ transport: 'unreachable' }, { transport: 'unreachable' }, { fallback: GLM_MODEL }]);
  }, 180_000);
});

describe('RELAY-BODY-CHILD-HARNESS-DETACHED spot capsule without HQ identity', () => {
  // A spot capsule's test universe has world facts without an HQ row (body-door «no hq row») — the conductor's relay pin decides.
  const spotFacts = () => ({ hosts: [{ host: 'spot-fixture', hq: false }] });
  const hqOf = (f: ReturnType<typeof spotFacts>) => f.hosts.filter(h => h.hq).map(h => h.host);
  const pinned = { ELANOUS_LLM_MODEL: 'hq:fixture-a', ELANOUS_BRAIN_RELAY_URL: URL, ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: OWN_MODEL };

  test('the launcher pin places it remote; without both halves it stays unknown; an hq: prior falls back to the pinned brain', () => {
    const unknown = hostPlacement(spotFacts, hqOf, () => 'spot-fixture');
    expect(unknown.onHq).toBeNull();
    expect(placementWithInheritedPin(unknown, pinned)).toMatchObject({ onHq: false, why: expect.stringContaining('launcher pinned hq:fixture-a') });
    expect(placementWithInheritedPin(unknown, { ELANOUS_LLM_MODEL: 'hq:fixture-a' }).onHq).toBeNull();
    expect(placementWithInheritedPin(unknown, { ELANOUS_LLM_MODEL: OWN_MODEL, ELANOUS_BRAIN_RELAY_URL: URL }).onHq).toBeNull();
    expect(placementWithInheritedPin({ onHq: true, why: 'on HQ' }, pinned).onHq).toBe(true); // a known placement is never overridden
    expect(ownBrainFor('hq:fixture-a', pinned)).toBe(OWN_MODEL);
    expect(ownBrainFor('fixture/role', pinned)).toBe('fixture/role');
    expect(ownBrainFor(undefined, {})).toBeNull();
  });

  // The live door itself (liveRelayBodyEnv) with only its ports faked: the spot's facts have no HQ row, the env carries the pin.
  const spotDoor = (env: Record<string, string>) => (kind: string, prior: string | null | undefined) => liveRelayBodyEnv(kind, prior, {
    policy: () => policy, placement: () => hostPlacement(spotFacts, hqOf, () => 'spot-fixture'), env,
    advertisedUrl: () => null, hasToken: () => true,
  });

  test('B5 the pinned spot body completes one goal through the relay; relay down → the own brain completes it', async () => {
    expect(spotDoor(pinned)('self-implement', 'hq:fixture-a')).toEqual({ ELANOUS_LLM_MODEL: 'hq:fixture-a', ELANOUS_BRAIN_RELAY_URL: URL, ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: OWN_MODEL });
    expect(spotDoor({ ELANOUS_LLM_MODEL: OWN_MODEL })('self-implement', OWN_MODEL)).toEqual({}); // no pin → unknown → own brain
    const relayed = await launch(policy, false, URL, true, false, spotDoor(pinned));
    expect(relayed.audit).toContainEqual({ backend: 'fixture-a', outcome: 'ok', peer: '100.64.0.20' });
    const down = await launch(policy, false, URL, true, true, spotDoor(pinned));
    expect(down.audit).toEqual([{ transport: 'unreachable' }, { transport: 'unreachable' }, { fallback: GLM_MODEL }]);
  }, 120_000);
});

describe('BRAIN-DOOR host placement', () => {
  const facts = { hosts: [{ host: 'hq-fixture', hq: true }, { host: 'remote-fixture', hq: false }] };
  const hqOf = (f: typeof facts) => f.hosts.filter(h => h.hq).map(h => h.host);
  test('unknown host identity is distinct from a known remote host', () => {
    expect(hostPlacement(() => facts, hqOf, () => 'hq-fixture').onHq).toBe(true);
    expect(hostPlacement(() => facts, hqOf, () => 'remote-fixture').onHq).toBe(false);
    expect(hostPlacement(() => { throw new Error('no facts'); }, hqOf, () => 'remote-fixture').onHq).toBeNull();
    expect(hostPlacement(() => ({ hosts: [{ host: 'remote-fixture', hq: false }] }), hqOf, () => 'remote-fixture').onHq).toBeNull();
    expect(hostPlacement(() => facts, hqOf, () => '').onHq).toBeNull();
    expect(hostPlacement(() => facts, hqOf, () => { throw new Error('x'); }).onHq).toBeNull();
    expect(hostPlacement(() => facts, hqOf, () => 'hq-fixture.example')).toMatchObject({ onHq: null, why: expect.stringContaining('not a host in the world facts') });
  });
});

test('a cached relay provider reads fetch at turn time', async () => {
  const fetchBefore = globalThis.fetch;
  const client = makeHqRelayProvider(policy.order[0]!, {
    url: () => URL,
    token: () => 'fixture-token',
    capsuleBase: () => 'fixture-capsule',
    log: () => {},
  });
  const received: string[] = [];
  globalThis.fetch = (async (input) => {
    received.push(String(input));
    return new Response('{"event":{"type":"text","delta":"transport fixture"}}\n{"done":true}\n', {
      headers: { 'content-type': 'application/x-ndjson' },
    });
  }) as typeof fetch;
  try {
    const events = [];
    for await (const event of client.streamChat!([{ role: 'user', content: 'fixture request' }], {})) events.push(event);
    expect(events).toEqual([{ type: 'text', delta: 'transport fixture' }]);
    expect(received).toEqual(['http://relay.invalid:7841/v1/brain/relay']);
  } finally {
    globalThis.fetch = fetchBefore;
  }
});

test('the brain-door fixture restores the host PATH after a launch', async () => {
  const pathBefore = process.env.PATH;
  await launch(policy, false, URL, true);
  expect(process.env.PATH).toBe(pathBefore);
}, 90_000);
