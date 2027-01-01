import { describe, expect, test } from 'bun:test';
import { addAnswer, emptyHour, percentile, visitorForDay } from './numbers.js';

describe('hour numbers building block', () => {
  test('counts answers and calculates percentiles without retaining addresses', () => {
    const salt = new Uint8Array(32).fill  (1);
    let hour = emptyHour(new Date('2026-01-01T12:30:00Z'));
    for (let i = 0; i < 100; i++) {
      hour = addAnswer(hour, visitorForDay(`visitor-${i % 5}`, salt), i < 10 ? 500 : 200, i + 1, 10);
    }
    expect(hour.requests).toBe(100);
    expect(hour.visitors.length).toBe(5);
    expect(hour.answers['5xx']).toBe(10);
    expect(percentile(hour, 0.5)).toBe(50);
    expect(percentile(hour, 0.95)).toBe(95);
    expect(JSON.stringify(hour)).not.toContain('visitor-');
  });
  test('separate daily salts unlink the same input', () => {
    expect(visitorForDay('visitor', new Uint8Array(32).fill(1)))
      .not.toBe(visitorForDay('visitor', new Uint8Array(32).fill(2)));
  });
});
