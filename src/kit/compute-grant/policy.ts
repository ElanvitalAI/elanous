// kit/compute-grant — policy (graphs/policies/compute-grant.yaml) · codes · seat tokens. 🔗 내부 문서 `COMPUTE-GRANT`
import { parseLinePolicy, type LinePolicy } from './run-line.js';
import { parseFilesPolicy, type GrantFilesPolicy } from './files.js';
import { loadProviderAdapter, type ProviderAdapterSpec } from './providers.js';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { loadHiggsfieldPolicy } from '../higgsfield/auth.js';
import { catalogRouteModelId } from '../resource-facts/llm-catalog.js';
import { normalizeRelayPeerFailLimit, parseRelayFailLimit, parseTrustedProxies, readRelayOverlay, withRelayOverlay } from './relay-peer.js';
import { surfaceImagePath } from './surface-image-path.js';

export interface ServerlessJobPolicy {
  maxPhotoBytes: number;
  models: Record<'preview' | 'quality', string>;
  defaultModel: 'preview' | 'quality';
  textureSize: number;
  decimation: number;
  maxResultBase64Bytes: number;
  maxGlbBytes: number;
  responseMetadataBytes: number;
  pollMs: number;
  requestMs: number;
  /** seconds a run may wait inside RunPod for a worker, on top of its own max_seconds */
  heldSeconds: number;
}

