// The real graph tick reads a synthetic mail ledger and writes its usual tick and incident state.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readback, readIncidents, readReadbacks } from '../../../kit/incident/index.js';
import { createBody, liveDeps } from '../../../loop-agent/bodies/silence-watch.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const graph = 'silence-watch-agent';
const postedAt = new Date('2026-12-07T09:00:00Z');

function fixture(stateRoot: string, recipients: readonly string[], policyYaml?: string) {
  mkdirSync(stateRoot, { recursive: true });
  const storePath = join(stateRoot, 'messages.db');
  const store = new MsgStore(storePath, { now: () => postedAt, addressBook: null });
  try {
    for (const to of recipients) store.post({ from: 'TC', to, body: 'Please decide', intent: 'request', needsAck: true });
  } finally { store.close(); }

  const { card } = readGraphBody(graph);
  const { policy, error } = loadIncidentPolicy();
  if (!policy) throw new Error(error ?? 'Missing incident policy');
  const incidents = { stateRoot, policy };
  const posts: string[] = [];
  const rings: string[] = [];
  const post: AgentPorts['post'] = key => posts.push(key);
  const ports: AgentPorts = {
    memory: fileAgentMemory(stateRoot, card.id, card.supervisor),
    incidents, post, beat: () => {}, speak: () => {}, llm: null,
  };
  let policyPath: string | undefined;
  if (policyYaml !== undefined) {
    policyPath = join(stateRoot, 'silence-watch-sources.yaml');
    writeFileSync(policyPath, policyYaml);
  }
  const body = createBody({ stateRoot, card }, {
    ...liveDeps(stateRoot, card.address, storePath),
    readers: (_now, addresses) => new Map(addresses.map(to => [to, false])),
    ring: to => { rings.push(to); return true; },
    reroute: () => null,
    post,
  }, policyPath);
  return {
    incidents, card, posts, rings,
    tick: async (at: string) => (await graphBodyTick(graph, { stateRoot, body, ports, now: new Date(at) })).report,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SILENCE-WATCH-SKIP-CAPSULE-ADDR',
  title: 'Skip overdue mail addressed to windowless recipients',
  async run(ctx) {
    const core = fixture(join(ctx.universeRoot, 'gate-desk'), Array<string>(7).fill('GATE-DESK'));
    for (const at of ['2026-12-07T10:00:00Z', '2026-12-07T10:35:00Z', '2026-12-07T11:10:00Z']) {
      const report = await core.tick(at);
      assert.equal(report.kpi, 0);
      assert.match(report.kpiLine, /skipped windowless 7$/u);
      assert.deepEqual(report.acted, []);
      assert.deepEqual(report.readback?.failed, []);
    }
    assert.deepEqual(core.posts, []);
    assert.deepEqual(core.rings, []);
    assert.equal(readIncidents(core.incidents).length, 0);
    assert.equal(readReadbacks(core.incidents.stateRoot).length, 0);
    ctx.recorder.event('windowless-core', { ticks: 3, bounce: core.posts.length, incidents: readIncidents(core.incidents).length });

    // A pre-existing failed-to-confirm action must also stay out of the readback walk.
    const old = readback(core.incidents, {
      action: 'bounce', target: 'GATE-DESK', by: core.card.address, deadlineMin: 1,
    }, postedAt);
    assert.ok(old);
    const next = await core.tick('2026-12-07T11:15:00Z');
    assert.equal(next.readback?.waiting, 0);
    assert.equal(readReadbacks(core.incidents.stateRoot).find(row => row.id === old.id)?.state, 'pending');
    assert.equal(readIncidents(core.incidents).length, 0);

    const seat = fixture(join(ctx.universeRoot, 'real-seat'), ['MK']);
    const seatReport = await seat.tick('2026-12-07T10:00:00Z');
    assert.deepEqual(seatReport.acted, ['bounce:MK']);
    assert.deepEqual(seat.posts, ['silence-bounce:MK:TC:2026-12-07']);

    const capsules = fixture(join(ctx.universeRoot, 'capsules'), ['CAPSULE/abc', 'cApSuLe/AbC']);
    const capsuleReport = await capsules.tick('2026-12-07T10:00:00Z');
    assert.equal(capsuleReport.kpi, 0);
    assert.match(capsuleReport.kpiLine, /skipped windowless 2$/u);
    assert.deepEqual(capsuleReport.acted, []);
    assert.deepEqual(capsules.posts, []);

    const broken = fixture(join(ctx.universeRoot, 'broken-policy'), ['GATE-DESK', 'CAPSULE/abc'], 'skip_recipients: [');
    const brokenReport = await broken.tick('2026-12-07T10:00:00Z');
    assert.equal(brokenReport.kpi, 2);
    assert.match(brokenReport.kpiLine, /skipped windowless 0 · Warning: windowless recipient policy unavailable, using legacy behavior/u);
    assert.deepEqual(brokenReport.acted.slice().sort(), ['bounce:CAPSULE/abc', 'bounce:GATE-DESK']);
    const missing = fixture(join(ctx.universeRoot, 'missing-policy-key'), ['GATE-DESK', 'CAPSULE/abc'], 'version: 1\n');
    const missingReport = await missing.tick('2026-12-07T10:00:00Z');
    assert.equal(missingReport.kpi, 2);
    assert.deepEqual(missingReport.acted.slice().sort(), ['bounce:CAPSULE/abc', 'bounce:GATE-DESK']);
    assert.deepEqual(missingReport.kpiLine.split(' · ').slice(1), [
      'skipped windowless 0',
      'Warning: windowless recipient policy unavailable, using legacy behavior (skip_recipients requires globs and extra string lists and a system_senders boolean)',
    ]);
    ctx.recorder.event('windowless-edges', { realSeat: seatReport.acted, capsules: capsuleReport.kpiLine, broken: brokenReport.kpiLine, missingKey: missingReport.kpiLine });
    return { ok: true };
  },
}];
