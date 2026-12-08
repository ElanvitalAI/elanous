import { expect, test } from 'bun:test';
import { checkArgv, loadProfile } from './profile.js';

test('coordinator matches loop trigger register and preserves path denial', () => {
  const profile = loadProfile('coordinator');
  const allowed = checkArgv(profile, ['eln', 'loop', 'trigger', 'register', 'graphs/triggers/x.yaml'], []);
  expect(allowed.verdict).toBe('allow');
  if (allowed.verdict === 'allow') expect(allowed.unit.id).toBe('trigger-register');
  const legacy = checkArgv(profile, ['eln', 'trigger', 'register', 'graphs/triggers/x.yaml'], []);
  expect(legacy.verdict).toBe('allow');
  if (legacy.verdict === 'allow') expect(legacy.unit.id).toBe('eln');
  const denied = checkArgv(profile, ['eln', 'loop', 'trigger', 'register', '/tmp/t.yaml'], []);
  expect(denied.verdict).toBe('deny');
  if (denied.verdict === 'deny') expect(denied.rules[0]?.id).toBe('exec-door-path');
});
