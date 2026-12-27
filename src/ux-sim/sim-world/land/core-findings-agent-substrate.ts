// Partial evidence: allocation entry with an absent pack or corrupt unrelated pack files.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-AGENT-SUBSTRATE',
  title: 'Allocation entry recovers from missing and unrelated corrupt LLM policies',
  async run(ctx) {
    for (const broken of ['missing', 'review.yaml', 'hands.yaml', 'catalog.yaml']) {
      const root = join(ctx.universeRoot, `allocation-${ctx.seed}`, broken);
      const pack = join(root, 'pack');
      mkdirSync(pack, { recursive: true });
      if (broken !== 'missing') {
        cpSync('graphs/policies/llm', pack, { recursive: true });
        writeFileSync(join(pack, broken), 'invalid: [\n');
      }
      const code = `const {allocView} = await import('./src/allocation/alloc.ts'); const v = await allocView({path: process.env.LEDGER, snapshot: () => null}); console.log(JSON.stringify([v.policy.paidDailyCapUsd, v.policy.providers.grok.windowCapPct]));`;
      const child = spawnSync(process.execPath, ['-e', code], {
        cwd: process.cwd(), encoding: 'utf8', timeout: 30000,
        env: { ...process.env, LLM_POLICY_PACK_DIR: pack, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: root, LEDGER: join(root, 'ledger.jsonl') },
      });
      const expected = broken === 'missing' ? '[0,0]' : '[300,80]';
      const got = child.stdout.trim();
      ctx.recorder.event('allocation.pack-recovery', { broken, status: child.status, got, expected });
      if (child.status !== 0 || got !== expected) return simWorldFailure(`allocation ${broken}: expected ${expected}, got ${got || child.stderr.slice(0, 300)}`);
    }
    return { ok: true };
  },
}];
