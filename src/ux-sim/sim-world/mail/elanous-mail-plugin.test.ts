import { describe, expect, test } from 'bun:test';
import { requestAckMedianMs, requestAckMedianPasses } from './elanous-mail-plugin.js';

describe('request acknowledgement median', () => {
  test('allows a missing acknowledgement when the median remains five minutes', () => {
    const latencies = [...Array(47).fill(300000), Infinity];
    expect(requestAckMedianMs(latencies)).toBe(300000);
    expect(requestAckMedianPasses(latencies)).toBe(true);
  });

  test('accepts ten minutes but rejects a larger median', () => {
    expect(requestAckMedianPasses([600000, 600000])).toBe(true);
    expect(requestAckMedianPasses([600001, 600001])).toBe(false);
  });

  test('rejects an infinite median and an empty sample', () => {
    expect(requestAckMedianMs([300000, Infinity])).toBe(Infinity);
    expect(requestAckMedianPasses([300000, Infinity])).toBe(false);
    expect(requestAckMedianPasses([])).toBe(false);
  });
});
