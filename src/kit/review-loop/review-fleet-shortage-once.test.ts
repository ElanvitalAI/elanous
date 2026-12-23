import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, promoteRepeatFailures } from '../failure-inbox/index.js';
import { reviewFleet } from './fleet.js';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import type { AgentPorts } from '../../loop-agent/runtime-types.js';
import { createReviewLoopBody } from '../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../loop-agent/v3/supervisor.js';

const LINE = 'REVIEW fleet unavailable for review';
// Independent of the incident text: one waiting review, 110.03803333333333 minutes old (failure 98F7731B2FC7D707F353).
const WAIT_MIN = 110.03803333333333;
const PR = 343;

test('an open review shortage stays one incident across hot ticks and does not mint a structural cell', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-shortage-once-'));
  try {
    const card = loadCard('review-loop');
    const t0 = Date.parse('2026-12-23T02:00:00Z');
    const since = new Date(t0 - WAIT_MIN * 60_000).toISOString();
    const head = 'a'.repeat(40);
    const row = { pr: PR, head, at: since, event: 'decision', cls: 'review-required' };
    const ports: AgentPorts = {
      memory: fileAgentMemory(stateRoot, card.id, card.supervisor),
      post: () => null, beat() {}, speak() {}, llm: null,
    };
    const report = (await supervisorTick(card, createReviewLoopBody({ stateRoot, card }, {
      fleetRoom: () => ({ review: [], judge: [] }),
      landRows: () => [row],
      freeSlots: () => 2,
      decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {},
        claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'terra' }),
      result: () => null, alive: () => true, logTail: () => '',
      start: () => ({ ok: true, token: 'local', pid: 1 }),
      release() {}, heartbeat() {}, stop: () => true, writeTriage: () => true, post: () => null,
    }), ports, new Date(t0))).report;
    expect(report.acted.includes('fleet-scale:queues')).toBe(true);
    const open = () => failures(stateRoot).filter(f => f.line === LINE && f.closed === undefined);
    const first = open();
    expect(first).toHaveLength(1);
    expect(first[0]!.count).toBe(1);
    expect(first[0]!.id.startsWith('98F7731B2FC7D707F353-')).toBe(true);
    expect(first[0]!.evidence).toContain('Review 1 p50 ' + WAIT_MIN + 'm');
    expect(first[0]!.evidence).toContain('Blocked picks 0');

    // The loop's own later ticks skip an unchanged wait. The fleet check still runs whenever
    // that wait is hot again, and each of those checks used to raise the same open incident.
    const waits = [{ since }];
    const room = () => ({ review: [] as string[], judge: [] as string[] });
    for (let i = 1; i <= 3; i++) {
      const plan = reviewFleet(stateRoot, t0 + i * 60_000, waits, 0, room, 2);
      expect(plan?.needsAct).toBe(true);
      await plan!.act();
      const rows = open();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.id).toBe(first[0]!.id);
      expect(rows[0]!.count).toBe(1);
    }
    expect(open()[0]!.observationRevision).toBe(3);
    const promoted: string[] = [];
    promoteRepeatFailures(stateRoot, t0 + 10 * 60_000, (_row, cell) => { promoted.push(cell.id); return cell.id; });
    expect(promoted).toEqual([]);
    expect(open()[0]!.structCell).toBeUndefined();
    expect(open()[0]!.count).toBe(1);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