export interface GrantJobSpec {
  maxBodyBytes?: number;
  serverless?: ServerlessJobPolicy;
  /** a Meshy job: which Meshy task it creates (text-to-3d = input.prompt · image-to-3d = input.image_b64) · default text-to-3d */
  meshyTask?: 'text-to-3d' | 'image-to-3d';
  /** Most triangles of an image → 3D model. Without it Meshy sends the raw mesh (millions of triangles, over the download cap). */
  meshyMaxFaces?: number;
  /** Ask for the bump, shine and metal pictures too (Meshy leaves them out unless asked): without them a model looks flat. */
  meshyPbr?: boolean;
  meshyTextureResolution?: '2k' | '4k' | '8k';
  /** an image job: the most photo bytes (decoded) it sends to the provider — larger is refused before anything is created or charged */
  maxImageBytes?: number;
  id: string;
  provider: string;
  /** Additional grant providers that use the same credentials for this job. */
  acceptsGrantProviders?: string[];
  description: string;
  image: string | null;
  gpuTypes: string[];
  maxSeconds: number;
  maxUsdPerHour: number;
  /** the highest rate ceiling a relay host overlay may set for this job (`host_max_usd_per_hour` · relay.runpod_serverless.max_usd_per_hour)
   *  · null = the overlay cannot raise it */
  hostMaxUsdPerHour?: number | null;
  /** a provider that charges per task, not per second (Meshy · media): the fixed price of one run — the hold and the settle.
   *  null = time-priced (hold = max_seconds × max_usd_per_hour). */
  usdPerRun: number | null;
  /** Duration guard only. The fixed price still determines the hold and settlement. */
  usdPerSecond?: number;
  maxRunsPerSeat?: number;
  durations?: number[];
  /** the only output fields a seat holder gets back (allow-list · anything else the provider returns is dropped) */
  outputFields: string[];
}
/** Class code v1 (대표 12-08 17:3x) — a grant whose provider mints one official, limited, same-day key per seat. */
export interface LlmKeyProviderSpec {
  id: string;
  /** default `eln secret` id of the management (provisioning) key — never printed, never stored in the ledger */
  managementSecret: string;
  apiBase: string;
  keyNamePrefix: string;
  /** clamp: the most one seat's key may be limited to, in micro-USD */
  maxPerSeatMicros: number;
  maxKeysPerGrant: number;
  /** how long a mint in flight blocks its seat from a new mint (llm-keys.ts · §9b) */
  pendingMintGraceMs: number;
  /** provider workspace (slug or id) keys are made in · null = the management key's default */
  workspace: string | null;
  /** GRANT-CLASS-WORKSPACE-REQUIRED — `eln grant class` / `eln grant create` refuse (`workspace-required`) when no workspace is named (flag or policy) ·
   *  `--workspace default` = the deliberate Default workspace (no workspace_id is sent) */
  requireWorkspace: boolean;
  /** how a seat gets the class LLM (GRANT-CLASS-LLM-ALL-TOOLS): `key` = its own limited key is handed to the device once ·
   *  `relay` = the seat key stays in the relay's memory and the device holds only its seat token, calling the relay's protocol
   *  surfaces (llm-relay.ts) — no provider key on the student PC */
  delivery: 'key' | 'relay';
  /** relay delivery: the protocol surfaces the relay speaks for this provider (`/llm/<id>/…`) */
  surfaces: Record<string, LlmSurfaceSpec>;
  /** what the student's tools are pointed at (Codex desktop · Elanous chat) */
  codex: { providerId: string; profile: string; envKey: string; model: string; wireApi: string;
    /** CLASS-MODEL-LUNA-TERRA — the class models an instructor may pick (`eln grant class --model <name>`): name → model id ·
     *  always holds the default `model` under its own route's choice name or `default` */
    choices: Record<string, string> };
}
/** One protocol a student's tool speaks, relayed to the provider with the seat's key (llm-relay.ts). */
export interface LlmSurfaceSpec {
  id: string;
  /** https base the allowed paths are joined to (e.g. https://openrouter.ai/api) */
  upstream: string;
  /** allowed paths under the surface (anchored regexes over `v1/…`) — anything else is 404 at the relay */
  paths: string[];
  /** how the upstream is given the key */
  auth: 'bearer' | 'x-api-key';
  /** CLASS-MODEL-LUNA-TERRA — every call goes out with the grant's class model, whatever the tool sent (Codex desktop ignores
   *  config.toml `model` and sends its own picker model) · and `max_output_tokens` is capped at maxOutputTokens (null = as sent) */
  pinModel: boolean;
  maxOutputTokens: number | null;
  /** body `model` allow-list (empty = any the key may use) */
  models: string[];
  /** `GET v1/models` answered in this vendor's list shape, filtered to model ids matching `modelsMatch` (Claude Desktop shows only
   *  ids naming claude/anthropic) · null = passed through */
  modelsShape: 'anthropic' | null;
  modelsMatch: string | null;
  /** CLASS-IMAGE-RELAY — one image path on this surface: every call on it goes out with this model (catalog route), n = 1, base64 ·
   *  null = the surface has no image path · fromPerSeatMicros = a seat with a smaller share is told the pictures are not open yet */
  image?: { path: string; model: string; fromPerSeatMicros?: number } | null;
}
export interface GrantPolicy {
  spot?: { nonce: number; expected: number; ttl: number; lease: number; heartbeat: number; misses: number;
    certificates: Record<string, string>; hourly: { brainTokens: number; bundleBytes: number; resultBytes: number } };
  desktopHint: { pointerCacheMs: number; recordMinIntervalMs: number; criticalMinConfig: string | null };
  runpodServerlessHost?: { endpoint: string; usdPerHour: number };
  recovery?: { windowMs: number; maxAttempts: number; pollLeaseMs: number };
  spotBrain?: { roles: string[]; turns: number; tokensAll: number; bytesPerToken: number; concurrent: number; maxOutput: number; timeoutMs: number; maxBytes: number };
  rehearsal?: { bind: string; ttlMinutes: number };
  relay: { bind: string; port: number; publicBase: string | null; maxBodyBytes: number;
    /** CLASS-REDEEM-REBIND-UNUSED — how long a device may take back its own never-used seat without its retry key · 0 = off */
    redeemRebindMs: number;
    redeemFailPerDevicePerMin: number; redeemFailPerPeerPerMin: number;
    /** 1-release alias of redeemFailPerPeerPerMin (kept for existing callers and host overlays). */
    redeemPerPeerPerMin: number;
    /** socket addresses (a local TLS proxy) allowed to name the caller via X-Forwarded-For (relay-peer.ts) · [] = none */
    trustedProxies: string[] };
  line?: LinePolicy;
  defaults: { runsPerSeatPerHour: number; concurrentPerSeat: number };
  jobs: Record<string, GrantJobSpec>;
  classDefaultProvider: string | null;
  llmKeys: Record<string, LlmKeyProviderSpec>;
  providerAdapters?: Record<string, ProviderAdapterSpec>;
  /** shown next to dollars: ₩ per $ and the zone a `YYYY-MM-DD` expiry ends in (23:59:59 local) */
  display: { krwPerUsd: number; expiryUtcOffsetMinutes: number };
  /** result files kept on the relay past the provider's signed link (files.ts · GRANT-MESHY-GLB-KEEP) */
  files: GrantFilesPolicy;
  /** DESKTOP-CODE-DEFAULT-RELAY — where a bare code (ELN-XXXX-XXXX, no link) is redeemed · null = ask for the link */
  redeem: { defaultRelay: string | null; };
}

