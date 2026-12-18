// NETWORK-PREFLIGHT-CHECK — `elanous doctor network`: each place the app reaches → pass / blocked / slow, the proxy in the way,
// the automatic alternative the app has, and the allow-list request for the customer's IT (대표 12-18 14:1x).
// Observe: one HEAD-like request per target (headers only, policy timeout) · proxy env / WinHTTP / user proxy registry.
// Decide: blocked = no answer within timeout_ms, a network/TLS error or HTTP 407 · slow = answered after slow_ms.
// Repair/hand-off: alternatives from the policy (another mirror · the offline repair kit) and one copy-paste IT request.
// Nothing is sent anywhere. Policy (the ONE target list): graphs/policies/network-preflight.yaml — scripts/network-preflight.ps1
// embeds the same list (tested equal).
import { spawnSync } from 'node:child_process';
import preflightPack from '../../graphs/policies/network-preflight.yaml';

export interface PreflightTarget {
  id: string; host: string; url: string; port: number;
  purpose: { ko: string; en: string }; required: boolean; alternatives: string[];
}
export interface PreflightPolicy { timeoutMs: number; slowMs: number; kitAlternative: { ko: string; en: string }; targets: PreflightTarget[] }

export function parsePreflightPolicy(pack: unknown): PreflightPolicy {
  const p = (pack as { network_preflight?: Record<string, unknown> })?.network_preflight;
  if (!p || p.version !== 1) throw new Error('network_preflight.version must be 1');
  const num = (k: string) => { const v = p[k]; if (typeof v !== 'number' || !(v > 0)) throw new Error(`network_preflight.${k}`); return v; };
  const targets = p.targets as PreflightTarget[];
  if (!Array.isArray(targets) || !targets.length) throw new Error('network_preflight.targets');
  const ids = new Set<string>();
  for (const t of targets) {
    if (!t?.id || !/^[a-z0-9-]+$/.test(t.id) || ids.has(t.id)) throw new Error(`network_preflight.targets.id ${t?.id}`);
    ids.add(t.id);
    if (!/^https:\/\//.test(t.url ?? '') || new URL(t.url).host !== t.host) throw new Error(`network_preflight.targets.${t.id}.url/host`);
    if (!t.purpose?.ko || !t.purpose?.en) throw new Error(`network_preflight.targets.${t.id}.purpose`);
    if (!Array.isArray(t.alternatives)) throw new Error(`network_preflight.targets.${t.id}.alternatives`);
  }
  for (const t of targets) for (const a of t.alternatives) {
    if (a !== 'kit' && !ids.has(a)) throw new Error(`network_preflight.targets.${t.id}.alternatives: unknown ${a}`);
  }
  const kit = p.kit_alternative as { ko: string; en: string };
  if (!kit?.ko || !kit?.en) throw new Error('network_preflight.kit_alternative');
  const timeoutMs = num('timeout_ms');
  const slowMs = num('slow_ms');
  if (slowMs >= timeoutMs) throw new Error('network_preflight.slow_ms must be below timeout_ms');
  return { timeoutMs, slowMs, kitAlternative: kit, targets };
}

let cached: PreflightPolicy | null = null;
export function preflightPolicy(): PreflightPolicy { return (cached ??= parsePreflightPolicy(preflightPack)); }

export type PreflightStatus = 'pass' | 'slow' | 'blocked';
export interface TargetResult {
  id: string; host: string; port: number; purpose: { ko: string; en: string }; required: boolean;
  status: PreflightStatus; ms: number | null; httpStatus: number | null; reason: string | null;
  /** A TLS chain the PC does not trust — often a company proxy that opens HTTPS. */
  tlsInterception: boolean;
  alternatives: { id: string; ko: string; en: string; available: boolean }[];
}

const TLS_CODES = /SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_GET_ISSUER_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_UNTRUSTED|DEPTH_ZERO_SELF_SIGNED|ERR_CERT_AUTHORITY_INVALID/;

/** pass / slow / blocked from what happened: no answer, an error, HTTP 407, or the time it took. */
export function classify(policy: Pick<PreflightPolicy, 'timeoutMs' | 'slowMs'>, outcome: { ms: number; httpStatus?: number | null; error?: string | null }): { status: PreflightStatus; reason: string | null; tlsInterception: boolean } {
  if (outcome.error) {
    const tls = TLS_CODES.test(outcome.error);
    return { status: 'blocked', reason: tls ? `TLS: ${outcome.error}` : outcome.error, tlsInterception: tls };
  }
  if (outcome.httpStatus === 407) return { status: 'blocked', reason: 'HTTP 407 (proxy sign-in required)', tlsInterception: false };
  if (outcome.ms >= policy.timeoutMs) return { status: 'blocked', reason: `no answer in ${policy.timeoutMs} ms`, tlsInterception: false };
  if (outcome.ms >= policy.slowMs) return { status: 'slow', reason: `answered after ${outcome.ms} ms`, tlsInterception: false };
  return { status: 'pass', reason: null, tlsInterception: false };
}

export type FetchLike = (url: string, init: { method: string; signal: AbortSignal; redirect: 'manual' }) => Promise<{ status: number }>;

function errorText(error: unknown): string {
  const e = error as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } };
  if (e?.name === 'AbortError' || e?.name === 'TimeoutError') return '';
  return [e?.cause?.code ?? e?.code, e?.cause?.message ?? e?.message].filter(Boolean).join(' ').slice(0, 200) || String(error);
}

