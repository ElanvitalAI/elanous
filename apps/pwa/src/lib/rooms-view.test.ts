import { describe, expect, test } from 'bun:test';
import { councilRoomView } from './rooms-view';

describe('council room ledger projection', () => {
  test('preserves order and uses the same redacted speech in bubbles and minutes', () => {
    const rows = [
      { speaker: 'DSP', at: '2026-12-16T21:10:00Z', evidence: 'queue 7', prescription: 'refill', owner: 'DSP', stage: 'supply' },
      { speaker: 'TC', at: '2026-12-16T21:11:00Z', evidence: 'queue 2', prescription: 'review', owner: 'TC', stage: 'land' },
    ];
    const view = councilRoomView(rows, s => s.replaceAll('queue', '[redacted]'));
    expect(view.turns.map(t => t.speaker)).toEqual(['DSP', 'TC']);
    expect(view.turns.map(t => t.bubble)).toEqual(view.minutes);
    expect(view.minutes.join('\n')).not.toContain('queue');
    expect(view.turns.map(t => t.stage)).toEqual(['supply', 'land']);
  });
  test('empty or unidentified speakers never invent dialogue', () => {
    expect(councilRoomView([], s => s).status).toBe('empty');
    expect(councilRoomView([{ speaker: '', at: '', evidence: '', prescription: '', owner: '', stage: '' }], s => s).status).toBe('empty');
  });
});