// CUSTOMER-A-REHEARSAL-1208 P0: the desktop main bundles this module and runs on Electron's Node, where Bun's `import.meta.dir`
// is undefined — `join(undefined, …)` threw at module load («A JavaScript error occurred in the main process», no window).
const HERE = typeof import.meta.dir === 'string' ? import.meta.dir : dirname(fileURLToPath(import.meta.url));
export const COMPUTE_GRANT_POLICY_PATH = join(HERE, '..', '..', '..', 'graphs', 'policies', 'compute-grant.yaml');

const num = (v: unknown, d: number, min = 0): number => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : d);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** `codex.model_route` (a catalog route name) → its model id · `codex.model` (an id given as is) is kept for fixtures. */
function classModel(id: string, c: Record<string, unknown>): string {
  if (typeof c.model_route === 'string' && c.model_route.trim()) return catalogRouteModelId(c.model_route.trim());
  if (typeof c.model === 'string' && /^[\w./:-]{1,120}$/.test(c.model)) return c.model;
  throw new Error(`compute-grant policy: llm_keys.${id}.codex.model_route must name a route of graphs/policies/llm/catalog.yaml`);
}

/** `codex.model_choices` ({name: catalog route}) → name → model id · the default model is always one of them. */
function classChoices(id: string, c: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = c.model_choices && typeof c.model_choices === 'object' ? c.model_choices as Record<string, unknown> : {};
  for (const [name, route] of Object.entries(raw)) {
    if (!/^[a-z][a-z0-9-]{0,23}$/.test(name) || typeof route !== 'string' || !route.trim()) continue;
    out[name] = catalogRouteModelId(route.trim());
  }
  const model = classModel(id, c);
  if (!Object.values(out).includes(model)) out.default = model;
  return out;
}

/** `eln grant class --model <name>` → the model id of that policy choice · null = not offered (no grant is made). */
export function pickClassModel(spec: Pick<LlmKeyProviderSpec, 'codex'>, name: string): string | null {
  return Object.hasOwn(spec.codex.choices, name) ? spec.codex.choices[name]! : null;
}

function positiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`compute-grant policy: invalid ${field}`);
  }
  return value;
}

function parseServerlessJob(raw: unknown, maxGlbBytes: number): ServerlessJobPolicy {
  const r = (raw ?? {}) as Record<string, unknown>;
  const models = (r.models ?? {}) as Record<string, unknown>;
  const { preview, quality } = models;
  if (preview !== 'triposr' || quality !== 'trellis2' ||
      (r.default_model !== 'preview' && r.default_model !== 'quality') ||
      !Array.isArray(r.input_fields) || r.input_fields.length !== 2 ||
      !r.input_fields.includes('image_b64') || !r.input_fields.includes('model')) {
    throw new Error('compute-grant policy: invalid RunPod Serverless inputs or models');
  }
  return {
    maxPhotoBytes: positiveInt(r.max_photo_bytes, 'max_photo_bytes'),
    models: { preview, quality },
    defaultModel: r.default_model,
    textureSize: positiveInt(r.texture_size, 'texture_size'),
    decimation: positiveInt(r.decimation, 'decimation'),
    maxResultBase64Bytes: positiveInt(r.max_result_base64_bytes, 'max_result_base64_bytes'),
    maxGlbBytes,
    responseMetadataBytes: positiveInt(r.response_metadata_bytes, 'response_metadata_bytes'),
    pollMs: positiveInt(r.poll_ms, 'poll_ms'),
    requestMs: positiveInt(r.request_ms, 'request_ms'),
    heldSeconds: r.held_seconds === undefined ? 0 : positiveInt(r.held_seconds, 'held_seconds'),
  };
}

