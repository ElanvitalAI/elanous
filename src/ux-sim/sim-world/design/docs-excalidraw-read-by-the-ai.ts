import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { streamLLMWithTools } from '../../../llm.js';
import type { LLMMessage, LLMProvider, LLMStreamEvent } from '../../../llm/types.js';
import { withProjectRelations } from '../../../project/project-relations-tool.js';
import { ProjectStore } from '../../../project/project-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-EXCALIDRAW-READ-BY-THE-AI',
  title: 'A project chat reads a drawing and refuses outside paths',
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(join(ctx.universeRoot, 'config'));
    try {
      const folder = join(ctx.universeRoot, 'project');
      mkdirSync(folder, { recursive: true });
      const boxes = [['a', 'Alpha'], ['b', 'Beta'], ['c', 'Gamma']].flatMap(([id, text]) => [
        { id, type: 'rectangle', x: 0, y: 0, width: 100, height: 50, groupIds: ['team'] },
        { id: `${id}-text`, type: 'text', containerId: id, text, x: 0, y: 0, width: 20, height: 20 },
      ]);
      const drawing = JSON.stringify({ type: 'excalidraw', elements: [...boxes,
        { id: 'ab', type: 'arrow', x: 0, y: 0, width: 1, height: 1, startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' } },
        { id: 'bc', type: 'arrow', x: 0, y: 0, width: 1, height: 1, startBinding: { elementId: 'b' }, endBinding: { elementId: 'c' } },
        { id: 'ab-label', type: 'text', containerId: 'ab', text: 'sends', x: 0, y: 0, width: 20, height: 20 },
      ] });
      const ink = JSON.stringify({ type: 'excalidraw', elements: [{ id: 'ink', type: 'freedraw', x: 12, y: 34, width: 20, height: 10 }] });
      writeFileSync(join(folder, 'map.excalidraw'), drawing);
      writeFileSync(join(folder, 'ink.excalidraw'), ink);
      writeFileSync(join(ctx.universeRoot, 'outside.excalidraw'), drawing);
      symlinkSync(join(ctx.universeRoot, 'outside.excalidraw'), join(folder, 'link.excalidraw'));
      const project = new ProjectStore().create({ name: 'Drawing project', primaryFolder: folder });
      const tools = withProjectRelations({ kind: 'chat', specs: [], async dispatch() { throw new Error('Unknown tool'); } }, project.id);
      const context = { cwd: ctx.universeRoot, signal: new AbortController().signal };
      const read = (path: string) => tools.dispatch('read_design_document', { path }, context) as Promise<{ description: string }>;
      let captured = '', brainInput = '', calls = 0, round = 0;
      const provider = {
        name: 'openrouter', defaultModel: 'openrouter/fictional-scripted', available: () => true,
        async *streamChat(messages: LLMMessage[], opts?: { tools?: Array<{ name: string }> }): AsyncGenerator<LLMStreamEvent> {
          if (round++ === 0 && opts?.tools?.some((tool) => tool.name === 'read_design_document')) yield { type: 'tool_call', id: 'drawing-call', name: 'read_design_document', args: { path: 'map.excalidraw' } } as LLMStreamEvent;
          else { brainInput = JSON.stringify(messages); yield { type: 'text', delta: 'Read the drawing.' } as LLMStreamEvent; }
        },
        async *chat() { /* unused */ },
      } as unknown as LLMProvider;
      await streamLLMWithTools([{ role: 'user', content: 'Read map.excalidraw' }] as LLMMessage[], {
        onText: () => {}, dispatchTool: async (name, args) => { calls++; const value = await tools.dispatch(name, args as Record<string, unknown>, context); captured = (value as { description: string }).description; return value; },
      }, { provider, tools: tools.specs as never });
      const first = await read('map.excalidraw'), second = await read('map.excalidraw'), stroke = await read('ink.excalidraw');
      const refused = async (path: string) => { try { await read(path); return false; } catch (e) { return String(e).includes('outside'); } };
      const checks: Array<[string, boolean, unknown]> = [
        ['played brain sees all labels and both directed connections under 2000 characters', calls === 1 && brainInput.includes('Alpha') && brainInput.includes('Gamma') && captured.length < 2000 && ['Alpha', 'Beta', 'Gamma', '"Alpha" → "Beta"', '"Beta" → "Gamma"', '"sends"', 'groups ["team"]'].every((part) => captured.includes(part)), captured],
        ['outside paths are refused', (await Promise.all([refused('../outside.excalidraw'), refused(join(ctx.universeRoot, 'outside.excalidraw')), refused('link.excalidraw')])).every(Boolean), 'outside path accepted'],
        ['free strokes have count and location', stroke.description.includes('Free strokes: 1') && stroke.description.includes('12,34'), stroke],
        ['repeat and parallel reads preserve content', JSON.stringify(first) === JSON.stringify(second) && (await Promise.all([read('map.excalidraw'), read('map.excalidraw')])).every((r) => JSON.stringify(r) === JSON.stringify(first)) && readFileSync(join(folder, 'map.excalidraw'), 'utf8') === drawing && readFileSync(join(folder, 'ink.excalidraw'), 'utf8') === ink, first],
      ];
      const failures = checks.filter(([, ok]) => !ok).map(([name, , actual]) => `${name}: expected success, got ${JSON.stringify(actual)}`);
      return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
    } finally { if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir(); }
  },
}];
