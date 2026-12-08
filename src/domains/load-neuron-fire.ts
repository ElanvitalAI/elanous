/** Guardian load-neuron entry point. Policy and the action ladder remain in the
 * guardian plugin YAML; integration, persistence and effects belong to kit/fire. */
import { guardianDef } from '../guardian-agent/def.js';
import { runFire, type FirePorts, type FireTickResult } from '../kit/fire/index.js';

export function runLoadNeuronFire(ports: FirePorts): FireTickResult {
  const spec = guardianDef().subs.find(sub => sub.id === 'neuron')?.fire;
  if (!spec) throw new Error('guardian neuron fire policy is missing or invalid');
  return runFire(spec, ports);
}