export function parseGrantPolicy(
  raw: unknown,
  loadVideo: () => { durations?: readonly number[] } | undefined = () => loadHiggsfieldPolicy().seatVideo,
): GrantPolicy {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const relay = (r.relay ?? {}) as Record<string, unknown>;
  const defaults = (r.defaults ?? {}) as Record<string, unknown>;
  const jobs: Record<string, GrantJobSpec> = {};
  const files = parseFilesPolicy(r.files);
  for (const [id, j] of Object.entries((r.jobs ?? {}) as Record<string, Record<string, unknown>>)) {
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id) || !j || typeof j !== 'object') continue;
    jobs[id] = {
      id,
      provider: str(j.provider) ?? 'runpod',
      acceptsGrantProviders: Array.isArray(j.accepts_grant_providers)
        ? j.accepts_grant_providers.filter((id): id is string => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(id))
        : [],
      description: str(j.description) ?? id,
      image: str(j.image),
      gpuTypes: Array.isArray(j.gpu_types) ? j.gpu_types.filter((g): g is string => typeof g === 'string') : [],
      maxSeconds: Math.min(num(j.max_seconds, 300, 1), 3600),
      maxUsdPerHour: num(j.max_usd_per_hour, 0.5, 0),
      hostMaxUsdPerHour: typeof j.host_max_usd_per_hour === 'number' && Number.isFinite(j.host_max_usd_per_hour) && j.host_max_usd_per_hour > 0 ? j.host_max_usd_per_hour : null,
      usdPerRun: typeof j.usd_per_run === 'number' && Number.isFinite(j.usd_per_run) && j.usd_per_run > 0 ? j.usd_per_run : null,
      outputFields: Array.isArray(j.output_fields) ? j.output_fields.filter((f): f is string => typeof f === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(f)) : [],
    };
    const job = jobs[id]!;
    if (j.usd_per_second !== undefined) {
      if (typeof j.usd_per_second !== 'number' || !Number.isFinite(j.usd_per_second) || j.usd_per_second <= 0) {
        throw new Error('compute-grant policy: invalid usd_per_second');
      }
      job.usdPerSecond = j.usd_per_second;
    }
    if (j.max_runs_per_seat !== undefined) job.maxRunsPerSeat = positiveInt(j.max_runs_per_seat, 'max_runs_per_seat');
    if (j.durations !== undefined) {
      const { usdPerRun, usdPerSecond } = job;
      if (!Array.isArray(j.durations) || !j.durations.length || usdPerRun === null || usdPerSecond === undefined) {
        throw new Error('compute-grant policy: durations require lengths and both prices');
      }
      const providerDurations = job.provider === 'higgsfield' ? loadVideo()?.durations ?? [] : null;
      job.durations = j.durations.map(value => {
        const seconds = positiveInt(value, 'durations');
        if (seconds * usdPerSecond > usdPerRun) throw new Error('compute-grant policy: durations exceed usd_per_run');
        if (providerDurations && !providerDurations.includes(seconds)) {
          throw new Error(`compute-grant policy: job ${id} durations includes unsupported ${job.provider} length ${seconds}`);
        }
        return seconds;
      });
    }
    if (j.max_body_bytes !== undefined) job.maxBodyBytes = positiveInt(j.max_body_bytes, 'max_body_bytes');
    if (job.provider === 'meshy') job.meshyTask = j.meshy_task === 'image-to-3d' ? 'image-to-3d' : 'text-to-3d';
    if (j.meshy_max_faces !== undefined) job.meshyMaxFaces = positiveInt(j.meshy_max_faces, 'meshy_max_faces');
    if (j.meshy_pbr !== undefined) {
      if (typeof j.meshy_pbr !== 'boolean') throw new Error(`compute-grant policy: job ${id} meshy_pbr must be true or false`);
      job.meshyPbr = j.meshy_pbr;
    }
    if (j.meshy_texture_resolution !== undefined) {
      const size = j.meshy_texture_resolution;
      if (size !== '2k' && size !== '4k' && size !== '8k') throw new Error(`compute-grant policy: job ${id} meshy_texture_resolution must be 2k, 4k or 8k`);
      job.meshyTextureResolution = size;
    }
    if (j.max_image_bytes !== undefined) job.maxImageBytes = positiveInt(j.max_image_bytes, 'max_image_bytes');
    if (job.provider === 'runpod-serverless') {
      job.serverless = parseServerlessJob(j.serverless, files.maxBytes);
      if (!job.maxBodyBytes || job.maxBodyBytes <= Math.ceil(job.serverless.maxPhotoBytes / 3) * 4 ||
          !files.keep[id] || job.usdPerRun !== null ||
          job.maxSeconds !== positiveInt(j.max_seconds, 'max_seconds') ||
          typeof j.max_usd_per_hour !== 'number' || !Number.isFinite(j.max_usd_per_hour) || j.max_usd_per_hour <= 0) {
        throw new Error('compute-grant policy: invalid RunPod Serverless body, storage or billing policy');
      }
    }
  }
  const normalizedRelay = normalizeRelayPeerFailLimit(relay);
  const redeemFailPerDevicePerMin = parseRelayFailLimit(normalizedRelay.redeem_fail_per_device_per_min, 'redeem_fail_per_device_per_min') ?? 10;
  const redeemFailPerPeerPerMin = parseRelayFailLimit(normalizedRelay.redeem_fail_per_peer_per_min, 'redeem_fail_per_peer_per_min') ?? redeemFailPerDevicePerMin;
  const hint = r.desktop_hint ?? {};
  const interval = (value: unknown) => Math.min(3_600_000, Math.max(10_000, Math.trunc(num(value, 60_000, -Infinity))));
  return {
    desktopHint: {
      pointerCacheMs: interval(hint.pointer_cache_ms),
      recordMinIntervalMs: interval(hint.record_min_interval_ms),
      criticalMinConfig: str(hint.critical_min_config),
    },
    line: r.line === undefined ? undefined : parseLinePolicy(r.line),
    recovery: r.recover === undefined ? undefined : (() => {
      const rec = r.recover && typeof r.recover === 'object' && !Array.isArray(r.recover) ? r.recover as Record<string, unknown> : null;
      if (!rec) throw new Error('compute-grant policy: invalid recover');
      return {
        windowMs: positiveInt(rec.window_ms, 'recover.window_ms'),
        maxAttempts: positiveInt(rec.max_attempts, 'recover.max_attempts'),
        pollLeaseMs: positiveInt(rec.poll_lease_ms, 'recover.poll_lease_ms'),
      };
    })(),
    spot: r.spot && (() => {
      const s = r.spot;
      const ms = (key: string, max: number) => Math.min(max, positiveInt(s[key], key)) * 1000;
      const cap = (key: string) => Math.min(Number.MAX_SAFE_INTEGER, positiveInt(s.hourly[key], key));
      return { nonce: ms('nonce_s', 60), expected: ms('expected_s', 900), ttl: ms('ttl_s', 7200),
        lease: ms('lease_s', 86400), heartbeat: ms('heartbeat_s', 60), misses: Math.min(10, positiveInt(s.misses, 'misses')),
        certificates: s.certificates, hourly: { brainTokens: cap('brainTokens'), bundleBytes: cap('bundleBytes'), resultBytes: cap('resultBytes') } };
    })(),
    spotBrain: r.spot_brain ? {
      roles: Array.isArray(r.spot_brain.roles) ? r.spot_brain.roles.filter((v: unknown) => typeof v === 'string') : [],
      turns: Math.min(3600, positiveInt(r.spot_brain.turns_per_hour, 'spot_brain.turns_per_hour')),
      tokensAll: positiveInt(r.spot_brain.tokens_per_hour_all, 'spot_brain.tokens_per_hour_all'),
      bytesPerToken: Math.min(4, positiveInt(r.spot_brain.bytes_per_token, 'spot_brain.bytes_per_token')),
      concurrent: Math.min(32, positiveInt(r.spot_brain.concurrent, 'spot_brain.concurrent')),
      maxOutput: Math.min(200_000, positiveInt(r.spot_brain.max_output, 'spot_brain.max_output')),
      timeoutMs: Math.min(3_600_000, positiveInt(r.spot_brain.timeout_ms, 'spot_brain.timeout_ms')),
      maxBytes: Math.min(16 << 20, positiveInt(r.spot_brain.max_bytes, 'spot_brain.max_bytes')),
    } : undefined,
    rehearsal: r.rehearsal ? {
      bind: str(r.rehearsal.bind) ?? '',
      ttlMinutes: Math.min(60, positiveInt(r.rehearsal.ttl_minutes, 'rehearsal.ttl_minutes')),
    } : undefined,
    relay: {
      bind: str(relay.bind) ?? '127.0.0.1',
      port: num(relay.port, 7461, 1),
      publicBase: str(relay.public_base),
      maxBodyBytes: num(relay.max_body_bytes, 65536, 1024),
      redeemFailPerDevicePerMin,
      redeemFailPerPeerPerMin,
      redeemPerPeerPerMin: redeemFailPerPeerPerMin,
      redeemRebindMs: Math.min(3_600_000, num(relay.redeem_rebind_ms, 0, 0)),
      trustedProxies: parseTrustedProxies(relay.trusted_proxies),
    },
    defaults: { runsPerSeatPerHour: num(defaults.runs_per_seat_per_hour, 20, 1), concurrentPerSeat: num(defaults.concurrent_per_seat, 1, 1) },
    jobs,
    classDefaultProvider: str(r.class_default_provider),
    llmKeys: parseLlmKeys(r.llm_keys),
    providerAdapters: Object.fromEntries(Object.entries((r.provider_adapters ?? {}) as Record<string, unknown>).map(([id, adapter]) => [id, loadProviderAdapter(adapter)])),
    display: {
      krwPerUsd: num((r.display ?? {}).krw_per_usd, 1400, 1),
      expiryUtcOffsetMinutes: Math.max(-720, Math.min(840, Math.round(num((r.display ?? {}).expiry_utc_offset_minutes, 540, -720)))),
    },
    files,
    redeem: { defaultRelay: redeemDefaultRelay(r) },
  };
}

