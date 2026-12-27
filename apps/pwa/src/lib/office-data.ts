/** User/organization-scoped ports. OFFICE-FANOUT-JOB owns job persistence and execution. */
export interface OfficeDevice {
  id: string;
  health: 'healthy' | 'unhealthy' | 'reserved' | 'unknown';
  readiness: 'ready' | 'blocked' | 'needs-human' | 'unknown';
  currentJob: string | null;
  decisionId?: string;
}
export interface OfficeJob { id: string; state: string }
export interface OfficeSnapshot { devices: OfficeDevice[]; jobs: OfficeJob[]; jobsAvailable: boolean }
export interface OfficeDataSource {
  read(): Promise<OfficeSnapshot>;
  start(sentence: string): Promise<OfficeJob>;
}
export interface OfficeJobsPort {
  list(): Promise<OfficeJob[]>;
  start(sentence: string): Promise<OfficeJob>;
}
/** Existing authenticated ledger API; no invented readiness or job success when the predecessor is absent. */
export function officeDataSource(client: { fetchJson<T>(path: string): Promise<T> }, jobs?: OfficeJobsPort): OfficeDataSource {
  return {
    async read() {
      const ledger = await client.fetchJson<{ hosts: { host: string; state: string; routeHealth?: string }[] }>('/v1/ops/world/hosts');
      return {
        devices: ledger.hosts.filter(row => row.state === 'active').map(row => ({
          id: row.host, health: row.routeHealth === 'healthy' ? 'healthy' as const : row.routeHealth === 'unhealthy' ? 'unhealthy' as const : row.routeHealth === 'reserved' ? 'reserved' as const : 'unknown' as const,
          readiness: 'unknown' as const, currentJob: null,
        })),
        jobs: jobs ? await jobs.list() : [], jobsAvailable: Boolean(jobs),
      };
    },
    async start(sentence) {
      if (!sentence.trim() || !jobs) throw new Error('office-jobs-unavailable');
      return jobs.start(sentence.trim());
    },
  };
}
