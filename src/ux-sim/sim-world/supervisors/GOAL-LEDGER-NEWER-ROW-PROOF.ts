// LEDGER-NEWER-ROW — 12-22: the HQ relay ran a build of 08:05. From 14:12 a newer build wrote `brain-observed` rows of a new shape.
// The old build threw on the first one, so it knew only the hosts of the policy file and refused finished work of the others as a
// «mismatch». Here the relay's own shipper reads its hosts through the product's `resourceFacts` from a real ledger file.
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/index.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { makeMissionShipper } from '../../../llm/brain-relay/mission-shipping.js';
import { recordResourceObservations, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { ResourceObservationEvent } from '../../../resource-ledger/resource-observation.js';
import { resetRoomViewMemory } from '../../../resource-ledger/room-view.js';
import { loadShipToHqPolicy } from '../../../worker/capsule-ship-to-hq.js';
import type { SimWorldScenario } from '../types.js';

export const SCENES = ['newer-row-while-running', 'newer-row-before-start', 'broken-world-row'] as const;
export type Scene = typeof SCENES[number];
const HEAD = 'a'.repeat(40), PR = 'https://github.example/o/r/pull/17', IP = '100.64.0.7', HOST = 'spot-only-in-ledger';
// a type this build knows, with a fact it does not know: what a newer build's row looks like to an older one
const NEWER = `${JSON.stringify({ event: 'brain-observed', at: '2026-12-22T05:12:27.924Z', by: 'brain-door', host: 'msb1', provider: 'agy', fact: 'a-later-build-fact' })}\n`;

export async function newerRowScene(scene: Scene): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'ledger-newer-row-')), ledger = join(root, 'events.jsonl'), policy = join(root, 'policy.json');
  const keys = ['RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY'] as const, saved = keys.map(k => process.env[k]);
  [process.env.RESOURCE_FACTS_LEDGER, process.env.RESOURCE_FACTS_POLICY] = [ledger, policy];
  try {
    writeFileSync(policy, JSON.stringify({ hosts: { 'in-policy': { roles: ['hand'] } } }));
    recordWorldEvents([{ event: 'world-actor', at: '2026-12-22T05:00:00.000Z', by: 'GUARDIAN', actor: { id: `vm:${HOST}`, kind: 'vm', mode: 'owner', registered: true, host: HOST,
      meta: { registryState: 'active', registryHealth: 'ready' } } }], ledger);
    resetRoomViewMemory(); resetResourceFactsCache();
    if (scene === 'newer-row-while-running') assert.equal(resourceFacts().registryRead, true, 'the relay has read the ledger before');
    appendFileSync(ledger, scene === 'broken-world-row' ? `${JSON.stringify({ event: 'world-actor', at: '2026-12-22T05:12:27.924Z', by: 'GUARDIAN' })}\n` : NEWER);
    resetResourceFactsCache(); // its short cache has expired
    let opened = 0;
    const ship = makeMissionShipper({
      peers: async () => [{ hostName: HOST, dnsName: '', ips: [IP], online: true }],
      launch: async () => { opened++; return { head: HEAD, url: PR }; },
    });
    const goalId = '4576da44-46b9-4e63-a97b-34aeef980a12', { branchPrefix } = loadShipToHqPolicy(join(policiesDir(), 'worker-fleet.yaml'));
    const answer = await ship(IP, { host: HOST, goalId, branch: branchPrefix + goalId, expectedHead: HEAD, title: 'Edit', body: 'Evidence' }, new AbortController().signal);
    const ships = scene !== 'broken-world-row';
    assert.deepEqual([answer.ok, opened], [ships, ships ? 1 : 0], JSON.stringify(answer));
    if (!ships) assert.equal(resourceFacts().registryRead, false, 'a broken world row may hide a retired host, so the ledger still reads as unread');
    const before = readFileSync(ledger, 'utf8');
    assert.throws(() => recordResourceObservations([JSON.parse(NEWER) as ResourceObservationEvent], ledger), /invalid resource observation/u, 'a writer cannot append a row its build does not know');
    assert.equal(readFileSync(ledger, 'utf8'), before, 'nothing was appended');
    // A row this build does know is appended behind the unknown one, which stays as it was, byte for byte.
    const known: ResourceObservationEvent = { event: 'brain-observed', at: '2026-12-22T05:13:00.000Z', by: 'brain-door', host: 'msb1', provider: 'agy', fact: 'ok' };
    recordResourceObservations([known], ledger);
    assert.equal(readFileSync(ledger, 'utf8'), `${before}${JSON.stringify(known)}\n`, 'the known row is added and no earlier byte changed');
  } finally {
    keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
    resetRoomViewMemory(); resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = SCENES.map((scene, i) => ({
  id: `GOAL-LEDGER-NEWER-ROW-PROOF${i ? `-${scene.toUpperCase()}` : ''}`,
  title: `One ledger row of a newer build does not cost HQ its host list: ${scene}`,
  async run() { await newerRowScene(scene); return { ok: true }; },
}));
