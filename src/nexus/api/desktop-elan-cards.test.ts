import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DESKTOP_ELAN_CARDS_PATH } from './rest-route-paths.js';
import type { DesktopElanCard } from './desktop-elan-cards-contract.js';
import { handleDesktopElanCards } from './desktop-elan-cards.js';

test('canvas units expose v2 node identities without discarding v2 fields', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-canvas-v2-'));
  try {
    mkdirSync(join(root, 'agents', 'watch'), { recursive: true });
    mkdirSync(join(root, 'triggers', 'units'), { recursive: true });
    writeFileSync(join(root, 'agents', 'watch', 'agent.yaml'), 'apiVersion: elanous/loop-agent@3\nidentity: { id: watch }\nelan: {}\nsupervises: [{ graph: flow, file: triggers/flow.yaml }]\n');
    writeFileSync(join(root, 'triggers', 'flow.yaml'), 'nodes: [{ node_id: start, call: entry@1 }]\n');
    writeFileSync(join(root, 'triggers', 'units', 'entry.yaml'), readFileSync('graphs/units/entry/entry.yaml', 'utf8'));
    const response = handleDesktopElanCards(new Request('http://device'), { agentsDir: join(root, 'agents'), stateRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
    const body = await response.json() as { cards: Array<{ canvasUnits: Record<string, { nodes: unknown[] }> }> };
    expect(response.status).toBe(200);
    expect(body.cards[0]?.canvasUnits['entry@1']?.nodes.slice(0, 2)).toEqual([
      { id: 'intake', node_id: 'intake', type: 'observe' },
      { id: 'queue', node_id: 'queue', type: 'gate' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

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
    const result = handleDesktopElanCards(request, { ...sources, authorize: () => true, ownerProof: () => true, federation: true });
    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toEqual({ cards: [expected] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('standalone catalog retains HQ cards without exposing them on the Agents route', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-catalog-'));
  try {
    for (const [id, audience] of [['staff', 'hq'], ['personal', 'product']]) {
      const dir = join(root, 'agents', id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'agent.yaml'), `mode: resident\naudience: ${audience}\nelan: {}\n`);
    }
    const deps = { stateRoot: root, agentsDir: join(root, 'agents'), authorize: () => true, ownerProof: () => false, federation: false };
    const get = async (suffix = '') => (await handleDesktopElanCards(new Request(`http://device${DESKTOP_ELAN_CARDS_PATH}${suffix}`), deps).json()).cards.map((c: DesktopElanCard) => c.id);
    expect(await get()).toEqual(['personal']);
    expect(await get('?view=catalog')).toEqual(['personal', 'staff']);
    expect(await get('?view=unknown')).toEqual(['personal']);
    expect(handleDesktopElanCards(new Request(`http://device${DESKTOP_ELAN_CARDS_PATH}?view=catalog`), { ...deps, authorize: () => false }).status).toBe(401);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
