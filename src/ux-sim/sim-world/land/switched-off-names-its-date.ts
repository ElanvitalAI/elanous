import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkNoShadow } from '../../../../scripts/ratchets/no-shadow-stage.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SWITCHED-OFF-NAMES-ITS-DATE', title: 'Expired exceptions warn without blocking landing',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'expired-policy');
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    mkdirSync(join(root, 'graphs/ops'), { recursive: true });
    writeFileSync(join(root, 'graphs/ops/a.yaml'), 'mode: shadow\nreason: rollout\nactivate_at: "2026-12-24T00:00:00Z"\ncanary: alpha\n');
    writeFileSync(join(root, 'graphs/policies/no-shadow-stage.yaml'), 'exceptions:\n  - { path: graphs/ops/a.yaml, reason: rollout, expires: 2026-12-13 }\n');
    const result = checkNoShadow(root, new Date('2026-12-23T00:00:00Z'));
    ctx.recorder.event('expired-policy', { ...result });
    if (!result.ok || result.refused.length !== 0) return simWorldFailure('expired exception blocked landing');
    if (JSON.stringify(result.stale) !== JSON.stringify(['graphs/ops/a.yaml · exception expired 2026-12-13 (rollout) — go live or renew with a reason'])) return simWorldFailure('expired exception was not reported once');
    for (const [i, value] of ['live: 0', 'enabled: false', 'share: 0', 'only: none', 'dry_run: true', 'mode: shadow'].entries()) {
      const path = join(root, `graphs/ops/test-${i}.yaml`);
      writeFileSync(path, `${value}\n`);
      const missing = checkNoShadow(root, new Date('2026-12-23T00:00:00Z'));
      if (missing.ok || !missing.refused.some(line => line.includes(`test-${i}.yaml`))) return simWorldFailure(`${value} without a plan was accepted`);
      writeFileSync(path, `${value}\nreason: rollout\nactivate_at: "2026-12-24T00:00:00Z"\ncanary: sample-host\n`);
      const planned = checkNoShadow(root, new Date('2026-12-23T00:00:00Z'));
      if (!planned.ok) return simWorldFailure(`${value} with a plan was refused`);
    }
    const late = checkNoShadow(root, new Date('2026-12-25T00:00:00Z'));
    if (!late.ok || !late.stale.includes('graphs/ops/test-0.yaml · live: 0 · activation overdue 2026-12-24T00:00:00Z')) return simWorldFailure('overdue activation was not reported without blocking');
    return { ok: true };
  },
}];
