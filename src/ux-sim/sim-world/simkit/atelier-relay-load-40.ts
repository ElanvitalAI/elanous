import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import rawPolicy from '../../../../graphs/policies/compute-grant.yaml';
import { ClassBundles } from '../../../kit/compute-grant/class-bundle.js';
import { GrantFiles } from '../../../kit/compute-grant/files.js';
import type { LlmKeysClient, ProviderKeyInfo } from '../../../kit/compute-grant/llm-keys.js';
import { makeLlmRelay, type LlmRelayAudit } from '../../../kit/compute-grant/llm-relay.js';
import { holdMicros, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { higgsfieldAdapter, meshyAdapter } from '../../../kit/compute-grant/providers.js';
import { makeGrantRelay, REFUSAL_TEXT, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadHiggsfieldPolicy } from '../../../kit/higgsfield/auth.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const SCENE_ID = 'ATELIER-RELAY-LOAD-40';
export const SEAT_COUNT = 40;
export const ATTEMPT_DEVICES = SEAT_COUNT + 1;
const RELAY_ORIGIN = 'https://relay.test';
export const MEDIA_ORIGIN = 'https://media.test';
export const JOB_3D = 'image-to-3d-meshy';
export const JOB_VIDEO = 'image-to-video-higgsfield';
const CLASS_PEER = '203.0.113.40';
export const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const MESHY_KEY = 'synthetic-meshy-instructor-credential';
const HIGGSFIELD_KEY = 'synthetic-higgsfield-instructor-credential';

const policy = parseGrantPolicy(rawPolicy);
const higgsfieldPolicy = loadHiggsfieldPolicy();
const hold3d = holdMicros(policy.jobs[JOB_3D]!);
const holdVideo = holdMicros(policy.jobs[JOB_VIDEO]!);

export function seededRandom(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function pause(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

export function percentile(samples: readonly number[], p: number): number {
  if (!samples.length) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx]!.toFixed(3));
}

// Per-request async context prevents other concurrently running providers from being
// subtracted from this request's elapsed time. Values are wall-clock estimates.
class HandlingTimer {
  private readonly context = new AsyncLocalStorage<{ external: number }>();
  readonly samples: number[] = [];
  async request<T>(fn: () => Promise<T>): Promise<T> {
    const clock = { external: 0 };
    const start = performance.now();
    try { return await this.context.run(clock, fn); }
    finally { this.samples.push(Math.max(0, performance.now() - start - clock.external)); }
  }
  async external<T>(fn: () => Promise<T>): Promise<T> {
    const clock = this.context.getStore();
    const start = performance.now();
    try { return await fn(); }
    finally { if (clock) clock.external += performance.now() - start; }
  }
}

export type RelayCallKind = 'redeem' | 'run' | 'file';

export interface LatencySummary {
  samples: number;
  p50: number;
  p95: number;
  max: number;
}

export function summarizeLatency(samples: readonly number[]): LatencySummary {
  return {
    samples: samples.length,
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    max: percentile(samples, 100),
  };
}

export interface RelayLoad40WorldOptions {
  root: string;
  random?: () => number;
  jitterMs?: number;
  holdFirst3d?: boolean;
  inject429?: boolean;
  peer?: (request: Request) => string | null;
  payloadPadBytes?: number;
  handlingTimer?: HandlingTimer;
}

export interface RelayLoad40World {
  store: GrantStore;
  files: GrantFiles;
  relay: ReturnType<typeof makeGrantRelay>;
  policy: typeof policy;
  higgsfieldPolicy: typeof higgsfieldPolicy;
  classCode: string;
  primaryGrantId: string;
  meshyGrantId: string;
  videoGrantId: string;
  llmBudget: number;
  meshyBudget: number;
  videoBudget: number;
  hold3d: number;
  holdVideo: number;
  audit: GrantAuditRow[];
  llmAudit: LlmRelayAudit[];
  mediaPayloads: Map<string, Uint8Array>;
  busyEntered: { promise: Promise<void>; resolve: () => void };
  busyRelease: { promise: Promise<void>; resolve: () => void };
  secrets: readonly string[];
  pngBytes: Buffer;
}

export function createRelayLoad40World(opts: RelayLoad40WorldOptions): RelayLoad40World {
  const random = opts.random ?? seededRandom(1);
  const jitterMs = opts.jitterMs ?? 3;
  const jitter = () => (jitterMs > 0 ? 1 + Math.floor(random() * jitterMs) : 0);
  const holdFirst3d = opts.holdFirst3d ?? true;
  const inject429 = opts.inject429 ?? true;
  const payloadPadBytes = opts.payloadPadBytes ?? 0;
  const external = <T>(fn: () => Promise<T>): Promise<T> => opts.handlingTimer ? opts.handlingTimer.external(fn) : fn();

  const dbPath = join(opts.root, 'grants.db');
  const dbArtifacts = ['', '-wal', '-shm'].map((suffix) => `${dbPath}${suffix}`);
  const existedBefore = new Set(dbArtifacts.filter((filePath) => existsSync(filePath)));
  let store: GrantStore | undefined;
  try {
    store = new GrantStore(dbPath);
    const rateLimitTarget = `seat-${Math.floor(random() * SEAT_COUNT)}`;
    const audit: GrantAuditRow[] = [];
  const llmAudit: LlmRelayAudit[] = [];

  const llmSpec = policy.llmKeys['openrouter-relay']!;
  const llmBudget = llmSpec.maxPerSeatMicros * SEAT_COUNT;
  const meshyPerSeat = hold3d * 2;
  const meshyBudget = hold3d * (SEAT_COUNT + 1);
  const videoPerSeat = holdVideo * 2;
  const videoBudget = holdVideo * (SEAT_COUNT + 1);
  const expiresAt = '2099-01-01T00:00:00.000Z';

  const primary = store.createGrant({
    label: 'NURION Class',
    provider: 'openrouter-relay',
    secretRef: llmSpec.managementSecret,
    budgetMicros: llmBudget,
    perSeatMicros: llmSpec.maxPerSeatMicros,
    expiresAt,
    allow: [],
    runsPerHour: policy.defaults.runsPerSeatPerHour,
    concurrent: policy.defaults.concurrentPerSeat,
    keyPrefix: llmSpec.keyNamePrefix,
    workspace: llmSpec.workspace,
  });
  const bundles = new ClassBundles(store);
  const classCode = bundles.share(
    primary,
    SEAT_COUNT,
    [
      { provider: 'meshy', secretRef: 'MESHY_CLASS_API_KEY', allow: [JOB_3D], perSeatMicros: meshyPerSeat },
      { provider: 'higgsfield', secretRef: 'HIGGSFIELD_CLASS_API_KEY', allow: [JOB_VIDEO], perSeatMicros: videoPerSeat },
    ],
    policy.defaults,
  );
  const [meshyMember, videoMember] = bundles.members(classCode);
  if (!meshyMember || !videoMember) throw new Error('class bundle did not create 3D and video grants');
  // Set exact budgets: 41 holds each so 40 concurrent runs leave room to prove concurrent_per_seat (busy),
  // max_runs_per_seat (seat-cap-reached), and an exact budget-edge race (budget-exhausted).
  store.db.query('UPDATE compute_grants SET budget_micros = ? WHERE id = ?').run(meshyBudget, meshyMember.grant_id);
  store.db.query('UPDATE compute_grants SET budget_micros = ? WHERE id = ?').run(videoBudget, videoMember.grant_id);

  const mintedKeys = new Map<string, ProviderKeyInfo>();
  const llmKeysClient: LlmKeysClient = {
    async create(key) { return external(async () => {
      await pause(jitter());
      const seq = mintedKeys.size + 1;
      const hash = `synthetic-or-hash-${seq}`;
      const secret = `sk-or-synthetic-${seq}`;
      mintedKeys.set(hash, { ...key, hash, disabled: false, usageUsd: 0 });
      return { hash, key: secret };
    }); },
    async list() { return [...mintedKeys.values()]; },
    async get(hash) { return mintedKeys.get(hash) ?? null; },
    async disable(hash) { const item = mintedKeys.get(hash); if (item) item.disabled = true; },
    async enable(hash) { const item = mintedKeys.get(hash); if (item) item.disabled = false; },
  };

  const llm = makeLlmRelay({
    store,
    policy: () => policy,
    llmKeysFor: async () => llmKeysClient,
    record: (row) => llmAudit.push(row),
    fetch: async () => external(async () => {
      await pause(jitter());
      return Response.json({ data: [{ b64_json: PNG_B64 }], usage: { cost: 0.04 } });
    }),
  });

  const mediaPayloads = new Map<string, Uint8Array>();
  let meshySeq = 0;
  const busyEntered = Promise.withResolvers<void>();
  const busyRelease = Promise.withResolvers<void>();
  let busyHeld = false;

  const meshy = meshyAdapter({
    maxConcurrent: SEAT_COUNT + 4,
    sleep: async () => {},
    fetch: async (url, init) => external(async () => {
      const path = new URL(url).pathname;
      if (init.method === 'POST' && path === '/openapi/v1/image-to-3d') {
        if (holdFirst3d && !busyHeld) {
          busyHeld = true;
          busyEntered.resolve();
          await busyRelease.promise;
        } else {
          await pause(jitter());
        }
        const seq = ++meshySeq;
        const taskId = `meshy-task-${String(seq).padStart(4, '0')}`;
        const modelUrl = `${MEDIA_ORIGIN}/glb/${taskId}.glb`;
        const pad = payloadPadBytes > 0 ? Buffer.alloc(payloadPadBytes, (seq % 251) + 1) : Buffer.alloc(0);
        mediaPayloads.set(modelUrl, Buffer.concat([Buffer.from('glTF\x02\x00\x00\x00'), Buffer.from(taskId), pad]));
        return Response.json({ result: taskId });
      }
      const taskId = path.split('/').pop() ?? '';
      return Response.json({
        id: taskId,
        status: 'SUCCEEDED',
        model_urls: { glb: `${MEDIA_ORIGIN}/glb/${taskId}.glb` },
        thumbnail_url: `${MEDIA_ORIGIN}/thumb/${taskId}.png`,
      });
    }),
  });

  let videoSeq = 0;
  let injected429 = false;
  const higgsfield = higgsfieldAdapter({
    fetch: async (url, init) => external(async () => {
      const path = new URL(url).pathname;
      await pause(jitter());
      if (path === higgsfieldPolicy.uploadPath) {
        return Response.json({ upload_url: `${MEDIA_ORIGIN}/upload`, public_url: `${MEDIA_ORIGIN}/photo` });
      }
      if (path === '/upload') return new Response(null, { status: 200 });
      if (path === higgsfieldPolicy.seatVideo.path) {
        const body = JSON.parse(String(init.body ?? '{}')) as { prompt?: string };
        if (inject429 && !injected429 && body.prompt?.includes(rateLimitTarget)) {
          injected429 = true;
          return Response.json({ error: 'provider rate limit' }, { status: 429 });
        }
        const seq = ++videoSeq;
        const requestId = `video-req-${String(seq).padStart(4, '0')}`;
        const videoUrl = `${MEDIA_ORIGIN}/mp4/${requestId}.mp4`;
        const pad = payloadPadBytes > 0 ? Buffer.alloc(payloadPadBytes, (seq % 251) + 1) : Buffer.alloc(0);
        mediaPayloads.set(videoUrl, Buffer.concat([Buffer.from(`MP4-SYNTHETIC-${requestId}`), pad]));
        const statusPath = `${higgsfieldPolicy.statusPrefix}${requestId}${higgsfieldPolicy.statusSuffix}`;
        return Response.json({
          status: 'queued',
          request_id: requestId,
          status_url: new URL(statusPath, higgsfieldPolicy.apiBase).href,
        });
      }
      if (path.startsWith(higgsfieldPolicy.statusPrefix) && path.endsWith(higgsfieldPolicy.statusSuffix)) {
        const requestId = path.slice(higgsfieldPolicy.statusPrefix.length, -higgsfieldPolicy.statusSuffix.length);
        return Response.json({ status: 'completed', video: { url: `${MEDIA_ORIGIN}/mp4/${requestId}.mp4` } });
      }
      return new Response(null, { status: 404 });
    }),
  });

  const files = new GrantFiles(store.db, join(opts.root, 'files'), () => policy.files, {
    fetch: async (url) => external(async () => {
      const payload = mediaPayloads.get(url);
      return payload ? new Response(new Uint8Array(payload), { status: 200 }) : new Response(null, { status: 404 });
    }),
  });

  const relay = makeGrantRelay({
    store,
    files,
    llm,
    policy: () => policy,
    adapters: { meshy, higgsfield },
    peer: opts.peer ?? (() => CLASS_PEER),
    keyFor: async (grant) => (grant.provider === 'meshy' ? MESHY_KEY : grant.provider === 'higgsfield' ? HIGGSFIELD_KEY : null),
    record: (row) => audit.push(row),
  });

  return {
    store,
    files,
    relay,
    policy,
    higgsfieldPolicy,
    classCode,
    primaryGrantId: primary.id,
    meshyGrantId: meshyMember.grant_id,
    videoGrantId: videoMember.grant_id,
    llmBudget,
    meshyBudget,
    videoBudget,
    hold3d,
    holdVideo,
    audit,
    llmAudit,
    mediaPayloads,
    busyEntered,
    busyRelease,
    secrets: [MESHY_KEY, HIGGSFIELD_KEY],
    pngBytes: Buffer.from(PNG_B64, 'base64'),
  };
  } catch (err) {
    store?.close();
    for (const filePath of dbArtifacts) {
      if (!existedBefore.has(filePath)) rmSync(filePath, { force: true });
    }
    throw err;
  }
}

interface RedeemedDevice {
  device: number;
  llmToken: string;
  meshyToken: string;
  higgsfieldToken: string;
}

export interface RelayLoad40Options {
  root?: string;
  random?: () => number;
  jitterMs?: number;
  busyProbeTimeoutMs?: number;
  handlingTimer?: HandlingTimer;
  beforePhase2?: (ctx: { store: GrantStore; primaryGrantId: string; meshyGrantId: string; videoGrantId: string }) => void;
}

export interface RelayLoad40Result {
  seatsConfigured: number;
  devicesAttempted: number;
  redeemOk: number;
  redeemRefused: number;
  redeemRefusalCode: string | null;
  redeemRefusalMessage: string | null;
  seatsByGrant: { llm: number; meshy: number; higgsfield: number };
  imageOk: number;
  gen3dOk: number;
  classGen3dOk: number;
  videoOk: number;
  totalRunRequests: number;
  runAuditRows: number;
  llmAuditRows: number;
  refusalsByCode: Record<string, number>;
  budgetMicros: { llm: number; meshy: number; higgsfield: number };
  committedMicros: { llm: number; meshy: number; higgsfield: number };
  overspendMicros: number;
  rateLimitedRetriesOk: number;
  doubleChargeCount: number;
  ownFilesOk: number;
  crossSeatRefused: number;
  crossSeatLeaked: number;
  secretFree: boolean;
  busyProbeFailure: string | null;
  runP95Ms: number;
  runLatencyMs: LatencySummary;
  latencyByKindMs: Record<RelayCallKind, LatencySummary>;
}

export async function runRelayLoad40(opts: RelayLoad40Options = {}): Promise<RelayLoad40Result> {
  const ownedRoot = !opts.root;
  const root = opts.root ?? mkdtempSync(join(tmpdir(), 'atelier-relay-load-40-'));
  const random = opts.random ?? seededRandom(1);
  const busyTimeoutMs = Math.max(
    1,
    Math.trunc(opts.busyProbeTimeoutMs ?? policy.jobs['image-to-3d']?.serverless?.pollMs ?? higgsfieldPolicy.pollIntervalMs),
  );

  const latenciesByKind: Record<RelayCallKind, number[]> = { redeem: [], run: [], file: [] };
  let world: RelayLoad40World | undefined;

  try {
    world = createRelayLoad40World({ root, random, jitterMs: opts.jitterMs, handlingTimer: opts.handlingTimer });
    const {
      store,
      relay,
      classCode,
      primaryGrantId,
      meshyGrantId,
      videoGrantId,
      llmBudget,
      meshyBudget,
      videoBudget,
      audit,
      llmAudit,
      mediaPayloads,
      busyEntered,
      busyRelease,
    } = world;
    const callRelay = async (kind: RelayCallKind, pathOrUrl: string, init?: RequestInit): Promise<Response> => {
      const target = pathOrUrl.startsWith('http') ? pathOrUrl : `${RELAY_ORIGIN}${pathOrUrl}`;
      const started = performance.now();
      const handle = () => relay.handle(new Request(target, init));
      const response = await (opts.handlingTimer ? opts.handlingTimer.request(handle) : handle());
      latenciesByKind[kind].push(performance.now() - started);
      return response;
    };

    // Phase 1: 41 synthetic devices concurrently redeem the single 40-seat class code.
    const deviceOrder = Array.from({ length: ATTEMPT_DEVICES }, (_, i) => i);
    for (let i = deviceOrder.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [deviceOrder[i], deviceOrder[j]] = [deviceOrder[j]!, deviceOrder[i]!];
    }

    const redeemResponses = await Promise.all(
      deviceOrder.map(async (device) => {
        const res = await callRelay('redeem', '/v1/grant/redeem', {
          method: 'POST',
          body: JSON.stringify({
            code: classCode,
            install: `nurion-device-${String(device + 1).padStart(4, '0')}`,
            name: `Student ${device + 1}`,
          }),
        });
        const body = await res.json() as {
          seats?: Array<{ token: string; badge: { provider: string } }>;
          missing?: Array<{ provider: string; code: string }>;
          error?: { code: string; message: string };
        };
        return { device, status: res.status, ok: res.ok, body };
      }),
    );

    const redeemed: RedeemedDevice[] = [];
    const refusalsByCode: Record<string, number> = {};
    const countRefusal = (code: string | undefined) => {
      if (!code) return;
      refusalsByCode[code] = (refusalsByCode[code] ?? 0) + 1;
    };
    let redeemRefused = 0;
    let redeemRefusalCode: string | null = null;
    let redeemRefusalMessage: string | null = null;

    for (const r of redeemResponses) {
      if (r.ok && r.body.seats?.length === 3 && !r.body.missing?.length) {
        const byProvider = new Map(r.body.seats.map((s) => [s.badge.provider, s.token]));
        const llmToken = byProvider.get('openrouter-relay');
        const meshyToken = byProvider.get('meshy');
        const higgsfieldToken = byProvider.get('higgsfield');
        if (llmToken && meshyToken && higgsfieldToken) {
          redeemed.push({ device: r.device, llmToken, meshyToken, higgsfieldToken });
          continue;
        }
      }
      redeemRefused++;
      redeemRefusalCode ??= r.body.error?.code ?? `http-${r.status}`;
      redeemRefusalMessage ??= r.body.error?.message ?? null;
      countRefusal(r.body.error?.code);
    }

    opts.beforePhase2?.({
      store,
      primaryGrantId,
      meshyGrantId,
      videoGrantId,
    });

    // Phase 2: All redeemed seats concurrently run image + 3D + video.
    // While the first 3D run is held in flight, its seat fires a second concurrent 3D run to prove concurrent_per_seat = 1 (busy).
    let totalRunRequests = 0;
    let imageOk = 0;
    let gen3dOk = 0;
    let videoOk = 0;
    let rateLimitedRetriesOk = 0;
    const files3d: Array<{ seat: RedeemedDevice; fileUrl: string; expected: Uint8Array }> = [];
    const filesVideo: Array<{ seat: RedeemedDevice; fileUrl: string; expected: Uint8Array }> = [];

    const runJob = async (token: string, job: string, input: Record<string, unknown>) => {
      totalRunRequests++;
      const res = await callRelay('run', '/v1/grant/run', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ job, input }),
      });
      const body = await res.json() as {
        ok?: boolean;
        output?: { taskId?: string; requestId?: string; fileUrl?: string; modelUrl?: string; videoUrl?: string; format?: string };
        error?: { code: string; message: string };
      };
      return { status: res.status, ok: res.ok, body };
    };

    const all3dSettled = Promise.withResolvers<void>();
    let pending3d = redeemed.length;
    const mark3dSettled = () => {
      pending3d--;
      if (pending3d <= 0) all3dSettled.resolve();
    };
    if (pending3d === 0) all3dSettled.resolve();

    let busyProbeFailure: string | null = null;
    const busyProbe = (async () => {
      if (!redeemed.length) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waitOutcome = await Promise.race([
        busyEntered.promise.then(() => 'entered' as const),
        all3dSettled.promise.then(() => 'all-3d-settled' as const),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), busyTimeoutMs);
        }),
      ]).finally(() => {
        if (timer !== undefined) clearTimeout(timer);
      });
      if (waitOutcome !== 'entered') {
        busyProbeFailure =
          waitOutcome === 'timeout'
            ? `busy-probe-timeout: no 3D request entered provider within ${busyTimeoutMs}ms`
            : 'busy-probe-timeout: all 3D requests finished without entering provider';
        busyRelease.resolve();
        return;
      }
      try {
        // Trigger a second concurrent 3D run on whichever seat currently holds the open 3D hold.
        const openSeatRow = store.db.query<{ seat_id: string }, [string]>(
          `SELECT seat_id FROM compute_grant_ledger h
           WHERE h.grant_id = ? AND h.kind = 'hold'
             AND NOT EXISTS (SELECT 1 FROM compute_grant_ledger s WHERE s.grant_id = h.grant_id AND s.job_ref = h.job_ref AND s.kind = 'settle')
           LIMIT 1`,
        ).get(meshyGrantId);
        const busySeat = redeemed.find((s) => store.seatByToken(s.meshyToken)?.id === openSeatRow?.seat_id) ?? redeemed[0]!;
        const second = await runJob(busySeat.meshyToken, JOB_3D, { image_b64: PNG_B64 });
        if (!second.ok) countRefusal(second.body.error?.code);
      } finally {
        busyRelease.resolve();
      }
    })();

    await Promise.all([
      busyProbe,
      ...redeemed.map(async (seat, idx) => {
        const [imgRes, d3Res, vidRes] = await Promise.all([
          callRelay('run', '/llm/openai/v1/images', {
            method: 'POST',
            headers: { authorization: `Bearer ${seat.llmToken}`, 'content-type': 'application/json' },
            body: JSON.stringify({ prompt: `Pavilion sketch seat-${idx}` }),
          }).then(async (res) => ({
            ok: res.ok,
            body: await res.json() as { data?: Array<{ b64_json?: string }> },
          })),
          runJob(seat.meshyToken, JOB_3D, { image_b64: PNG_B64 }).finally(mark3dSettled),
          (async () => {
            const input = {
              image_b64: PNG_B64,
              prompt: `Tour camera seat-${idx}`,
              seconds: higgsfieldPolicy.seatVideo.defaultSeconds,
            };
            const first = await runJob(seat.higgsfieldToken, JOB_VIDEO, input);
            if (!first.ok && first.status === 429 && first.body.error?.code === 'rate-limited') {
              countRefusal(first.body.error.code);
              const retry = await runJob(seat.higgsfieldToken, JOB_VIDEO, input);
              if (retry.ok) rateLimitedRetriesOk++;
              return retry;
            }
            return first;
          })(),
        ]);

        if (imgRes.ok && imgRes.body.data?.[0]?.b64_json === PNG_B64) imageOk++;
        if (d3Res.ok && d3Res.body.output?.fileUrl && d3Res.body.output?.taskId) {
          gen3dOk++;
          const expected = mediaPayloads.get(`${MEDIA_ORIGIN}/glb/${d3Res.body.output.taskId}.glb`) ?? new Uint8Array();
          files3d.push({ seat, fileUrl: d3Res.body.output.fileUrl, expected });
        } else if (!d3Res.ok) {
          countRefusal(d3Res.body.error?.code);
        }
        if (vidRes.ok && vidRes.body.output?.fileUrl && vidRes.body.output?.requestId) {
          videoOk++;
          const expected = mediaPayloads.get(`${MEDIA_ORIGIN}/mp4/${vidRes.body.output.requestId}.mp4`) ?? new Uint8Array();
          filesVideo.push({ seat, fileUrl: vidRes.body.output.fileUrl, expected });
        } else if (!vidRes.ok) {
          countRefusal(vidRes.body.error?.code);
        }
      }),
    ]);

    const classGen3dOk = gen3dOk;
    // Phase 3: Per-seat video cap (seat-cap-reached) & exact budget edge race on 3D (budget-exhausted).
    if (redeemed.length >= 2) {
      const secondVideo = await runJob(redeemed[0]!.higgsfieldToken, JOB_VIDEO, {
        image_b64: PNG_B64,
        prompt: 'Second video attempt',
        seconds: higgsfieldPolicy.seatVideo.defaultSeconds,
      });
      if (!secondVideo.ok) countRefusal(secondVideo.body.error?.code);

      const budgetRace = await Promise.all([
        runJob(redeemed[0]!.meshyToken, JOB_3D, { image_b64: PNG_B64 }),
        runJob(redeemed[1]!.meshyToken, JOB_3D, { image_b64: PNG_B64 }),
      ]);
      for (const r of budgetRace) {
        if (r.ok) gen3dOk++;
        else countRefusal(r.body.error?.code);
      }
    }

    // Phase 4: Every seat downloads its own 3D & video files and is refused on another seat's files.
    let ownFilesOk = 0;
    let crossSeatRefused = 0;
    let crossSeatLeaked = 0;
    const downloadedChunks: Buffer[] = [];

    const checkFiles = async (entries: Array<{ seat: RedeemedDevice; fileUrl: string; expected: Uint8Array }>, tokenOf: (s: RedeemedDevice) => string) => {
      await Promise.all(
        entries.map(async (entry, idx) => {
          const own = await callRelay('file', entry.fileUrl, { headers: { authorization: `Bearer ${tokenOf(entry.seat)}` } });
          if (own.status === 200) {
            const bytes = Buffer.from(await own.arrayBuffer());
            downloadedChunks.push(bytes);
            if (bytes.equals(Buffer.from(entry.expected))) ownFilesOk++;
          }
          const other = entries[(idx + 1) % entries.length];
          if (other && other !== entry) {
            const cross = await callRelay('file', other.fileUrl, { headers: { authorization: `Bearer ${tokenOf(entry.seat)}` } });
            if (cross.status === 403) crossSeatRefused++;
            else crossSeatLeaked++;
          }
        }),
      );
    };

    await Promise.all([
      checkFiles(files3d, (s) => s.meshyToken),
      checkFiles(filesVideo, (s) => s.higgsfieldToken),
    ]);

    // Check double charge on video runs: each seat must have at most 1 non-zero settled video run.
    const videoChargesBySeat = new Map<string, number>();
    for (const run of store.runs(videoGrantId)) {
      if (run.cost > 0) videoChargesBySeat.set(run.seat_id, (videoChargesBySeat.get(run.seat_id) ?? 0) + 1);
    }
    let doubleChargeCount = 0;
    for (const count of videoChargesBySeat.values()) {
      if (count > 1) doubleChargeCount += count - 1;
    }

    const committedLlm = store.committed(primaryGrantId);
    const committedMeshy = store.committed(meshyGrantId);
    const committedVideo = store.committed(videoGrantId);
    const overspendMicros =
      Math.max(0, committedLlm - llmBudget) +
      Math.max(0, committedMeshy - meshyBudget) +
      Math.max(0, committedVideo - videoBudget);

    const dbDump = store.db.serialize().toString('latin1');
    const auditJson = JSON.stringify({ audit, llmAudit });
    const allTokens = redeemed.flatMap((s) => [s.llmToken, s.meshyToken, s.higgsfieldToken]);
    const secretFree = ![MESHY_KEY, HIGGSFIELD_KEY, ...allTokens].some(
      (secret) => dbDump.includes(secret) || auditJson.includes(secret) || downloadedChunks.some((buf) => buf.includes(secret)),
    );

    const runAuditRows = audit.filter((row) => row.event === 'run').length;
    const latencyByKindMs: Record<RelayCallKind, LatencySummary> = {
      redeem: summarizeLatency(latenciesByKind.redeem),
      run: summarizeLatency(latenciesByKind.run),
      file: summarizeLatency(latenciesByKind.file),
    };

    return {
      seatsConfigured: SEAT_COUNT,
      devicesAttempted: ATTEMPT_DEVICES,
      redeemOk: redeemed.length,
      redeemRefused,
      redeemRefusalCode,
      redeemRefusalMessage,
      seatsByGrant: {
        llm: store.seats(primaryGrantId).length,
        meshy: store.seats(meshyGrantId).length,
        higgsfield: store.seats(videoGrantId).length,
      },
      imageOk,
      gen3dOk,
      classGen3dOk,
      videoOk,
      totalRunRequests,
      runAuditRows,
      llmAuditRows: llmAudit.length,
      refusalsByCode,
      budgetMicros: { llm: llmBudget, meshy: meshyBudget, higgsfield: videoBudget },
      committedMicros: { llm: committedLlm, meshy: committedMeshy, higgsfield: committedVideo },
      overspendMicros,
      rateLimitedRetriesOk,
      doubleChargeCount,
      ownFilesOk,
      crossSeatRefused,
      crossSeatLeaked,
      secretFree,
      busyProbeFailure,
      runP95Ms: latencyByKindMs.run.p95,
      runLatencyMs: latencyByKindMs.run,
      latencyByKindMs,
    };
  } finally {
    world?.store.close();
    if (ownedRoot) rmSync(root, { recursive: true, force: true });
  }
}

