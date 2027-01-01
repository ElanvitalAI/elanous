import type { AppJobScheduler } from '../../app-run/schedule.js';

const json = (body: unknown, status: number) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

export type AppCardJobsService = Pick<AppJobScheduler, 'listJobs' | 'runOnce'>;

export async function handleAppCardJobs(
  req: Request,
  rawAppId: string,
  jobs: AppCardJobsService | undefined,
): Promise<Response> {
  const appId = decodeURIComponent(rawAppId);
  if (req.method === 'POST' && (!jobs || appId === 'page' || appId.startsWith('page:'))) {
    return json({ ok: false, reason: 'not-yet' }, 501);
  }
  if (!jobs) {
    return json({ error: 'jobs-unavailable' }, 503);
  }
  const slug = appId.startsWith('hosted:') ? appId.slice('hosted:'.length) : appId;
  if (req.method === 'GET') {
    try {
      return json({ jobs: jobs.listJobs(slug) }, 200);
    } catch {
      return json({ error: 'jobs-unavailable' }, 503);
    }
  }
  if (req.method === 'POST') {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return json({ error: 'invalid-job-request' }, 400);
    }
    const jobName = body && typeof body === 'object' && !Array.isArray(body) && typeof (body as { jobName?: unknown }).jobName === 'string'
      ? (body as { jobName: string }).jobName.trim()
      : '';
    if (!jobName) {
      return json({ error: 'invalid-job-request' }, 400);
    }
    try {
      const outcome = await jobs.runOnce(slug, jobName);
      if (!outcome.started) {
        const status = outcome.reason === 'job-not-found' ? 404 : 409;
        return json({ ok: false, reason: outcome.reason ?? 'unavailable' }, status);
      }
      return json({ ok: true, run: outcome.run }, 200);
    } catch {
      return json({ error: 'jobs-unavailable' }, 503);
    }
  }
  return json({ error: 'method-not-allowed' }, 405);
}
