import { test, expect } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

test('allocation entry recovers from missing and unrelated corrupt LLM pack files', () => {
  const root = mkdtempSync(join(tmpdir(), 'alloc-pack-'));
  try {
    for (const broken of ['missing', 'review.yaml', 'hands.yaml', 'catalog.yaml']) {
      const dir = join(root, broken); mkdirSync(dir, { recursive: true });
      if (broken !== 'missing') {
        cpSync('graphs/policies/llm', dir, { recursive: true });
        writeFileSync(join(dir, broken), 'invalid: [\n');
      }
      const code = `const {allocView} = await import('./src/allocation/alloc.ts'); const v = await allocView({path: process.env.LEDGER, snapshot: () => null}); console.log(JSON.stringify([v.policy.paidDailyCapUsd, v.policy.providers.grok.windowCapPct]));`;
      const child = spawnSync(process.execPath, ['-e', code], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, LLM_POLICY_PACK_DIR: dir, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: root, LEDGER: join(root, 'ledger.jsonl') } });
      expect({ case: broken, status: child.status, stderr: child.stderr }).toEqual({ case: broken, status: 0, stderr: '' });
      expect(JSON.parse(child.stdout)).toEqual(broken === 'missing' ? [0, 0] : [300, 80]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
