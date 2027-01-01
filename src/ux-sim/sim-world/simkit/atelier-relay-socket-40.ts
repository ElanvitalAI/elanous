import { legacyPowerShell, spawnWindowsPowerShell } from '../../../platform/win-powershell-child.cjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readSeats, redeemCode, runGen3dOnSeat, runImageOnSeat, runVideoOnSeat } from '../../../kit/compute-grant/client.js';
import { REFUSAL_TEXT } from '../../../kit/compute-grant/relay.js';
import { serveGrantRelay } from '../../../kit/compute-grant/relay-peer.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';
import {
  ATTEMPT_DEVICES,
  createRelayLoad40World,
  JOB_3D,
  JOB_VIDEO,
  SEAT_COUNT,
  seededRandom,
  summarizeLatency,
  type LatencySummary,
  type RelayCallKind,
} from './atelier-relay-load-40.js';

const SCENE_ID = 'ATELIER-RELAY-SOCKET-40';
const STREAM_PAD_BYTES = 16 * 1024; // not-policy: deterministic payload padding so HTTP streaming transfers multiple chunks
export const WIN32_HANDLE_COUNT_TIMEOUT_MS = 5_000; // not-policy: local PowerShell HandleCount probe safety bound inside sim-world scene
const PACK_POLICY_URL = new URL('../../worlds/packs/simkit/atelier-relay-socket-40.yaml', import.meta.url);

export interface RelaySocket40Policy {
  readonly maxFdDelta: number;
  readonly seeds: readonly number[];
}

export function loadRelaySocket40Policy(): RelaySocket40Policy {
  const raw = parseYaml(readFileSync(PACK_POLICY_URL, 'utf8')) as {
    policy?: { max_fd_delta?: unknown; seeds?: unknown };
  } | null;
  const rawMaxFdDelta = raw?.policy?.max_fd_delta;
  if (typeof rawMaxFdDelta !== 'number' || !Number.isInteger(rawMaxFdDelta) || rawMaxFdDelta < 0) {
    throw new Error(`atelier-relay-socket-40 policy: max_fd_delta must be a non-negative integer, got ${String(rawMaxFdDelta)}`);
  }
  const rawSeeds = raw?.policy?.seeds;
  if (
    !Array.isArray(rawSeeds) ||
    rawSeeds.length === 0 ||
    !rawSeeds.every((s): s is number => typeof s === 'number' && Number.isInteger(s) && s >= 1)
  ) {
    throw new Error('atelier-relay-socket-40 policy: seeds must be a non-empty list of positive integers');
  }
  return {
    maxFdDelta: Math.min(rawMaxFdDelta, SEAT_COUNT),
    seeds: Object.freeze([...rawSeeds]),
  };
}

const SOCKET40_POLICY = loadRelaySocket40Policy();

