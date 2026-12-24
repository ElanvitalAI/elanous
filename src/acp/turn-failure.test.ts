import { describe, expect, test } from 'bun:test';
import { RequestError } from '@agentclientprotocol/sdk';
import { selectDashboardChatErrorDetail } from '../dashboard/input/chat-main-plain-turn-runtime.js';
import { TURN_FAILURE_KINDS, turnFailureError, turnFailureKind } from './turn-failure.js';

const relay = (status: number, code: string) => Object.assign(new Error(`LLM API ${status}: {"error":{"message":"m","code":"${code}","type":"${code}"}}`), { status });

describe('the kind of a failed chat turn', () => {
  test.each([
    [relay(404, 'path-not-allowed'), 'code-not-allowed'],
    [new Error('LLM API 404: {"error":{"message":"model not found"}}'), 'not-allowed'],
    [relay(403, 'model-not-allowed'), 'code-not-allowed'],
    [relay(425, 'not-yet-open'), 'not-open'],
    [relay(402, 'seat-cap-reached'), 'code-spent'],
    [relay(403, 'seat-revoked'), 'code-ended'],
    [relay(503, 'grant-paused'), 'busy'],
    [new Error('LLM API 401: {"error":{"message":"User not found."}}'), 'sign-in'],
    [new Error('LLM API 402: {"error":{"message":"Insufficient credits"}}'), 'spent'],
    [new Error('LLM API 429: Too Many Requests'), 'busy'],
    [new Error('LLM API 529: overloaded_error'), 'busy'],
    [Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' }), 'offline'],
    [new Error('prompt is too long: 1 token over'), 'too-long'],
    [new Error('Anthropic unavailable: configure apiKey'), 'sign-in'],
    [new Error('something nobody thought of'), 'unknown'],
  ])('%s', (err, kind) => { expect(turnFailureKind(err)).toBe(kind as never); });

  test('the wire keeps what the terminal app reads and adds the kind', () => {
    const wire = turnFailureError(relay(404, 'path-not-allowed'));
    expect({ code: wire.code, message: wire.message, data: wire.data }).toEqual({ code: -32603, message: 'Internal error', data: { failure: 'code-not-allowed', details: expect.stringContaining('LLM API 404') } });
    expect(selectDashboardChatErrorDetail(wire)).toContain('LLM API 404');
    const own = RequestError.invalidParams(undefined, 'unknown session');
    expect(turnFailureError(own)).toBe(own);
    expect(TURN_FAILURE_KINDS).toContain(turnFailureKind(null));
  });
});