export async function probeTarget(target: PreflightTarget, policy: PreflightPolicy, fetchImpl: FetchLike, now: () => number = Date.now) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), policy.timeoutMs);
  const started = now();
  try {
    // HEAD keeps it light; a server answering at all (any status but 407) means the network is open.
    const res = await fetchImpl(target.url, { method: 'HEAD', signal: ac.signal, redirect: 'manual' });
    return { ms: now() - started, httpStatus: res.status, error: null };
  } catch (error) {
    const ms = now() - started;
    const text = errorText(error);
    return { ms: text ? ms : Math.max(ms, policy.timeoutMs), httpStatus: null, error: text || null };
  } finally { clearTimeout(timer); }
}

export interface ProxyInfo { env: string[]; winhttp: string | null; userProxy: string | null; detected: boolean }

export const WINHTTP_KEY = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\\Connections';

/** WinHTTP's default proxy (`netsh winhttp set proxy` writes it): the WinHttpSettings REG_BINARY blob —
 *  DWORD size · DWORD counter · DWORD flags (1 = direct · bit 2 = proxy) · DWORD n + n bytes proxy · DWORD m + m bytes bypass.
 *  Locale-independent. A short or inconsistent blob reads as «no proxy» (null), never a guess. */
export function parseWinHttpSettings(blob: Uint8Array): { proxy: string | null; bypass: string | null } {
  const b = Buffer.from(blob);
  if (b.length < 16) return { proxy: null, bypass: null };
  const flags = b.readUInt32LE(8);
  const proxyLen = b.readUInt32LE(12);
  if (16 + proxyLen > b.length) return { proxy: null, bypass: null };
  const proxy = b.subarray(16, 16 + proxyLen).toString('latin1');
  let bypass: string | null = null;
  const at = 16 + proxyLen;
  if (at + 4 <= b.length) {
    const n = b.readUInt32LE(at);
    if (at + 4 + n <= b.length && n > 0) bypass = b.subarray(at + 4, at + 4 + n).toString('latin1');
  }
  return { proxy: (flags & 2) && proxy ? proxy : null, bypass };
}

/** Proxy settings that can stand between the PC and a target (values without credentials). */
export function detectProxy(env: Record<string, string | undefined>, platform: NodeJS.Platform, run: (cmd: string, args: string[]) => string | null = defaultRun): ProxyInfo {
  const strip = (v: string) => v.replace(/\/\/[^@/]*@/, '//');
  const envHits = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']
    .filter((k) => env[k]).map((k) => `${k}=${strip(env[k]!)}`);
  let winhttp: string | null = null;
  let userProxy: string | null = null;
  if (platform === 'win32') {
    // WinHTTP from the registry value, never from `netsh` prose (localized: Korean Windows misread — review r1 #47916).
    const w = run('reg', ['query', WINHTTP_KEY, '/v', 'WinHttpSettings']);
    const hex = w ? /WinHttpSettings\s+REG_BINARY\s+([0-9A-Fa-f]+)/.exec(w)?.[1] : undefined;
    winhttp = hex ? parseWinHttpSettings(Buffer.from(hex, 'hex')).proxy : null;
    const r = run('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings']);
    if (r && /ProxyEnable\s+REG_DWORD\s+0x1/i.test(r)) userProxy = /ProxyServer\s+REG_SZ\s+(\S+)/i.exec(r)?.[1] ?? 'enabled';
    else if (r && /AutoConfigURL\s+REG_SZ\s+(\S+)/i.test(r)) userProxy = `PAC ${/AutoConfigURL\s+REG_SZ\s+(\S+)/i.exec(r)![1]}`;
  }
  return { env: envHits, winhttp, userProxy, detected: envHits.length > 0 || !!winhttp || !!userProxy };
}