/** DESKTOP-CODE-DEFAULT-RELAY — the relay a bare code goes to when the person typed no link: `redeem.default_relay`, else this
 *  host's `relay.public_base`, else null (the caller keeps «Open the shared link, or add the relay address.»). https only, no
 *  trailing slash. Pure on the raw YAML so the desktop main (which bundles the YAML, no file reads) shares it with the CLI. */
export function redeemDefaultRelay(raw: unknown): string | null {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  for (const v of [(r.redeem ?? {}).default_relay, (r.relay ?? {}).public_base]) {
    const t = str(v);
    if (!t) continue;
    let u: URL;
    try { u = new URL(t); } catch { continue; } // «https://host:invalid» and the like are not an address (Terra r1)
    if (u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash && t.startsWith('https://')) return t.replace(/\/+$/, '');
  }
  return null;
}

/** The management key the class grant needs is not stored here — said in people's words, with the one command that fixes it. */
export function missingManagementKeyMessage(secret: string, provider: string): string {
  const name = provider.startsWith('openrouter') ? 'OpenRouter' : provider;
  return `The ${name} management (provisioning) key is not saved on this machine as «${secret}». Save it once with: eln secret set ${secret}` +
    ` — or, if you saved it under another name, add --secret <that name>.`;
}

function parseLlmKeys(raw: unknown): Record<string, LlmKeyProviderSpec> {
  const out: Record<string, LlmKeyProviderSpec> = {};
  for (const [id, v] of Object.entries((raw && typeof raw === 'object' ? raw : {}) as Record<string, Record<string, any>>)) {
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id) || !v || typeof v !== 'object') continue;
    const apiBase = str(v.api_base);
    if (!apiBase || !/^https:\/\/[^\s]+$/.test(apiBase)) continue; // a key provider is only ever reached over https
    const c = (v.codex ?? {}) as Record<string, unknown>;
    const ident = (x: unknown, d: string) => { const t = str(x); return t && /^[A-Za-z0-9_.:/-]{1,96}$/.test(t) ? t : d; };
    out[id] = {
      id,
      managementSecret: ident(v.management_secret, `${id}-mgmt`),
      apiBase: apiBase.replace(/\/+$/, ''),
      keyNamePrefix: ident(v.key_name_prefix, 'eln'),
      maxPerSeatMicros: Math.round(num(v.max_per_seat_usd, 5, 0) * 1e6),
      maxKeysPerGrant: Math.min(Math.round(num(v.max_keys_per_grant, 300, 1)), 5000),
      // never shorter than a provider call can take (20 s timeout · llm-keys.ts): a slow first mint can't overlap a second (r3)
      pendingMintGraceMs: Math.round(num(v.pending_mint_grace_sec, 60, 30) * 1000),
      workspace: ident(v.workspace, '') || null,
      requireWorkspace: v.require_workspace !== false, // fail-closed: a policy or overlay without the line still requires one
      delivery: v.delivery === 'relay' ? 'relay' : 'key',
      surfaces: parseSurfaces(v.relay_surfaces),
      codex: {
        providerId: ident(c.provider_id, `elanous-${id}`),
        profile: ident(c.profile, 'elanous-class'),
        envKey: /^[A-Z][A-Z0-9_]{1,63}$/.test(String(c.env_key ?? '')) ? String(c.env_key) : 'ELANOUS_OPENROUTER_KEY',
        // the class model is a route of the LLM catalog (graphs/policies/llm/catalog.yaml — the one home of model ids)
        model: classModel(id, c),
        wireApi: c.wire_api === 'chat' ? 'chat' : 'responses',
        choices: classChoices(id, c),
      },
    };
  }
  return out;
}

