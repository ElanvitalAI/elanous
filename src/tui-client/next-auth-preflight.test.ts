import { expect, test } from 'bun:test';
import { classifyNextAuthFailure, nextTuiAuthFailureKindOf, preflightNextTuiAuth } from './next-auth-preflight.js';
import type { UserConfig } from '../user-config/schema.js';
import { turnReplyFailureMessage } from '../tui/core/next-public-reply.js';

const config = { llm: { provider: 'openai-codex' } } as UserConfig;

test('one owner mirror request heals a missing mirror and resumes the same turn', async () => {
  let loads = 0;
  let requests = 0;
  const observed: Array<[string, boolean]> = [];
  await preflightNextTuiAuth(config, {
    load: async () => {
      loads++;
      if (loads === 1) throw new Error('owner mirror rejected (reason=missing-file)');
      return { accessOnly: true };
    },
    request: () => { requests++; return true; },
    observe: (reason, requested) => observed.push([reason, requested]),
  });
  expect(loads).toBe(2);
  expect(requests).toBe(1);
  expect(observed).toEqual([['missing-file', true]]);
});

test('failed owner mirror request ends with one safe recovery instruction', async () => {
  let requests = 0;
  await expect(preflightNextTuiAuth(config, {
    load: async () => { throw new Error('owner mirror rejected (reason=missing-file; secret=hidden)'); },
    request: () => { requests++; return false; },
  })).rejects.toThrow('주인 호스트에서 접근 미러를 갱신하세요');
  expect(requests).toBe(1);
});

test('an expired mirror also requests one owner refresh and resumes the same turn', async () => {
  let loads = 0;
  let requests = 0;
  await preflightNextTuiAuth(config, {
    load: async () => {
      loads++;
      if (loads === 1) throw new Error('owner mirror rejected (reason=expiry)');
      return { accessOnly: true };
    },
    request: () => { requests++; return true; },
  });
  expect(loads).toBe(2);
  expect(requests).toBe(1);
});

// ── CODEX-OWNER-SELF-REFRESH ────────────────────────────────────────────────────────────────────────────────────────
// 12-03 gcp1: a store row without `tokens` crashed the loader with this exact TypeError text; «expires» in it was read as
// «expired» and the owner host told itself to refresh its own mirror on every turn for 2 h.

test('a TypeError naming expiresAt is not an expired credential', () => {
  expect(classifyNextAuthFailure(new TypeError("undefined is not an object (evaluating 'state.tokens.expiresAt')"))).toBe('other');
  expect(classifyNextAuthFailure(new Error('owner mirror rejected (reason=expiry)'))).toBe('expired');
  expect(classifyNextAuthFailure(new Error('access lease expired'))).toBe('expired');
});

test('on the owner host the preflight recovers locally and never requests a mirror', async () => {
  let requests = 0;
  let recovers = 0;
  let loads = 0;
  await preflightNextTuiAuth(config, {
    load: async () => { loads++; throw new Error('access lease expired'); },
    request: () => { requests++; return false; },
    owner: { recover: async (reason) => { recovers++; expect(reason).toBe('expired'); return { ok: true, account: 'third', via: 'fallback', from: 'team' }; } },
  });
  expect(loads).toBe(1);
  expect(recovers).toBe(1);
  expect(requests).toBe(0);
});

test('a failed owner recovery names each account and reason — and never shows the mirror instruction', async () => {
  const seen: unknown[] = [];
  let message = '';
  try {
    await preflightNextTuiAuth(config, {
      load: async () => { throw new Error('access lease expired'); },
      request: () => { throw new Error('must not be called on the owner'); },
      owner: {
        recover: async () => ({ ok: false, detail: 'team:refresh-failed, third:expired, default:unauthorized' }),
        observe: (result) => { seen.push(result); },
      },
    });
  } catch (error) { message = (error as Error).message; }
  expect(message).toBe('Codex 인증 실패(주인 호스트): 자체 갱신과 다른 계정 전환이 모두 실패했습니다. eln provider codex account list 로 계정을 확인하세요. (team:refresh-failed, third:expired, default:unauthorized)');
  expect(message.includes('접근 미러를 갱신하세요')).toBe(false);
  expect(seen).toEqual([{ ok: false, detail: 'team:refresh-failed, third:expired, default:unauthorized' }]);
});

test('fixed auth failure texts map back to their kind; other text does not', () => {
  expect(nextTuiAuthFailureKindOf('Codex 인증이 준비되지 않았습니다. 주인 호스트에서 접근 미러를 갱신하세요.')).toBe('codex-auth-missing');
  expect(nextTuiAuthFailureKindOf('Codex 인증 실패(주인 호스트): 자체 갱신과 다른 계정 전환이 모두 실패했습니다. eln provider codex account list 로 계정을 확인하세요. (team:expired)')).toBe('codex-owner-auth-failed');
  expect(nextTuiAuthFailureKindOf('gate red 12')).toBeUndefined();
  expect(nextTuiAuthFailureKindOf(undefined)).toBeUndefined();
});

test('the owner failure keeps its account:reason codes on screen; other auth kinds stay fixed text', () => {
  const owner = 'Codex 인증 실패(주인 호스트): 자체 갱신과 다른 계정 전환이 모두 실패했습니다. eln provider codex account list 로 계정을 확인하세요. (team:refresh-failed, default:expired)';
  expect(turnReplyFailureMessage('t1', true, 'codex-owner-auth-failed', owner)).toBe(owner);
  expect(turnReplyFailureMessage('t1', true, 'codex-auth-missing', 'raw provider text')).toBe('Codex 인증이 준비되지 않았습니다. 주인 호스트에서 접근 미러를 갱신하세요.');
});
