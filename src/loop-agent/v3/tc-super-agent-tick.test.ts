// TC-SUPER-AGENT-TICK (대표 12-01 18:4x): the shadow TC super agent has a tick shim ⊕ recipe (the wake lives only in agent.yaml),
// and the shared door's walk leaves one goal-file tick record without replacing a body-owned report.
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { readTriggerDecl } from '../../loops/trigger-registry.js';
import { writeWalkTickFile } from './kind-runners.js';

const REPO = join(import.meta.dir, '../../..');

describe('tc-super-agent tick shim', () => {
  test('shim names the agent · no own trigger · recipe runs the shared v3 door', () => {
    const g = readGraphFile(join(REPO, 'graphs/triggers/tc-super-agent.yaml')) as { graph_id: string; loop: { from_agent?: string; trigger?: unknown }; nodes: Array<{ recipe?: string }> };
    expect(g.graph_id).toBe('tc-super-agent');
    expect(g.loop.from_agent).toBe('tc-super-agent');
    expect(g.loop.trigger).toBeUndefined();
    const recipes = parse(readFileSync(join(REPO, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>;
    const recipe = g.nodes.find(n => n.recipe)!.recipe!.replace(/^cmd:/u, '');
    expect(recipes[recipe]!.command).toContain('loop agent tc-super-agent tick');
  });
  test('the registry builds the trigger from agent.yaml wake: (condition · owner TC · goal last-tick.json)', () => {
    const decl = readTriggerDecl('graphs/triggers/tc-super-agent.yaml', REPO);
    expect(!!decl.condition).toBe(true);
    expect(decl.owner).toBe('TC');
    expect(decl.goal.path).toBe('{stateRoot}/loop-agents/tc-super-agent/last-tick.json');
  });
});

describe('writeWalkTickFile', () => {
  const runs = [{ node: 'dispatch', kind: 'loop-scale-out.dispatch', outcome: 'ok' as const }];
  test('absent → one record with at · level · nodes', () => {
    const home = join(mkdtempSync(join(tmpdir(), 'walk-tick-')), 'a');
    const now = new Date('2026-12-01T09:00:00.000Z');
    expect(writeWalkTickFile({ home, agentId: 'a', level: 'shadow', startedMs: now.getTime(), now, runs, failed: null })).toBe(true);
    const j = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')) as Record<string, unknown>;
    expect(j).toMatchObject({ at: '2026-12-01T09:00:00.000Z', agent: 'a', level: 'shadow', walked: true, nodes: [{ node: 'dispatch', kind: 'loop-scale-out.dispatch', outcome: 'ok' }] });
  });
  test('a body-owned report (no walked flag) is never replaced', () => {
    const home = mkdtempSync(join(tmpdir(), 'walk-tick-'));
    writeFileSync(join(home, 'last-tick.json'), '{"at":"2026-12-01T08:00:00.000Z","queue":[{"cell":"X","reason":"sign"}]}');
    utimesSync(join(home, 'last-tick.json'), new Date(0), new Date(0));
    expect(writeWalkTickFile({ home, agentId: 'b', level: 'live', startedMs: Date.now(), now: new Date(), runs, failed: null })).toBe(false);
    expect(readFileSync(join(home, 'last-tick.json'), 'utf8')).toContain('"queue"');
  });
  test('a file written during this tick is left alone · an older walk record is refreshed', () => {
    const home = mkdtempSync(join(tmpdir(), 'walk-tick-'));
    writeFileSync(join(home, 'last-tick.json'), '{"at":"2026-12-01T08:00:00.000Z","walked":true}');
    expect(writeWalkTickFile({ home, agentId: 'c', level: 'shadow', startedMs: 0, now: new Date(), runs, failed: null })).toBe(false);
    utimesSync(join(home, 'last-tick.json'), new Date(0), new Date(0));
    const now = new Date('2026-12-01T09:30:00.000Z');
    expect(writeWalkTickFile({ home, agentId: 'c', level: 'shadow', startedMs: 1000, now, runs, failed: new Error('boom') })).toBe(true);
    expect(JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'))).toMatchObject({ at: '2026-12-01T09:30:00.000Z', error: 'boom' });
  });
});
