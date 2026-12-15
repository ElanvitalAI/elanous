import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadIncidentPolicy, readback, readIncidents, readReadbacks } from '../../../kit/incident/index.js';
import { createBody } from '../../../loop-agent/bodies/silence-watch.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { runAction } from '../../../loop-agent/runtime.js';
import { readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { defaultMsgStorePath, MsgStore } from '../../../msg/msg-store.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const graph = 'silence-watch-agent';
const target = 'MISSION-sim-dead-readback';
const sender = 'TC';

async function refusalEdges(stateRoot: string) {
  const { card } = readGraphBody(graph);
  const memory = fileAgentMemory(stateRoot, card.id, card.supervisor);
  const state = memory.readState();
  const bodyCtx = { now: new Date(), card, state, recall: null, level: 'live' as const };
  let postAttempts = 0;
  let overdue = false;
  const post = () => { postAttempts++; return null; };
  const ports = { memory, post, beat: () => {}, speak: () => {}, llm: null };
  const body = createBody({ stateRoot, card }, {
    overdue: () => overdue ? [{ id: 1, from: sender, to: target, ageMin: 90, summary: 'Please decide' }] : [],
    readers: () => new Map([[target, false]]),
    stalled: () => [],
    ring: () => false,
    post,
  });
  const observe = () => withPolicies(card.policies, async () => body.observe(bodyCtx));
  const run = async (id: string, context = bodyCtx) =>
    runAction(context.card, body, ports, context, await observe(), { action: 'reroute', target: id, why: 'edge fixture' }, card.address);
  const empty = await run('1');
  overdue = true;
  const missing = await run('2');
  const denied = await run('1', { ...bodyCtx, card: { ...card, rights: { ...card.rights, actions: [] } } });
  assert.equal(postAttempts, 0);
  const unanswered = await run('1');
  assert.equal(postAttempts, 1);
  assert.equal(denied.status, 'refused');
  assert.match(denied.line, /권한 밖/u);
  for (const result of [empty, missing]) {
    assert.equal(result.status, 'deferred');
    assert.match(result.line, /미결 미션 요청이 없다/u);
  }
  assert.equal(unanswered.status, 'deferred');
  assert.match(unanswered.line, /기록을 확인할 수 없다/u);
  assert.deepEqual(state.acted, {});
  assert.deepEqual(state.failStreak, {});
  return [empty.line, missing.line, denied.line, unanswered.line];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READBACK-SKIP-DEAD-MISSION-ADDRESS',
  title: 'Reroute dead-mission mail without a bounce incident',
  async run(ctx) {
    const edgeLines = await refusalEdges(join(ctx.universeRoot, 'refusals'));
    ctx.recorder.event('reroute-refusals', { lines: edgeLines, stateChanges: 0 });
    const stateRoot = join(ctx.universeRoot, 'dead-mission');
    const path = defaultMsgStorePath(stateRoot);
    mkdirSync(dirname(path), { recursive: true });
    const { card } = readGraphBody(graph);
    const { policy } = loadIncidentPolicy();
    assert.ok(policy);
    const io = { stateRoot, policy };
    const old = new Date(Date.now() - 2 * 60 * 60_000);
    const tick = async () => {
      const result = await simCli(['--config-dir', stateRoot, 'loop', 'body', graph, 'tick', '--json'], {
        mode: 'spawn', configRoot: stateRoot, stateRoot, allowPaths: [['loop', 'body']],
      });
      assert.equal(result.exitCode, 0, result.stderr || result.stdout);
      return JSON.parse(result.stdout) as { acted: string[]; kpi: number; readback?: { failed: string[] } };
    };
    const empty = new MsgStore(path, { addressBook: null, now: () => old });
    empty.close();
    const emptyTick = await tick();
    assert.equal(emptyTick.kpi, 0);
    assert.deepEqual(emptyTick.acted, []);
    assert.deepEqual(readReadbacks(stateRoot), []);
    ctx.recorder.event('empty-ledger', { reason: 'No overdue request observed', actions: emptyTick.acted });

    const store = new MsgStore(path, { addressBook: null, now: () => old });
    let id: number;
    try {
      id = store.post({ from: sender, to: target, body: 'Please decide', intent: 'request', needsAck: true }).id;
    } finally { store.close(); }
    const legacy = readback(io, {
      action: 'bounce', target: target.toUpperCase(), by: card.address, ref: `msg:${id}`, deadlineMin: 1,
    }, old);
    assert.ok(legacy);
    assert.deepEqual((await tick()).acted, [`reroute:${id}`]);
    assert.deepEqual((await tick()).acted, []);
    const after = new MsgStore(path, { addressBook: null, readOnly: true });
    try {
      const posts = after.db.query('SELECT recipient FROM msg_messages WHERE sender = ?').all(card.address);
      assert.deepEqual(posts, [{ recipient: sender }]);
      assert.equal(after.explicitAck(target.toUpperCase(), id), null);
    } finally { after.close(); }
    const incidents = readIncidents(io).filter(row => row.key.startsWith('readback:bounce:MISSION-'));
    assert.deepEqual(incidents, []);
    const bounces = readReadbacks(stateRoot).filter(row => row.action === 'bounce');
    assert.deepEqual(bounces.map(row => [row.id, row.state]), [[legacy.id, 'pending']]);
    ctx.recorder.event('dead-mission-reroute', { to: sender, posts: 1, bounceIncidents: incidents.length });
    return { ok: true };
  },
}];
