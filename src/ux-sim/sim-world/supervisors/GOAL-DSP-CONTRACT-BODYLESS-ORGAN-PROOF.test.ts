import { loadSimAtLandPolicy } from '../../../kit/sim-at-land/index.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';

const graphs = join(import.meta.dir, '../../../../graphs');
const agent = (id: string) => join(graphs, 'loop-agents', id);
const env = { triggersDir: join(graphs, 'triggers'), overlayPath: false } as const;

test('shipped contracts compile with native, graph, sub-loop and pick-aware node bodies', () => {
  for (const id of ['dsp', 'review-loop', 'guardian', 'judge-butler', 'tc-super-agent']) {
    const result = lintAgentDir(agent(id), env);
    expect(result.errors).toEqual([]);
    const organs = Object.values(result.compiled!.elan!.contract!.organs).flat();
    if (id === 'dsp') {
      expect(organs).toContain('spawn-hand');
      expect(organs).not.toContain('spawn-hand-execution');
    }
  }
});

test('a right or plan entry without a handler cannot reach the brain, even after restart', () => {
  const root = mkdtempSync(join(tmpdir(), 'contract-lint-'));
  try {
    for (const [id, ghost] of [['dsp', 'spawn-hand-execution'], ['tc-super-agent', 'scale-dispatch']] as const) {
      const dir = join(root, id);
      cpSync(agent(id), dir, { recursive: true });
      const file = join(dir, 'agent.yaml');
      const clean = readFileSync(file, 'utf8');
      const doc = parse(clean);
      if (id === 'dsp') {
        doc.card.actions.push(ghost);
        doc.actions.push({ ...doc.actions.find((a: { id: string }) => a.id === 'spawn-hand'), id: ghost });
        doc.elan.contract.organs.working_hands_ratio.push(ghost);
      } else {
        delete doc.actions.find((a: { id: string }) => a.id === ghost).node;
      }
      writeFileSync(file, stringify(doc));
      const bad = lintAgentDir(dir, env);
      expect(bad.errors).toEqual([expect.stringContaining(`contract-bodyless-organ: ${id}.${ghost}`)]);
      expect(bad.ok).toBe(false);
      expect(bad.compiled).toBeNull();
      const child = Bun.spawnSync([process.execPath, '-e', `
        import { lintAgentDir } from './src/loop-agent/v3/agent-yaml.ts';
        const r = lintAgentDir(process.argv[1], { overlayPath: false, triggersDir: process.argv[2] });
        console.log(JSON.stringify({ errors: r.errors, compiled: r.compiled }));
      `, dir, env.triggersDir], { cwd: join(graphs, '..') });
      expect(child.exitCode).toBe(0);
      expect(JSON.parse(child.stdout.toString())).toEqual({ errors: bad.errors, compiled: null });
      writeFileSync(file, clean);
      expect(lintAgentDir(dir, env).ok).toBe(true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pick-aware action.node must be reachable from entry to back a contract organ', () => {
  const root = mkdtempSync(join(tmpdir(), 'contract-reach-'));
  try {
    const dir = join(root, 'tc-super-agent');
    cpSync(agent('tc-super-agent'), dir, { recursive: true });
    const file = join(dir, 'agent.yaml');
    const doc = parse(readFileSync(file, 'utf8'));
    const ghost = 'orphan-pick-organ';
    const orphanNode = 'orphan_pick';
    const pickNode = doc.body.nodes.find((n: { kind: string }) => n.kind === 'elan-organ.observe');
    expect(pickNode).toBeDefined();
    doc.body.nodes.push({ node_id: orphanNode, kind: pickNode.kind });
    doc.body.edges.push({ from: orphanNode, on: 'outcome', map: { '*': doc.body.terminal_nodes[0] } });
    if (doc.card?.actions) doc.card.actions.push(ghost);
    doc.actions.push({ ...doc.actions.find((a: { id: string }) => a.id === 'prescribe-front-red'), id: ghost, default: false, node: orphanNode });
    doc.elan.contract.organs.organ_contract_breaches.push(ghost);
    writeFileSync(file, stringify(doc));

    const unreachable = lintAgentDir(dir, env);
    expect(unreachable.ok).toBe(false);
    expect(unreachable.compiled).toBeNull();
    expect(unreachable.errors).toContainEqual(expect.stringContaining(`contract-bodyless-organ: tc-super-agent.${ghost}`));

    const entryEdge = doc.body.edges.find((e: { from: string }) => e.from === doc.body.entry_node);
    expect(entryEdge).toBeDefined();
    entryEdge.map.connect_orphan = orphanNode;
    writeFileSync(file, stringify(doc));

    const connected = lintAgentDir(dir, env);
    expect(connected.errors).toEqual([]);
    expect(connected.ok).toBe(true);
    expect(connected.compiled?.elan?.contract?.organs.organ_contract_breaches).toContain(ghost);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the declared map note matches the shipped lint: ELAN.md §3 documents the pre-compile executable-organ check', () => {
  const mapDoc = readFileSync(join(graphs, '..', 'docs', 'conductor', 'ELAN.md'), 'utf8');
  const section3 = mapDoc.slice(mapDoc.indexOf('## 3. 모델'), mapDoc.indexOf('## 4. agent.yaml'));
  expect(section3).toContain('contract-bodyless-organ');
  expect(section3).toContain('elan.contract.organs');
  expect(section3).toContain('bodylessOrgans');

  const dspy = mkdtempSync(join(tmpdir(), 'contract-doc-pin-'));
  try {
    const dir = join(dspy, 'dsp');
    cpSync(agent('dsp'), dir, { recursive: true });
    const file = join(dir, 'agent.yaml');
    const doc = parse(readFileSync(file, 'utf8'));
    const ghost = 'spawn-hand-execution';
    doc.card.actions.push(ghost);
    doc.elan.contract.organs.working_hands_ratio.push(ghost);
    writeFileSync(file, stringify(doc));
    const refused = lintAgentDir(dir, env);
    expect(refused.ok).toBe(false);
    expect(refused.compiled).toBeNull();
    expect(refused.errors).toEqual([expect.stringContaining(`contract-bodyless-organ: dsp.${ghost}`)]);
  } finally {
    rmSync(dspy, { recursive: true, force: true });
  }
});

const scene = 'GOAL-DSP-CONTRACT-BODYLESS-ORGAN-PROOF';
for (const seed of loadSimAtLandPolicy().seeds) {
  test(`DSP contract scene rejects a bodyless decision on both engines (seed ${seed})`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'dsp-contract-'));
    try {
      const { rows } = await runSimWorldPackInProcess({
        world: 'supervisors', only: scene, seed, engine: 'both', runDir,
        packRoot: SIM_WORLD_PACK_ROOT, expectBaseFile: null,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect', 'supervisors', `${scene}.json`),
      });
      expect(rows.map(r => [r.engine, r.actual, r.verdict]), rows.map(r => r.diffFirstLine).join(', ')).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });
}
