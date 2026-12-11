import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadPolicy, readPerception } from '../../../kit/signal-receptors/index.js';
import { evaluatePerceptionFreshness } from '../../../perception/freshness-contract.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PERCEPTION-FRESHNESS-CONTRACT',
  title: 'Fresh perception proceeds; stale or missing perception holds the decision',
  async run(ctx) {
    const root = ctx.universeRoot;
    const cli = await simCli(['--config-dir', root, 'where'], { stateRoot: root, configRoot: root });
    if (cli.exitCode !== 0 || cli.stateRoot !== root) return { ok: false, reason: 'test universe isolation failed', diff: JSON.stringify(cli) };
    const policy = loadPolicy(resolve(import.meta.dir, '../../../../graphs/policies/signal-receptors.yaml'));
    const receptor = policy.receptors[0]!;
    const now = new Date('2026-12-11T12:00:00.000Z');
    const ledger = join(root, policy.ledger);
    mkdirSync(dirname(ledger), { recursive: true });
    const read = (at: string) => {
      writeFileSync(ledger, JSON.stringify({ t: 'run', at, receptor: receptor.id, ok: true, credits: 0, items: 0, fresh: 0, errors: [] }) + '\n');
      return readPerception({ stateRoot: root, policy, route: receptor.routes[0]!, now }).freshness.find(row => row.receptor === receptor.id);
    };
    const fresh = read('2026-12-11T11:59:00.000Z');
    const stale = read('2026-12-10T12:00:00.000Z');
    const invalid = read('invalid');
    const judgment = evaluatePerceptionFreshness({ observedAt: 'invalid', now, maxAgeMin: receptor.freshness_slo_min ?? policy.defaults.freshness_slo_min });
    ctx.recorder.event('perception.freshness', { fresh, stale, invalid, judgment });
    return fresh?.lastOkAt === '2026-12-11T11:59:00.000Z' && fresh.ageMin === 1 && fresh.stale === false
      && stale?.stale === true && invalid?.stale === true && invalid.ageMin === null
      && judgment.reason === 'perception-stale' && judgment.nextAction === 'refresh observation before deciding'
      ? { ok: true } : { ok: false, reason: 'perception-freshness', diff: JSON.stringify({ fresh, stale, invalid, judgment }) };
  },
}];
