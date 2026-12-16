// GCP-KEYLESS-AUTOMATION-AUTH (0.4.18 P0 · 대표 12-17 «gcloud auth login 이 필요 없는 구조로 · SA 로 하기로 했었다»).
// S: the guardian census, the spot graph and the RES roster called gcloud as the human login → impersonating the automation SA.
//    When the human re-auth expired (12-17 02:2x «Reauthentication failed») every GCP read went blind at once.
// C: the only long-lived credential HQ already holds is the AWS IAM user in `eln secret` — no human session is involved.
// Q: how do the automation seams reach GCP without a human token, and fail loudly (never a quiet «0 VMs») when they cannot?
// A: Workload Identity Federation — the AWS identity exchanges for a short-lived token of a GCP service account (no key file ·
//    nothing to expire). This module is the ONE place that turns `eln secret` into a gcloud environment:
//      reader = the census/roster SA (compute.viewer) · actor = the spot/launch SA (compute admin · keep-on VMs refused here).
//    The credential config (not a secret · names the pool and the SA) lives in eln secret under the policy's name; the AWS keys are
//    injected from eln secret into the child env only (values never printed, never argv).
//    mode `legacy` = this host has no WIF config (the old human-session path, unchanged) · `unmeasurable` = WIF is configured but
//    a credential is missing/invalid → callers report «측정 불가» (red), never «absent».
// Policy: graphs/policies/vm-organs.yaml `gcp_auth` (secret names · AWS env names · keep-on label keys).
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export type GcpAutomationRole = 'reader' | 'actor';
export interface GcpAuthPolicy {
  readonly wif: Readonly<Record<GcpAutomationRole, string>>;
  readonly awsEnv: readonly string[];
  readonly awsRegion: string;
  readonly keepOnLabels: readonly string[];
}
export type GcpAuth =
  | { readonly mode: 'wif'; readonly role: GcpAutomationRole; readonly env: NodeJS.ProcessEnv; readonly serviceAccount: string; readonly credFile: string }
  | { readonly mode: 'legacy'; readonly role: GcpAutomationRole; readonly env: NodeJS.ProcessEnv }
  | { readonly mode: 'unmeasurable'; readonly role: GcpAutomationRole; readonly reason: string };

export const GCP_AUTH_POLICY = resolve(import.meta.dir, '../../graphs/policies/vm-organs.yaml');
const DEFAULT_POLICY: GcpAuthPolicy = {
  wif: { reader: 'GCP_WIF_CRED_CONFIG', actor: 'GCP_WIF_CRED_CONFIG_ACTOR' },
  awsEnv: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'],
  awsRegion: 'us-east-1',
  keepOnLabels: ['elanous-keep-on', 'keep-on'],
};

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(x => x.trim()) : []);
/** Parse `gcp_auth` (pure) · a missing block = the defaults · a present but malformed field keeps its default. */
export function parseGcpAuthPolicy(text: string): GcpAuthPolicy {
  const y = (parse(text) ?? {}) as Record<string, unknown>;
  const g = (y.gcp_auth ?? {}) as Record<string, unknown>;
  const w = (g.wif ?? {}) as Record<string, unknown>;
  const name = (v: unknown, d: string) => (typeof v === 'string' && /^[A-Z0-9_]+$/.test(v) ? v : d);
  const awsEnv = strs(g.aws_env); const keepOn = strs(g.keep_on_labels);
  return {
    wif: { reader: name(w.reader, DEFAULT_POLICY.wif.reader), actor: name(w.actor, DEFAULT_POLICY.wif.actor) },
    awsEnv: awsEnv.length ? awsEnv : DEFAULT_POLICY.awsEnv,
    awsRegion: typeof g.aws_region === 'string' && /^[a-z0-9-]+$/.test(g.aws_region) ? g.aws_region : DEFAULT_POLICY.awsRegion,
    keepOnLabels: keepOn.length ? keepOn : DEFAULT_POLICY.keepOnLabels,
  };
}
export function loadGcpAuthPolicy(path = GCP_AUTH_POLICY): GcpAuthPolicy {
  try { return parseGcpAuthPolicy(readFileSync(path, 'utf8')); } catch { return DEFAULT_POLICY; }
}

export interface GcpAuthDeps {
  readonly getSecret?: (id: string) => string | undefined;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly policy?: GcpAuthPolicy;
  /** where the (non-secret) credential config is written · default a 0700 dir under the OS temp dir */
  readonly credDir?: string;
}
/** The vault read · a vault that cannot be read THROWS (→ unmeasurable), never «no config» (→ the human-session path). */
const liveGetSecret = (id: string): string | undefined =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require('../nexus/config/secrets/index.js') as typeof import('../nexus/config/secrets/index.js')).getSecret(id);

/** Env names a human-session gcloud would otherwise pick up — dropped in WIF mode so no human token can leak into the call. */
export const HUMAN_SESSION_ENV = ['CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT', 'CLOUDSDK_CORE_ACCOUNT', 'CLOUDSDK_AUTH_ACCESS_TOKEN_FILE'];

