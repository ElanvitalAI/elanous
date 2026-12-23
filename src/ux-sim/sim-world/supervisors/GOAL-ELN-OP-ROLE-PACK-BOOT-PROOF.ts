import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSeatBootSystemMessages, resetSeatBootCacheForTest, startSeatBootConversation } from '../../../seat/seat-boot-preamble.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELN-OP-ROLE-PACK-BOOT-PROOF',
  title: 'OP first-turn role pack and host rules',
  async run(ctx) {
    const home = ctx.universeRoot;
    const rulesDir = join(home, 'elanous-hq', 'seat-state', 'OPS');
    mkdirSync(rulesDir, { recursive: true });
    for (const seat of ['OP', 'TC']) {
      mkdirSync(join(home, 'elanous-hq', 'seat-state', seat), { recursive: true });
      mkdirSync(join(home, 'elanous-hq', 'seats', seat), { recursive: true });
    }
    const rules = join(rulesDir, 'OPS-RULES.md');
    writeFileSync(rules, '# Host rules\n## OP 지휘자 규칙\nSYNTHETIC_OP_RULE\n### Nested\nSYNTHETIC_NESTED_RULE\n## Other\nSYNTHETIC_EXCLUDED_RULE\n');
    const reads: string[] = [];
    const deps = {
      home, env: { NODE_ENV: 'test' }, msgPath: join(home, 'messages.db'),
      seatMemoryRoot: join(home, 'memory'), directivesDbPath: join(home, 'directives.db'),
      now: () => new Date('2026-12-21T00:00:00Z'),
      opBootRules: { readText: (path: string) => { reads.push(path); return readFileSync(path, 'utf8'); } },
    };
    const boot = (seat: string) => buildSeatBootSystemMessages({ cwd: join(home, 'elanous-hq', 'seats', seat), sessionId: 'op-proof' }, deps);
    const check = (ok: boolean, name: string) => {
      ctx.recorder.event('op-boot-check', { name, ok });
      if (!ok) throw new Error(name);
    };
    resetSeatBootCacheForTest();
    try {
      startSeatBootConversation({ reason: 'session-new' });
      const first = boot('OP');
      const text = first[0]?.content;
      check(first.length === 1 && first[0]?.role === 'system' && typeof text === 'string', 'first-turn system message');
      for (const literal of ['# OP-ELN ROLE-PACK', '## 금지 규칙', 'gh pr merge', '## 결정 권한표', '사람의 결정', '## 발행 밤 절차', 'pregate', 'SYNTHETIC_OP_RULE', 'SYNTHETIC_NESTED_RULE']) {
        check(typeof text === 'string' && text.includes(literal), `first-turn contains ${literal}`);
      }
      check(typeof text === 'string' && !text.includes('SYNTHETIC_EXCLUDED_RULE'), 'rules section boundary');
      check(reads.some(path => path.endsWith('ROLE-PACK.md')) && reads.includes(rules), 'both sources read');
      const before = reads.length;
      check(boot('OP') === first && reads.length === before, 'duplicate turn uses pinned conversation snapshot');
      writeFileSync(rules, '## OP 지휘자 규칙\nSYNTHETIC_REFRESHED\n');
      check(String(boot('OP')[0]?.content).includes('SYNTHETIC_OP_RULE'), 'snapshot stays pinned during conversation');
      startSeatBootConversation({ reason: 'session-new' });
      check(String(boot('OP')[0]?.content).includes('SYNTHETIC_REFRESHED'), 'new conversation refreshes rules');
      startSeatBootConversation({ reason: 'session-new' });
      const prior = reads.length;
      const other = String(boot('TC')[0]?.content);
      check(reads.length === prior && !other.includes('# OP-ELN ROLE-PACK') && !other.includes('SYNTHETIC_REFRESHED'), 'non-OP isolation');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    } finally {
      resetSeatBootCacheForTest();
    }
  },
}];