function parseSurfaceImage(raw: unknown): LlmSurfaceSpec['image'] {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  const path = surfaceImagePath(v.path);
  if (!path) return null;
  const route = str(v.model_route);
  const model = route ? catalogRouteModelId(route) : str(v.model); // `model` (an id as is) is kept for fixtures
  const from = v.from_per_seat_usd === undefined ? undefined : Number(v.from_per_seat_usd);
  if (from !== undefined && !(Number.isFinite(from) && from >= 0)) return null; // a typo closes the pictures, it never opens them
  return model && /^[\w./:-]{1,120}$/.test(model) ? { path, model, ...(from === undefined ? {} : { fromPerSeatMicros: Math.round(from * 1e6) }) } : null;
}

function parseSurfaces(raw: unknown): Record<string, LlmSurfaceSpec> {
  const out: Record<string, LlmSurfaceSpec> = {};
  for (const [id, v] of Object.entries((raw && typeof raw === 'object' ? raw : {}) as Record<string, Record<string, unknown>>)) {
    if (!/^[a-z][a-z0-9-]{0,23}$/.test(id) || !v || typeof v !== 'object') continue;
    const upstream = str(v.upstream);
    if (!upstream || !/^https:\/\/[^\s]+$/.test(upstream)) continue; // a provider is only ever reached over https
    const paths = (Array.isArray(v.paths) ? v.paths : []).filter((x): x is string => typeof x === 'string' && x.length < 200).filter((x) => { try { new RegExp(x); return true; } catch { return false; } });
    if (!paths.length) continue;
    out[id] = {
      id, upstream: upstream.replace(/\/+$/, ''), paths,
      auth: v.auth === 'x-api-key' ? 'x-api-key' : 'bearer',
      pinModel: v.pin_model === true,
      maxOutputTokens: typeof v.max_output_tokens === 'number' && Number.isFinite(v.max_output_tokens) ? Math.max(256, Math.min(131072, Math.round(v.max_output_tokens))) : null,
      models: (Array.isArray(v.models) ? v.models : []).filter((m): m is string => typeof m === 'string' && /^[\w./:-]{1,120}$/.test(m)),
      modelsShape: v.models_shape === 'anthropic' ? 'anthropic' : null,
      modelsMatch: str(v.models_match),
      image: parseSurfaceImage(v.image),
    };
  }
  return out;
}

