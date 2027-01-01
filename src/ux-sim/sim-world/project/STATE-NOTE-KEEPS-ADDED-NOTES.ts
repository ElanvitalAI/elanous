import { strict as assert } from 'node:assert';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { ProjectStore } from '../../../project/project-store.js';
import { recordSessionStepState } from '../../../project/session-context.js';
import { createSession } from '../../../session/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STATE-NOTE-KEEPS-ADDED-NOTES',
  title: 'Chat renews its state without changing a person’s additions',
  async run(ctx) {
    const oldConfig = getElanousConfigDirOverride();
    const oldSource = getElanousConfigDirOverrideSource();
    const oldState = process.env.ELANOUS_STATE_DIR;
    const folder = join(ctx.universeRoot, 'project');
    const config = join(ctx.universeRoot, 'config');
    mkdirSync(folder, { recursive: true });
    setElanousConfigDir(config);
    process.env.ELANOUS_STATE_DIR = join(ctx.universeRoot, 'state');
    try {
      const project = new ProjectStore(config).create({ name: 'Notes', primaryFolder: folder });
      const chat = createSession({ title: 'Notes chat', projectId: project.id });
      const step = (id: string) => recordSessionStepState({
        sessionId: chat.id, projectId: project.id, stepId: id, status: 'done', summary: `Chat line ${id}`,
      });
      assert.equal(step('one').written, true);
      const path = join(folder, 'STATE.md');
      const added = '\n## Person’s notes\n- [ ] first task\n- [x] done\n- [link](https://example.com/path)\n\n```md\n- [ ] code, not a step\n```\n' + '한'.repeat(9000) + '\n\n';
      appendFileSync(path, added);
      for (const id of ['two', 'three']) {
        assert.equal(step(id).written, true);
        const state = readFileSync(path, 'utf8');
        assert.equal(state.slice(-added.length), added, `person’s notes after ${id}`);
        assert.ok(state.includes(`step:${id}`), `generated step ${id} renewed`);
        assert.ok(state.length > 8000, 'person’s additions exceed generated note limit');
        ctx.recorder.event('project.check', { id, preserved: true, generatedStep: true });
      }
      return { ok: true };
    } finally {
      if (oldConfig) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir();
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    }
  },
}];
