import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export type LoadAction = 'reassign_and_degrade_host' | 'reduce_input' | 'expand_local_then_budgeted_vm' | 'escalate_to_op_on_failure';
export interface LoadNeuronFirePolicy {
  signals: Record<'timeout' | 'rejection_spike', { weight: number; half_life_minutes: number }>;
  domain_thresholds: Record<'host' | 'gate' | 'supply', number>;
  refractory_minutes: number;
  recovery_check_minutes: number;
  action_ladder: LoadAction[];
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${path}: expected a mapping`);
  return value as Record<string, unknown>;
}

function positive(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`${path}: expected a finite positive number`);
  return value;
}

/** Reads the actual policy file; no operational values are supplied by the loader. */
export function loadLoadNeuronFirePolicy(path: string | URL = new URL('./load-neuron-fire-policy.yaml', import.meta.url)): LoadNeuronFirePolicy {
  const doc = object(parse(readFileSync(path, 'utf8')), 'policy');
  const signals = object(doc.signals, 'signals');
  const signal = (name: 'timeout' | 'rejection_spike') => {
    const value = object(signals[name], `signals.${name}`);
    return {
      weight: positive(value.weight, `signals.${name}.weight`),
      half_life_minutes: positive(value.half_life_minutes, `signals.${name}.half_life_minutes`),
    };
  };
  const thresholds = object(doc.domain_thresholds, 'domain_thresholds');
  const ladder = doc.action_ladder;
  if (!Array.isArray(ladder) || ladder.length !== 4 ||
      ladder[0] !== 'reassign_and_degrade_host' || ladder[1] !== 'reduce_input' ||
      ladder[2] !== 'expand_local_then_budgeted_vm' || ladder[3] !== 'escalate_to_op_on_failure') {
    throw new Error('action_ladder: expected reassignment, input reduction, local then budgeted VM expansion, and failure escalation in order');
  }
  return {
    signals: { timeout: signal('timeout'), rejection_spike: signal('rejection_spike') },
    domain_thresholds: {
      host: positive(thresholds.host, 'domain_thresholds.host'),
      gate: positive(thresholds.gate, 'domain_thresholds.gate'),
      supply: positive(thresholds.supply, 'domain_thresholds.supply'),
    },
    refractory_minutes: positive(doc.refractory_minutes, 'refractory_minutes'),
    recovery_check_minutes: positive(doc.recovery_check_minutes, 'recovery_check_minutes'),
    action_ladder: ladder as LoadAction[],
  };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(loadLoadNeuronFirePolicy(process.argv[2])));
  } catch (error) {
    console.error(`load-neuron-fire policy invalid: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
