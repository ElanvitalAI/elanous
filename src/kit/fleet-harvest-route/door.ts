// FLEET-HARVEST-ROUTE-1 — the route door for harvesters that are not TypeScript (the OP shell harvester). One JSON line out.
//   bun src/kit/fleet-harvest-route/door.ts claim --state <root> --pr <n> --head <sha> --by shell|fleet
//   bun src/kit/fleet-harvest-route/door.ts row   --state <root> --pr <n> --head <sha> --by shell --event ready|repair|pregate|landed [--dwell-min <m>]
//   bun src/kit/fleet-harvest-route/door.ts kpi   --state <root> [--hours <h>]
// No dependency outside node: and Bun (runs from the read-only latest checkout, which has no node_modules).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendHarvestRow, claimHarvest, dailySummaries, harvestPaths, parseHarvestRoutePolicy, promotionVerdict, readHarvestRows, summarizeHarvest, type Harvester } from './index.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const POLICY = join(REPO, 'graphs', 'policies', 'fleet-harvest-route.yaml');

function arg(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

export function runDoor(argv: readonly string[], now = Date.now()): { code: number; out: unknown } {
  const [cmd] = argv;
  const state = arg(argv, 'state');
  if (!state) return { code: 2, out: { error: '--state <root> is required' } };
  const policy = parseHarvestRoutePolicy(Bun.YAML.parse(readFileSync(POLICY, 'utf8')));
  const paths = harvestPaths(state, policy);
  const by = arg(argv, 'by') as Harvester | undefined;
  const pr = Number(arg(argv, 'pr'));
  const head = arg(argv, 'head')?.toLowerCase();
  if (cmd === 'claim' || cmd === 'row') {
    if (by !== 'shell' && by !== 'fleet') return { code: 2, out: { error: '--by shell|fleet is required' } };
    if (!Number.isSafeInteger(pr) || pr <= 0) return { code: 2, out: { error: '--pr <number> is required' } };
    if (!head || !/^[0-9a-f]{40}$/.test(head)) return { code: 2, out: { error: '--head <full sha> is required' } };
  }
  if (cmd === 'claim') {
    return { code: 0, out: claimHarvest(paths, { pr, head: head!, by: by! }, now, policy) };
  }
  if (cmd === 'row') {
    const event = arg(argv, 'event');
    if (!event || !/^[a-z-]+$/.test(event)) return { code: 2, out: { error: '--event <name> is required' } };
    const dwell = arg(argv, 'dwell-min');
    const row = { at: new Date(now).toISOString(), event, harvester: by!, pr, head, ...(dwell === undefined ? {} : { dwellMin: Number(dwell) }) };
    appendHarvestRow(paths, row);
    return { code: 0, out: row };
  }
  if (cmd === 'kpi') {
    // the window summary ⊕ the promotion gate over daily summaries (window_days strict + retire_after days of the safety-net phase)
    const rows = readHarvestRows(paths);
    const hours = Number(arg(argv, 'hours') ?? policy.promotion.windowDays * 24);
    const days = dailySummaries(rows, now, policy.promotion.windowDays * 2 + policy.promotion.retireAfterZeroSafetyNetDays, policy);
    return { code: 0, out: { ...summarizeHarvest(rows, now - hours * 3_600_000, now + 1, policy.fleetTtlMin), promotion: promotionVerdict(days, policy) } };
  }
  return { code: 2, out: { error: `unknown command ${cmd ?? '(none)'} — claim · row · kpi` } };
}

if (import.meta.main) {
  const r = runDoor(process.argv.slice(2));
  console.log(JSON.stringify(r.out));
  process.exit(r.code);
}
