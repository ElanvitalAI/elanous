import { deepStrictEqual, throws } from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { chatAutoCompactPolicyPath, loadChatAutoCompactPolicy } from '../../../user-config/chat-auto-compact-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CFG-DEFAULT-AUTOCOMPACT-1',
    title: 'Chat loads auto-compact defaults from the version 1 YAML policy',
    async run(ctx) {
      const defaults = loadChatAutoCompactPolicy();
      ctx.recorder.event('chat.autoCompact.defaults', { ...defaults });
      deepStrictEqual(defaults, { preserveFirstN: 1, preserveLastN: 4, triggerRatio: 0.85 });

      const path = chatAutoCompactPolicyPath(ctx.universeRoot);
      mkdirSync(dirname(path), { recursive: true });
      const fields = 'preserveFirstN: 2\npreserveLastN: 6\ntriggerRatio: 0.75\n';
      writeFileSync(path, 'version: 1\n' + fields);
      const changed = loadChatAutoCompactPolicy(path);
      ctx.recorder.event('chat.autoCompact.changed', { ...changed });
      deepStrictEqual(changed, { preserveFirstN: 2, preserveLastN: 6, triggerRatio: 0.75 });

      writeFileSync(path, 'version: 2\n' + fields);
      throws(() => loadChatAutoCompactPolicy(path), /version must be 1/);
      return { ok: true };
    },
  },
];
