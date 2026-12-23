import { expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { registerElanCommands } from '../../../loop-agent/v5/elan-cli.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { desktopHomeBody } from '../../../nexus/api/desktop-home-route.js';

test('a visited conditional branch is reported without a decision visit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-kind-'));
  try {
    const path = join(root, 'graph.yaml');
    writeFileSync(path, [
      'graph_id: kind-usage',
      'version: 1',
      'entry_node: choose',
      'terminal_nodes: [done, failed]',
      'nodes:',
      '  - { node_id: choose, kind: agent, recipe: "cmd:choose", max_visits: 1, contract: { inputs: [], tools: none, outputs: [score] } }',
      '  - { node_id: yes, kind: agent, recipe: "cmd:yes", max_visits: 1 }',
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
      '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
      'edges:',
      '  - { from: choose, to: yes, when: "score >= 50" }',
      '  - { from: choose, to: failed }',
      '  - { from: yes, to: done }',
      '',
    ].join('\n'));
    writeFileSync(join(root, 'recipes.yaml'), 'choose:\n  command: choose\nyes:\n  command: yes\n');
    const run = await runGraph(path, { quiet: true, deps: { root, runBash: async (command) => ({ stdout: command === 'choose' ? '{"score":74}' : '', stderr: '', exitCode: 0 }) } });
    expect(run.path).toEqual(['choose', 'yes', 'done']);
    expect(run.kindUsage).toEqual({ counts: { llm: 0, code: 0, decision: 0, verify: 0, human: 0 }, unclassified: { agent: 2, gate: 1 }, total: 3, hiddenDecision: { detected: true, branches: [{ from: 'choose', to: 'yes' }] } });
    const saved = JSON.parse(readFileSync(join(root, 'graph-runs', run.graphId, `${run.runId}.json`), 'utf8'));
    expect(saved.kindUsage).toEqual(run.kindUsage);
    expect(run.kindDistribution?.counts).toEqual({ llm: 2, code: 0, decision: 0, verify: 1, human: 0 });
    expect(saved.kindDistribution).toEqual(run.kindDistribution);
    const home = await desktopHomeBody({ stateRoot: root, listOpenDecisions: async () => [] });
    expect(home.graphKindUsage?.runs).toContainEqual({ graphId: run.graphId, runId: run.runId, kindUsage: run.kindUsage!, kindDistribution: run.kindDistribution });
    writeFileSync(path, readFileSync(path, 'utf8').replace('when: "score >= 50"', 'when: "score < 50"'));
    const other = await runGraph(path, { quiet: true, deps: { root, runBash: async () => ({ stdout: '{"score":74}', stderr: '', exitCode: 0 }) } });
    expect(other.path).toEqual(['choose', 'failed']);
    expect(other.kindUsage?.hiddenDecision).toEqual({ detected: true, branches: [{ from: 'choose', to: 'failed' }] });
    writeFileSync(path, readFileSync(path, 'utf8').replace('  - { from: choose, to: yes, when: "score < 50" }\n', ''));
    const direct = await runGraph(path, { quiet: true, deps: { root, runBash: async () => ({ stdout: '{"score":74}', stderr: '', exitCode: 0 }) } });
    expect(direct.path).toEqual(['choose', 'failed']);
    expect(direct.kindUsage?.hiddenDecision).toEqual({ detected: false, branches: [] });
    writeFileSync(path, readFileSync(path, 'utf8').replace('  - { from: choose, to: failed }', '  - { from: choose, on: outcome, map: { ok: yes, fail: failed } }'));
    const mapped = await runGraph(path, { quiet: true, deps: { root, runBash: async () => ({ stdout: '{"score":74}', stderr: '', exitCode: 0 }) } });
    expect(mapped.path).toEqual(['choose', 'yes', 'done']);
    expect(mapped.kindUsage?.hiddenDecision).toEqual({ detected: true, branches: [{ from: 'choose', to: 'yes' }] });
    const decisionGraph = readFileSync(path, 'utf8')
      .replace('kind: agent, recipe: "cmd:yes"', 'kind: observe, recipe: "cmd:yes"')
      .replace('kind: agent, recipe: "cmd:choose"', 'kind: decision, recipe: none')
      .replace('contract: { inputs: [], tools: none, outputs: [score] }', 'decision: { mode: rule, choices: [ok, fail], rules: [{ when: "input_skip == yes", choice: fail }], default_choice: ok }');
    writeFileSync(path, decisionGraph);
    const explicit = await runGraph(path, { quiet: true, deps: { root, runBash: async () => ({ stdout: '', stderr: '', exitCode: 0 }) } });
    expect(explicit.path).toEqual(['choose', 'yes', 'done']);
    expect(explicit.kindDistribution?.counts).toEqual({ llm: 0, code: 1, decision: 1, verify: 1, human: 0 });
    expect(explicit.kindUsage?.hiddenDecision).toEqual({ detected: false, branches: [] });
    writeFileSync(path, decisionGraph
      .replace('kind: observe, recipe: "cmd:yes"', 'kind: agent, recipe: "cmd:yes", contract: { inputs: [], tools: none, outputs: [score] }')
      .replace('  - { from: yes, to: done }', '  - { from: yes, to: done, when: "score >= 50" }\n  - { from: yes, to: failed }'));
    const mixed = await runGraph(path, { quiet: true, deps: { root, runBash: async () => ({ stdout: '{"score":74}', stderr: '', exitCode: 0 }) } });
    expect(mixed.path).toEqual(['choose', 'yes', 'done']);
    expect(mixed.kindUsage?.hiddenDecision).toEqual({ detected: true, branches: [{ from: 'yes', to: 'done' }] });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000); // Six persisted graph runs share the light gate test budget.

