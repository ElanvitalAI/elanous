import { describe, expect, test } from 'bun:test';
import { registerStrip } from './strip.js';

describe('strip registration', () => {
  test('accepts a token for the authenticated phone', () => {
    expect(registerStrip({
      phoneId: 'phone-a',
      missionId: 'mission-1',
      token: 'activity-token-1',
    }, 'phone-a')).toEqual({
      accepted: true,
      phoneId: 'phone-a',
      missionId: 'mission-1',
    });
  });

  test('rejects a token for another phone', () => {
    expect(registerStrip({
      phoneId: 'phone-b',
      missionId: 'mission-1',
      token: 'activity-token-1',
    }, 'phone-a')).toEqual({
      accepted: false,
      error: 'phone-not-authorized',
    });
  });

  test('rejects an unauthenticated registration', () => {
    expect(registerStrip({
      phoneId: 'phone-a',
      missionId: 'mission-1',
      token: 'activity-token-1',
    }, undefined)).toEqual({
      accepted: false,
      error: 'phone-not-authorized',
    });
  });
});
