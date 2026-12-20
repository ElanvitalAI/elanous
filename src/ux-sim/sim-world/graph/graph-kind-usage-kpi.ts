import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { runGraph } from '../../../graph-runner/runner.js';
import { desktopHomeBody } from '../../../nexus/api/desktop-home-route.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

async function renderHome(home: unknown): Promise<string> {
  const pwa = resolve(import.meta.dir, '../../../../apps/pwa');
  const requirePwa = createRequire(join(pwa, 'package.json'));
  const { DesktopHome } = requirePwa(join(pwa, 'src/components/home/DesktopHome.tsx'));
  const { DaemonContext } = requirePwa(join(pwa, 'src/components/providers/DaemonProvider.tsx'));
  const React = requirePwa('react');
  const { createRoot } = requirePwa('react-dom/client');
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' });
  dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
  const names = ['window', 'document', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const previous = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    const client = { fetchJson: async (path: string) => path.startsWith('/v1/desktop/home') ? home : path === '/v1/projects' ? { projects: [] } : path === '/v1/sessions/store' ? { sessions: [] } : path === '/v1/desktop/active-project' ? { projectId: null, at: null } : { ok: true, rows: [] } };
    const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
    await React.act(async () => root.render(React.createElement(DaemonContext.Provider, { value }, React.createElement(DesktopHome))));
    return dom.window.document.querySelector('section[aria-label="Graph node kinds"]')?.textContent ?? '';
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    names.forEach((name, i) => { const descriptor = previous[i]; if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-KIND-USAGE-KPI',
  title: 'Visited graph kinds and conditional branch are visible',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'kind-usage');
    mkdirSync(root, { recursive: true });
    const path = join(root, 'graph.yaml');
    writeFileSync(path, `graph_id: kind-usage
version: 1
entry_node: choose
terminal_nodes: [done, failed]
nodes:
  - { node_id: choose, kind: agent, recipe: "cmd:choose", max_visits: 1, contract: { inputs: [], tools: none, outputs: [score] } }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: choose, to: done, when: "score >= 50" }
  - { from: choose, to: failed }
`);
    writeFileSync(join(root, 'recipes.yaml'), 'choose:\n  command: choose\n');
    const run = await runGraph(path, { quiet: true, deps: { root, runBash: async () => ({ stdout: '{"score":74}', stderr: '', exitCode: 0 }) } });
    const home = await desktopHomeBody({ stateRoot: root, listOpenDecisions: async () => [] });
    const status = await simCli([`--test=${root}`, '--config-dir', root, 'elan', 'status'], { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['elan', 'status']] });
    const homeRun = home.graphKindUsage?.runs.find(row => row.runId === run.runId);
    const homeText = await renderHome(home);
    const ok = run.path.join(',') === 'choose,done' && run.kindUsage?.hiddenDecision.detected === true
      && run.kindDistribution?.counts.llm === 1 && run.kindDistribution.counts.verify === 1
      && homeRun?.kindUsage.hiddenDecision.detected === true && homeRun.kindDistribution?.counts.llm === 1
      && homeText.includes('llm 1') && homeText.includes('verify 1') && homeText.includes('conditional branch without decision node (choose → done)') && status.exitCode === 0
      && status.stdout.includes(`graph ${run.graphId}/${run.runId}: llm 1`) && status.stdout.includes('verify 1')
      && status.stdout.includes('conditional branch without decision node (choose → done)');
    ctx.recorder.event('graph-kind-usage', { graphId: run.graphId, runId: run.runId, kindUsage: run.kindUsage, home: !!homeRun, status: status.exitCode });
    return ok ? { ok: true } : { ok: false, reason: 'graph kind usage not visible', diff: JSON.stringify({ path: run.path, usage: run.kindUsage, home: homeRun, status: status.stdout, error: status.stderr }) };
  },
}];