export function evaluateRelayLoad40(r: RelayLoad40Result, budgetEdge: string | null = null): SimWorldScenarioOutcome {
  const failures: string[] = [];
  // Keep repeated promises separate so a single product regression identifies both
  // the class contract and the same event driven through the synthetic universe.
  const classCases = [
    { name: '1 Class-code redemption and seat limit', event: [r.redeemOk, r.redeemRefused, r.redeemRefusalCode, r.redeemRefusalMessage], expect: [40, 1, 'seats-full', 'Every seat on this code is taken.'] },
    { name: '2 Concurrent image runs', event: r.imageOk, expect: 40 },
    { name: '3 Concurrent 3D runs', event: r.classGen3dOk, expect: 40 },
    { name: '4 Concurrent single-video runs', event: r.videoOk, expect: 40 },
    // C1.5 / U1.5 require one grant; this workload uses three distinct grants.
    { name: '6 Per-seat caps', event: [r.videoOk, r.refusalsByCode['seat-cap-reached'] ?? 0], expect: [40, 1] },
    { name: '7 Per-seat concurrency', event: [r.classGen3dOk, r.refusalsByCode.busy ?? 0, r.busyProbeFailure], expect: [40, 1, null] },
    { name: '8 Result-file isolation', event: [r.ownFilesOk, r.crossSeatRefused, r.crossSeatLeaked], expect: [80, 80, 0] },
  ];
  const cases = [
    ...classCases.flatMap(({ name, event, expect }) => ['C1.', 'U1.'].map((prefix) => ({ part: `${prefix}${name}`, event, expect }))),
    { part: 'E1.1 Budget edge', event: budgetEdge, expect: null },
    { part: 'E1.2 Second video', event: [r.videoOk, r.refusalsByCode['seat-cap-reached'] ?? 0], expect: [40, 1] },
    { part: 'E1.3 Concurrent runs on one seat', event: [r.classGen3dOk, r.refusalsByCode.busy ?? 0, r.busyProbeFailure], expect: [40, 1, null] },
    { part: 'E1.4 Provider rate limit and retry', event: [r.refusalsByCode['rate-limited'] ?? 0, r.rateLimitedRetriesOk, r.doubleChargeCount], expect: [1, 1, 0] },
    { part: 'E1.5 Cross-seat file access', event: [r.ownFilesOk, r.crossSeatRefused, r.crossSeatLeaked], expect: [80, 80, 0] },
    { part: 'E1.6 Audit rows', event: [r.runAuditRows, r.llmAuditRows], expect: [r.totalRunRequests, 40] },
  ];
  // E1.7 cannot be compared: the shipped relay policy has no p95 bound.
  for (const { part, event, expect } of cases) {
    if (JSON.stringify(event) !== JSON.stringify(expect)) {
      failures.push(`${part}: expected ${JSON.stringify(expect)}, observed ${JSON.stringify(event)}`);
    }
  }
  if (r.busyProbeFailure) failures.push(r.busyProbeFailure);
  if (r.redeemOk !== SEAT_COUNT || r.redeemRefused !== 1) failures.push(`redeem ok=${r.redeemOk} refused=${r.redeemRefused}`);
  if (r.redeemRefusalCode !== 'seats-full' || r.redeemRefusalMessage !== REFUSAL_TEXT['seats-full']) {
    failures.push(`41st refusal=${r.redeemRefusalCode} (${r.redeemRefusalMessage})`);
  }
  if (r.seatsByGrant.llm !== SEAT_COUNT || r.seatsByGrant.meshy !== SEAT_COUNT || r.seatsByGrant.higgsfield !== SEAT_COUNT) {
    failures.push(`seatsByGrant=${JSON.stringify(r.seatsByGrant)}`);
  }
  if (r.imageOk !== SEAT_COUNT || r.gen3dOk !== SEAT_COUNT + 1 || r.videoOk !== SEAT_COUNT) {
    failures.push(`runs image=${r.imageOk} 3d=${r.gen3dOk} video=${r.videoOk}`);
  }
  if (r.overspendMicros !== 0) failures.push(`overspend=${r.overspendMicros}`);
  if (r.committedMicros.meshy !== r.budgetMicros.meshy || r.committedMicros.higgsfield !== SEAT_COUNT * holdVideo) {
    failures.push(`committed=${JSON.stringify(r.committedMicros)} budget=${JSON.stringify(r.budgetMicros)}`);
  }
  if (r.rateLimitedRetriesOk !== 1 || r.doubleChargeCount !== 0) {
    failures.push(`429 retry=${r.rateLimitedRetriesOk} doubleCharge=${r.doubleChargeCount}`);
  }
  if (r.refusalsByCode['seats-full'] !== 1 || r.refusalsByCode.busy !== 1 ||
      r.refusalsByCode['rate-limited'] !== 1 || r.refusalsByCode['seat-cap-reached'] !== 1 ||
      r.refusalsByCode['budget-exhausted'] !== 1) {
    failures.push(`refusals=${JSON.stringify(r.refusalsByCode)}`);
  }
  if (r.runAuditRows !== r.totalRunRequests || r.llmAuditRows !== SEAT_COUNT) {
    failures.push(`audit run=${r.runAuditRows}/${r.totalRunRequests} llm=${r.llmAuditRows}/${SEAT_COUNT}`);
  }
  if (r.ownFilesOk !== SEAT_COUNT * 2 || r.crossSeatRefused !== SEAT_COUNT * 2 || r.crossSeatLeaked !== 0) {
    failures.push(`files own=${r.ownFilesOk} crossRefused=${r.crossSeatRefused} leaked=${r.crossSeatLeaked}`);
  }
  if (!r.secretFree) failures.push('secret-leak');
  const maybe = r as Partial<RelayLoad40Result>;
  const expectedRunSamples = r.totalRunRequests + r.llmAuditRows;
  const expectedFileSamples = r.ownFilesOk + r.crossSeatRefused + r.crossSeatLeaked;
  if (
    maybe.runLatencyMs?.samples !== expectedRunSamples ||
    maybe.latencyByKindMs?.run?.samples !== expectedRunSamples ||
    maybe.latencyByKindMs?.redeem?.samples !== r.devicesAttempted ||
    maybe.latencyByKindMs?.file?.samples !== expectedFileSamples ||
    maybe.runP95Ms !== maybe.runLatencyMs?.p95 ||
    maybe.runP95Ms !== maybe.latencyByKindMs?.run?.p95 ||
    !Number.isFinite(maybe.runP95Ms) ||
    (maybe.runP95Ms ?? -1) < 0
  ) {
    failures.push(`run-latency=${JSON.stringify({ run: maybe.runLatencyMs, byKind: maybe.latencyByKindMs, runP95Ms: maybe.runP95Ms })}`);
  }
  return failures.length === 0
    ? { ok: true }
    : { ok: false, reason: r.busyProbeFailure ? 'busy-probe-timeout' : 'relay-load-40', diff: failures.join('\u2028') };
}