test('internal shell branch is detected even with a single graph destination', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-kind-shell-'));
  try {
    const path = join(root, 'graph.yaml');
    writeFileSync(path, [
      'graph_id: kind-shell',
      'version: 1',
      'entry_node: choose',
      'terminal_nodes: [done]',
      'nodes:',
      '  - { node_id: choose, kind: agent, recipe: "cmd:choose", max_visits: 1 }',
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
      'edges:',
      '  - { from: choose, to: done }',
      '',
    ].join('\n'));
    writeFileSync(join(root, 'recipes.yaml'), `choose:\n  command: 'if true; then echo yes; else echo no; fi'\n`);
    const run = await runGraph(path, { quiet: true, deps: { root } });
    expect(run.path).toEqual(['choose', 'done']);
    expect(run.kindUsage?.hiddenDecision.detected).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
for (const surface of ['Home', 'elan status']) {
  test(`${surface} bounds graph ledger reads and KPI rows across history`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'kind-history-'));
    const previous = getElanousConfigDirOverride();
    const dir = join(root, 'graph-runs', 'history');
    const log = spyOn(console, 'log').mockImplementation(() => {});
    try {
      setElanousConfigDir(root);
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i < 100; i++) {
        writeFileSync(join(dir, i + '.json'), JSON.stringify({
          graphId: 'history', runId: String(i), status: 'done', startedAt: new Date().toISOString(),
          path: ['done'], nodes: [{ nodeId: 'done', ok: true }], executed: 1,
          kindUsage: { total: 1, hiddenDecision: { detected: false, branches: [] } },
        }));
      }
      async function snapshot() {
        if (surface === 'Home') {
          const home = await desktopHomeBody({ stateRoot: root, listOpenDecisions: async () => [] });
          return { rows: home.graphKindUsage!.runs.length, unreadable: home.graphKindUsage!.unreadable };
        }
        log.mockClear();
        const program = new Command();
        registerElanCommands(program);
        await program.parseAsync(['elan', 'status'], { from: 'user' });
        const lines = log.mock.calls.map(([line]) => String(line));
        return {
          rows: lines.filter(line => line.startsWith('graph history/')).length,
          unreadable: Number(lines.find(line => line.startsWith('graph runs unreadable: '))?.split(': ')[1] ?? 0),
        };
      }
      const valid = await snapshot();
      // Broken ledgers count attempts even when no KPI row can be returned.
      for (let i = 0; i < 100; i++) writeFileSync(join(dir, i + '.json'), '{');
      expect({ valid, broken: await snapshot() }).toEqual({
        valid: { rows: 10, unreadable: 0 }, broken: { rows: 0, unreadable: 10 },
      });
    } finally {
      log.mockRestore();
      if (previous) setElanousConfigDir(previous);
      else resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
}
