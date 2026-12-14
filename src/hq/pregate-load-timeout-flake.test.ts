import { test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';

test('pregate distinguishes timeout from a code verdict and scales its deadline', () => {
  const code = `
import importlib.util
spec = importlib.util.spec_from_file_location('pregate', 'seat-state/RES/tools/pregate.py')
p = importlib.util.module_from_spec(spec); spec.loader.exec_module(p)
assert p.scaled_timeout(120, 8, 4) == 240
assert p.scaled_timeout(120, 0, 4) == 120
assert p.red_receipt_rerunnable({'failure': 'PREGATE_TIMEOUT_rules', 'steps': [{'exit': 124}], 'rawSha256': {'rules.raw': 'hash'}})
assert not p.red_receipt_rerunnable({'failure': 'rules_RED', 'steps': [{'exit': 1}]})
`;
  const r = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
});
