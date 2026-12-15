import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBody } from '../loop-agent/bodies/silence-watch.js';
import { fileAgentMemory } from '../loop-agent/memory.js';
import { readGraphBody } from '../loop-agent/v3/graph-body.js';
import { tickAgent } from '../loop-agent/runtime.js';

test('a dead mission request goes to the originating seat once without bouncing', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'dead-mission-'));
  try {
    const { card } = readGraphBody('silence-watch-agent');
    const posts: string[] = [];
    const post = (_key: string, to: string) => posts.push(to);
    const to = 'MISSION-example';
    const body = createBody({ stateRoot, card }, {
      overdue: () => [{ id: 1, from: 'TC', to, ageMin: 90, summary: 'Please decide' }],
      readers: () => new Map([[to, false]]),
      stalled: () => [],
      ring: () => false,
      post,
    });
    const ports = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post, beat: () => {}, speak: () => {}, llm: null };
    const first = await tickAgent(card, body, ports, new Date('2026-12-14T01:00:00Z'));
    expect(first.acted).toEqual(['reroute:1']);
    await tickAgent(card, body, ports, new Date('2026-12-14T03:00:00Z'));
    expect(posts).toEqual(['TC']);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