// Independent budget-edge race: the regular class grant intentionally has room for
// an extra hold, so its two-request probe cannot stand in for forty simultaneous holds.
async function runBudgetEdge40(root: string, timing: HandlingTimer): Promise<string | null> {
  const store = new GrantStore(join(root, 'budget-edge.db'));
  try {
    const allowed = 10;
    const budget = hold3d * allowed;
    const grant = store.createGrant({ label: 'Budget edge', provider: 'meshy', secretRef: 'FAKE',
      budgetMicros: budget, perSeatMicros: hold3d, expiresAt: '2099-01-01T00:00:00.000Z',
      allow: [JOB_3D], runsPerHour: policy.defaults.runsPerSeatPerHour, concurrent: 1 });
    let providerCalls = 0;
    const relay = makeGrantRelay({ store, policy: () => policy,
      adapters: { meshy: { id: 'meshy', async run() {
        providerCalls++;
        await timing.external(() => pause(2));
        return { ok: true, output: { taskId: 'fake', format: 'glb' }, seconds: 0.01, costMicros: hold3d };
      } } }, keyFor: async () => 'fake', peer: () => CLASS_PEER });
    const { code } = store.share(grant.id, SEAT_COUNT, null);
    const call = (path: string, body: object, token?: string) => timing.request(() => relay.handle(new Request(`${RELAY_ORIGIN}${path}`, {
      method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : undefined, body: JSON.stringify(body),
    })));
    const seats = await Promise.all(Array.from({ length: SEAT_COUNT }, async (_, i) => {
      const res = await call('/v1/grant/redeem', { code, install: `edge-device-${String(i).padStart(4, '0')}`, name: `Student ${i}` });
      const body = await res.json() as { token?: string };
      return res.ok ? body.token : undefined;
    }));
    const responses = await Promise.all(seats.map(async (token) => {
      if (!token) return { status: 0, code: 'no-seat' };
      const res = await call('/v1/grant/run', { job: JOB_3D, input: { image_b64: PNG_B64 } }, token);
      const body = await res.json() as { error?: { code?: string } };
      return { status: res.status, code: body.error?.code };
    }));
    const ok = responses.filter((r) => r.status === 200).length;
    const refused = responses.filter((r) => r.status === 402 && r.code === 'budget-exhausted').length;
    const committed = store.committed(grant.id);
    if (ok !== allowed || refused !== SEAT_COUNT - allowed || providerCalls !== allowed || committed !== budget) {
      return `E1.1 Budget edge: expected 10 accepted, 30 budget-exhausted, 10 provider calls and committed ${budget}; observed ${ok} accepted, ${refused} budget-exhausted, ${providerCalls} provider calls and committed ${committed}`;
    }
    return null;
  } finally {
    store.close();
  }
}

