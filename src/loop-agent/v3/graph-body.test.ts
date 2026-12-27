// LOOP-AGENT-DEMOTE — demoted graph bodies and the supervises ⇄ supervisors pair (D18). Expected values are literals (rule 11).
import { readGraphFile, oldFormText } from '../../graph-v2/graph-document.js';
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { readGraphBody } from './graph-body.js';
import { hasBody, loadBodyForKind } from '../registry.js';
import { DEMOTED_AGENT_OWNER_SEATS, V2_AGENT_SEATS } from '../seats.js';

const REPO = join(import.meta.dir, '../../..');
const TRIGGERS = join(REPO, 'graphs', 'triggers');
const AGENTS = join(REPO, 'graphs', 'loop-agents');

const DEMOTED: ReadonlyArray<[string, string, string, string]> = [
  ['watchers-check-agent', 'watchers-check', 'guardian', 'missing_heartbeats'],
  ['silence-watch-agent', 'silence-watch', 'guardian', 'unanswered_mail_past_sla'],
  ['macrophage-agent', 'macrophage', 'guardian', 'orphans_over_2h'],
  ['fed-analyst-agent', 'fed-analyst', 'guardian', 'analysis_age_min'],
  ['run-supervisor-agent', 'run-supervisor', 'run-doctor', 'zombie_runs'],
  ['autopsy-agent', 'autopsy', 'run-doctor', 'unclassified_deaths'],
  ['supervisor-auditor-agent', 'supervisor-auditor', 'judge-butler', 'watch_only_agents'],
];

describe('demoted graph bodies', () => {
  for (const [graph, id, owner, kpi] of DEMOTED) {
    test(`${graph}: body ${id} · owner loop:${owner}@1 · KPI ${kpi} · no identity package`, () => {
      const gb = readGraphBody(graph);
      expect([gb.card.id, gb.owner.agent, gb.owner.version, gb.card.kpi.name, gb.card.soulText, gb.card.voice.perHourMax]).toEqual([id, owner, 1, kpi, '', 0]);
      expect(existsSync(join(AGENTS, id))).toBe(false);
      expect(existsSync(join(REPO, 'plugins', id))).toBe(false);
    });
  }

  test('every demoted body kind names a registered body (an unknown kind is refused loudly)', async () => {
    expect(DEMOTED.map(([graph]) => readGraphBody(graph).kind)).toEqual(['watchers-check.observe', 'silence-watch.observe', 'macrophage.observe', 'fed-analyst.observe',
      'run-supervisor.observe', 'autopsy.observe', 'fleet-audit.observe']);
    for (const id of ['watchers-check', 'silence-watch', 'macrophage', 'fed-analyst', 'run-supervisor', 'autopsy']) expect(hasBody(id)).toBe(true);
    await expect(loadBodyForKind('no-such.observe', { stateRoot: mkdtempSync(join(tmpdir(), 'graph-body-')), card: readGraphBody('macrophage-agent').card })).rejects.toThrow('no body is registered');
  });

  test('refused: identity keys in body · no primary supervisor · a from_agent shim', () => {
    const dir = mkdtempSync(join(tmpdir(), 'graph-body-refuse-'));
    const base = oldFormText(readFileSync(join(TRIGGERS, 'macrophage-agent.yaml'), 'utf8'), join(TRIGGERS, 'macrophage-agent.yaml'));
    writeFileSync(join(dir, 'macrophage-agent.yaml'), base.replace(/^body:.*\n/mu, 'body:\n  soul: x\n'));
    expect(() => readGraphBody('macrophage-agent', dir)).toThrow('body.soul is identity');
    writeFileSync(join(dir, 'macrophage-agent.yaml'), base.replace("role: primary", 'role: observer'));
    expect(() => readGraphBody('macrophage-agent', dir)).toThrow('needs exactly one primary');
    writeFileSync(join(dir, 'run-doctor-agent.yaml'), oldFormText(readFileSync(join(TRIGGERS, 'run-doctor-agent.yaml'), 'utf8'), join(TRIGGERS, 'run-doctor-agent.yaml')));
    expect(() => readGraphBody('run-doctor-agent', dir)).toThrow('a from_agent shim is a loop agent');
    expect(() => readGraphBody('nope', dir)).toThrow('no ');
  });
});

describe('D18 pair: a graph names its supervisor · the supervisor lists the graph', () => {
  const agents = readdirSync(AGENTS).filter(n => existsSync(join(AGENTS, n, 'agent.yaml')));
  const supervises = new Map(agents.map(a => [a, ((parse(readFileSync(join(AGENTS, a, 'agent.yaml'), 'utf8')) as { supervises?: Array<{ graph: string }> }).supervises ?? []).map(r => r.graph)]));

  test('every graphs/triggers graph whose primary supervisor is a shipped agent is in that agent\'s supervises:', () => {
    const missing: string[] = [];
    for (const f of readdirSync(TRIGGERS).filter(n => n.endsWith('.yaml') && n !== 'recipes.yaml')) {
      const g = readGraphFile(join(TRIGGERS, f)) as { graph_id?: string; supervisors?: Array<{ ref?: string; role?: string }> } | null;
      for (const s of g?.supervisors ?? []) {
        const m = /^loop:([a-z][a-z0-9-]*)@\d+$/u.exec(s.ref ?? '');
        if (s.role === 'primary' && m && supervises.has(m[1]!) && !supervises.get(m[1]!)!.includes(String(g?.graph_id))) missing.push(`${g?.graph_id} → ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test('the demoted graphs and their owners (each owner lists them in supervises:)', () => {
    const want: Record<string, string[]> = { guardian: ['watchers-check-agent', 'silence-watch-agent', 'macrophage-agent', 'fed-analyst-agent'],
      'judge-butler': ['supervisor-auditor-agent'], 'run-doctor': ['run-supervisor-agent', 'autopsy-agent'], 'train-manager': ['land-graph'], 'release-rocket': ['release-rocket'] };
    for (const [owner, graphs] of Object.entries(want)) for (const g of graphs) expect(`${owner}:${supervises.get(owner)!.includes(g)}`).toBe(`${owner}:true`);
  });
});

describe('alias data: a demoted body seat names its owner supervisor (the address guard reads it)', () => {
  test('Seven forwarded seats retain their supervisor routes. AUD has an execution inbox.', () => {
    expect(DEMOTED_AGENT_OWNER_SEATS).toEqual({ 'WATCHERS-CHECK': 'GUARDIAN', 'SILENCE-WATCH': 'GUARDIAN', MACROPHAGE: 'GUARDIAN', 'FED-ANALYST': 'GUARDIAN',
      'RUN-SUPERVISOR': 'RUN-DOCTOR', AUTOPSY: 'RUN-DOCTOR', 'LAND-STEWARD': 'TRAIN-MANAGER' });
    const ownerSeat: Record<string, string> = { guardian: 'GUARDIAN', 'run-doctor': 'RUN-DOCTOR', 'judge-butler': 'JUDGE-BUTLER' };
    for (const [graph, id, owner] of DEMOTED) {
      if (id === 'supervisor-auditor') continue;
      expect([graph, DEMOTED_AGENT_OWNER_SEATS[V2_AGENT_SEATS[id] ?? id.toUpperCase()]]).toEqual([graph, ownerSeat[owner]]);
    }
  });
});
