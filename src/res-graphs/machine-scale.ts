import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withFileLockSync } from '../storage/file-lock.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import type { HostFact, ResourceFacts } from '../kit/resource-facts/types.js';
import { effectiveTags, loadHostTagSchema } from '../kit/resource-facts/host-tags.js';
import { executeMachine, type MachineDoors } from './machine-lifecycle.js';
import { expansionDoors } from './machine-live.js';
import { hoursLeftInMonth, loadFleet, paceUsd, type SpotDeps, type SpotFacts, type StageSlots } from './spot-workers.js';
import { loadVmAutoscalePolicy } from './vm-autoscale.js';

export interface ScalePorts {
  stateRoot: string;
  world(): Pick<ResourceFacts, 'hosts' | 'retiredHosts'>;
  doors?(name: string, roles: HostFact['roles']): MachineDoors;
}
export function freeName(provider: string, occupied: Set<string>) {
  let n = 1;
  while (occupied.has(provider + n)) n++;
  return provider + n;
}

/** Facts publish a durable request; the independent lifecycle trigger performs slow enrollment. */
export function queueScale(root: string, slots: StageSlots, facts: SpotFacts) {
  const dir = join(root, 'machine-lifecycle');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'scale-request.json'), tmp = file + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify({ slots, facts }));
  renameSync(tmp, file);
}
export async function consumeScale(d: SpotDeps) {
  if (!d.machineScale) return;
  const file = join(d.machineScale.stateRoot, 'machine-lifecycle/scale-request.json');
  if (!existsSync(file)) return;
  const { slots, facts } = JSON.parse(readFileSync(file, 'utf8')) as { slots: StageSlots; facts: SpotFacts };
  const age = +d.now - Date.parse(facts.at);
  if (!Number.isFinite(age) || age < 0 || age > d.policy.launchWhen.maxFactAgeMin * 60_000) return;
  // Let pending spot supply satisfy this demand before considering paid fixed capacity.
  if (loadFleet(d.root).workers.some(w => w.market === 'spot' && ['launching', 'joining', 'onboarding'].includes(w.state))) return;
  const consumed = file + '.consumed';
  if (existsSync(consumed) && Date.parse(readFileSync(consumed, 'utf8')) >= Date.parse(facts.at)) return;
  await scaleTick(d, d.machineScale, slots, facts);
  withFileLockSync(consumed + '.lock', () => {
    if (existsSync(consumed) && Date.parse(readFileSync(consumed, 'utf8')) >= Date.parse(facts.at)) return;
    const tmp = consumed + '.' + process.pid + '.tmp';
    writeFileSync(tmp, facts.at); renameSync(tmp, consumed);
  });
}

// Stage slots already subtract placed leases and load. Only queued work competes for the remaining room.
export async function scaleTick(d: SpotDeps, ports: ScalePorts, slots: StageSlots, facts: SpotFacts) {
  const root = ports.stateRoot, dir = join(root, 'machine-lifecycle');
  const file = join(dir, 'scale-out.json'), claim = file + '.pending';
  const world = ports.world(), hosts = world.hosts;
  const rows = (['gate', 'test-shard'] as const).map(role => {
    const row = slots?.stages?.[role === 'gate' ? 'test' : 'land'];
    const age = row?.signalAgeMin ?? 0;
    // The open subset stops at the current slot target. roomAll includes every eligible ready host.
    const room = row?.lane?.roomAll;
    const queued = row?.queueDepth ?? 0;
    const gap = room !== undefined && Number.isSafeInteger(room) && room >= 0 && Number.isSafeInteger(queued) && !row?.localUnknown && row?.blocked !== 'no-signal'
      && age >= 0 && age <= d.policy.launchWhen.maxFactAgeMin ? queued - room : 0;
    return { role, queued, room, gap };
  }).sort((a, b) => b.gap - a.gap);
  const demand = rows[0]!;
  const reason = { ...demand, hold: '' };
  const roles = [demand.role];
  const fleet = loadFleet(d.root);
  const offer = [...d.policy.offers, ...d.policy.replaceOffers].find(o => o.market === 'on-demand' && o.imageFamily);
  const occupied = new Set([...hosts, ...(world.retiredHosts ?? []), ...fleet.workers].map(h => h.host));
  const name = offer ? freeName(offer.provider, occupied) : '';
  const tags = effectiveTags(['billing:ondemand', ...(offer ? ['cloud:' + offer.provider] : []), ...d.policy.onboard.registerTags], roles, loadHostTagSchema());
  const doors = ports.doors?.(name, roles) ?? expansionDoors(d, offer, name, roles, tags, () => ports.world().hosts);
  mkdirSync(dir, { recursive: true });
  let claimed = false;
  const bound = (key: string) => opsNumber('machine-lifecycle.yaml#' + key, root);
  try { await executeMachine(root, '', reason, doors, () => {
    if (demand.gap <= 0 && !existsSync(file)) return 'keep';
    try { writeFileSync(claim, facts.at, { flag: 'wx' }); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      reason.hold = 'pending';
      return 'keep';
    }
    claimed = true;
    const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    let denial = '', launched = false;
    if (demand.gap > 0) {
      try {
        const { budget } = loadVmAutoscalePolicy();
        const cooldown = bound('cooldown_min') * 60_000;
        const pace = offer && paceUsd({ ...facts, hoursLeft: hoursLeftInMonth(d.now) }, fleet, offer.maxHourlyUsd);
        const capped = rows.some(({ role }) => tags.includes('role:' + role)
          && hosts.filter(h => h.paid && !h.preemptible && h.roles.includes(role)).length >= bound('max_fixed_' + role.replace('-', '_')));
        if (demand.gap >= bound('demand_threshold')) {
          if (!offer) denial = 'missing golden offer';
          else if (capped) denial = 'fixed VM cap';
          else if (pace == null || !Number.isFinite(pace) || pace >= budget.monthlyKrw / budget.krwPerUsd) denial = 'monthly budget';
          else if (state.at && !(d.now.getTime() - Date.parse(state.at) >= cooldown)) reason.hold = 'cooldown';
          else launched = true;
        } else reason.hold = 'below threshold';
      } catch { denial = 'missing scale-out bounds'; launched = false; }
    }
    if (denial) reason.hold = denial;
    if (denial && denial !== state.denial) doors.escalate(denial);
    if (launched || denial !== state.denial) {
      writeFileSync(file + '.tmp', JSON.stringify({ at: launched ? facts.at : state.at, denial }));
      renameSync(file + '.tmp', file);
    }
    return launched ? 'scale-out' : 'keep';
  }); } finally { if (claimed) unlinkSync(claim); }
}
