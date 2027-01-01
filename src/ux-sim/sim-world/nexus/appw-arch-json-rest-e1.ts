import { deepStrictEqual, strictEqual, ok } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generatePlannedFiles } from '../../../graph-runner/app-build/file-generation.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { writeFileArtifact } from '../../../tool-runtime/file-artifact.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-ARCH-JSON-REST-E1',
  title: 'One-page architecture graph is materialized', // cell APPW-ARCH-JSON-REST-E1: one node, no edge, file not empty
  async run(ctx) {
    try {
      const diagrams: Record<string, string> = {
        context: '```mermaid\ngraph TD\n Page["One page"]\n```',
        dataModel: '```mermaid\nerDiagram\n RECORD {\n string id PK\n }\n```',
        sequences: '```mermaid\nsequenceDiagram\n participant Page\n```',
      };
      const markdown = ARCHITECTURE_SECTIONS.map(key => `## ${key}\nSynthetic ${key}\n${diagrams[key] ?? ''}${key === 'api' ? '\n[Page](frontend/index.html)' : ''}`).join('\n');
      const plan = [
        { path: 'ARCHITECTURE.md', role: 'architecture', purpose: 'Design', dependsOn: [] },
        { path: 'frontend/index.html', role: 'frontend', purpose: 'Page', dependsOn: ['ARCHITECTURE.md'] },
        { path: 'backend/main.ts', role: 'backend', purpose: 'Compatibility', dependsOn: ['ARCHITECTURE.md'] },
        { path: 'database/main.ts', role: 'database', purpose: 'Compatibility', dependsOn: ['ARCHITECTURE.md'] },
        { path: 'test/main.ts', role: 'test', purpose: 'Test', dependsOn: ['ARCHITECTURE.md'] },
      ];
      const input = { assumptions: [{ statement: 'user: A single standalone page.', source: 'user' as const }],
        architecture: { markdown, sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Synthetic ${key}`])) }, plan, seedRequested: false };
      const model = { callLLM: async (prompt: string) => { const { file } = JSON.parse(prompt); return JSON.stringify({ path: file.path,
        content: file.role === 'frontend' ? '<html><body>One page</body></html>' : 'export const ok = true;' }); } };
      const result = await generatePlannedFiles(input, model);
      ok(result.ok, 'source generation failed');
      strictEqual(result.files.find(file => file.path === 'ARCHITECTURE.md')?.content, markdown);
      ok(result.files.find(file => file.path === 'ARCHITECTURE.html')?.content.includes('architecture-markdown'));
      const root = join(ctx.universeRoot, `app-${ctx.engine}-${ctx.seed}`);
      writeFileArtifact({ root, files: result.files });
      const raw = readFileSync(join(root, 'docs/architecture.json'), 'utf8');
      ok(raw.length > 0);
      const graph = JSON.parse(raw);
      strictEqual(graph.nodes.length, 1);
      strictEqual(graph.nodes[0].id, 'SVC-Page');
      strictEqual(graph.nodes[0].name, 'One page');
      strictEqual(graph.nodes[0].runs, 'native');
      deepStrictEqual(graph.edges, []);
      strictEqual(graph.ladder.step, 'native');
      strictEqual('cloudProposal' in graph, false);
      const resumed = await generatePlannedFiles({ ...input, resume: result.resume }, { callLLM: async () => { throw new Error('unexpected model call'); } });
      ok(resumed.ok);
      strictEqual(resumed.files.find(file => file.path === 'docs/architecture.json')?.content, raw);
      const connectedMarkdown = markdown.replace('Page["One page"]', 'Page["One page"] --> API["API"]');
      const connected = await generatePlannedFiles({ ...input, architecture: { ...input.architecture, markdown: connectedMarkdown } }, model);
      ok(connected.ok);
      strictEqual(connected.files.find(file => file.path === 'ARCHITECTURE.md')?.content, connectedMarkdown);
      strictEqual(connected.files.some(file => file.path === 'docs/architecture.json'), false);
      ctx.recorder.event('app.architecture', { nodes: 1, edges: 0 });
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
  },
}];
