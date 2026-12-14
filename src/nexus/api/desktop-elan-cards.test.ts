import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DESKTOP_ELAN_CARDS_PATH } from './rest-route-paths.js';
import type { DesktopElanCard } from './desktop-elan-cards-contract.js';
import { handleDesktopElanCards } from './desktop-elan-cards.js';

test('the Agents card reads its duty, last observation and next check from the resident definition and state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-elans-'));
  try {
    const agent = join(root, 'definitions', 'watch');
    const state = join(root, 'loop-agents', 'watch');
    mkdirSync(agent, { recursive: true });
    mkdirSync(state, { recursive: true });
    const checkMinutes = 5; // Synthetic wake cadence for this fixture.
    writeFileSync(join(agent, 'agent.yaml'), `
mode: resident
goal: Watch the checkout workflow
elan: {}
wake:
  trigger:
    condition:
      max_wait_min: ${checkMinutes}
      on_max_wait: fire
`);
    writeFileSync(join(state, 'last-tick.json'), '{"at":"2026-12-04T01:00:00.000Z"}');
    writeFileSync(join(state, 'elan-contract.json'), '{"records":[{"kind":"action","organ":"retry","target":"checkout","via":"graph"}]}');
    const expected: DesktopElanCard = {
      id: 'watch',
      supervises: 'Watch the checkout workflow',
      lastTickAt: '2026-12-04T01:00:00.000Z',
      lastAction: 'act retry checkout (graph)',
      nextCheck: { kind: 'event', maxWaitMinutes: checkMinutes },
      audience: 'hq', // WEAVE-PALETTE-NO-HQ-KITS-1213 — no `audience:` in agent.yaml = the fleet's own agent
    };
    const request = new Request(new URL(DESKTOP_ELAN_CARDS_PATH, 'http://device'));
    const sources = { stateRoot: root, agentsDir: join(root, 'definitions') };
    expect(handleDesktopElanCards(request, { ...sources, authorize: () => false }).status).toBe(401);
    const result = handleDesktopElanCards(request, { ...sources, authorize: () => true });
    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toEqual({ cards: [expected] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