export function classifyFdDelta(
  fdBefore: number | null,
  fdAfterStop: number | null,
  fdDelta: number | null,
  maxFdDelta: number = SOCKET40_POLICY.maxFdDelta,
): { readonly verdict: 'pass' | 'fd-leak' | 'unmeasured'; readonly failure: string | null } {
  if (fdBefore === null || fdAfterStop === null || fdDelta === null || !Number.isFinite(fdDelta)) {
    return { verdict: 'unmeasured', failure: 'fd-unmeasured' };
  }
  if (fdDelta > maxFdDelta) {
    return { verdict: 'fd-leak', failure: `fd-leak: delta=${fdDelta} limit=${maxFdDelta}` };
  }
  return { verdict: 'pass', failure: null };
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export interface CountOpenFdsDeps {
  readonly platform?: NodeJS.Platform;
  readonly pid?: number;
  readonly timeoutMs?: number;
  /** where SystemRoot comes from — PowerShell is called by its absolute path so a session whose PATH lacks it (ssh · services) still measures */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly execFileSync?: (
    file: string,
    args: readonly string[],
    options: { encoding: 'utf8'; windowsHide: boolean; timeout: number },
  ) => string;
  readonly readdirSync?: (path: string) => string[];
}

export function countOpenFds(deps: CountOpenFdsDeps = {}): number | null {
  const platform = deps.platform ?? process.platform;
  if (platform === 'win32') {
    const pid = deps.pid ?? process.pid;
    if (!Number.isInteger(pid) || pid <= 0) return null;
    const rawTimeoutMs = deps.timeoutMs ?? WIN32_HANDLE_COUNT_TIMEOUT_MS;
    const timeout = Number.isFinite(rawTimeoutMs) && rawTimeoutMs > 0
      ? Math.floor(rawTimeoutMs)
      : WIN32_HANDLE_COUNT_TIMEOUT_MS;
    const args = ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).HandleCount`];
    const parent = deps.env ?? process.env;
    try {
      const out = spawnWindowsPowerShell((file, argv, env) => {
        const options = { encoding: 'utf8' as const, windowsHide: true, timeout, env };
        return deps.execFileSync ? deps.execFileSync(file, argv, options) : execFileSync(file, argv, options);
      }, args, parent, legacyPowerShell(parent));
      const trimmed = out.trim();
      if (!/^\d+$/.test(trimmed)) return null;
      const count = Number(trimmed);
      return Number.isSafeInteger(count) ? count : null;
    } catch {
      return null;
    }
  }
  const readDir = deps.readdirSync ?? readdirSync;
  for (const dir of ['/proc/self/fd', '/dev/fd']) {
    try {
      return readDir(dir).length;
    } catch {
      /* platform does not expose this fd dir */
    }
  }
  return null;
}

function probeTcpListening(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const done = (listening: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(listening);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function settlePendingRequests(server: ReturnType<typeof serveGrantRelay>, maxMs: number): Promise<number> {
  const deadline = Date.now() + maxMs;
  while (server.pendingRequests > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return server.pendingRequests;
}

export interface RelaySocket40Options {
  root?: string;
  random?: () => number;
  jitterMs?: number;
  createWorld?: typeof createRelayLoad40World;
  /** Test-only injection hook invoked after fdBefore and before fdAfterStop (unused by scene/CLI paths).
   *  May return a cleanup callback run immediately after fdAfterStop is measured. */
  beforeFdAfterStop?: () => void | (() => void) | Promise<void | (() => void)>;
  /** Test-only injection hook for FD/handle measurement (defaults to countOpenFds). */
  countFds?: () => number | null;
}

export interface RelaySocket40Result {
  seatsConfigured: number;
  devicesAttempted: number;
  redeemOk: number;
  redeemRefused: number;
  redeemRefusalStatus: number | null;
  redeemRefusalCode: string | null;
  redeemRefusalMessage: string | null;
  seatsByGrant: { llm: number; meshy: number; higgsfield: number };
  imageOk: number;
  gen3dOk: number;
  videoOk: number;
  totalRuns: number;
  imageFilesMatched: number;
  glbFilesMatched: number;
  mp4FilesMatched: number;
  filesMatched: number;
  httpStatusesUnexpected: number;
  socketErrors: number;
  pendingRequestsBeforeStop: number;
  pendingRequestsAfterStop: number;
  listeningAfterStop: boolean;
  fdBefore: number | null;
  fdAfterStop: number | null;
  fdDelta: number | null;
  fdDeltaLimit?: number;
  fdVerdict?: 'pass' | 'fd-leak' | 'unmeasured';
  secretFree: boolean;
  latencyByKindMs: Record<RelayCallKind, LatencySummary>;
}

export async function runRelaySocket40(opts: RelaySocket40Options = {}): Promise<RelaySocket40Result> {
  const ownedRoot = !opts.root;
  const root = opts.root ?? mkdtempSync(join(tmpdir(), 'atelier-relay-socket-40-'));
  const random = opts.random ?? seededRandom(1);
  const createWorld = opts.createWorld ?? createRelayLoad40World;
  const measureFds = opts.countFds ?? (() => countOpenFds());
  const fdBefore = measureFds();

  const latenciesByKind: Record<RelayCallKind, number[]> = { redeem: [], run: [], file: [] };
  const redeemStatuses: number[] = [];
  let socketErrors = 0;
  let httpStatusesUnexpected = 0;
  let redeemOk = 0;
  let redeemRefused = 0;
  let redeemRefusalStatus: number | null = null;
  let redeemRefusalCode: string | null = null;
  let redeemRefusalMessage: string | null = null;
  let seatsByGrant = { llm: 0, meshy: 0, higgsfield: 0 };
  let imageOk = 0;
  let gen3dOk = 0;
  let videoOk = 0;
  let imageFilesMatched = 0;
  let glbFilesMatched = 0;
  let mp4FilesMatched = 0;
  let pendingRequestsBeforeStop = -1;
  let pendingRequestsAfterStop = -1;
  let listeningAfterStop = true;
  let secretFree = false;
  let boundPort = 0;
  let world: ReturnType<typeof createRelayLoad40World> | undefined;
  let server: ReturnType<typeof serveGrantRelay> | undefined;

  const classifyCall = (url: string): RelayCallKind => {
    const pathname = new URL(url).pathname;
    if (pathname.endsWith('/redeem') || pathname.endsWith('/preview')) return 'redeem';
    if (pathname.startsWith('/v1/grant/files/')) return 'file';
    return 'run';
  };

  const trackedFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const kind = classifyCall(url);
    const started = performance.now();
    try {
      const res = await fetch(url, init);
      latenciesByKind[kind].push(performance.now() - started);
      if (kind === 'redeem') {
        redeemStatuses.push(res.status);
        if (res.status !== 200 && res.status !== 409) httpStatusesUnexpected++;
      } else if (res.status !== 200) {
        httpStatusesUnexpected++;
      }
      return res;
    } catch (err) {
      socketErrors++;
      throw err;
    }
  };

  let releaseTestFdHook: (() => void) | undefined;
  let fdAfterStop: number | null = null;

  try {
    try {
      mkdirSync(root, { recursive: true });
      world = createWorld({
        root,
        random,
        jitterMs: opts.jitterMs ?? 2,
        holdFirst3d: false,
        inject429: false,
        peer: (req) => req.headers.get('x-eln-peer') || null,
        payloadPadBytes: STREAM_PAD_BYTES,
      });
    const {
      store,
      relay,
      policy,
      higgsfieldPolicy,
      classCode,
      primaryGrantId,
      meshyGrantId,
      videoGrantId,
      audit,
      llmAudit,
      mediaPayloads,
      secrets,
      pngBytes,
    } = world;

    server = serveGrantRelay({
      relay,
      hostname: '127.0.0.1',
      port: 0,
      trustedProxies: policy.relay.trustedProxies,
    });
    boundPort = server.port!;
    const baseUrl = `http://127.0.0.1:${boundPort}`;
    // Phase 1: 41 independent devices concurrently redeem the 40-seat class code over real loopback HTTP sockets.
    const deviceOrder = Array.from({ length: ATTEMPT_DEVICES }, (_, i) => i);
    for (let i = deviceOrder.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [deviceOrder[i], deviceOrder[j]] = [deviceOrder[j]!, deviceOrder[i]!];
    }

    const redeemResults = await Promise.all(
      deviceOrder.map(async (device) => {
        const deviceDir = join(root, 'devices', `dev-${String(device + 1).padStart(2, '0')}`);
        const seatsPath = join(deviceDir, 'seats.json');
        const outDir = join(deviceDir, 'out');
        const imagePath = join(deviceDir, 'photo.png');
        mkdirSync(deviceDir, { recursive: true });
        writeFileSync(imagePath, pngBytes);
        const res = await redeemCode(classCode, {
          relay: baseUrl,
          install: `nurion-socket-${String(device + 1).padStart(4, '0')}`,
          name: `Student ${device + 1}`,
          seatsPath,
          fetch: trackedFetch,
          onLlm: async () => ({ ok: true }),
        });
        return { device, seatsPath, outDir, imagePath, res };
      }),
    );

    const activeDevices: Array<{ device: number; seatsPath: string; outDir: string; imagePath: string }> = [];
    const allTokens: string[] = [];

    for (const item of redeemResults) {
      if (item.res.ok && item.res.seats.length === 3 && item.res.missing.length === 0) {
        redeemOk++;
        activeDevices.push({ device: item.device, seatsPath: item.seatsPath, outDir: item.outDir, imagePath: item.imagePath });
        for (const s of item.res.seats) allTokens.push(s.token);
      } else {
        redeemRefused++;
        if (!item.res.ok) {
          redeemRefusalCode ??= item.res.code;
          redeemRefusalMessage ??= item.res.message;
        }
      }
    }
    const refusalStatus = redeemStatuses.find((s) => s !== 200) ?? null;
    redeemRefusalStatus = refusalStatus;

    seatsByGrant = {
      llm: store.seats(primaryGrantId).length,
      meshy: store.seats(meshyGrantId).length,
      higgsfield: store.seats(videoGrantId).length,
    };

    // Phase 2: All 40 redeemed devices concurrently run image, 3D, and video jobs and download their result files
    // through the real client.ts functions over loopback HTTP sockets.
    const expectedPngSha = sha256Hex(pngBytes);
    const downloadedBuffers: Buffer[] = [];
    const glbDownloads: Array<{ seatId: string; sha256: string }> = [];
    const mp4Downloads: Array<{ seatId: string; sha256: string }> = [];

    await Promise.all(
      activeDevices.map(async (dev) => {
        const seats = readSeats(dev.seatsPath);
        const meshySeat = seats.find((s) => s.jobs.includes(JOB_3D));
        const videoSeat = seats.find((s) => s.jobs.includes(JOB_VIDEO));

        const [imgRes, d3Res, vidRes] = await Promise.all([
          runImageOnSeat({
            seatsPath: dev.seatsPath,
            prompt: `Pavilion sketch socket-${dev.device}`,
            outDir: dev.outDir,
            name: `sketch-${dev.device}`,
            fetch: trackedFetch,
          }),
          runGen3dOnSeat({
            seatsPath: dev.seatsPath,
            imagePath: dev.imagePath,
            job: JOB_3D,
            outDir: dev.outDir,
            fetch: trackedFetch,
          }),
          runVideoOnSeat({
            seatsPath: dev.seatsPath,
            imagePath: dev.imagePath,
            prompt: `Tour camera socket-${dev.device}`,
            seconds: higgsfieldPolicy.seatVideo.defaultSeconds,
            outDir: dev.outDir,
            fetch: trackedFetch,
          }),
        ]);

        if (imgRes.ok) {
          imageOk++;
          const buf = readFileSync(imgRes.path);
          downloadedBuffers.push(buf);
          if (sha256Hex(buf) === expectedPngSha) imageFilesMatched++;
        }
        if (d3Res.ok) {
          gen3dOk++;
          const buf = readFileSync(d3Res.glbPath);
          downloadedBuffers.push(buf);
          if (meshySeat) glbDownloads.push({ seatId: meshySeat.seat, sha256: sha256Hex(buf) });
        }
        if (vidRes.ok) {
          videoOk++;
          const buf = readFileSync(vidRes.mp4Path);
          downloadedBuffers.push(buf);
          if (videoSeat) mp4Downloads.push({ seatId: videoSeat.seat, sha256: sha256Hex(buf) });
        }
      }),
    );

    // Match every downloaded GLB and MP4 sha256 1-to-1 against both the fake provider's produced bytes
    // and the relay's compute_grant_files ledger row for that seat.
    const providerGlbHashes = new Set<string>();
    const providerMp4Hashes = new Set<string>();
    for (const [url, payload] of mediaPayloads.entries()) {
      if (url.includes('/glb/')) providerGlbHashes.add(sha256Hex(payload));
      else if (url.includes('/mp4/')) providerMp4Hashes.add(sha256Hex(payload));
    }

    const fileRowBySeatJob = store.db.query<{ sha256: string | null }, [string, string]>(
      `SELECT sha256 FROM compute_grant_files WHERE seat_id = ? AND job = ? AND status = 'kept' LIMIT 1`,
    );

    for (const item of glbDownloads) {
      const ledgerSha = fileRowBySeatJob.get(item.seatId, JOB_3D)?.sha256;
      if (ledgerSha === item.sha256 && providerGlbHashes.delete(item.sha256)) glbFilesMatched++;
    }
    for (const item of mp4Downloads) {
      const ledgerSha = fileRowBySeatJob.get(item.seatId, JOB_VIDEO)?.sha256;
      if (ledgerSha === item.sha256 && providerMp4Hashes.delete(item.sha256)) mp4FilesMatched++;
    }

    const dbDump = store.db.serialize().toString('latin1');
    const auditJson = JSON.stringify({ audit, llmAudit });
    secretFree = ![...secrets, ...allTokens].some(
      (secret) => dbDump.includes(secret) || auditJson.includes(secret) || downloadedBuffers.some((buf) => buf.includes(secret)),
    );

      const maybeCleanup = await opts.beforeFdAfterStop?.();
      if (typeof maybeCleanup === 'function') releaseTestFdHook = maybeCleanup;

      pendingRequestsBeforeStop = await settlePendingRequests(
        server,
        policy.jobs['image-to-3d']?.serverless?.pollMs ?? higgsfieldPolicy.pollIntervalMs,
      );
    } finally {
      if (server) {
        await server.stop(true);
        pendingRequestsAfterStop = server.pendingRequests;
      }
      world?.store.close();
      if (ownedRoot) rmSync(root, { recursive: true, force: true });
    }

    // Give the event loop a short turn to tear down closed loopback client sockets before reading FD count.
    await new Promise((resolve) => setTimeout(resolve, 25));
    listeningAfterStop = await probeTcpListening('127.0.0.1', boundPort);
    fdAfterStop = measureFds();
  } finally {
    releaseTestFdHook?.();
  }
  const fdDelta = fdBefore !== null && fdAfterStop !== null ? fdAfterStop - fdBefore : null;
  const fdDeltaLimit = SOCKET40_POLICY.maxFdDelta;
  const fdVerdict = classifyFdDelta(fdBefore, fdAfterStop, fdDelta, fdDeltaLimit).verdict;

  const latencyByKindMs: Record<RelayCallKind, LatencySummary> = {
    redeem: summarizeLatency(latenciesByKind.redeem),
    run: summarizeLatency(latenciesByKind.run),
    file: summarizeLatency(latenciesByKind.file),
  };

  return {
    seatsConfigured: SEAT_COUNT,
    devicesAttempted: ATTEMPT_DEVICES,
    redeemOk,
    redeemRefused,
    redeemRefusalStatus,
    redeemRefusalCode,
    redeemRefusalMessage,
    seatsByGrant,
    imageOk,
    gen3dOk,
    videoOk,
    totalRuns: imageOk + gen3dOk + videoOk,
    imageFilesMatched,
    glbFilesMatched,
    mp4FilesMatched,
    filesMatched: imageFilesMatched + glbFilesMatched + mp4FilesMatched,
    httpStatusesUnexpected,
    socketErrors,
    pendingRequestsBeforeStop,
    pendingRequestsAfterStop,
    listeningAfterStop,
    fdBefore,
    fdAfterStop,
    fdDelta,
    fdDeltaLimit,
    fdVerdict,
    secretFree,
    latencyByKindMs,
  };
}

