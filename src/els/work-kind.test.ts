import { describe, expect, test } from 'bun:test';
import {
  AGENT_WORK_KINDS,
  classifyAgentWorkKind,
  formatAgentWorkRow,
  WORK_KIND_META,
} from './work-kind.js';

describe('ELS-AGENT-WORK-KIND fixed 8-item vocabulary & structured classification', () => {
  test('declares exact 8 fixed work kinds with expected emojis', () => {
    expect(AGENT_WORK_KINDS).toEqual([
      'build',
      'test',
      'review',
      'land',
      'release',
      'docs',
      'research',
      'coordinate',
    ]);
    expect(WORK_KIND_META.build.icon).toBe('💻');
    expect(WORK_KIND_META.test.icon).toBe('🧪');
    expect(WORK_KIND_META.review.icon).toBe('🔍');
    expect(WORK_KIND_META.land.icon).toBe('🛬');
    expect(WORK_KIND_META.release.icon).toBe('🚀');
    expect(WORK_KIND_META.docs.icon).toBe('📝');
    expect(WORK_KIND_META.research.icon).toBe('🔬');
    expect(WORK_KIND_META.coordinate.icon).toBe('🧭');
  });

  test('classifies strictly from structured signals (claimKind > seatRole, never command strings)', () => {
    expect(classifyAgentWorkKind({ claimKind: 'feature', seatRole: 'hand' })).toBe('build');
    expect(classifyAgentWorkKind({ claimKind: 'qa', seatRole: 'hand' })).toBe('test');
    expect(classifyAgentWorkKind({ claimKind: 'audit', seatRole: 'hand' })).toBe('review');
    expect(classifyAgentWorkKind({ claimKind: 'merge', seatRole: 'hand' })).toBe('land');
    expect(classifyAgentWorkKind({ claimKind: 'ship', seatRole: 'coordinator' })).toBe('release');
    expect(classifyAgentWorkKind({ claimKind: 'docs', seatRole: 'hand' })).toBe('docs');
    expect(classifyAgentWorkKind({ claimKind: 'research', seatRole: 'hand' })).toBe('research');
    expect(classifyAgentWorkKind({ seatRole: 'coordinator' })).toBe('coordinate');
    expect(classifyAgentWorkKind({ seatRole: 'train-manager' })).toBe('land');
    expect(classifyAgentWorkKind({ seatRole: 'hand' })).toBe('build');
    expect(classifyAgentWorkKind({})).toBeNull();
    expect(classifyAgentWorkKind({ claimKind: 'bun test --watch' })).toBeNull();
  });

  test('formats agents row as status + workKind + name + currentCell', () => {
    expect(
      formatAgentWorkRow({
        statusIcon: '🟢',
        workKind: 'build',
        name: 'HAND-1',
        currentCell: 'ELS-AGENT-WORK-KIND',
      }),
    ).toBe('🟢 💻 HAND-1 · ELS-AGENT-WORK-KIND');

    expect(
      formatAgentWorkRow({
        statusIcon: '💤',
        workKind: 'coordinate',
        name: 'OP',
      }),
    ).toBe('💤 🧭 OP');
  });
});
