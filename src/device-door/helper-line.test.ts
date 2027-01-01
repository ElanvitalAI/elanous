import { expect, test } from 'bun:test';
import type { Device } from './device-list.js';
import type { House } from './door-rules.js';
import { helperLine } from './helper-line.js';
import type { RawWork } from './what-it-sees.js';

test('the room hears each step once, and nothing of what was asked before the door opened', () => {
  const told: [string, unknown][] = [], device = (id: string, may: Device['may']) => ({ id, may }) as Device;
  const house = { here: () => [device('room', ['see']), device('pad', ['see', 'say']), device('wrist', ['see', 'decide'])], tell: (id: string, m: { text?: unknown }) => { told.push([id, m.text]); return true; } } as unknown as House;
  const rule = helperLine(house), look = (...lines: [string, string][]) => rule.looked!({ work: lines.map(([id, roomLine]) => ({ id, roomLine }) as RawWork), asks: [] });
  look(['old', 'told']); expect(told).toEqual([]);
  look(['a', 'told'], ['old', 'told']); look(['a', 'told'], ['old', 'told']); expect(told).toEqual([['room', 'told']]);
  look(['a', 'comes'], ['old', 'told']); expect(told.at(-1)).toEqual(['room', 'comes']);
  look(['a', ''], ['old', 'told']); look(['old', 'told']); expect(told).toHaveLength(2);
});
