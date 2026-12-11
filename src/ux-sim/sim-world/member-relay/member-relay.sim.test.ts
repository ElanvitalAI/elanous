import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { companionDir } from '../../../browser-companion/discovery.js';
import { parseCompanionPolicy } from '../../../browser-companion/protocol.js';
import { createSimWorldRecorder } from '../recorder.js';
import { memberRelayScenario } from './member-relay.js';
import { callCompanion, setCompanionToolDeps } from '../../../tool-runtime/companion-browser-runtimes.js';

// A saved sign-in request carries only the tab reference and submit intent.
interface SignInRelayPayload {
  tabId?: number;
  submit?: boolean;
}

test('ELANOUS-BROWSER-EXT-ACCOUNT-3 sign-in relay projects the request before serialization', async () => {
  const home = mkdtempSync(join(tmpdir(), 'member-relay-'));
  const policy = parseCompanionPolicy();
  const dir = companionDir(home);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, policy.hub.discoveryFile), JSON.stringify({ port: policy.hub.port, token: crypto.randomUUID() }));
  const payloads: string[] = [];
  setCompanionToolDeps({
    home: () => home,
    fetchImpl: async (_url, init) => {
      payloads.push(String(init.body));
      return Response.json({ ok: true });
    },
  });
  try {
    const expected: SignInRelayPayload = { tabId: 7, submit: true };
    const independentCookie = crypto.randomUUID();
    const savedPassword = crypto.randomUUID();
    await callCompanion('companion_browser_fill_credential', {
      ...expected,
      browserState: { cookie: independentCookie },
      password: savedPassword,
    });
    expect(payloads.map(payload => JSON.parse(payload))).toEqual([expected]);
    expect(payloads[0]).not.toContain(independentCookie);
    expect(payloads[0]).not.toContain(savedPassword);
  } finally {
    setCompanionToolDeps(null);
    rmSync(home, { recursive: true, force: true });
  }
});

test('unbound linked member DMs use the member relay with a daemon bridge', async () => {
  await verifyMemberRelay(false);
}, 20_000);

test('resumed linked member DMs keep their daemon session and skip the member relay', async () => {
  await verifyMemberRelay(true);
}, 20_000);

async function verifyMemberRelay(resumed: boolean) {
  const universeRoot = mkdtempSync(join(tmpdir(), 'member-relay-scene-'));
  try {
    const scenario = memberRelayScenario(resumed);
    const world = 'member-relay';
    const engine = 'legacy';
    const seed = 1;
    const recorder = createSimWorldRecorder({ dir: universeRoot, world, scenario: scenario.id, engine, seed });
    const result = await scenario.run({
      universeRoot, world, scenarioId: scenario.id, engine, seed, recorder,
      random: () => 0.5,
      device: () => { throw new Error('No devices are registered for this scene'); },
    });
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}
