import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { handleProjectKnowledge } from '../../../nexus/api/project-knowledge-route.js';
import { ProjectContextReceptor } from '../../../project/project-context.js';
import { ProjectKnowledge } from '../../../project/project-knowledge.js';
import { ProjectStore } from '../../../project/project-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-64612-PROOF',
  title: 'Panel deletion preserves independently authored terminal rules',
  async run(ctx) {
    const configRoot = join(ctx.universeRoot, 'config');
    const folder = join(ctx.universeRoot, 'project');
    mkdirSync(join(folder, '.elanous'), { recursive: true });
    setElanousConfigDir(configRoot);
    const knowledge = new ProjectKnowledge({ configRoot, dbPath: join(ctx.universeRoot, 'knowledge.sqlite') });
    try {
      const project = new ProjectStore(configRoot).create({ name: 'Rules', primaryFolder: folder });
      const receptor = new ProjectContextReceptor({ configRoot, knowledge });
      writeFileSync(join(folder, 'AGENTS.md'), '# Terminal rules\nUse focused tests.\n');
      writeFileSync(join(folder, 'CLAUDE.md'), '# Claude rules\nKeep notes.\n');
      writeFileSync(join(folder, '.elanous', 'project-instructions.md'), '# Local notes\nKeep this.\n');
      const path = `/v1/projects/${project.id}/knowledge/instructions`;
      const put = (text: string) => handleProjectKnowledge(new Request(`http://localhost${path}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
      }), path, { store: knowledge });
      const added = await put('Use focused tests.\nPanel only.');
      if (added.status !== 200 || knowledge.readInstructions(project.id) !== 'Use focused tests.\nPanel only.') {
        return { ok: false, reason: 'Panel instruction was not saved', diff: String(added.status) };
      }
      const deleted = await put('Panel only.');
      const repeated = await put('Panel only.');
      const agents = readFileSync(join(folder, 'AGENTS.md'), 'utf8');
      const claude = readFileSync(join(folder, 'CLAUDE.md'), 'utf8');
      const local = readFileSync(join(folder, '.elanous', 'project-instructions.md'), 'utf8');
      const instructions = receptor.instructions(project.id).find((file) => file.file === 'AGENTS.md')?.text;
      const reading = receptor.read(project.id, '', { kind: 'chat', sessionId: 'sim' });
      ctx.recorder.event('panel-deletion', { added: added.status, deleted: deleted.status, repeated: repeated.status, agents, claude, local, instructions, block: reading?.block });
      if (deleted.status !== 200 || repeated.status !== 200 || knowledge.readInstructions(project.id) !== 'Panel only.' ||
          agents !== '# Terminal rules\nUse focused tests.\n' || claude !== '# Claude rules\nKeep notes.\n' ||
          local !== '# Local notes\nKeep this.\n' || instructions !== '# Terminal rules\nUse focused tests.\n' ||
          !reading?.block.includes('Use focused tests.') || !reading.block.includes('Panel only.')) {
        return { ok: false, reason: 'Independent instructions were lost or panel deletion failed', diff: JSON.stringify({ agents, claude, local, instructions, block: reading?.block }) };
      }
      return { ok: true };
    } finally {
      knowledge.close();
      resetElanousConfigDir();
    }
  },
}];
