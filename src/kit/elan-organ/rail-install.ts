import { raise, resolve, type IncidentIo } from '../incident/index.js';
import { liveIncidentIo, msgStoreMail } from '../incident/live.js';
import { loadLiaisonMap } from '../liaison/index.js';
import { installLag } from '../pipeline-check/install-lag.js';
import { landingPolicy } from '../../loops/rail-landing-policy.js';
import { lastRailEnd } from '../stage-ledger/rail-last-end.js';
import { loadActDoors, runActDoor, type ActPort } from './act-doors.js';
import type { CoordinatorObservation } from './coordinator-observe.js';

export const lagKey = 'rail-install-lag';
export function railStage() {
  const map = loadLiaisonMap();
  const stage = map?.kpiTree.stages.find(s => s.stage === 'rail-install');
  if (!stage || !stage.want || !('at_most' in stage.want) || typeof stage.want.at_most !== 'number')
    throw new Error('Missing rail-install KPI or limit');
  return { owner: stage.owner, coordinator: map?.actors.get(stage.owner)?.up, limit: stage.want.at_most, kpi: stage.kpi };
}

export interface RailProbe {
  repo: string; installed: string; io: IncidentIo; limit?: number;
}

function spacingHold(stateRoot: string, now: Date): string | null {
  try {
    const spacing = landingPolicy(stateRoot).spacing_min;
    const ended = lastRailEnd(stateRoot);
    if (ended === null) return null;
    const due = ended + spacing * 60_000;
    if (ended > +now || +now > due) return null;
    return `Install ended at ${new Date(ended).toISOString()}; next due ${new Date(due).toISOString()}`;
  } catch { return null; }
}

export function checkRailInstall(obs: CoordinatorObservation, stateRoot: string, now: Date,
  port: ActPort | false, probe?: RailProbe): CoordinatorObservation {
  const stage = railStage();
  if (!obs.organ || ![stage.owner, stage.coordinator].includes(obs.organ.toUpperCase())) return obs;
  const lag = installLag(+now, probe?.repo, probe?.installed);
  const kpi = { ...obs.kpi, opsInstallLagMin: lag };
  const limit = probe?.limit ?? stage.limit;
  const by = stage.owner;
  if (lag === null) return { ...obs, kpi, why: obs.why + ' · Install lag unavailable' };
  const io = port && (probe?.io ?? liveIncidentIo(stateRoot, msgStoreMail(by)));
  if (lag <= limit) {
    if (io) resolve(io, lagKey, { by, why: 'Install lag within limit' }, now);
    return { ...obs, kpi };
  }
  const detail = `${stage.kpi} ${lag} > ${limit}`;
  const breaches = [...obs.breaches, detail];
  let why = obs.why + ' · ' + detail;
  let railRequested = false;
  if (port) {
    try {
      if (!io) throw new Error('Missing incident policy');
      const r = raise(io, { key: lagKey, owner: by, by, severity: 'P1', actionRequired: true, detail }, now);
      if (r.outcome === 'refused') why += ' · ' + r.error;
      const hold = spacingHold(stateRoot, now);
      if (hold) return { ...obs, outcome: 'breach', railRequested, why: why + ' · ' + hold, breaches, kpi: { ...kpi, breaches: breaches.length } };
      const door = loadActDoors(obs.organ).find(d => d.id === 'rail-now');
      if (!door) throw new Error('Missing rail-now authority');
      const act = runActDoor({ stateRoot, organ: obs.organ, now, door, port,
        // No minutes here: the same request must read the same, or every new one starts the retries from one again.
        items: [{ id: stage.kpi, version: 'rail.now', why: `${stage.kpi} over ${limit}` }] });
      railRequested = act.acted[0]?.ok === true;
      why += railRequested ? ' · Requested rail.now' : ' · ' + (act.acted[0]?.why ?? 'Rail request capped or busy');
    } catch (e) { why += ' · Rail repair failed: ' + String(e); }
  }
  return { ...obs, outcome: 'breach', railRequested, why, breaches, kpi: { ...kpi, breaches: breaches.length } };
}
