// The retired doctor's decision and episode machinery, with only its outside effects replaced.
import { decide, draft, type Facts } from '../../kit/bottleneck-doctor/index.js';
import { cycle, ongoingCandidate, verify, type Ports } from '../../kit/bottleneck-doctor/cycle.js';
import { loadDoctor } from '../../kit/bottleneck-doctor/live-policy.js';
import type { ElanSimEvent, World } from './binder.js';

export const BOTTLENECK_DIAGNOSE = 'bottleneck-doctor.diagnose';

export function bindBottleneckDoctor(repoRoot: string, stateRoot: string, world: World, emit: (event: Omit<ElanSimEvent, 'tick'>) => void) {
  const config = loadDoctor(repoRoot);
  const ports: Ports = {
    prescribe: row => { emit({ kind: 'acted', row: 'prescribe', from: 'BOTTLENECK-DOCTOR', to: row.owner, detail: `${row.cause_key} ${row.verify}` }); return row.owner; },
    settle: row => emit({ kind: 'acted', row: 'settle', to: row.owner, detail: `${row.cause_key} ${row.state}` }),
    notice: (_key, to, body) => { emit({ kind: 'mail', from: 'BOTTLENECK-DOCTOR', to, detail: body }); },
  };
  return (now: Date) => {
    const at = now.getTime();
    const facts: Facts = { at, metrics: { ...world.measures }, overloadedHosts: [], throughputAt: now.toISOString(),
      risk: { at: now.toISOString(), schema: 'risk-phase@1', phase: 'front-red', sources: {} } };
    const ranked = decide(facts, config.policy, config.risk, config.targets, config.owners);
    const candidate = ongoingCandidate(stateRoot, ranked.candidates) ?? ranked.candidates[0];
    const report = cycle(stateRoot, facts, candidate, draft(candidate, at, config.policy), config.policy, ports, ranked.nonBinding);
    verify(stateRoot, facts, config.policy, ports);
    return report;
  };
}
