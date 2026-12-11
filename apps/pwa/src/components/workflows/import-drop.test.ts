// CANVAS-IMPORT-DROP — dropped files go through the EXISTING import doors (injected here as the real functions) once:
// C1 the v2 result ⊕ mapping_report manual items as badges · E1 an n8n Code node with inline JS → manual badge, the inline
// code never reaches the result · U1 a synthetic n8n export → a v2 graph with exactly one manual badge.
import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';
import { importN8nExecuteWorkflow } from '../../../../../src/graph-v2/n8n-import';
import { importN8nCodeNode } from '../../../../../src/graph-v2/code-node-import';
import { importClaudeCodePlugin } from '../../../../../src/graph-v2/mcp-import';
import { lowerGraphV2 } from '../../../../../src/graph-v2/lower';
import { lowerWorkflowDataToGraphV2 } from '../../../../../src/graph-unify/wf-data-bind';
import type { WorkflowDefinition } from '../../../../../src/workflow-runtime/types';
import { classifyDrop, importDrop, type ImportDoors } from './import-drop';

const UNIT = { call: 'market-quote@^1', budget: 2, exits: ['done', 'rework', 'needs-human', 'failed'] } as const; // 출처: 내부 문서 `SYNTHESIS-two-layer-graph-v2` §4 Execute Workflow (the market-quote unit's two steps · n8n-import.sim.test.ts)

const calls: string[] = [];
const doors: ImportDoors = {
  n8nExecuteWorkflow: (source) => { calls.push('n8n'); return importN8nExecuteWorkflow(source, { units: { 'market-quote': UNIT } }); },
  n8nCodeNode: (source) => { calls.push('n8n-code'); return importN8nCodeNode(source); },
  wfYaml: (source) => { calls.push('wf'); return lowerWorkflowDataToGraphV2(parseYaml(source) as WorkflowDefinition); },
  plugin: (source) => { calls.push('plugin'); return importClaudeCodePlugin(source, { units: { 'fetch-quote': UNIT } }); },
};

const INLINE_JS = 'return items.map(i => ({ json: { secret: "sk-inline-should-never-travel" } }));';
const CREDENTIAL_NAME = 'Slack account of someone';

function execNode(id: string, workflowId = 'market-quote') {
  return { id, name: `Run ${id}`, type: 'n8n-nodes-base.executeWorkflow', typeVersion: 1, position: [240, 300], parameters: { workflowId } };
}

/** Seeded synthetic n8n exports — each says what the drop must produce. */
function n8nExport(seed: number): { text: string; expect: { graph: boolean; manual: number; dropped: string[]; codeAccepted?: boolean } } {
  const id = `wf-${seed}`;
  const base: Record<string, unknown> = { id, name: `Synthetic ${seed}`, active: false };
  switch (seed % 7) {
    case 0: // U1 / E1: the Execute Workflow ⊕ one Code node with inline JS
      return { text: JSON.stringify({ ...base, nodes: [execNode(`run-${seed}`), { id: `code-${seed}`, name: 'Code', type: 'n8n-nodes-base.code', typeVersion: 2, position: [480, 300], parameters: { jsCode: INLINE_JS } }] }),
        expect: { graph: true, manual: 1, dropped: [] } };
    case 1: // the Execute Workflow alone
      return { text: JSON.stringify({ ...base, nodes: [execNode(`run-${seed}`)], connections: {} }), expect: { graph: true, manual: 0, dropped: [] } };
    case 2: // a file-backed Code node is accepted by the code door
      return { text: JSON.stringify({ ...base, nodes: [execNode(`run-${seed}`), { id: `code-${seed}`, type: 'n8n-nodes-base.code', parameters: { language: 'javaScript', codeFile: 'code/transform.js' } }] }),
        expect: { graph: true, manual: 1, dropped: [], codeAccepted: true } };
    case 3: // an app node with a credential reference: no door yet → manual · the credential never travels
      return { text: JSON.stringify({ ...base, nodes: [execNode(`run-${seed}`), { id: `slack-${seed}`, type: 'n8n-nodes-base.slack', parameters: { text: 'hi' }, credentials: { slackApi: { id: '7', name: CREDENTIAL_NAME } } }] }),
        expect: { graph: true, manual: 1, dropped: [] } };
    case 4: // connections · pinData · settings are reported as dropped, not smuggled into the graph
      return { text: JSON.stringify({ ...base, nodes: [execNode(`run-${seed}`)], connections: { a: { main: [] } }, pinData: { a: [{ json: { x: 1 } }] }, settings: { executionOrder: 'v1' } }),
        expect: { graph: true, manual: 0, dropped: ['connections', 'settings', 'pinData'] } };
    case 5: // two Execute Workflow nodes: the door takes one per graph → no graph, one manual item
      return { text: JSON.stringify({ ...base, nodes: [execNode(`a-${seed}`), execNode(`b-${seed}`)] }), expect: { graph: false, manual: 1, dropped: [] } };
    default: // an active workflow: the door refuses → no graph, refusal shown as a manual item
      return { text: JSON.stringify({ ...base, active: true, nodes: [execNode(`run-${seed}`)] }), expect: { graph: false, manual: 1, dropped: [] } };
  }
}

