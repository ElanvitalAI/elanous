import { expect, test } from 'bun:test';
import { gradeDisplay, gradeFromAudience, publicGradeOption } from './grade.js';

test('only recorded audience answers become card grades', () => {
  expect(['self', 'link', 'members', 'public'].map(gradeFromAudience)).toEqual(['private', 'link', 'members', 'public']);
  expect(gradeFromAudience(undefined)).toBeUndefined();
  expect(gradeFromAudience('other')).toBeUndefined();
  for (const grade of ['private', 'link', 'members', 'public'] as const) {
    expect(gradeDisplay(grade).label).toBeTruthy();
    expect(gradeDisplay(grade).icon).toBeTruthy();
    expect(gradeDisplay(grade).who).toBeTruthy();
  }
});

test('public option fails closed unless both authoritative checks allow it', () => {
  expect(publicGradeOption(undefined, undefined).enabled).toBe(false);
  expect(publicGradeOption({ allowed: false, reason: 'plan' }, { allowed: true })).toEqual({ enabled: false, reason: 'plan' });
  expect(publicGradeOption({ allowed: true }, { allowed: false, reason: 'rules' })).toEqual({ enabled: false, reason: 'rules' });
  expect(publicGradeOption({ allowed: true }, { allowed: true })).toEqual({ enabled: true });
});