/** `2027-01-04` → the last second of that day in the policy's zone (KST by default) · anything else → ISO as given. */
export function endOfDay(input: string, utcOffsetMinutes: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) { const t = new Date(input); if (Number.isNaN(t.getTime())) throw new Error(`not a date: ${input}`); return t.toISOString(); }
  return new Date(Date.parse(`${input}T23:59:59.000Z`) - utcOffsetMinutes * 60_000).toISOString();
}

/** A time with no zone (`2027-01-04T09:00`) is read in the policy zone (KST) · a bare day = its last second · else ISO. */
export function localTime(input: string, utcOffsetMinutes: number): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) return endOfDay(input, utcOffsetMinutes);
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(input);
  if (m) return new Date(Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4] ?? '00'}.000Z`) - utcOffsetMinutes * 60_000).toISOString();
  return endOfDay(input, utcOffsetMinutes);
}

/** «100000krw» · «₩100,000» · «$30» · «30» → micro-USD (won converted at the policy rate). */
export function parseMoney(v: string, krwPerUsd: number): number {
  const t = String(v).trim().replace(/,/g, '');
  const krw = /^(?:₩\s*([0-9.]+)|([0-9.]+)\s*(?:krw|원|₩))$/i.exec(t);
  if (krw) { const n = Number(krw[1] ?? krw[2]); if (!Number.isFinite(n) || n < 0) throw new Error(`not an amount: ${v}`); return Math.floor((n / krwPerUsd) * 1e6); }
  return parseUsd(t);
}
/** «$71.42 (≈ ₩100,000)» */
export const usdKrw = (micros: number, krwPerUsd: number): string => `${usd(micros)} (≈ ₩${Math.round((micros / 1e6) * krwPerUsd).toLocaleString('en-US')})`;

/** The packaged policy ⊕ this host's relay overlay (`ELANOUS_GRANT_RELAY_LOCAL` · relay-peer.ts · GRANT-RELAY-PROXY-PEER). */
export function loadGrantPolicy(path = COMPUTE_GRANT_POLICY_PATH): GrantPolicy {
  const raw = parseYaml(readFileSync(path, 'utf8'));
  const overlay = readRelayOverlay() as { relay?: Record<string, unknown> } | null;
  if (!overlay?.relay || !Object.hasOwn(overlay.relay, 'runpod_serverless')) {
    return parseGrantPolicy(withRelayOverlay(raw, overlay));
  }
  // Host overlay only: relay.runpod_serverless: { endpoint: <id>, usd_per_hour: <rate>, max_usd_per_hour?: <ceiling>, max_workers?: <n> }
  const { runpod_serverless: host, ...relay } = overlay.relay;
  const policy = parseGrantPolicy(withRelayOverlay(raw, { ...overlay, relay }));
  const { endpoint, usd_per_hour: rate, max_usd_per_hour: ceiling, max_workers: workers } = (host ?? {}) as Record<string, unknown>;
  if (typeof endpoint === 'string' && /^[A-Za-z0-9_-]+$/.test(endpoint.trim()) &&
      typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
    policy.runpodServerlessHost = { endpoint: endpoint.trim(), usdPerHour: rate };
  }
  // the endpoint's most workers is set beside it: as many runs start at once, the others wait in our line (run-line.ts)
  const lane = policy.line?.lanes['runpod-serverless'];
  if (lane && typeof workers === 'number' && Number.isSafeInteger(workers) && workers > 0) lane.atOnce = workers;
  // The rate ceiling of the Serverless jobs is this relay's operating value (대표 12-13 «운영 값은 원장/오버레이 · 값 바꾸려 PR 금지»):
  // the host that picked the GPU pool sets it next to that pool's rate. The packaged value stays the default; the job's own
  // host_max_usd_per_hour (policy) clamps it, so a typo cannot open an unbounded hold. The hold (max_seconds × ceiling) follows it.
  if (typeof ceiling === 'number' && Number.isFinite(ceiling) && ceiling > 0) {
    for (const job of Object.values(policy.jobs)) {
      if (job.provider === 'runpod-serverless' && job.hostMaxUsdPerHour) job.maxUsdPerHour = Math.min(ceiling, job.hostMaxUsdPerHour);
    }
  }
  return policy;
}

/** The most one run of a job can cost (the hold), in micro-USD: a per-task price as is · else max_seconds × max_usd_per_hour. */
export const holdMicros = (job: GrantJobSpec): number =>
  job.usdPerRun != null ? Math.ceil(job.usdPerRun * 1e6) : Math.ceil((job.maxSeconds / 3600) * job.maxUsdPerHour * 1e6);

/** $0.10 for whole cents, $0.0983 otherwise (a remaining balance is never rounded up). */
export const usd = (micros: number): string => `$${(Math.round(micros) % 10_000 === 0 ? (micros / 1e6).toFixed(2) : (Math.floor(micros / 100) / 1e4).toFixed(4))}`;
export const parseUsd = (v: string): number => {
  const n = Number(String(v).replace(/^\$/, ''));
  if (!Number.isFinite(n) || n < 0) throw new Error(`not a dollar amount: ${v}`);
  return Math.round(n * 1e6);
};

// Share code — a seat ticket, not a secret key: ELN-XXXX-XXXX from 31 letters people do not confuse (no 0 O 1 I L).
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_RE = /^ELN-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/;
export function newShareCode(): string {
  const pick = () => Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  return `ELN-${pick()}-${pick()}`;
}
/** Typed or pasted code → canonical form (case, spaces, dashes forgiven) · null = not a code. */
export function normalizeShareCode(input: string): string | null {
  const s = String(input).toUpperCase().replace(/[^0-9A-Z]/g, '');
  const body = s.startsWith('ELN') ? s.slice(3) : s;
  if (body.length !== 8) return null;
  const code = `ELN-${body.slice(0, 4)}-${body.slice(4)}`;
  return CODE_RE.test(code) ? code : null;
}
/** A link (https://<relay>/g/<code> · elanous://grant/<code>) or a bare code → {code, relay?}. */
export function parseShareInput(input: string): { code: string; relay: string | null } | null {
  const t = String(input).trim();
  const web = /^(https?:\/\/[^/\s]+(?:\/[^\s]*?)?)\/g\/([A-Za-z0-9-]+)\/?$/.exec(t);
  if (web) { const code = normalizeShareCode(web[2]!); return code ? { code, relay: web[1]! } : null; }
  const deep = /^elanous:\/\/grant\/([A-Za-z0-9-]+)(?:\?relay=([^\s&]+))?$/.exec(t);
  if (deep) {
    const code = normalizeShareCode(deep[1]!);
    if (!code) return null;
    if (!deep[2]) return { code, relay: null };
    // a malformed %-escape or a relay that is not an http(s) origin = not a valid link (never throws)
    let relay: string;
    try { relay = decodeURIComponent(deep[2]); } catch { return null; }
    return /^https?:\/\/[^/\s]+$/.test(relay) ? { code, relay } : null;
  }
  const code = normalizeShareCode(t);
  return code ? { code, relay: null } : null;
}

/** Seat token — the only thing a seat holder keeps. The relay stores its sha256, never the token. */
export const newSeatToken = (): string => `egs_${randomBytes(32).toString('base64url')}`;
export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
export const newId = (prefix: string): string => `${prefix}_${randomBytes(6).toString('hex')}`;
