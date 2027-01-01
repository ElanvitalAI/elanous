import { strict as assert } from 'node:assert';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageCards } from '../../../app-rules/stage-cards.js';
import { generatePlannedFiles } from '../../../graph-runner/app-build/file-generation.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { validateKnowledgePack } from '../../../knowledge/write.js';
import { writeFileArtifact } from '../../../tool-runtime/file-artifact.js';
import type { SimWorldScenario } from '../types.js';

const pack = fileURLToPath(new URL('../../../../packs/system-architecture-public/', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-DIAGRAM-TEMPLATES', title: 'Card-selected starting pictures in project documents',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'diagram-scene-'));
    try {
      const diagrams: Record<string, string> = {
        context: '```mermaid\ngraph TD\n Page["One page"]\n```',
        dataModel: '```mermaid\nerDiagram\n RECORD {\n string id PK\n }\n```',
        sequences: '```mermaid\nsequenceDiagram\n participant Page\n```',
      };
      const plan = [
        { path: 'ARCHITECTURE.md', role: 'architecture', purpose: 'Design', dependsOn: [] },
        ...['frontend', 'backend', 'database', 'test'].map(role => ({ path: `${role}/main.ts`, role, purpose: role, dependsOn: ['ARCHITECTURE.md'] })),
      ];
      const run = async (ask: string, dir: string) => {
        const cards = stageCards('architecture', ask);
        const markdown = ARCHITECTURE_SECTIONS.map(key => `## ${key}\nSynthetic ${key}\n${diagrams[key] ?? ''}${key === 'api' ? '\n[Page](frontend/main.ts)' : ''}`).join('\n') + '\n\n## Architecture knowledge cards\n' + cards.ids.map(id => `- ${id}`).join('\n') + '\n';
        const result = await generatePlannedFiles({ assumptions: [{ statement: `user: ${ask}`, source: 'user' }], architecture: { markdown, sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Synthetic ${key}`])) }, plan, seedRequested: false }, { callLLM: async prompt => { const { file } = JSON.parse(prompt); return JSON.stringify({ path: file.path, content: 'export const ok = true;' }); } });
        assert.equal(result.ok, true, `expected file generation success, observed ${JSON.stringify(result)}`);
        if (!result.ok) throw new Error('expected files, observed failure');
        writeFileArtifact({ root: dir, files: result.files });
        return result.files.filter(file => file.path.startsWith('docs/diagrams/')).map(file => file.path).sort();
      };
      const small = await run('A small booking app', join(root, 'small'));
      assert.deepEqual(small, ['docs/diagrams/ladder.json'], `expected only ladder, observed ${JSON.stringify(small)}`);
      const ticket = await run('First-come ticket sale with opening rush', join(root, 'ticket'));
      assert.deepEqual(ticket, ['docs/diagrams/cold-cache.json', 'docs/diagrams/ladder.json', 'docs/diagrams/seat-hold.json'], `expected ladder, cold cache and seat hold, observed ${JSON.stringify(ticket)}`);
      for (const path of ticket) assert.ok(JSON.parse(readFileSync(join(root, 'ticket', path), 'utf8')).nodes.length, `expected editable nodes in ${path}, observed none`);
      const copy = join(root, 'pack'); cpSync(pack, copy, { recursive: true });
      const path = join(copy, 'diagrams/ladder.json'); const invalid = JSON.parse(readFileSync(path, 'utf8')); invalid.card = 'missing-card'; writeFileSync(path, JSON.stringify(invalid));
      let failure = ''; try { validateKnowledgePack(copy); } catch (error) { failure = String(error); }
      assert.ok(failure.includes('missing-card'), `expected pack check to name missing-card, observed ${failure}`);
      ctx.recorder.event('architecture.diagrams', { small, ticket });
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