/** The one door: role → the gcloud child environment. Never prints or returns a secret value outside `env`. */
export function gcpAutomationAuth(role: GcpAutomationRole, deps: GcpAuthDeps = {}): GcpAuth {
  const policy = deps.policy ?? loadGcpAuthPolicy();
  const get = deps.getSecret ?? liveGetSecret;
  const base = deps.baseEnv ?? process.env;
  let raw: string | undefined;
  try { raw = get(policy.wif[role]); } catch (e) { return { mode: 'unmeasurable', role, reason: `vault unreadable: ${String((e as Error)?.message ?? e).slice(0, 120)}` }; }
  if (!raw || !raw.trim()) return { mode: 'legacy', role, env: { ...base } };
  let cfg: { type?: unknown; service_account_impersonation_url?: unknown; credential_source?: { environment_id?: unknown } };
  try { cfg = JSON.parse(raw) as typeof cfg; } catch { return { mode: 'unmeasurable', role, reason: `${policy.wif[role]} is not JSON` }; }
  if (cfg.type !== 'external_account') return { mode: 'unmeasurable', role, reason: `${policy.wif[role]} is not an external_account config` };
  const sa = typeof cfg.service_account_impersonation_url === 'string' ? /serviceAccounts\/([^:/]+@[^:/]+):/.exec(cfg.service_account_impersonation_url)?.[1] ?? '' : '';
  if (!sa) return { mode: 'unmeasurable', role, reason: `${policy.wif[role]} names no service account` };
  const env: NodeJS.ProcessEnv = { ...base };
  for (const n of HUMAN_SESSION_ENV) delete env[n];
  // Google's AWS credential_source carries environment_id «aws» + a format version (the AWS subject is then read from env)
  if (typeof cfg.credential_source?.environment_id === 'string' && /^aws\d+$/.test(cfg.credential_source.environment_id)) {
    for (const n of policy.awsEnv) {
      let v: string | undefined;
      try { v = get(n) ?? base[n]; } catch { return { mode: 'unmeasurable', role, reason: `vault unreadable for ${n}` }; }
      if (!v) return { mode: 'unmeasurable', role, reason: `AWS credential ${n} missing (WIF subject)` };
      env[n] = v;
    }
    delete env.AWS_PROFILE; delete env.AWS_SESSION_TOKEN;
    if (!env.AWS_REGION && !env.AWS_DEFAULT_REGION) env.AWS_REGION = policy.awsRegion;
  }
  const dir = deps.credDir ?? join(tmpdir(), `elanous-gcp-wif-${process.getuid?.() ?? 'u'}`);
  const credFile = join(dir, `${role}.json`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700);   // an existing dir is tightened too
    writeFileSync(credFile, raw, { mode: 0o600 }); chmodSync(credFile, 0o600);
  } catch (e) { return { mode: 'unmeasurable', role, reason: `credential config not writable: ${String((e as Error)?.message ?? e).slice(0, 120)}` }; }
  env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE = credFile;
  env.GOOGLE_APPLICATION_CREDENTIALS = credFile;
  return { mode: 'wif', role, env, serviceAccount: sa, credFile };
}

/** The impersonation / account flags a call needs: none in WIF mode (the config already is the SA) · the legacy flags otherwise. */
export function gcpAuthArgs(auth: GcpAuth, legacyImpersonate: string | null): string[] {
  return auth.mode === 'legacy' && legacyImpersonate ? [`--impersonate-service-account=${legacyImpersonate}`] : [];
}

export type GcpFailureKind = 'auth' | 'permission' | 'other';
/** stderr → why a gcloud call failed · `auth` = the credential itself (expired human session · WIF exchange refused). */
export function classifyGcpFailure(stderr: string): GcpFailureKind {
  const s = stderr.toLowerCase();
  if (/reauthentication failed|refreshing your current auth tokens|gcloud auth login|invalid_grant|unable to acquire impersonated credentials|sts\.googleapis\.com|invalid_target|unable to retrieve aws/.test(s)) return 'auth';
  if (/permission_denied|permission '|forbidden|403/.test(s)) return 'permission';
  return 'other';
}

/** The actor's stop/delete guard: a VM carrying a keep-on label (policy keys · value true) is refused — the label is the
 *  «ask 대표 first» mark and only its explicit removal (the approved od-stop step) opens the door. */
export function gcpStopGuard(labels: Readonly<Record<string, string | undefined>> | null | undefined, policy: GcpAuthPolicy = loadGcpAuthPolicy()):
  { allowed: true } | { allowed: false; reason: string } {
  for (const k of policy.keepOnLabels) {
    const v = labels?.[k];
    if (v !== undefined && String(v).toLowerCase() !== 'false') return { allowed: false, reason: `refused: keep-on label ${k}=${v}` };
  }
  return { allowed: true };
}
