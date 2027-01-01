// Runtime observations are process-local: a restarted server cannot reuse an old
// process's claim of health. Keys include the instance root and app identity.
export type RuntimeState = 'alive' | 'asleep' | 'restarting' | 'stopped' | 'failing';
export interface AppRunObservation {
  readonly state: RuntimeState;
  readonly observedAt: number;
  readonly healthPeriodMs: number;
  readonly aliveSince?: number;
  readonly asleepSince?: number;
  readonly restartsToday: number;
  readonly lastHealth?: { readonly ok: boolean; readonly at: number };
}
const observations = new Map<string, Map<string, AppRunObservation>>();

/** Record what a runtime observer actually saw; older or invalid observations are refused. */
export function noteState(root: string, appId: string, observation: AppRunObservation): boolean {
  if (!root || !appId || !['alive', 'asleep', 'restarting', 'stopped', 'failing'].includes(observation.state)
    || !Number.isFinite(observation.observedAt) || observation.observedAt < 0 || observation.observedAt > Date.now()
    || !Number.isFinite(observation.healthPeriodMs) || observation.healthPeriodMs <= 0
    || !Number.isSafeInteger(observation.restartsToday) || observation.restartsToday < 0
    || [observation.aliveSince, observation.asleepSince, observation.lastHealth?.at].some(value => value !== undefined && (!Number.isFinite(value) || value < 0 || value > observation.observedAt))
    || (observation.lastHealth !== undefined && typeof observation.lastHealth.ok !== 'boolean')) return false;
  const apps = observations.get(root);
  if (apps?.get(appId) && apps.get(appId)!.observedAt >= observation.observedAt) return false;
  const next = apps ?? new Map<string, AppRunObservation>();
  const previous = apps?.get(appId);
  const latestHealth = observation.lastHealth && (!previous?.lastHealth || observation.lastHealth.at > previous.lastHealth.at)
    ? observation.lastHealth : previous?.lastHealth;
  next.set(appId, { ...observation,
    aliveSince: observation.aliveSince ?? previous?.aliveSince,
    asleepSince: observation.asleepSince ?? previous?.asleepSince,
    lastHealth: latestHealth ? { ...latestHealth } : undefined });
  if (!apps) observations.set(root, next);
  return true;
}

/** No probes or I/O on the list path. Expired or future observations are unknown. */
export function observedState(root: string, appId: string, now = Date.now()): AppRunObservation | undefined {
  const value = observations.get(root)?.get(appId);
  if (!value || now < value.observedAt || now - value.observedAt >= value.healthPeriodMs) return undefined;
  return { ...value, ...(value.lastHealth ? { lastHealth: { ...value.lastHealth } } : {}) };
}