const SEEDS = 21;

describe('CANVAS-IMPORT-DROP · n8n exports through the existing doors', () => {
  test(`${SEEDS} synthetic n8n exports: graph · manual badges · dropped keys as declared`, () => {
    let passed = 0;
    for (let seed = 0; seed < SEEDS; seed += 1) {
      const scene = n8nExport(seed);
      expect(classifyDrop(`export-${seed}.json`, scene.text)).toBe('n8n');
      calls.length = 0;
      const result = importDrop({ name: `export-${seed}.json`, text: scene.text }, doors);
      // The graph door runs once — or not at all when the export has no single Execute Workflow node to give it.
      expect(calls.filter((call) => call === 'n8n')).toEqual(seed % 7 === 5 ? [] : ['n8n']);
      expect(result.graphYaml !== null).toBe(scene.expect.graph);
      expect(result.report.manual).toHaveLength(scene.expect.manual);
      expect(result.badges).toHaveLength(scene.expect.manual);
      expect(result.report.dropped.sort()).toEqual([...scene.expect.dropped].sort());
      if (scene.expect.codeAccepted) {
        // The code door ran and accepted it; the node is not drawn, so it stays visible as a manual badge.
        expect(calls).toContain('n8n-code');
        expect(result.badges.map((badge) => badge.text)).toEqual([expect.stringContaining(`code-${seed}: file-backed code accepted`)]);
      }
      if (result.graphYaml) {
        expect((parseYaml(result.graphYaml) as { apiVersion: string }).apiVersion).toBe('elanous.dev/graph/v2');
        expect(result.nodes).toEqual([`run-${seed}`]);
      }
      // The source is input only: no inline code, credential or raw export text in what the canvas keeps.
      const kept = JSON.stringify(result);
      expect(kept).not.toContain('sk-inline-should-never-travel');
      expect(kept).not.toContain(CREDENTIAL_NAME);
      expect(kept).not.toContain(scene.text);
      passed += 1;
    }
    expect(passed).toBe(SEEDS);
    console.info(`[CANVAS-IMPORT-DROP] n8n scenes=${SEEDS} passed=${passed}`);
  });

  test('U1 · E1: synthetic export → v2 graph with one manual badge; the inline Code node is not imported', () => {
    const scene = n8nExport(0);
    const result = importDrop({ name: 'flow.json', text: scene.text }, doors);
    expect(result.format).toBe('n8n');
    expect((parseYaml(result.graphYaml!) as { apiVersion: string }).apiVersion).toBe('elanous.dev/graph/v2');
    expect(result.nodes).toEqual(['run-0']);
    expect(result.badges).toEqual([{ nodeId: null, text: expect.stringContaining('code-0: inline code not imported') }]);
    expect(result.report.mapped).toEqual(['run-0']);
    expect(result.graphYaml).not.toContain('jsCode');
    expect(result.graphYaml).not.toContain('code-0');
    // The v2 result is a real graph: the lowering door (unit resolution included) accepts it.
    expect(lowerGraphV2(result.graphYaml!, { label: 'drop-u1' }).errors).toEqual([]);
  }, 60_000); // 출처: lowerGraphV2 unit resolution measured 1.8–3.4s per call on msb1 (12-11) — over the 5s default under load
});

