import { describe, expect, test } from 'bun:test';

import { ensureDaemonSpendIdentity } from './daemon-identity.js';
import { resolveCallerIdentity } from './identity.js';

const COMPONENTS = ['nexus-run', 'telegram-run', 'els-side-serve', 'steward-space-tick'] as const;

describe('LLM-SPEND-METERING daemon spend identity (unattributed 방지)', () => {
  test('신원 env 없이 시작한 데몬은 ELANOUS_AGENT_ID 스탬프로 계량이 loop-agent 로 귀속된다', () => {
    for (const component of COMPONENTS) {
      const env: Record<string, string | undefined> = { PATH: '/usr/bin:/bin' };
      const stamped = ensureDaemonSpendIdentity(component, env);
      expect(stamped).toBe(`daemon-${component}`);
      // 데몬 cwd 는 seats/ · seat-state/ 밖(예: 홈·패키지 디렉터리) — 종전엔 여기서 unattributed.
      const who = resolveCallerIdentity(env, '/Users/joosung');
      expect(who?.kind).toBe('loop-agent');
      expect(who?.id).toBe(`daemon-${component}`);
      expect(who?.source).toBe('env:ELANOUS_AGENT_ID');
    }
  });

  test('이미 신원 env 가 있으면 덮어쓰지 않는다 — graph 로 띄운 데몬의 신원이 이긴다', () => {
    const graphEnv: Record<string, string | undefined> = { ELANOUS_ACTOR: 'graph:guardian/8f2' };
    expect(ensureDaemonSpendIdentity('nexus-run', graphEnv)).toBeUndefined();
    expect(graphEnv.ELANOUS_AGENT_ID).toBeUndefined();

    const seatEnv: Record<string, string | undefined> = { ELANOUS_SEAT: 'HAND-03' };
    expect(ensureDaemonSpendIdentity('telegram-run', seatEnv)).toBeUndefined();
    expect(seatEnv.ELANOUS_AGENT_ID).toBeUndefined();
  });

  test('재호출은 첫 스탬프를 유지한다(멱등)', () => {
    const env: Record<string, string | undefined> = {};
    ensureDaemonSpendIdentity('nexus-run', env);
    // 두 번째 호출 시점엔 ELANOUS_AGENT_ID 가 이미 있으므로 다른 component 로 바뀌지 않는다.
    expect(ensureDaemonSpendIdentity('steward-space-tick', env)).toBe('daemon-nexus-run');
    expect(env.ELANOUS_AGENT_ID).toBe('daemon-nexus-run');
  });
});
