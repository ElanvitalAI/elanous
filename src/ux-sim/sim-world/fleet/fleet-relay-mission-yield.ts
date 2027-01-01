import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { missionClaim } from '../../../llm/brain-relay/mission-claim.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { classifyEnvelope } from '../../../kit/fleet-conductor/index.js';
import {
  ledgerPath, loadFleetConductorPolicy, nodeAutopsy, nodeWrite, readLedger,
  type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractFromDocument } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const id = 'FLEET-RELAY-MISSION-YIELD';
const order = ['first', 'disabled', 'second', 'third', 'fourth'];
const relayPolicy: RelayPolicy = {
  ...RELAY_OFF, enabled: true, order,
  backends: Object.fromEntries(order.map(backend => [backend, {
    id: backend, enabled: backend !== 'disabled', route: backend, payer: backend, maxSessions: 1,
  }])),
};

export async function runMission(root: string, mode: 'ship' | 'exhaust' | 'pin' | 'recover' | 'blocked' | 'claim' | 'claim-only' | 'stuck' | 'prose' | 'dirty' | 'empty-end' | 'empty-answer' | 'ship-retry' | 'ship-refused' | 'ship-wait', finalText = 'Here is the change.',
  hqShip?: (body: Record<string, unknown>) => Promise<Response>, commitOnly = false, onAsk = () => {}) {
  const cwd = join(root, 'work');
  mkdirSync(cwd, { recursive: true });
  const env = { PATH: '/usr/bin:/bin', HOME: root, ELANOUS_LLM_MODEL: 'hq:first', ELANOUS_MISSION_RELAY_HOST: 'sim-spot' };
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], { cwd, env, stderr: 'pipe' });
    if (!result.success) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  git('init', '-q');
  git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base', '--allow-empty');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');

  const store = createMissionOutStore(root);
  const output = join(root, 'result');
  const record = store.create({
    agent: 'acp-hq-relay', cwd, prompt: `Write a greeting. The owner decides its words.${commitOnly ? '\nFLEET_COMMIT_ONLY_DELIVERY=1' : ''}`,
    ...(mode === 'empty-answer' ? { deliverable: 'document' as const } : {}),
    outputPath: join(root, 'internal'), targetOutputPath: output,
  });
  const facts: Record<string, unknown>[] = [];
  const prompts: string[] = [];
  const seen: string[] = [];
  const shipments: Array<{ content: string; exactHead: boolean }> = [];
  const shipRepos: unknown[] = [];
  const shipRows: Record<string, unknown>[] = [];
  const waits: number[] = [];
  const commit = 'echo Hello > greeting.txt && test -s greeting.txt && git add greeting.txt && git -c user.name=Sim -c user.email=sim@example.invalid commit -qm greeting';
  const fetchRelay = (async (input, init) => {
    if (String(input).endsWith('/close')) return Response.json({ parkedEnded: 0 });
    const request = JSON.parse(String(init?.body));
    if (String(input).endsWith('/mission-claim')) {
      const ok = missionClaim(join(root, 'claims.sqlite'), request.action, request.goal, request.branch, request.owner);
      return Response.json({ ok }, { status: ok ? 200 : 409 });
    }
    if (String(input).endsWith('/ship-mission')) {
      shipRepos.push(request.repo);
      if (hqShip) return await hqShip(request);
      // RELAY-SHIP-STAGE-FAIL: HQ's worker step fails (the 12-21 fetch from the wrong repository) — once, or on every attempt
      if (mode === 'ship-refused' || mode === 'ship-wait' || (mode === 'ship-retry' && shipRepos.length === 1)) {
        return Response.json({ error: { code: 'shipment-worker-failed', detail: 'fetch: fatal: couldn\'t find remote ref' } }, { status: mode === 'ship-refused' ? 400 : 502 });
      }
      shipments.push({
        content: git('show', `${request.branch}:greeting.txt`),
        exactHead: request.expectedHead === git('rev-parse', request.branch),
      });
      return Response.json({ head: request.expectedHead, url: 'https://hq.invalid/pull/17' });
    }
    const backend: string = request.backend;
    seen.push(backend);
    onAsk();
    let event: object = { type: 'text', delta: 'Plan only.' };
    const last = request.messages.at(-1);
    const nudged = last.role === 'user' && typeof last.content === 'string' && request.messages.length > 1;
    if (nudged) prompts.push(last.content);
    if (mode === 'blocked') event = { type: 'text', delta: 'RESULT: CELL blocked=decision: «The owner decides its words.»' };
    if (mode === 'claim-only') event = { type: 'text', delta: 'RESULT: CELL blocked=dependencies:the scene runs longer than 150 seconds' };
    // MISSION-BLOCKED-IS-A-CLAIM: a claim without evidence, then the work
    if (mode === 'claim') event = seen.length === 1 ? { type: 'text', delta: 'RESULT: CELL blocked=dependencies:the scene runs longer than 150 seconds' }
      : nudged ? { type: 'tool_call', id: 'commit', name: 'RunShell', args: { command: commit } } : { type: 'text', delta: finalText };
    if (mode === 'recover' || mode === 'stuck') {
      if (seen.length === 1) event = { type: 'tool_call', id: 'inspect', name: 'RunShell', args: { command: 'git status' } };
      else if (mode === 'recover' && nudged) event = { type: 'tool_call', id: 'commit', name: 'RunShell', args: { command: commit } };
      else event = { type: 'text', delta: finalText };
    }
    // RELAY-MISSION-NO-COMMIT-NUDGE: the 12-21 shape — tools ran, then the code came back as prose. `prose` = after the nudge the
    // brain writes the file with WriteFile and commits · `dirty` = it wrote the file but never committed (no nudge · shipLocal commits)
    if (mode === 'prose') {
      if (seen.length === 1) event = { type: 'tool_call', id: 'inspect', name: 'RunShell', args: { command: 'git status' } };
      else if (nudged) event = { type: 'tool_call', id: 'write', name: 'WriteFile', args: { path: 'greeting.txt', content: 'Hello\n' } };
      else if (last.role === 'user' && Array.isArray(last.content) && last.content[0]?.tool_use_id === 'write') {
        event = { type: 'tool_call', id: 'commit', name: 'RunShell', args: { command: 'git add greeting.txt && git -c user.name=Sim -c user.email=sim@example.invalid commit -qm greeting' } };
      } else event = { type: 'text', delta: 'Here is the code:\n```\nHello\n```' };
    }
    if (mode === 'dirty' || mode === 'ship-retry' || mode === 'ship-refused' || mode === 'ship-wait') {
      event = seen.length === 1 ? { type: 'tool_call', id: 'write', name: 'WriteFile', args: { path: 'greeting.txt', content: 'Hello\n' } }
        : { type: 'text', delta: 'Wrote greeting.txt.' };
    }
    // RELAY-EMPTY-END-GOES-ON: 12-23 00:00 and 00:08 — a command ran 218 s here, and the turn that took its result came back with nothing in it.
    if (mode === 'empty-answer') {
      event = seen.length === 1 ? { type: 'tool_call', id: 'look', name: 'RunShell', args: { command: 'git status' } }
        : { type: 'text', delta: nudged ? finalText : '' };
    }
    if (mode === 'empty-end') {
      event = seen.length === 1 ? { type: 'tool_call', id: 'write', name: 'WriteFile', args: { path: 'greeting.txt', content: 'Hello\n' } }
        : { type: 'text', delta: nudged ? 'Wrote greeting.txt.' : '' };
    }
    if (mode === 'ship' && backend === 'second') {
      event = seen.filter(id => id === backend).length === 1
        ? { type: 'tool_call', id: 'edit', name: 'RunShell', args: { command: commit } }
        : { type: 'text', delta: 'Wrote the greeting.' };
    }
    if (mode === 'pin' && backend === 'first') {
      event = { type: 'tool_call', id: `tool-${seen.length}`, name: 'RunShell', args: { command: 'echo pinned > pinned.txt' } };
    }
    return new Response([
      { admitted: { ref: `${backend}:sim` } }, { event }, { done: true },
    ].map(row => JSON.stringify(row)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
  }) as typeof fetch;
  await runMissionOutWorker(root, record.missionId, undefined, {
    relay: {
      env, relayPolicy, slotsDir: join(root, 'slots'), spawnSender: () => {}, sleep: async ms => { waits.push(ms); },
      relay: { url: () => 'http://hq.invalid', token: () => 'sim', fetch: fetchRelay,
        log(event, data) { if (event === 'mission-final') facts.push(data); if (event === 'mission-ship') shipRows.push(data); } },
    },
  });
  const result = store.read(record.missionId);
  const pendingPath = join(root, 'agent-missions', 'ship-queue', `${record.missionId}.json`);
  const pending = existsSync(pendingPath) ? JSON.parse(readFileSync(pendingPath, 'utf8')) : null;
  return {
    missionId: record.missionId, facts, prompts, seen, shipments, status: result?.status, error: result?.error, shipRepos, shipRows, waits, pending,
    gitDir: git('rev-parse', '--path-format=absolute', '--git-common-dir'),
    receipt: result?.status === 'completed' ? readFileSync(output, 'utf8') : '',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Relay mission failover, a brain that repeats itself, and fleet retries',
  async run(ctx) {
    ctx.recorder.step('Run the mission worker against scripted relay backends');
    const shipped = await runMission(join(ctx.universeRoot, 'ship'), 'ship');
    const exhausted = await runMission(join(ctx.universeRoot, 'exhaust'), 'exhaust');
    // the pinned brain repeats itself for as long as it may; each answer takes it half a minute
    const clock = Date.now;
    let late = 0;
    Date.now = () => clock() + late;
    const pinned = await runMission(join(ctx.universeRoot, 'pin'), 'pin', undefined, undefined, false, () => { late += 30_000; }).finally(() => { Date.now = clock; });

    ctx.recorder.step('Classify mission failures and rewrite a refused goal');
    const dir = join(ctx.universeRoot, 'conductor');
    mkdirSync(dir, { recursive: true });
    const stale = 'Refused goal without a contract';
    const goal: GoalRow = {
      id, version: '0.4.12', priority: 'P0', kind: 'implement', world: 'fleet',
      title: 'Verify relay mission recovery', done: 'The relay mission ships.', route: 'goal', why: '',
      at: '2026-12-12T00:00:00Z', status: 'autopsy', attempts: 1, triedHosts: [],
      goal: stale, brain: 'llm', contract: simCellContract(id),
      summary: 'mission startup failed before receipt: PrinciplesRefusedError: principles-lint core-edge-proof @launch',
    };
    const ledger: Ledger = { goals: { [id]: goal }, batches: {}, pregates: {} };
    writeFileSync(ledgerPath({ dir }), JSON.stringify(ledger));
    const policy = loadFleetConductorPolicy();
    const ports = { brain: async () => null } satisfies Pick<ConductorPorts, 'brain'>;
    const deps: ConductorDeps = { dir, policy, ports: ports as unknown as ConductorPorts, now: new Date(goal.at), runId: 'sim' };
    nodeAutopsy(deps);
    const routed = readLedger(deps).goals[id];
    await nodeWrite(deps);
    const written = readLedger(deps).goals[id];
    const contract = contractFromDocument(written?.goal ?? '');

    const retries = [
      ['Error: agent exited with code 1: no tool ran on this host', 'relay-no-tool'],
      ['Error: agent exited with code 1: max turns', 'relay-max-turns'],
      ['Error: agent exited with code 1: no new result in 45 calls over 21 min', 'relay-no-progress'],
      ['Error: agent exited with code 1: HQ relay returned no final answer', 'relay-no-answer'],
      ['mission startup failed before receipt: fatal: invalid reference: FETCH_HEAD', 'checkout-race'],
    ].map(([summary, expected]) => ({ expected, ...classifyEnvelope(summary!, policy) }));

    const checks = {
      failoverShips: [...new Set(shipped.seen)].join(',') === 'first,second' && shipped.status === 'completed'
        && shipped.shipments.length === 1 && shipped.shipments[0]?.content === 'Hello' && shipped.shipments[0]?.exactHead
        && shipped.receipt.includes('https://hq.invalid/pull/17'),
      attemptsBounded: [...new Set(exhausted.seen)].join(',') === 'first,second,third' && exhausted.status === 'failed'
        && exhausted.shipments.length === 0 && exhausted.error?.includes('no tool ran on this host'),
      pinnedEndsItsLoop: pinned.seen.length > 40 && pinned.seen.length < 60 && pinned.seen.every(backend => backend === 'first')
        && pinned.status === 'failed' && pinned.shipments.length === 0 && pinned.error?.includes('no new result in')
        && readFileSync(join(ctx.universeRoot, 'pin', 'work', 'pinned.txt'), 'utf8') === 'pinned\n',
      refusedGoalRewritten: routed?.status === 'routed' && routed.attempts === 2
        && routed.cls === 'launch-contract-refused' && routed.goal === undefined && routed.brain === undefined
        && written?.status === 'written' && !written.goal?.includes(stale)
        && 'value' in contract && contract.value.core[0]?.claim === 'FLEET-RELAY-MISSION-YIELD meets its done-when' && !contract.incomplete,
      retryClasses: retries.every(row => row.cls === row.expected && row.action === 'retry' && row.organ === null),
    };
    ctx.recorder.event('fleet.relay-mission-yield', { checks, retries, failover: shipped.seen, exhausted: exhausted.seen, pinnedTurns: pinned.seen.length });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, diff: `Relay mission yield checks failed: ${failed.join(', ')}` } : { ok: true };
  },
}];
