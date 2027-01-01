// E1: execute the product body with precisely the remote-read timeout cut out. This is a mutation test,
// not a second implementation of the scheduler. Only external screens and the graph clock are faked.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileAgentMemory } from '../memory.js';
import { tickAgent } from '../runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from './graph-body.js';
import type { TabRow } from '../../kit/tab-health/index.js';
import type { RemoteMigratePorts, TabHealthDeps } from './tab-health-kind.js';

const source = resolve(import.meta.dir, 'tab-health-kind.ts');
const repair = `const text = await Promise.race([
        Promise.resolve(ports.read(opened.address)),
        // Bound a stalled remote screen read by the remaining deadline so other hands can proceed.
        new Promise<typeof timedOut>(resolve => { timer = setTimeout(() => resolve(timedOut), Math.max(0, deadline - Date.now())); }),
      ]).finally(() => { if (timer) clearTimeout(timer); });`;

test('without the remote read timeout the real hand graph stops before the next hand', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-no-repair-'));
  try {
    const original = readFileSync(source, 'utf8');
    expect(original.split(repair)).toHaveLength(2);
    // Relocate relative imports back to the unchanged checkout; the temporary copy changes only the timeout.
    const mutant = original.replace(repair, 'const text = await ports.read(opened.address);')
      .replace(/(['"])(\.{1,2}\/[^'"\n]+)\1/gu, (_match, quote: string, rel: string) => `${quote}${resolve(dirname(source), rel)}${quote}`);
    const path = join(root, 'without-timeout.ts');
    writeFileSync(path, mutant);
    const { createTabHealthBody, remoteSeatMigrate } = await import(pathToFileURL(path).href) as typeof import('./tab-health-kind.js');
    const graph = readGraphBody('hand-tab-health');
    const started: string[] = [];
    const closed: string[] = [];
    const external: RemoteMigratePorts = {
      open: () => ({ ok: true, address: 'host-a:helper', line: 'opened' }),
      read: () => new Promise<string | null>(() => {}),
      close: address => { closed.push(address); },
      sleep: async () => {},
    };
    const deps: TabHealthDeps = {
      rows: now => ['HAND-101', 'HAND-28'].map(seat => ({ seat, role: 'hand', pane: 'IDLE', since: new Date(now.getTime() - 120_000).toISOString(),
        build: { age: 'older' }, stalled: false, queue: 0, lastTurn: { at: new Date(now.getTime() - 120_000).toISOString(), outcome: 'did' },
        mail: { unacked: 0, oldestAgeMin: null }, hand: { state: 'idle', cell: null }, session: `sess-${seat}` } as TabRow)),
      restart: seat => { started.push(seat); return remoteSeatMigrate(seat, { address: 'host-a:pane', host: 'host-a', cwd: root }, external, { waitMs: 10, pollMs: 1 }); },
      wake: () => ({ ok: true, line: 'woken' }), incident: () => ({ ok: true, line: 'opened' }),
    };
    const body = createTabHealthBody({ stateRoot: root, card: graph.card }, deps);
    const ports = { memory: fileAgentMemory(root, graph.card.id, graph.card.supervisor), post: () => 1, beat: () => {} };
    const tick = tickAgent(graph.card, body, ports, new Date('2026-12-29T23:17:24.237Z'), { graph: GRAPH_BODY_TICK, ...(graph.card.policies ? { policies: graph.card.policies } : {}) });
    const result = await Promise.race([tick.then(() => 'finished' as const), new Promise<'stuck'>(r => setTimeout(() => r('stuck'), 200))]);
    expect(result).toBe('stuck');
    expect(started).toEqual(['HAND-101']);
    expect(closed).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