describe('CANVAS-IMPORT-DROP · wf YAML · plugin · v2 · unknown', () => {
  const wf = [
    'name: drop-wf',
    'nodes:',
    '  - id: prep',
    '    set: { fields: { topic: "$ARGUMENTS" } }',
    '  - id: render',
    '    depends_on: [prep]',
    '    template: { template: "Topic={{ARGUMENTS}}" }',
    '',
  ].join('\n');

  test('a wf YAML goes through the WF2G door and draws its nodes', () => {
    expect(classifyDrop('flow.yaml', wf)).toBe('wf-yaml');
    const result = importDrop({ name: 'flow.yaml', text: wf }, doors);
    expect(result.graphYaml).not.toBeNull();
    expect(result.nodes).toEqual(['prep', 'render']);
    expect(result.badges).toEqual([]);
  });

  test('a wf YAML the door refuses → no graph and one refusal badge', () => {
    const refused = 'name: bad\nconcurrency: 4\nnodes:\n  - id: a\n    set: { fields: { x: "1" } }\n';
    const result = importDrop({ name: 'bad.yml', text: refused }, doors);
    expect(result.graphYaml).toBeNull();
    expect(result.badges).toEqual([{ nodeId: null, text: expect.stringContaining('import refused') }]);
  });

  test('a wf door that throws still comes back as one refusal badge', () => {
    const throwing: ImportDoors = { ...doors, wfYaml: () => { throw new Error('door exploded'); } };
    const result = importDrop({ name: 'flow.yaml', text: wf }, throwing);
    expect(result.graphYaml).toBeNull();
    expect(result.badges).toEqual([{ nodeId: null, text: 'import refused: door exploded' }]);
  });

  test('an n8n export made only of community nodes is still an n8n drop, each node a manual badge', () => {
    const community = JSON.stringify({ id: 'community', name: 'Community', nodes: [
      { id: 'a', type: '@acme/n8n-nodes-widgets.widget', parameters: {} },
      { id: 'b', type: 'n8n-nodes-mytool.tool', parameters: {} },
    ], connections: {} });
    expect(classifyDrop('c.json', community)).toBe('n8n');
    const result = importDrop({ name: 'c.json', text: community }, doors);
    expect(result.graphYaml).toBeNull();
    expect(result.badges.map((badge) => badge.text)).toEqual([
      'a: no import door for @acme/n8n-nodes-widgets.widget yet',
      'b: no import door for n8n-nodes-mytool.tool yet',
      expect.stringContaining('no Execute Workflow node'),
    ]);
  });

  test('a plugin manifest goes through the MCP plugin door', () => {
    const plugin = JSON.stringify({ name: 'drop-plugin', version: '1.0.0', mcpServers: { 'fetch-quote': { type: 'stdio', command: 'node', args: ['quote.mjs'] } } });
    expect(classifyDrop('plugin.json', plugin)).toBe('plugin');
    const result = importDrop({ name: 'plugin.json', text: plugin }, doors);
    expect(result.graphYaml).not.toBeNull();
    expect(result.nodes).toEqual(['fetch-quote']);
    const unsafe = JSON.stringify({ name: 'drop-plugin', mcpServers: { 'fetch-quote': { command: 'npx', env: { API_KEY: 'raw-inline-secret' } } } });
    const refused = importDrop({ name: 'plugin.json', text: unsafe }, doors);
    expect(refused.graphYaml).toBeNull();
    expect(JSON.stringify(refused)).not.toContain('raw-inline-secret');
  });

  test('a graph.yaml v2 is already canon; anything else is refused with a badge', () => {
    const v2 = 'apiVersion: elanous.dev/graph/v2\ngraph: { id: g, version: 1.0.0, layer: flow, purpose: p }\nentry: a\nnodes: [{ id: a, type: agent }]\nedges: [{ from: a, on: outcome, map: { done: done } }]\nterminal: [done]\n';
    calls.length = 0;
    expect(importDrop({ name: 'g.yaml', text: v2 }, doors).nodes).toEqual(['a']);
    expect(calls).toEqual([]);
    const other = importDrop({ name: 'notes.txt', text: 'hello' }, doors);
    expect(other.format).toBe('unknown');
    expect(other.badges).toHaveLength(1);
  });
});
