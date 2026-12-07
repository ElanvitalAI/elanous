import { describe, expect, test } from 'bun:test';
import { SEAT_STATES } from '../agent-events/protocol.js';
import { wordOfSeatState } from './status-vocab.js';
import {
  AGENT_STATUS_ICON_SET_NAMES,
  AGENT_STATUS_ICON_SETS,
  AGENT_STATUS_KEY_OF_WORD,
  agentStatusFromSeatState,
  AGENT_STATUS_KEYS,
  DEFAULT_AGENT_STATUS_ICONS,
  parseFederationStatusIconsYaml,
  renderAgentStatusIcon,
  resolveAgentStatusIconSet,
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
    expect(res.warnings[0]).toContain('federation.yaml:7'); // file:line on the unknown key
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

  test('judges each status once through the single canonical status-vocab word table', () => {
    expect(AGENT_STATUS_KEY_OF_WORD).toEqual({
      working: 'working',
      blocked: 'blocked',
      stalled: 'stalled',
      idle: 'idle',
      done: 'idle',
      failed: 'failed',
      unknown: 'offline',
      exited: 'idle',
    });
    // Every seat state flows through wordOfSeatState + the one bridge; the approval wait is the
    // single documented split status-vocab folds into 'blocked'.
    for (const state of SEAT_STATES) {
      if (state === 'WAITING_APPROVAL') continue;
      expect(agentStatusFromSeatState(state, true)).toBe(AGENT_STATUS_KEY_OF_WORD[wordOfSeatState(state)]);
    }
    expect(agentStatusFromSeatState('WAITING_APPROVAL', true)).toBe('needs-you');
  });

  test('three built-in icon sets (dots · activity · faces) cover all 7 keys with set glyphs', () => {
    expect(AGENT_STATUS_ICON_SET_NAMES).toEqual(['dots', 'activity', 'faces']);
    for (const name of AGENT_STATUS_ICON_SET_NAMES) {
      expect(Object.keys(AGENT_STATUS_ICON_SETS[name]).sort()).toEqual([...AGENT_STATUS_KEYS].sort());
    }
    const dots = resolveAgentStatusIconSet('dots');
    expect(dots.set).toBe('dots');
    expect(renderAgentStatusIcon('idle', dots.table, 0)).toBe('⚪');
    expect(renderAgentStatusIcon('stalled', dots.table, 0)).toBe('🟤');
    expect(renderAgentStatusIcon('needs-you', dots.table, 0)).toBe('🔵');
    const activity = resolveAgentStatusIconSet('activity');
    expect(activity.set).toBe('activity');
    expect(renderAgentStatusIcon('blocked', activity.table, 0)).toBe('🛑');
    expect(renderAgentStatusIcon('offline', activity.table, 0)).toBe('📴');
    expect(renderAgentStatusIcon('working', activity.table, 0)).toBe('⏳');
    expect(renderAgentStatusIcon('working', activity.table, 1)).toBe('⌛'); // working still blinks in every set
    const faces = resolveAgentStatusIconSet('faces');
    expect(faces.set).toBe('faces');
    expect(renderAgentStatusIcon('idle', faces.table, 0)).toBe('😴');
    expect(renderAgentStatusIcon('failed', faces.table, 0)).toBe('😵');
    const unknown = resolveAgentStatusIconSet('neon');
    expect(unknown.set).toBe('default');
    expect(unknown.warning).toContain('unknown statusIconSet "neon"');
    expect(unknown.warning).toContain('dots, activity, faces');
  });

  test('federation.yaml agents.statusIconSet selects a built-in set; per-key overrides still win', () => {
    const yaml = [
      'agents:',
      '  statusIconSet: dots',
      '  statusIcons:',
      '    working: ["⚡", "✨"]',
    ].join('\n') + '\n';
    const res = parseFederationStatusIconsYaml(yaml);
    expect(res.set).toBe('dots');
    expect(res.warnings.length).toBe(0);
    expect(renderAgentStatusIcon('idle', res.icons, 0)).toBe('⚪'); // set glyph for an unoverridden key
    expect(renderAgentStatusIcon('stalled', res.icons, 0)).toBe('🟤');
    expect(renderAgentStatusIcon('working', res.icons, 0)).toBe('⚡'); // override beats the set
    expect(renderAgentStatusIcon('working', res.icons, 1)).toBe('✨');
  });

  test('unknown statusIcons keys and unknown sets warn in English naming federation.yaml:line', () => {
    const yaml = [
      'agents:',
      '  statusIconSet: neon',
      '  statusIcons:',
      '    bogus-key: "🔥"',
      '    idle: 12',
    ].join('\n') + '\n';
    const res = parseFederationStatusIconsYaml(yaml);
    expect(res.set).toBe('default');
    expect(res.warnings.length).toBe(3);
    expect(res.warnings[0]).toContain('unknown statusIconSet "neon" — built-in sets: dots, activity, faces');
    expect(res.warnings[0]).toContain('federation.yaml:2');
    expect(res.warnings[1]).toContain('unknown statusIcons key "bogus-key"');
    expect(res.warnings[1]).toContain('federation.yaml:4');
    expect(res.warnings[2]).toContain('invalid statusIcons value for "idle"');
    expect(res.warnings[2]).toContain('federation.yaml:5');
    expect(renderAgentStatusIcon('idle', res.icons, 0)).toBe('💤'); // defaults survive the warnings
  });
});
