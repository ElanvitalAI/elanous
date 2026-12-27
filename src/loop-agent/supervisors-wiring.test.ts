// SUPERVISOR-REVIVE-1127 wiring: every supervisor = card ⊕ body ⊕ mail seat ⊕ event-wake trigger ⊕ recipe — none is wake=none.
import { readGraphFile } from '../graph-v2/graph-document.js';
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { canonicalMessageAddress } from '../msg/msg-store.js';
import { messageRouteFor } from '../loops/msg-address.js';
import { readTriggerDecl } from '../loops/trigger-registry.js';
import { loadCard } from './card.js';
import { hasBody, SUPERVISOR_BODIES } from './registry.js';
import { V2_AGENT_SEATS } from './seats.js';
import { readGraphBody } from './v3/graph-body.js';
const graphCard = (graphId: string) => readGraphBody(graphId).card; // LOOP-AGENT-DEMOTE: demoted bodies run under their graph body card

const REPO = join(import.meta.dir, '../..');
const recipes = parse(readFileSync(join(REPO, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>;

// LOOP-AGENT-DEMOTE (대표 11-29): the bodies whose package was demoted run as supervised graph bodies (below) — literal list
const DEMOTED = ['run-supervisor', 'autopsy', 'macrophage', 'watchers-check', 'silence-watch', 'fed-analyst'];
const OWNER: Record<string, string> = { 'run-supervisor': 'run-doctor', autopsy: 'run-doctor', macrophage: 'guardian', 'watchers-check': 'guardian', 'silence-watch': 'guardian', 'fed-analyst': 'guardian' };
const AGENTS = SUPERVISOR_BODIES.filter(id => !DEMOTED.includes(id));

describe('demoted graph bodies (LOOP-AGENT-DEMOTE · D18)', () => {
  for (const id of DEMOTED) {
    test(id, () => {
      expect(existsSync(join(REPO, 'graphs/loop-agents', id))).toBe(false); // no identity package
      expect(hasBody(id)).toBe(true); // the deterministic body stays
      const g = readGraphFile(join(REPO, 'graphs/triggers', `${id}-agent.yaml`)) as { graph_id: string; loop: { from_agent?: string; trigger?: unknown }; supervisors: Array<{ ref: string; role: string }>; body: { id: string; kind: string }; nodes: Array<{ recipe?: string }> };
      expect(g.loop.from_agent).toBeUndefined();
      expect(g.supervisors).toEqual([expect.objectContaining({ ref: `loop:${OWNER[id]}@1`, role: 'primary' })]);
      expect(g.body).toMatchObject({ id, kind: `${id}.observe` });
      const decl = readTriggerDecl(`graphs/triggers/${id}-agent.yaml`, REPO);
      expect(!!decl.cron || !!decl.condition).toBe(true);
      expect(decl.goal.path).toBe(`{stateRoot}/loop-agents/${id}/last-tick.json`);
      const owner = parse(readFileSync(join(REPO, 'graphs/loop-agents', OWNER[id]!, 'agent.yaml'), 'utf8')) as { supervises: Array<{ graph: string }> };
      expect(owner.supervises.map(r => r.graph)).toContain(`${id}-agent`);
      const commands = g.nodes.flatMap(n => (n.recipe && n.recipe !== 'none' ? [recipes[n.recipe.replace(/^cmd:/u, '')]!.command] : []));
      expect(commands.some(cmd => cmd.includes(`loop body ${id}-agent tick`))).toBe(true);
    });
  }
});

describe('supervisors on the v2 shell', () => {
  for (const id of AGENTS) {
    test(id, () => {
      const card = loadCard(id);
      expect(card.address).toBe(V2_AGENT_SEATS[id]!);
      expect(card.supervisor).toMatch(/^(OP|TC|RES|JUD)$/);
      expect(card.rights.actions).not.toEqual([]);
      expect(hasBody(id)).toBe(true);
      expect(canonicalMessageAddress(`loop:${id}`)).toBe(card.address);
      expect(messageRouteFor(card.address)).toMatchObject({ replyBody: 'agent' });
      // YAML-SUPERVISORS-RUNTIME: graphs/triggers/<id>-agent.yaml is only the tick shim — the trigger comes from agent.yaml
      const g = readGraphFile(join(REPO, 'graphs/triggers', `${id}-agent.yaml`)) as { graph_id: string; loop: { from_agent?: string; trigger?: unknown }; nodes: Array<{ recipe?: string }> };
      expect(g.graph_id).toBe(`${id}-agent`);
      expect(g.loop.from_agent).toBe(id);
      expect(g.loop.trigger).toBeUndefined(); // no second definition
      const decl = readTriggerDecl(`graphs/triggers/${id}-agent.yaml`, REPO);
      expect(!!decl.cron || !!decl.condition).toBe(true); // event wake, never wake=none
      expect(decl.goal.path).toBe(`{stateRoot}/loop-agents/${id}/last-tick.json`);
      expect(readFileSync(join(REPO, 'graphs/loop-agents', id, 'goal.yaml'), 'utf8').startsWith('# GENERATED from graphs/loop-agents/')).toBe(true);
      const recipe = g.nodes.find(n => n.recipe)!.recipe!.replace(/^cmd:/u, '');
      expect(recipes[recipe]!.command).toContain(`loop agent ${id} tick`);
    });
  }
  test('every supervisor starts live (SUPERVISOR-REVIVE · 0.3.38) · macrophage holds only the exact-PID reap', () => {
    for (const id of AGENTS) expect(loadCard(id).startLevel).toBe('live');
    expect(graphCard('macrophage-agent').rights.actions).toEqual(['reap']);
  });
  test('LOOP-AGENTS-AS-PLUGINS: one trigger per job — the watchers-check graph body still absorbs the old watchers-check graph, whose file is gone', () => {
    expect(readTriggerDecl('graphs/triggers/watchers-check-agent.yaml', REPO).absorbs).toEqual(['watchers-check']);
    expect(() => readFileSync(join(REPO, 'graphs/triggers/watchers-check.yaml'), 'utf8')).toThrow();
    expect(recipes['trigger-watchers-check']).toBeUndefined();
  });
});
