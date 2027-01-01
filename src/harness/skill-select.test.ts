// selectHarnessSkill — S1 luna 주경로 skill 선택(luna 우선·substring fallback·allowlist·fail-soft) 테스트

import { describe, test, expect } from 'bun:test';
import { selectHarnessSkill } from './skill-select.js';
import type { SkillIndexEntry } from '../skills/index.js';

function entry(over: Partial<SkillIndexEntry>): SkillIndexEntry {
  return { name: 'x', description: 'd', triggers: [], extractedTriggers: [], autoTrigger: false, category: 'c', skillDir: '/x', ...over } as SkillIndexEntry;
}

// omni-market = allowlist / stochastic-multi-agent-consensus = allowlist 밖(에이전트 배치).
const index = [
  entry({ name: 'omni-market', description: '금융 데이터 조회', triggers: ['주가', 'stock', 'price'] }),
  entry({ name: 'omni-digest', description: 'URL 요약', triggers: ['요약', 'digest', 'summarize'] }),
  entry({ name: 'stochastic-multi-agent-consensus', description: 'N 에이전트', triggers: ['consensus', 'poll agents'] }),
];

describe('selectHarnessSkill', () => {
  test('luna 가 allowlist skill 픽 → 격리 실행(source=luna·picked carry)', async () => {
    let called = '';
    const r = await selectHarnessSkill('삼성전자 주가 흐름 알려줘', {
      index,
      pickSkills: async () => ['omni-market', 'omni-digest'],   // luna 의미매칭(오타/한글 견고)
      invoke: async (_obj, skill) => { called = skill; return { ok: true, output: '주가 데이터' }; },
    });
    expect(r).toEqual({ skill: 'omni-market', output: '주가 데이터', source: 'luna', picked: ['omni-market', 'omni-digest'] });
    expect(called).toBe('omni-market');
  });

  test('luna 픽이 allowlist 밖뿐 → substring fallback 시도', async () => {
    let subCalled = false;
    const r = await selectHarnessSkill('요약하고 digest 로 정리', {
      index,
      pickSkills: async () => ['stochastic-multi-agent-consensus'],   // luna 픽이 실행 불가 allowlist 밖
      invoke: async () => ({ ok: true, output: '요약 결과' }),
      execFallback: async () => { subCalled = true; return { skill: 'omni-digest', output: '요약 결과' }; },
    });
    expect(r?.source).toBe('substring');
    expect(r?.skill).toBe('omni-digest');
    expect(subCalled).toBe(true);
  });

  test('luna 실패(null) → substring fallback', async () => {
    const r = await selectHarnessSkill('요약하고 digest', {
      index,
      pickSkills: async () => null,   // luna 실패
      invoke: async () => ({ ok: true, output: '요약' }),
      execFallback: async () => ({ skill: 'omni-digest', output: '요약' }),
    });
    expect(r?.source).toBe('substring');
  });

  test('luna 실행 빈 출력 → substring fallback 로 이월', async () => {
    const r = await selectHarnessSkill('삼성전자 주가', {
      index,
      pickSkills: async () => ['omni-market'],
      invoke: async () => ({ ok: true, output: '   ' }),   // 빈 출력
      execFallback: async () => ({ skill: 'omni-digest', output: '대체' }),
    });
    // luna 실행이 빈 출력이면 fallback 로 넘어가 substring 결과. picked 는 luna 픽 보존.
    expect(r?.source).toBe('substring');
    expect(r?.picked).toEqual(['omni-market']);
  });

  test('luna·substring 둘 다 무결과 → null', async () => {
    const r = await selectHarnessSkill('그냥 대화', {
      index,
      pickSkills: async () => [],   // 관련없음
      execFallback: async () => null,
    });
    expect(r).toBeNull();
  });

  test('luna throw → fail-soft substring fallback', async () => {
    const r = await selectHarnessSkill('요약 digest', {
      index,
      pickSkills: async () => { throw new Error('luna down'); },
      execFallback: async () => ({ skill: 'omni-digest', output: 'ok' }),
    });
    expect(r?.source).toBe('substring');
  });

  test('reply search reaches Google through both selection paths without allowing replies', async () => {
    const google = [entry({ name: 'google-workspace', description: 'Google mail', triggers: ['gmail', 'inbox'] })];
    const calls: string[] = [];
    const invoke = async (objective: string, skill: string) => { calls.push(`${skill}:${objective}`); return { ok: true, output: 'one reply' }; };
    for (const [source, pickSkills] of [['luna', async () => ['google-workspace']], ['substring', async () => null]] as const) {
      const result = await selectHarnessSkill('gmail inbox에서 답장 찾아줘', { index: google, pickSkills, invoke });
      expect(result?.source).toBe(source);
      expect(result?.output).toBe('one reply');
      for (const objective of ['gmail inbox 첫 메일에 답장해 줘', 'gmail inbox 답장 부탁해', 'gmail inbox 회신을 해줘', 'gmail inbox send a message']) {
        expect(await selectHarnessSkill(objective, { index: google, pickSkills, invoke })).toBeNull();
      }
    }
    expect(calls).toEqual(['google-workspace:gmail inbox에서 답장 찾아줘', 'google-workspace:gmail inbox에서 답장 찾아줘']);
  });

  test('Google mail is still read without a question; only a write waits', async () => {
    const google = [entry({ name: 'google-workspace', description: 'Google mail', triggers: ['gmail', 'inbox'] })];
    const asked: string[] = [];
    const invoke = async (objective: string) => { asked.push(objective); return { ok: true, output: '3 unread' }; };
    const reads = ['find the unread gmail inbox messages of today', 'Gmail inbox 안 읽은 메일 요약해 줘', 'gmail inbox: show my schedule and the shared files', 'gmail inbox 에서 예약 확인 메일 찾아 줘'];
    for (const objective of reads) {
      expect((await selectHarnessSkill(objective, { index: google, pickSkills: async () => ['google-workspace'], invoke }))?.output).toBe('3 unread');
      expect((await selectHarnessSkill(objective, { index: google, pickSkills: async () => null, invoke }))?.source).toBe('substring');
    }
    expect(asked).toEqual(reads.flatMap(read => [read, read]));
    for (const objective of ['gmail inbox 의 첫 메일에 답장해 줘', 'gmail inbox: 김 과장에게 메일 보내 줘', 'delete the gmail inbox message', 'gmail inbox 초대장 보고 schedule a meeting', 'gmail inbox 메일 삭제해 줘'])
      for (const pickSkills of [async () => ['google-workspace'], async () => null])
        expect(await selectHarnessSkill(objective, { index: google, pickSkills, invoke })).toBeNull();
    expect(asked).toHaveLength(8);
  });

  test('a Google Workspace write is not automatically executed on repeated, parallel, or failed selection', async () => {
    const google = [entry({ name: 'google-workspace', description: 'Google mail', triggers: ['gmail', 'send'] })];
    const invocations: string[] = [];
    const invoke = async (_objective: string, skill: string) => {
      invocations.push(skill);
      return { ok: true, output: 'sent' };
    };
    const select = (pickSkills: () => Promise<string[] | null>) => selectHarnessSkill('gmail send a message', {
      index: google, allowlist: new Set(['google-workspace']), pickSkills, invoke,
    });
    expect(await select(async () => ['google-workspace'])).toBeNull();
    expect(await select(async () => ['google-workspace'])).toBeNull();
    expect(await Promise.all([select(async () => ['google-workspace']), select(async () => ['google-workspace'])])).toEqual([null, null]);
    expect(await select(async () => { throw new Error('selection interrupted'); })).toBeNull();
    expect(await select(async () => null)).toBeNull();
    expect(await select(async () => [])).toBeNull();
    expect(await select(async () => ['google-workspace'])).toBeNull();
    expect(invocations).toEqual([]);
  });

  test('빈 objective / 빈 index → null(실행 안 함)', async () => {
    expect(await selectHarnessSkill('   ', { index })).toBeNull();
    expect(await selectHarnessSkill('주가', { index: [] })).toBeNull();
  });
});