function defaultRun(cmd: string, args: string[]): string | null {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5000, windowsHide: true });
  return r.status === 0 ? r.stdout : null;
}

export interface PreflightReport {
  v: 1; checkedAt: string; platform: string; proxy: ProxyInfo;
  results: TargetResult[];
  blocked: string[]; slow: string[];
  /** 'ok' or one symptom code for the doctor remedy catalog (preflightSymptom). */
  code: string;
  itRequest: { ko: string; en: string } | null;
}

/** Each blocked/slow target's alternatives: another target that passed, or the offline kit (always available). */
export function alternativesFor(target: PreflightTarget, statusById: Map<string, PreflightStatus>, policy: PreflightPolicy) {
  return target.alternatives.map((id) => {
    if (id === 'kit') return { id, ...policy.kitAlternative, available: true };
    const t = policy.targets.find((x) => x.id === id)!;
    const ok = statusById.get(id) === 'pass' || statusById.get(id) === 'slow';
    return { id, ko: `${t.host} — ${t.purpose.ko}`, en: `${t.host} — ${t.purpose.en}`, available: ok };
  });
}

/** One copy-paste request for the customer's IT: exactly the blocked/slow hosts, port, purpose and the security note. */
export function itRequestText(results: readonly TargetResult[]): { ko: string; en: string } | null {
  const need = results.filter((r) => r.status !== 'pass');
  if (!need.length) return null;
  const hosts = [...new Set(need.map((r) => r.host))];
  const koLines = need.map((r) => `- ${r.host} (TCP ${r.port}, HTTPS) — ${r.purpose.ko}${r.required ? ' [필수]' : ''}`);
  const enLines = need.map((r) => `- ${r.host} (TCP ${r.port}, HTTPS) — ${r.purpose.en}${r.required ? ' [required]' : ''}`);
  const ko = [
    '[허용 요청] Elanous 데스크톱 환경',
    '아래 도메인으로 나가는 HTTPS(443) 연결 허용을 부탁드립니다.',
    ...koLines,
    '보안 설명: 내려받는 수리 부품은 내용 해시(sha256)로 주소가 정해지고 Elanous 서명(Ed25519)이 검증된 것만 설치됩니다. 고객 데이터는 전송하지 않습니다(점검 결과도 사용자가 동의해 보낼 때만).',
    `허용 대상 도메인: ${hosts.join(', ')}`,
  ].join('\n');
  const en = [
    '[Allow-list request] Elanous desktop environment',
    'Please allow outbound HTTPS (443) to the domains below.',
    ...enLines,
    'Security note: repair parts are content-addressed (sha256) and installed only after the Elanous signature (Ed25519) verifies. No customer data is sent (this report too only when the user chooses to send it).',
    `Domains: ${hosts.join(', ')}`,
  ].join('\n');
  return { ko, en };
}

/** Why a target is blocked, in the four kinds the doctor remedy catalog tells apart. */
export type FailureKind = 'dns' | 'refused' | 'timeout' | 'tls-intercepted';

export function failureKind(r: Pick<TargetResult, 'reason' | 'tlsInterception'>): FailureKind {
  if (r.tlsInterception) return 'tls-intercepted';
  const reason = r.reason ?? '';
  if (/ENOTFOUND|EAI_AGAIN|NameResolution|getaddrinfo/i.test(reason)) return 'dns';
  if (/^no answer in/.test(reason) || /ETIMEDOUT|Timeout/i.test(reason)) return 'timeout';
  return 'refused';
}

/** One symptom code for a preflight: 'ok' · else the strongest kind among the blocked targets (a company proxy opening HTTPS
 *  outranks a name that does not resolve, which outranks a refusal, which outranks silence). */
