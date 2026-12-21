import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { createReviewLoopBody } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { hostBatchCapacity, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { reviewReservations } from '../../../kit/fleet-conductor/review-share.js';
import { reviewFleet } from '../../../kit/review-loop/fleet.js';

test('GOAL-STAGE-ELASTIC-REVIEW-FLEET-SHARE-PROOF · one tick leases six R1 bodies, drain returns all six', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-share-'));
  try {
    const card = loadCard('review-loop'), policy = loadReviewMixPolicy();
    const now = new Date('2026-12-21T00:00:00Z');
    const dir = join(stateRoot, 'loop-agents/fleet-conductor');
    const hosts = Array.from({ length: 6 }, (_, i) => 'body-' + i);
    const conductor = { dir, now, ports: { batchHost: (hostname: string) =>
      ({ hostname, cpus: 8, load1: 7, totalRamMb: 131072, freeRamMb: 120000 }) } } as ConductorDeps;
    const room = () => hosts.map(h => hostBatchCapacity(conductor, h).slots);
    const before = room();
    const starts: string[] = [];
    let rows = Array.from({ length: 30 }, (_, i) => ({ pr: i + 1, head: String(i + 1).padStart(40, '0'),
      at: new Date(+now - 60_000).toISOString(), event: 'decision', cls: 'review-required' }));
    const decide = (pr: number) => decideReviewer({ pr, policy, signals: null });
    const tick = () => supervisorTick(card, createReviewLoopBody({ stateRoot, card }, {
      fleetRoom: () => ({ review: hosts, judge: [] }), landRows: () => rows, freeSlots: () => hosts.length,
      decide, result: () => null, alive: () => true, logTail: () => '', release() {}, heartbeat() {},
      stop: () => true, writeTriage: () => true, post: () => null,
      start(pr, _head, reviewer, _log, opts) {
        expect(decide(pr).reviewer).toBe(reviewer);
        starts.push(opts?.fleetHost ?? 'local');
        return { ok: true, token: String(pr), pid: pr };
      },
    }), { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => null,
      beat() {}, speak() {}, llm: null }, now);
    await tick();
    expect(starts).toEqual(hosts);
    expect(room()).toEqual(before.map(n => n - 1));
    rows = [];
    now.setMinutes(now.getMinutes() + 1);
    await tick();
    expect(room()).toEqual(before);
    expect(starts).toHaveLength(6);
    const decisions = readFileSync(join(dir, 'review-decisions.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
    expect(decisions).toMatchObject([
      { demand: 30, p50Min: 1, requested: 6, bodies: 6, result: 'leased', jobKind: 'review-r1' },
      { demand: 0, requested: 0, bodies: 0, result: 'released' },
    ]);
    expect(decisions).toHaveLength(2);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('p50 admits a partial batch, k_max bounds a surge and abandoned reservations expire', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-pressure-'));
  try {
    const now = Date.now(), hosts = Array.from({ length: 20 }, (_, i) => 'body-' + i);
    const ask = (count: number, age: number) => reviewFleet(root, now,
      Array.from({ length: count }, () => ({ since: new Date(now - age * 60_000).toISOString() })),
      0, () => ({ review: hosts, judge: [] }), hosts.length)?.reviewHosts.length;
    expect(ask(6, 1)).toBe(1);
    expect(ask(6, 60)).toBe(2);
    expect(ask(300, 60)).toBe(8);
    const dir = join(root, 'loop-agents/fleet-conductor');
    expect(reviewReservations(dir, now, hosts[0]!)).toBe(1);
    expect(reviewReservations(dir, now + 60 * 60_000, hosts[0]!)).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