export function evaluateRelaySocket40(
  r: RelaySocket40Result,
  maxFdDelta: number = SOCKET40_POLICY.maxFdDelta,
): SimWorldScenarioOutcome {
  const failures: string[] = [];
  if (r.redeemOk !== SEAT_COUNT || r.redeemRefused !== 1) {
    failures.push(`redeem ok=${r.redeemOk} refused=${r.redeemRefused}`);
  }
  if (r.redeemRefusalStatus !== 409 || r.redeemRefusalCode !== 'seats-full') {
    failures.push(`41st status=${r.redeemRefusalStatus} code=${r.redeemRefusalCode}`);
  }
  if (!r.redeemRefusalMessage || !r.redeemRefusalMessage.includes(REFUSAL_TEXT['seats-full'])) {
    failures.push(`41st message=${r.redeemRefusalMessage}`);
  }
  if (r.seatsByGrant.llm !== SEAT_COUNT || r.seatsByGrant.meshy !== SEAT_COUNT || r.seatsByGrant.higgsfield !== SEAT_COUNT) {
    failures.push(`seatsByGrant=${JSON.stringify(r.seatsByGrant)}`);
  }
  if (r.imageOk !== SEAT_COUNT || r.gen3dOk !== SEAT_COUNT || r.videoOk !== SEAT_COUNT) {
    failures.push(`runs image=${r.imageOk} 3d=${r.gen3dOk} video=${r.videoOk}`);
  }
  if (r.imageFilesMatched !== SEAT_COUNT || r.glbFilesMatched !== SEAT_COUNT || r.mp4FilesMatched !== SEAT_COUNT) {
    failures.push(`files matched img=${r.imageFilesMatched} glb=${r.glbFilesMatched} mp4=${r.mp4FilesMatched}`);
  }
  if (r.httpStatusesUnexpected !== 0) failures.push(`unexpectedHttpStatuses=${r.httpStatusesUnexpected}`);
  if (r.socketErrors !== 0) failures.push(`socketErrors=${r.socketErrors}`);
  if (r.pendingRequestsBeforeStop !== 0 || r.pendingRequestsAfterStop !== 0) {
    failures.push(`pending beforeStop=${r.pendingRequestsBeforeStop} afterStop=${r.pendingRequestsAfterStop}`);
  }
  if (r.listeningAfterStop) failures.push('listening-after-stop');
  if (!r.secretFree) failures.push('secret-leak');
  const fdCheck = classifyFdDelta(r.fdBefore, r.fdAfterStop, r.fdDelta, maxFdDelta);
  if (fdCheck.failure) failures.push(fdCheck.failure);
  if (failures.length === 0) return { ok: true };
  const reason =
    fdCheck.verdict === 'unmeasured'
      ? 'unmeasured'
      : fdCheck.verdict === 'fd-leak'
        ? 'fd-leak'
        : 'relay-socket-40';
  return { ok: false, reason, diff: failures.join(' · ') };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: SCENE_ID,
    title: `40 concurrent seat clients talk to the real Bun.serve relay over loopback HTTP sockets for redeem, image/3D/video runs, and file downloads (회당 한도 ${SOCKET40_POLICY.maxFdDelta})`,
    async run(ctx) {
      const r = await runRelaySocket40({ root: join(ctx.universeRoot, 'relay-socket-40'), random: ctx.random });
      ctx.recorder.event('grant.relay.socket40', { ...r });
      // Note: simkit.metric sums numeric fields across seeds × engines; per-run fdDeltaLimit stays on grant.relay.socket40 (회당 한도 8).
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        redeemOk: r.redeemOk,
        redeemRefused: r.redeemRefused,
        totalRuns: r.totalRuns,
        filesMatched: r.filesMatched,
        socketErrors: r.socketErrors,
        pendingRequests: r.pendingRequestsBeforeStop,
        ...(r.fdBefore !== null ? { fdBefore: r.fdBefore } : {}),
        ...(r.fdAfterStop !== null ? { fdAfterStop: r.fdAfterStop } : {}),
        ...(r.fdDelta !== null ? { fdDelta: r.fdDelta } : {}),
        runP95Ms: r.latencyByKindMs.run.p95,
        fileP95Ms: r.latencyByKindMs.file.p95,
      });
      return evaluateRelaySocket40(r, SOCKET40_POLICY.maxFdDelta);
    },
  },
];