export const PREFLIGHT_SYMPTOMS: Record<FailureKind, string> = {
  'tls-intercepted': 'NET_TLS_INTERCEPTED', dns: 'NET_DNS_UNRESOLVED', refused: 'NET_REFUSED', timeout: 'NET_TIMEOUT',
};
const KIND_ORDER: readonly FailureKind[] = ['tls-intercepted', 'dns', 'refused', 'timeout'];
export function preflightSymptom(kinds: readonly FailureKind[]): string {
  const k = KIND_ORDER.find((x) => kinds.includes(x));
  return k ? PREFLIGHT_SYMPTOMS[k] : 'ok';
}

export interface PreflightDeps { policy?: PreflightPolicy; fetchImpl?: FetchLike; env?: Record<string, string | undefined>; platform?: NodeJS.Platform; run?: (cmd: string, args: string[]) => string | null; now?: () => number; clock?: () => Date }

export async function runNetworkPreflight(deps: PreflightDeps = {}): Promise<PreflightReport> {
  const policy = deps.policy ?? preflightPolicy();
  const fetchImpl = deps.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const platform = deps.platform ?? process.platform;
  const outcomes = await Promise.all(policy.targets.map((t) => probeTarget(t, policy, fetchImpl, deps.now)));
  const statusById = new Map<string, PreflightStatus>();
  const classified = policy.targets.map((t, i) => {
    const c = classify(policy, outcomes[i]!);
    statusById.set(t.id, c.status);
    return { t, o: outcomes[i]!, c };
  });
  const results: TargetResult[] = classified.map(({ t, o, c }) => ({
    id: t.id, host: t.host, port: t.port, purpose: t.purpose, required: t.required,
    status: c.status, ms: o.error ? null : o.ms, httpStatus: o.httpStatus, reason: c.reason, tlsInterception: c.tlsInterception,
    alternatives: c.status === 'pass' ? [] : alternativesFor(t, statusById, policy),
  }));
  return {
    v: 1, checkedAt: (deps.clock?.() ?? new Date()).toISOString(), platform,
    proxy: detectProxy(deps.env ?? process.env, platform, deps.run),
    results,
    blocked: results.filter((r) => r.status === 'blocked').map((r) => r.id),
    slow: results.filter((r) => r.status === 'slow').map((r) => r.id),
    code: preflightSymptom(results.filter((r) => r.status === 'blocked').map(failureKind)),
    itRequest: itRequestText(results),
  };
}

const MARK: Record<PreflightStatus, string> = { pass: '통과', slow: '느림', blocked: '차단' };

/** The human summary (Korean): a table, then per blocked/slow target its alternatives, then the IT request. */
export function formatPreflightKo(report: PreflightReport): string {
  const lines = ['네트워크 사전 점검 (Elanous)', `점검 시각: ${report.checkedAt}`, ''];
  for (const r of report.results) {
    lines.push(`${MARK[r.status]}  ${r.host}:${r.port}  ${r.ms === null ? '-' : `${r.ms} ms`}  ${r.purpose.ko}${r.reason ? `  (${r.reason})` : ''}${r.tlsInterception ? '  [회사 프록시가 HTTPS 를 여는 것으로 보임]' : ''}`);
  }
  lines.push('', report.proxy.detected
    ? `프록시: ${[...report.proxy.env, report.proxy.winhttp && `WinHTTP ${report.proxy.winhttp}`, report.proxy.userProxy && `사용자 ${report.proxy.userProxy}`].filter(Boolean).join(' · ')}`
    : '프록시: 감지 안 됨');
  const need = report.results.filter((r) => r.status !== 'pass');
  if (!need.length) { lines.push('', '모든 대상 통과 — 조치 필요 없음.'); return lines.join('\n'); }
  lines.push('', '자동 대안:');
  for (const r of need) {
    lines.push(`- ${r.host}:`);
    if (!r.alternatives.length) lines.push('    대안 없음 — 허용이 필요합니다.');
    for (const a of r.alternatives) lines.push(`    ${a.available ? '사용 가능' : '이것도 막힘'} · ${a.ko}`);
  }
  if (report.itRequest) lines.push('', '--- 고객 IT 요청 문안 (복사해서 보내기) ---', report.itRequest.ko, '', report.itRequest.en, '--- 끝 ---');
  return lines.join('\n');
}
