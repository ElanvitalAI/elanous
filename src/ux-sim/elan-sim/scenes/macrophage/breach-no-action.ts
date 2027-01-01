// Repeated breached ticks after one reap must explain every actionless tick.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBody, type MacrophageDeps } from '../../../../loop-agent/bodies/macrophage.js';
import { fileAgentMemory } from '../../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../../loop-agent/runtime.js';
import { readGraphBody } from '../../../../loop-agent/v3/graph-body.js';
import { readLoopReading } from '../../sweep/live.js';
import { loadSweepPolicy } from '../../sweep/policy.js';
import { ledgerPaths, readRows, readSweepState } from '../../sweep/findings.js';
import { recordSweep, sweepLive } from '../../sweep/sweep.js';

export async function runMacrophageBreach(root: string): Promise<string | null> {
  const card = readGraphBody('macrophage-agent').card;
  const now = new Date('2026-12-12T10:27:00.000Z');
  const candidate = { pid: 4101, pgid: 4101, ageMs: 10800000, cpu: 0, command: 'bun test --test-state-dir /tmp/u1/a.test.ts', why: 'test-universe orphan' };
  let kills = 0;
  const deps: MacrophageDeps = {
    hosts: () => ['test-host'], procs: () => [], registry: () => [], self: () => new Set(),
    plan: () => [candidate], recentReaps: () => new Set(),
    kill: (_host, c) => { kills++; return { killed: [c.pid], skipped: [] }; },
    audit: () => {}, lock: fn => fn(),
  };
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
  const body = createBody({ stateRoot: root, card }, deps);
  const first = await tickAgent(card, body, ports, now);
  if (first.acted.length !== 1 || kills !== 1) return `first action did not execute once: ${JSON.stringify(first)}`;
  // source: cell ELAN-SWEEP-MACROPHAGE-BREACH-NO-ACTION, 45 breached ticks.
  for (let i = 0; i < 45; i++) await tickAgent(card, body, ports, now);
  const ticks = readFileSync(join(memory.root, 'cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.kind === 'tick');
  const repeated = ticks.slice(1);
  if (repeated.length !== 45 || kills !== 1 || repeated.some(row => !row.extra?.noActionReason?.includes('No eligible action planned'))) return `breached cooldown ticks lack reason: ${JSON.stringify({ count: repeated.length, kills, last: repeated.at(-1) })}`;
  const policy = loadSweepPolicy();
  const reading = readLoopReading(memory.root, 'macrophage', 'MACROPHAGE', false, policy, now);
  if (reading.breachTicks !== 46 || reading.breachZeroTicks !== 0) return `unexpected patrol counts: ${JSON.stringify(reading)}`;
  const layer = sweepLive(policy, { stateRoot: root, map: null, prev: readSweepState('/nonexistent'), now });
  if (layer.status !== 'ok') return `patrol did not read the ledger: ${layer.status} ${layer.why}`;
  const recorded = recordSweep([layer], policy, { stateRoot: root, map: null, now, ports: { board: null, mail: null } });
  const rows = readRows(ledgerPaths(root, policy).findings);
  if (recorded.rows.some(row => row.key === 'MACROPHAGE|breach-no-action') || rows.some(row => row.key === 'MACROPHAGE|breach-no-action')) return 'patrol recorded MACROPHAGE|breach-no-action';
  return null;
}
