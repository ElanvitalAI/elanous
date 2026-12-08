import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLoadNeuronFirePolicy } from './load-neuron-fire-policy.js';

const source = readFileSync(new URL('./load-neuron-fire-policy.yaml', import.meta.url), 'utf8');
function withPolicy<T>(yaml: string, run: (path: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'load-neuron-policy-'));
  try {
    const path = join(dir, 'policy.yaml');
    writeFileSync(path, yaml);
    return run(path);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('loads and validates the complete firing policy from YAML without operational defaults', () => {
  expect(loadLoadNeuronFirePolicy()).toEqual({
    signals: { timeout: { weight: 2, half_life_minutes: 10 }, rejection_spike: { weight: 3, half_life_minutes: 10 } },
    domain_thresholds: { host: 4, gate: 4, supply: 4 },
    refractory_minutes: 5, recovery_check_minutes: 5,
    action_ladder: ['reassign_and_degrade_host', 'reduce_input', 'expand_local_then_budgeted_vm', 'escalate_to_op_on_failure'],
  });
});

test('loads changed values from the provided file', () => {
  withPolicy(source.replace('weight: 2', 'weight: 7').replace('recovery_check_minutes: 5', 'recovery_check_minutes: 12'), path => {
    const policy = loadLoadNeuronFirePolicy(path);
    expect(policy.signals.timeout.weight).toBe(7);
    expect(policy.recovery_check_minutes).toBe(12);
  });
});

test('rejects missing fields and invalid numbers with field names', () => {
  for (const [yaml, field] of [
    [source.replace('    weight: 2\n', ''), 'signals.timeout.weight'],
    [source.replace('    weight: 3\n', ''), 'signals.rejection_spike.weight'],
    [source.replace('    half_life_minutes: 10\n', ''), 'signals.timeout.half_life_minutes'],
    [source.replace('    weight: 3\n    half_life_minutes: 10\n', '    weight: 3\n'), 'signals.rejection_spike.half_life_minutes'],
    [source.replace('  host: 4\n', ''), 'domain_thresholds.host'],
    [source.replace('  gate: 4\n', ''), 'domain_thresholds.gate'],
    [source.replace('  supply: 4\n', ''), 'domain_thresholds.supply'],
    [source.replace('refractory_minutes: 5\n', ''), 'refractory_minutes'],
    [source.replace('recovery_check_minutes: 5\n', ''), 'recovery_check_minutes'],
    [source.replace('    half_life_minutes: 10', '    half_life_minutes: 0'), 'signals.timeout.half_life_minutes'],
    [source.replace('  gate: 4', '  gate: .inf'), 'domain_thresholds.gate'],
    [source.replace('recovery_check_minutes: 5', 'recovery_check_minutes: -1'), 'recovery_check_minutes'],
  ]) withPolicy(yaml, path => expect(() => loadLoadNeuronFirePolicy(path)).toThrow(field));
});

test('policy check entrypoint reports YAML values and rejects missing fields', () => {
  const check = (path: string) => Bun.spawnSync([process.execPath, fileURLToPath(new URL('./load-neuron-fire-policy.ts', import.meta.url)), path]);
  const changed = source.replace('weight: 2', 'weight: 7').replace('weight: 3', 'weight: 8')
    .replaceAll('half_life_minutes: 10', 'half_life_minutes: 13')
    .replace('host: 4', 'host: 9').replace('gate: 4', 'gate: 10').replace('supply: 4', 'supply: 11')
    .replace('refractory_minutes: 5', 'refractory_minutes: 6').replace('recovery_check_minutes: 5', 'recovery_check_minutes: 12');
  withPolicy(changed, path => {
    const result = check(path);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toEqual({
      signals: { timeout: { weight: 7, half_life_minutes: 13 }, rejection_spike: { weight: 8, half_life_minutes: 13 } },
      domain_thresholds: { host: 9, gate: 10, supply: 11 }, refractory_minutes: 6, recovery_check_minutes: 12,
      action_ladder: ['reassign_and_degrade_host', 'reduce_input', 'expand_local_then_budgeted_vm', 'escalate_to_op_on_failure'],
    });
  });
  for (const [yaml, field] of [
    [changed.replace('    weight: 7\n', ''), 'signals.timeout.weight'],
    [changed.replace('    weight: 8\n', ''), 'signals.rejection_spike.weight'],
    [changed.replace('    half_life_minutes: 13\n', ''), 'signals.timeout.half_life_minutes'],
    [changed.replace('  gate: 10\n', ''), 'domain_thresholds.gate'],
    [changed.replace('recovery_check_minutes: 12\n', ''), 'recovery_check_minutes'],
    [changed.replace('  - reassign_and_degrade_host\n  - reduce_input', '  - reduce_input\n  - reassign_and_degrade_host'), 'action_ladder'],
  ]) withPolicy(yaml, path => {
    const result = check(path);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(field);
    expect(result.stdout.toString()).toBe('');
  });
});

test('rejects a reordered or incomplete action ladder', () => {
  for (const yaml of [
    source.replace('  - reassign_and_degrade_host\n  - reduce_input', '  - reduce_input\n  - reassign_and_degrade_host'),
    source.replace('  - escalate_to_op_on_failure\n', ''),
  ]) withPolicy(yaml, path => expect(() => loadLoadNeuronFirePolicy(path)).toThrow('action_ladder'));
});
