import { expect, test } from 'bun:test';
import { loadAppRules } from './load.js';
import { decideApp } from './decide.js';

const rules = loadAppRules();
test('booking chooses the native file service and records each deciding rule', () => {
  const input = { audience: 'link', storage: 'records', money: 'no', availability: 'while-on' };
  const out = decideApp(input, rules);
  expect(out).toEqual(decideApp(input, rules));
  expect(out).toMatchObject({ form: 'service-file', sign_in: 'link', database: 'file', step: 'a', queue: false, cache: false, rule_ids: ['signin-link', 'database-file', 'form-records', 'step-native'] });
  expect(out.leave_when).toContain('More than one computer must write, or the app must be open while the computer is off.');
});
test('all known answer combinations remain local and are decided deterministically', () => {
  for (const audience of ['self', 'link', 'public']) for (const storage of ['none', 'records', 'personal', 'sensitive'])
    for (const money of ['no', 'yes']) for (const availability of ['while-on', 'always']) for (const crowd of ['tens', 'thousands', 'burst']) {
      const input = { audience, storage, money, availability, crowd };
      const out = decideApp(input, rules);
      expect(out).toEqual(decideApp(input, rules));
      expect(['a', 'c']).toContain(out.step);
      expect(out.rule_ids).not.toEqual([]);
      expect(out.notice).toBeUndefined();
    }
});
test('unknown or incomplete answers fall back honestly', () => {
  expect(decideApp({}, rules)).toMatchObject({ form: 'one-page', sign_in: 'none', database: 'none', step: 'a', rule_ids: [], notice: 'No rule decided this.' });
  expect(decideApp({ audience: 'unknown' }, rules).notice).toBe('No rule decided this.');
});
test('conflicting fired rules name both IDs', () => {
  const duplicate = { ...rules[0]!, id: 'duplicate' };
  expect(() => decideApp({ audience: 'self', storage: 'none', money: 'no', availability: 'while-on' }, [...rules, duplicate])).toThrow('signin-private and duplicate');
});
