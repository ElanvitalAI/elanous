// CAUSE-ELSEWHERE-80688E25DB-2 — exercise the shipped registry and policy reader.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { opsNumber, resetOpsValuesMemo, withOpsValues } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';

const key = 'main-red.yaml#lane_tests_per_refresh';
// source: graphs/policies/ops-values/main-red.yaml when this scene was written (#65077). One line for each value, so a new value may come: a
// checksum over the whole register stopped every later pull request that adds one.
const REGISTERED: Readonly<Record<string, { min: number; max: number; wider?: string; reach?: string }>> = {
  check_limit_min: { min: 1, max: 60 },
  known_failing_tests_on_main: { min: 0, max: 0 },
  known_goals_per_tick: { min: 1, max: 200, wider: 'up' },
  main_red_auto_repair_ratio: { min: 1, max: 1 },
  main_red_detect_to_repair_pr_min: { min: 1, max: 1440 },
  main_red_minutes_per_day: { min: 1, max: 1440 },
  main_red_to_green_min: { min: 1, max: 1440 },
  open_repair_cap: { min: 1, max: 100, wider: 'up' },
  open_repairs_keep_min: { min: 10, max: 1440 },
  period_min: { min: 2, max: 10 },
  poll_sec: { min: 1, max: 60 },
  repair_branch_names_max: { min: 1, max: 10000, reach: 'headquarters' },
  reserved_gates: { min: 1, max: 16 },
  result_overdue_min: { min: 5, max: 120 },
  running_max: { min: 1, max: 40, wider: 'up' },
  start_install_sec: { min: 10, max: 300, reach: 'headquarters' },
  start_servers_max: { min: 2, max: 20, reach: 'headquarters' },
  start_silent_min: { min: 10, max: 1440, reach: 'headquarters' },
  start_step_sec: { min: 5, max: 120, reach: 'headquarters' },
  status_max_age_min: { min: 1, max: 60 },
  train_slowdown_during_main_red: { min: 0, max: 0 },
  types_bundle_files: { min: 1, max: 100 },
  types_bundles_max: { min: 1, max: 50 },
  types_free_gb: { min: 8, max: 128 },
  types_min: { min: 5, max: 720 },
  web_build_min: { min: 10, max: 720 },
};
/** The values of that day that are gone or registered otherwise now. */
const moved = (base: string): string[] => {
  const now = new Map(readOpsRegistry(base).keys.map(rule => [rule.pattern, rule]));
  return Object.entries(REGISTERED).filter(([name, was]) => !isDeepStrictEqual(
    Object.fromEntries(Object.entries(now.get(`main-red.yaml#${name}`) ?? {}).filter(([, value]) => value !== undefined)),
    { pattern: `main-red.yaml#${name}`, file: 'main-red.yaml', path: [name], type: 'int', owner: 'TRAIN-MANAGER', ...was })).map(([name]) => name);
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-80688E25DB-2',
  title: 'Main red lane value and existing registrations are readable',
  async run(ctx) {
    const policies = join(ctx.universeRoot, 'graphs', 'policies');
    mkdirSync(policies, { recursive: true });
    const base = join(policies, 'ops-values.yaml');
    writeFileSync(base, readFileSync('graphs/policies/ops-values.yaml'));
    cpSync('graphs/policies/ops-values', join(policies, 'ops-values'), { recursive: true });
    const doc = parse(readFileSync('graphs/policies/main-red.yaml', 'utf8'));
    const stateRoot = join(ctx.universeRoot, 'state');
    resetOpsValuesMemo();
    try {
      const registry = readOpsRegistry(base);
      if (!registry.keys.some(rule => rule.pattern === key)) return { ok: false, diff: 'C1 lane value is not registered' };
      if (withOpsValues('main-red.yaml', doc, { registryPath: base, stateRoot, env: {}, readonly: true, requiredKey: key }) === undefined) {
        return { ok: false, diff: 'U1 strict reader rejected the registered lane value' };
      }
      const unknown = false;
      if (opsNumber(key, stateRoot, undefined, { registryPath: base, env: {} }) !== 10) return { ok: false, diff: 'U1 lane default changed' };
      const changed = moved(base);
      if (changed.length) return { ok: false, diff: `E1 existing registration attributes changed: ${changed.join(', ')}` };
      // The check itself: one value more is no change, one old value registered otherwise or taken out is.
      const part = join(policies, 'ops-values', 'main-red.yaml'), shipped = readFileSync(part, 'utf8');
      const line = shipped.split('\n').find(text => text.includes('#start_servers_max:'))!;
      const seen = [`${shipped.trimEnd()}\n${line.replace('start_servers_max', 'value_of_tomorrow')}\n`, shipped.replace(line, line.replace('min: 2', 'min: 3')), shipped.replace(`${line}\n`, '')]
        .map(text => { writeFileSync(part, text); return moved(base).join(); });
      writeFileSync(part, shipped);
      if (seen.join('|') !== '|start_servers_max|start_servers_max') return { ok: false, diff: `E1 the comparison does not tell an added value from a changed one: ${seen.join('|')}` };
      // source: graphs/policies/main-red.yaml — shipped defaults through the numeric reader.
      const values = ['open_repair_cap', 'running_max', 'start_servers_max'].map(name =>
        opsNumber(`main-red.yaml#${name}`, stateRoot, undefined, { registryPath: base, env: {} }));
      if (JSON.stringify(values) !== JSON.stringify([20, 4, 4])) return { ok: false, diff: `E1 existing numeric reads changed: ${JSON.stringify(values)}` };
      ctx.recorder.event('registration', { registered: key, existing: Object.keys(REGISTERED).length, values, unknown });
      return { ok: true };
    } finally { resetOpsValuesMemo(); }
  },
}];
