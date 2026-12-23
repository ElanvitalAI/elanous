// Strict observation for the verdict KPI. Unlike the desk's best-effort list, one torn job invalidates the observation.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Job } from './index.js';

export function readVerdictJobs(stateRoot: string): Job[] | null {
  try {
    const dir = join(stateRoot, 'gate-desk', 'jobs');
    return readdirSync(dir).filter(f => f.endsWith('.json')).map(f => {
      const j = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Job;
      if (!j || typeof j.key !== 'string' || typeof j.kind !== 'string' || !j.params || typeof j.params !== 'object' ||
          typeof j.status !== 'string' || typeof j.submittedAt !== 'string') throw new Error('invalid desk job');
      return j;
    });
  } catch { return null; }
}
