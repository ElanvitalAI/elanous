// Exercise the first-turn boot entrypoint with isolated host rules and the packaged role pack.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSeatBootSystemMessages, resetSeatBootCacheForTest, startSeatBootConversation } from '../../../seat/seat-boot-preamble.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELN-OP-ROLE-PACK-BOOT',
  title: 'OP first-turn rules, conversation refresh, and non-OP isolation',
  async run(ctx) {
    const home = ctx.universeRoot;
    const rulesDir = join(home, 'elanous-hq', 'seat-state', 'OPS');
    mkdirSync(rulesDir, { recursive: true });
    for (const seat of ['OP', 'DIRECTOR', 'TC']) {
      mkdirSync(join(home, 'elanous-hq', 'seat-state', seat), { recursive: true });
      mkdirSync(join(home, 'elanous-hq', 'seats', seat), { recursive: true });
    }
    const rulesPath = join(rulesDir, 'OPS-RULES.md');
    writeFileSync(rulesPath, '# Host rules\n## OP 지휘자 규칙\nCROWN_FIRST_TURN\n### Nested rule\nCROWN_NESTED\n## Other rules\nEXCLUDED_OTHER_SECTION\n');
    const reads: string[] = [];
    const deps = {
      home, env: { NODE_ENV: 'test' as const }, msgPath: join(home, 'messages.db'),
      seatMemoryRoot: join(home, 'memory'), directivesDbPath: join(home, 'directives.db'),
      now: () => new Date('2026-12-21T00:00:00Z'),
      opBootRules: { readText: (path: string) => { reads.push(path); return readFileSync(path, 'utf8'); } },
    };
    const boot = (seat: string) => buildSeatBootSystemMessages({ cwd: join(home, 'elanous-hq', 'seats', seat), sessionId: 'role-pack-proof' }, deps);
    const check = (ok: boolean, name: string) => {
      ctx.recorder.event('boot-rule-check', { name, ok });
      if (!ok) throw new Error(name);
    };
    resetSeatBootCacheForTest();
    try {
      for (const seat of ['OP', 'DIRECTOR']) {
        startSeatBootConversation({ reason: 'session-new' });
        const first = boot(seat);
        const text = first[0]?.content;
        check(first.length === 1 && first[0]?.role === 'system' && typeof text === 'string', `${seat}: first-turn system card`);
        for (const literal of ['# OP-ELN ROLE-PACK', '## 금지 규칙', '## 결정 권한표', '## 발행 밤 절차', 'CROWN_FIRST_TURN', 'CROWN_NESTED']) {
          check(typeof text === 'string' && text.includes(literal), `${seat}: includes ${literal}`);
        }
        check(typeof text === 'string' && !text.includes('EXCLUDED_OTHER_SECTION'), `${seat}: section boundary`);
        const before = reads.length;
        check(boot(seat) === first && reads.length === before, `${seat}: no repeated rule reads in one conversation`);
      }
      writeFileSync(rulesPath, '## OP 지휘자 규칙\nCROWN_REFRESHED\n');
      startSeatBootConversation({ reason: 'session-new' });
      check(String(boot('OP')[0]?.content).includes('CROWN_REFRESHED'), 'new conversation reloads host rules');
      startSeatBootConversation({ reason: 'session-new' });
      const before = reads.length;
      const other = String(boot('TC')[0]?.content);
      check(reads.length === before && !other.includes('# OP-ELN ROLE-PACK') && !other.includes('CROWN_REFRESHED'), 'non-OP seat does not read or receive OP rules');
      ctx.recorder.event('simkit.metric', { name: 'boot-rule-reads', value: reads.length });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    } finally {
      resetSeatBootCacheForTest();
    }
  },
}];
