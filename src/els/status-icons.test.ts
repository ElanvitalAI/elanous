import { describe, expect, test } from 'bun:test';
import {
  AGENT_STATUS_KEYS,
  agentStatusFromSeatState,
  DEFAULT_AGENT_STATUS_ICONS,
  parseFederationStatusIconsYaml,
  renderAgentStatusIcon,
  resolveAgentStatusIcons,
  SharedBlinkClock,
} from './status-icons.js';

describe('ELS-AGENT-STATUS-ICONS-CUSTOM fixed 7-state vocabulary & federation.yaml customization', () => {
  test('defines exact 7 fixed status keys with default emojis', () => {
    expect(AGENT_STATUS_KEYS).toEqual([
      'working',
      'needs-you',
      'blocked',
      'stalled',
      'idle',
      'failed',
      'offline',
    ]);
    expect(renderAgentStatusIcon('working', DEFAULT_AGENT_STATUS_ICONS, 0)).toBe('🟢');
    expect(renderAgentStatusIcon('working', DEFAULT_AGENT_STATUS_ICONS, 1)).toBe('🟩');
    expect(renderAgentStatusIcon('needs-you')).toBe('🙋');
    expect(renderAgentStatusIcon('blocked')).toBe('🟡');
    expect(renderAgentStatusIcon('stalled')).toBe('⏸');
    expect(renderAgentStatusIcon('idle')).toBe('💤');
    expect(renderAgentStatusIcon('failed')).toBe('🔴');
    expect(renderAgentStatusIcon('offline')).toBe('⚫');
  });

  test('parses federation.yaml agents.statusIcons overrides and ignores unknown keys with warning', () => {
    const yaml = `
agents:
  statusIcons:
    working: ["⚡", "✨"]
    needs-you: "✋"
    idle: "🌙"
    bogus-extra-key: "🔥"
`;
    const res = parseFederationStatusIconsYaml(yaml);
    expect(res.warnings.length).toBe(1);
    expect(res.warnings[0]).toContain('bogus-extra-key');
    expect(renderAgentStatusIcon('working', res.icons, 0)).toBe('⚡');
    expect(renderAgentStatusIcon('working', res.icons, 1)).toBe('✨');
    expect(renderAgentStatusIcon('needs-you', res.icons, 0)).toBe('✋');
    expect(renderAgentStatusIcon('idle', res.icons, 0)).toBe('🌙');
    // Unoverridden keys stay on defaults
    expect(renderAgentStatusIcon('blocked', res.icons, 0)).toBe('🟡');
    expect(renderAgentStatusIcon('offline', res.icons, 0)).toBe('⚫');
  });

  test('uses ONE shared lightweight blink timer across many subscribers and disposes cleanly', () => {
    let started = 0;
    let stopped = 0;
    const clock = new SharedBlinkClock(600, () => { // 출처: ELS-AGENT-STATUS-ICONS-CUSTOM single blink timer
      started += 1;
      return () => { stopped += 1; };
    });
    const seenA: number[] = [];
    const seenB: number[] = [];
    const unsubA = clock.subscribe((p) => seenA.push(p), true);
    const unsubB = clock.subscribe((p) => seenB.push(p), true);
    expect(clock.activeTimerCount()).toBe(1);
    expect(started).toBe(1);

    clock.advance();
    clock.advance();
    expect(seenA).toEqual([1, 0]);
    expect(seenB).toEqual([1, 0]);
    expect(clock.phaseAt(0)).toBe(0);
    expect(clock.phaseAt(600)).toBe(1);

    unsubA();
    expect(clock.activeTimerCount()).toBe(1);
    unsubB();
    expect(clock.activeTimerCount()).toBe(0);
    expect(stopped).toBe(1);
    clock.dispose();
  });

  test('maps structured seat states and reachability to the 7 fixed status keys', () => {
    expect(agentStatusFromSeatState('WORKING', true)).toBe('working');
    expect(agentStatusFromSeatState('WAITING_APPROVAL', true)).toBe('needs-you');
    expect(agentStatusFromSeatState('BLOCKED', true)).toBe('blocked');
    expect(agentStatusFromSeatState('STALLED', true)).toBe('stalled');
    expect(agentStatusFromSeatState('IDLE', true)).toBe('idle');
    expect(agentStatusFromSeatState('FAILED', true)).toBe('failed');
    expect(agentStatusFromSeatState('WORKING', false)).toBe('offline');
    expect(resolveAgentStatusIcons({ working: '' }).warnings.length).toBe(1);
  });
});
