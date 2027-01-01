import { describe, expect, test } from 'bun:test';
import { simWorldScenarios } from './STUDIO-SWITCHER.js';

describe('desktop/STUDIO-SWITCHER', () => {
  test('runs the real entry point and rejects the disabled-press mutation', async () => {
    const events: Array<{ name: string; payload: Record<string, unknown> }> = [];
    const result = await simWorldScenarios[0]!.run({
      universeRoot: '/tmp/sim-world-studio-switcher',
      recorder: { event: (name: string, payload: Record<string, unknown>) => events.push({ name, payload }) },
    } as never);

    expect(result).toEqual({ ok: true });
    const entry = events.find(event => event.name === 'desktop.studio-switcher.entry');
    const mutation = events.find(event => event.name === 'desktop.studio-switcher.mutation');
    expect(entry?.payload.opened).toEqual(['atelier', 'developer']);
    expect(entry?.payload.selectedModes).toEqual(['chat']);
    expect(entry?.payload.conversationId).toBe('conversation-keep-7');
    expect(Boolean(mutation?.payload.caught)).toBe(true);
  });

  test('runs the real switcher again without leaking the previous run', async () => {
    for (let run = 0; run < 2; run++) {
      const events: Array<{ name: string; payload: Record<string, unknown> }> = [];
      const result = await simWorldScenarios[0]!.run({
        universeRoot: '/tmp/sim-world-studio-switcher',
        recorder: { event: (name: string, payload: Record<string, unknown>) => events.push({ name, payload }) },
      } as never);
      expect(result).toEqual({ ok: true });
      expect(events.find(event => event.name === 'desktop.studio-switcher.entry')?.payload.opened).toEqual(['atelier', 'developer']);
      expect(events.find(event => event.name === 'desktop.studio-switcher.entry')?.payload.selectedModes).toEqual(['chat']);
    }
  });
});
