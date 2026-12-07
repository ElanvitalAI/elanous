import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export function watchPromisePolicy() {
  const raw = parse(readFileSync(new URL('../../../graphs/policies/watch-promise.yaml', import.meta.url), 'utf8'));
  if (raw?.version !== 1 || typeof raw.patrol_cron !== 'string' || !raw.patrol_cron.trim()) {
    throw new Error('Invalid watch-promise policy version or patrol_cron');
  }
  const integer = (value: unknown, field: string, min: number, max = Number.MAX_SAFE_INTEGER): number => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
      throw new Error(`Invalid watch-promise policy field: ${field}`);
    }
    return value;
  };
  const quiet = raw.quiet_hours;
  if (typeof quiet?.time_zone !== 'string') throw new Error('Missing watch-promise quiet-hours time zone');
  const clock = new Intl.DateTimeFormat('en', { timeZone: quiet.time_zone, hour: 'numeric', hourCycle: 'h23' });
  const start = integer(quiet.start_hour, 'start_hour', 0, 23);
  const end = integer(quiet.end_hour, 'end_hour', 0, 23);
  return {
    cron: raw.patrol_cron as string,
    minEvery: integer(raw.min_every_minutes, 'min_every_minutes', 1),
    maxLifetime: integer(raw.max_lifetime_minutes, 'max_lifetime_minutes', 1),
    maxActive: integer(raw.max_active_per_owner, 'max_active_per_owner', 1),
    maxObservations: integer(raw.max_observations_per_watch, 'max_observations_per_watch', 1),
    timeoutMs: integer(raw.probe_timeout_ms, 'probe_timeout_ms', 1),
    isQuiet(at: Date): boolean {
      const hour = Number(clock.format(at));
      return start <= end ? hour >= start && hour < end : hour >= start || hour < end;
    },
  };
}