// Diagnostic only: a single Meshy grant names both media jobs. The outcome is
// recorded, not turned into an expected-failure assertion or a green claim.
async function observeSingleGrant(root: string, timing: HandlingTimer) {
  const store = new GrantStore(join(root, 'single-grant-probe.db'));
  try {
    const grant = store.createGrant({ label: 'Single grant probe', provider: 'meshy', secretRef: 'FAKE',
      budgetMicros: SEAT_COUNT * (hold3d + holdVideo), perSeatMicros: hold3d + holdVideo,
      expiresAt: '2099-01-01T00:00:00.000Z', allow: [JOB_3D, JOB_VIDEO],
      runsPerHour: policy.defaults.runsPerSeatPerHour, concurrent: 1 });
    const fake = { id: 'fake', async run() { return { ok: true, output: { taskId: 'fake', format: 'glb' }, seconds: 0, costMicros: 0 }; } };
    const relay = makeGrantRelay({ store, policy: () => policy, adapters: { meshy: fake, higgsfield: fake },
      keyFor: async () => 'fake', peer: () => CLASS_PEER, record: () => {} });
    const { code } = store.share(grant.id, SEAT_COUNT, null);
    const call = (path: string, body: object, token?: string) => timing.request(() => relay.handle(new Request(`${RELAY_ORIGIN}${path}`, {
      method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : undefined, body: JSON.stringify(body),
    })));
    const tokens = await Promise.all(Array.from({ length: SEAT_COUNT }, async (_, i) => {
      const response = await call('/v1/grant/redeem', { code, install: `single-probe-device-${i}`, name: `Student ${i}` });
      const data = await response.json() as { token?: string };
      return data.token;
    }));
    const workloads = async (job: string) => Promise.all(tokens.map(async (token) => {
      if (!token) return { status: 0, code: 'no-seat' };
      const response = await call('/v1/grant/run', { job, input: { image_b64: PNG_B64, prompt: 'probe', seconds: 4 } }, token);
      const data = await response.json() as { error?: { code?: string } };
      return { status: response.status, code: data.error?.code ?? null };
    }));
    const threeD = await workloads(JOB_3D);
    const video = await workloads(JOB_VIDEO);
    const image = await Promise.all(tokens.map(async token => {
      if (!token) return { status: 0, code: 'no-seat' };
      const response = await call('/llm/openai/v1/images', { prompt: 'probe' }, token);
      const data = await response.json() as { error?: { code?: string } };
      return { status: response.status, code: data.error?.code ?? null };
    }));
    return { grants: 1, seats: tokens.filter(Boolean).length, threeDOk: threeD.filter(x => x.status === 200).length,
      imageOk: image.filter(x => x.status === 200).length, imageErrors: image.reduce<Record<string, number>>((a, x) => { const k = `${x.status}:${x.code}`; a[k] = (a[k] ?? 0) + 1; return a; }, {}),
      videoOk: video.filter(x => x.status === 200).length,
      videoJobNotAllowed: video.filter(x => x.code === 'job-not-allowed').length,
      committedMicros: store.committed(grant.id), budgetMicros: grant.budget_micros };
  } finally { store.close(); }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: SCENE_ID,
    title: '40 concurrent class seats redeem one code and run image, 3D and video without overspending or crossing seats',
    async run(ctx) {
      const timing = new HandlingTimer();
      const root = join(ctx.universeRoot, 'relay-load-40');
      const r = await runRelayLoad40({ root, random: ctx.random, handlingTimer: timing });
      const edge = await runBudgetEdge40(root, timing);
      const singleGrant = await observeSingleGrant(root, timing);
      ctx.recorder.event('grant.relay.load40', { ...r, singleGrant,
        handlingWithoutFakeProviderMs: summarizeLatency(timing.samples) });
      return evaluateRelayLoad40(r, edge);
    },
  },
];
