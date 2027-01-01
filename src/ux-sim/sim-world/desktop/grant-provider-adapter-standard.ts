import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { COMPUTE_GRANT_POLICY_PATH, holdMicros, loadGrantPolicy, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { PROVIDER_VERBS, adapterRequest, higgsfieldAdapter, meshyAdapter, type GrantProviderAdapter, type ProviderKind } from '../../../kit/compute-grant/providers.js';
import { loadHiggsfieldPolicy } from '../../../kit/higgsfield/auth.js';
import { makeGrantRelay, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

const KINDS: readonly ProviderKind[] = ['llm', 'media', 'gpu', 'saas'];

export async function relayVideo(adapter: GrantProviderAdapter, key: string, input: Record<string, unknown>, retry: boolean) {
  const policy = loadGrantPolicy();
  const job = 'image-to-video-higgsfield';
  const video = policy.jobs[job]!;
  const budget = holdMicros(video) * 2; // room for a second run, so only the seat cap stops it
  const store = new GrantStore(':memory:');
  try {
    const grant = store.createGrant({
      label: 'NURION', provider: video.provider, secretRef: 'fixture', allow: [job],
      budgetMicros: budget, perSeatMicros: budget, expiresAt: '2099-01-01T00:00:00Z',
      runsPerHour: policy.defaults.runsPerSeatPerHour, concurrent: policy.defaults.concurrentPerSeat,
    });
    const seat = store.redeem(store.share(grant.id, 1, null).code, 'fixture-install-video', 'NURION');
    if (!seat.ok) throw new Error(seat.refusal);
    const audit: GrantAuditRow[] = [];
    const relay = makeGrantRelay({
      store, policy: () => policy, adapters: { [video.provider]: adapter }, peer: () => 'fixture',
      keyFor: async () => key, record: row => audit.push(row),
    });
    const run = () => relay.handle(new Request(new URL('/v1/grant/run', loadHiggsfieldPolicy().apiBase), {
      method: 'POST', headers: { authorization: 'Bearer ' + seat.token }, body: JSON.stringify({ job, input }),
    }));
    const response = await run();
    const body = await response.json() as { error: { code: string; message: string }; request_id?: string; cost: string };
    const second = retry ? await (await run()).json() as { error?: { code: string } } : undefined;
    return { status: response.status, body, audit, committed: store.committed(grant.id), retryCode: second?.error?.code };
  } finally { store.close(); }
}

export const simWorldScenarios = [{
  id: 'GRANT-PROVIDER-ADAPTER-STANDARD',
  title: 'A grant provider is one YAML adapter with four verbs; OpenRouter and RunPod load through it',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('desktop.check', { name, pass });
      if (!pass) failures.push(name);
    };

    const raw = parseYaml(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8')) as Record<string, unknown>;
    const policy = loadGrantPolicy();
    const adapters = policy.providerAdapters ?? {};
    const declared = raw.provider_adapters as Record<string, Record<string, { method: string; path: string }>>;
    for (const id of ['openrouter', 'runpod']) {
      const adapter = adapters[id];
      check(`${id} loads as an adapter with all four verbs`, !!adapter
        && PROVIDER_VERBS.every((verb) => adapter[verb].method === declared[id][verb].method && adapter[verb].path === declared[id][verb].path));
    }
    check('openrouter key grants keep their policy entry', policy.llmKeys.openrouter?.apiBase === (raw.llm_keys as Record<string, { api_base: string }>).openrouter.api_base);
    const runpodJobs = Object.entries(raw.jobs as Record<string, { provider: string }>).filter(([, job]) => job.provider === 'runpod').map(([id]) => id);
    check('runpod jobs keep their policy entries', runpodJobs.length > 0 && runpodJobs.every((id) => policy.jobs[id]?.provider === 'runpod'));

    const synthetic = parseGrantPolicy({
      ...raw,
      provider_adapters: {
        ...declared,
        ...Object.fromEntries(KINDS.map((kind) => [`synthetic-${kind}`, {
          kind,
          base: `https://${kind}.synthetic.test/v1`,
          issue: { method: 'POST', path: '/grants' },
          relay: { method: 'POST', path: '/grants/{grant}/call' },
          limit: { method: 'PATCH', path: '/grants/{grant}' },
          revoke: { method: 'DELETE', path: '/grants/{grant}' },
        }])),
      },
    });
    for (const kind of KINDS) {
      const adapter = synthetic.providerAdapters?.[`synthetic-${kind}`];
      const calls = adapter ? PROVIDER_VERBS.map((verb) => adapterRequest(adapter, verb, { grant: `g-${ctx.seed}` })) : [];
      ctx.recorder.event('desktop.grant', { kind, calls });
      check(`a synthetic ${kind} grant runs all four verbs from YAML alone`, adapter?.kind === kind && calls.length === 4
        && calls[0].url === `https://${kind}.synthetic.test/v1/grants`
        && calls.slice(1).every((call) => call.url.startsWith(`https://${kind}.synthetic.test/v1/grants/g-${ctx.seed}`)));
    }
    check('openrouter and runpod are unchanged beside the new providers',
      ['openrouter', 'runpod'].every((id) => JSON.stringify(synthetic.providerAdapters?.[id]) === JSON.stringify(adapters[id])));

    for (const verb of PROVIDER_VERBS) {
      const broken: Record<string, unknown> = { ...declared.openrouter };
      delete broken[verb];
      let refusal = '';
      try { parseGrantPolicy({ ...raw, provider_adapters: { broken } }); } catch (error) { refusal = (error as Error).message; }
      check(`an adapter missing ${verb} is refused at load naming ${verb}`, refusal === `provider adapter missing ${verb}`);
    }
    const key = `synthetic-provider-key-${ctx.seed}`;
    const jobRef = `job-${ctx.seed}`;
    const limited = () => Response.json({ message: key }, { status: 429 });
    const mesh = policy.jobs['text-to-3d']!;
    const deadlineMs = mesh.maxSeconds * 1000;
    let clock = 0;
    let creates = 0;
    const refused = await meshyAdapter({
      now: () => clock, sleep: async () => { clock = deadlineMs; },
      fetch: async () => { creates++; return limited(); },
    }).run(mesh, { key, jobRef, deadlineMs, input: { prompt: 'chair' } });
    check('Meshy create 429 expires without a task or charge', creates === 1 && !refused.ok
      && refused.detail === 'rate-limited' && refused.costMicros === 0 && !JSON.stringify(refused).includes(key));

    const api = loadHiggsfieldPolicy();
    const video = policy.jobs['image-to-video-higgsfield']!;
    const status = api.statusPrefix + jobRef + api.statusSuffix;
    const priceMicros = Math.ceil((video.usdPerRun ?? 0) * 1_000_000);
    let submits = 0;
    let polls = 0;
    const adapter = higgsfieldAdapter({
      now: () => 0, sleep: async () => {},
      fetch: async (url, init) => {
        const path = new URL(url).pathname;
        if (path === api.uploadPath) return Response.json({ upload_url: api.apiBase + '/put', public_url: api.apiBase + '/photo' });
        if (init.method === 'PUT') return new Response(null);
        if (path === api.seatVideo.path) {
          submits++;
          return Response.json({ request_id: jobRef, status_url: api.apiBase + status, status: 'queued' });
        }
        if (path !== status) throw new Error('unexpected provider request');
        polls++;
        return limited();
      },
    });
    const input = { image_b64: 'iVBORw0KGgo=', prompt: 'pan', seconds: api.seatVideo.defaultSeconds };
    const accepted = await adapter.run(video, { key, jobRef, deadlineMs: video.maxSeconds * 1000, input });
    check('Higgsfield status 429 polls the same accepted job and settles once at timeout',
      submits === 1 && polls === api.maxPolls && !accepted.ok && accepted.detail === 'poll-timeout'
      && accepted.output.requestId === jobRef && accepted.costMicros === holdMicros(video) && !JSON.stringify(accepted).includes(key));
    check(`accepted timeout price: expected usdPerRun ${priceMicros} micro-USD, observed ${accepted.costMicros}`,
      video.usdPerRun !== null && accepted.costMicros === priceMicros);
    const relayed = await relayVideo(adapter, key, input, true);
    check('relay keeps the timed-out request_id and settles the accepted video once',
      relayed.status === 502 && relayed.body.error.message === 'poll-timeout' && relayed.body.request_id === jobRef
      && relayed.audit[0]?.costMicros === holdMicros(video) && relayed.committed === holdMicros(video)
      && relayed.retryCode === 'seat-cap-reached' && submits === 2);
    const bodyHasKey = JSON.stringify(relayed.body).includes(key);
    const auditHasKey = JSON.stringify(relayed.audit).includes(key);
    check(`relay body key exposure: expected false, observed ${bodyHasKey}`, !bodyHasKey);
    check(`relay audit key exposure: expected false, observed ${auditHasKey}`, !auditHasKey);
    check(`relay audit detail: expected poll-timeout, observed ${relayed.audit[0]?.detail}`, relayed.audit[0]?.detail === 'poll-timeout');
    check(`relay settlement: expected ${priceMicros} micro-USD, observed audit ${relayed.audit[0]?.costMicros} and committed ${relayed.committed}`,
      video.usdPerRun !== null && relayed.audit[0]?.costMicros === priceMicros && relayed.committed === priceMicros);

    let recoverySubmits = 0;
    let recoveryPolls = 0;
    const recovered = await higgsfieldAdapter({
      now: () => 0, sleep: async () => {},
      fetch: async (url, init) => {
        const path = new URL(url).pathname;
        if (path === api.uploadPath) return Response.json({ upload_url: api.apiBase + '/put', public_url: api.apiBase + '/photo' });
        if (init.method === 'PUT') return new Response(null);
        if (path === api.seatVideo.path) {
          recoverySubmits++;
          return Response.json({ request_id: jobRef, status_url: api.apiBase + status, status: 'queued' });
        }
        if (path !== status) throw new Error('unexpected provider request');
        recoveryPolls++;
        return recoveryPolls === 1 ? limited() : Response.json({ status: 'completed', video: { url: api.apiBase + '/movie' } });
      },
    }).run(video, { key, jobRef, deadlineMs: video.maxSeconds * 1000, input });
    check(`status 429 recovery: expected one submit, two polls and success with request id and price ${priceMicros}; observed submits ${recoverySubmits}, polls ${recoveryPolls}, ok ${recovered.ok}, id matches ${recovered.output.requestId === jobRef}, cost ${recovered.costMicros}, key masked ${!JSON.stringify(recovered).includes(key)}`,
      recoverySubmits === 1 && recoveryPolls === 2 && recovered.ok && recovered.output.requestId === jobRef
      && recovered.output.videoUrl === api.apiBase + '/movie' && recovered.costMicros === priceMicros && !JSON.stringify(recovered).includes(key));

    let rejectedSubmits = 0;
    let rejectedPolls = 0;
    const rejected = await higgsfieldAdapter({
      now: () => 0, sleep: async () => {},
      fetch: async (url, init) => {
        const path = new URL(url).pathname;
        if (path === api.uploadPath) return Response.json({ upload_url: api.apiBase + '/put', public_url: api.apiBase + '/photo' });
        if (init.method === 'PUT') return new Response(null);
        if (path === api.seatVideo.path) { rejectedSubmits++; return limited(); }
        rejectedPolls++;
        throw new Error('unexpected provider request');
      },
    }).run(video, { key, jobRef, deadlineMs: video.maxSeconds * 1000, input });
    check(`submit 429: expected one submit, zero polls, rate-limited and zero cost; observed submits ${rejectedSubmits}, polls ${rejectedPolls}, ok ${rejected.ok}, rate-limited ${rejected.detail === 'rate-limited'}, cost ${rejected.costMicros}, key masked ${!JSON.stringify(rejected).includes(key)}`,
      rejectedSubmits === 1 && rejectedPolls === 0 && !rejected.ok && rejected.detail === 'rate-limited'
      && rejected.costMicros === 0 && !JSON.stringify(rejected).includes(key));
    return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0] } : { ok: true };
  },
}] satisfies readonly SimWorldScenario[];
