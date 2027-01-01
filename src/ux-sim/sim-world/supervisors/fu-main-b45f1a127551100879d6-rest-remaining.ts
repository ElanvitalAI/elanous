import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildCliAgentTools } from '../../../cli/agent-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-B45F1A127551100879D6-REST-REMAINING',
  title: 'CLI inherits the shared schedule management tool',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'schedule-cli');
    mkdirSync(root, { recursive: true });
    const state = process.env.ELANOUS_STATE_DIR;
    const config = process.env.ELANOUS_CONFIG_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_CONFIG_DIR = root;
    try {
      for (let i = 0; i < 2; i++) {
        const tools = buildCliAgentTools();
        strictEqual(tools.specs.filter(spec => spec.name === 'schedule_manage').length, 1);
        deepStrictEqual(await tools.dispatch('schedule_manage', { action: 'inspect', id: 'missing-cli-schedule' }),
          { error: '잡 없음: missing-cli-schedule (list로 id 확인).' });
      }
      return { ok: true };
    } finally {
      if (state === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = state;
      if (config === undefined) delete process.env.ELANOUS_CONFIG_DIR;
      else process.env.ELANOUS_CONFIG_DIR = config;
    }
  },
}];
