// NETWORK-PREFLIGHT-CHECK — policy, classification, alternatives, the IT request, `elanous doctor network`, and the standalone
// PowerShell script's embedded copy of the ONE target list.
import { describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { registerDoctorCommand } from './doctor-cli.js';
import {
  classify, detectProxy, formatPreflightKo, parseWinHttpSettings, itRequestText, parsePreflightPolicy, preflightPolicy, runNetworkPreflight, type FetchLike,
} from './network-preflight.js';
import { embed, PS1 } from '../../scripts/network-preflight-embed.js';
import { preflightPort } from './network-preflight-port.js';

const ROOT = resolve(import.meta.dir, '../..');
const YAML_TEXT = readFileSync(join(ROOT, 'graphs/policies/network-preflight.yaml'), 'utf8');

/** A network where the listed hosts are blocked (connection refused) and the rest answer 200 at once. */
function network(blocked: string[]): { fetchImpl: FetchLike } {
  return {
    fetchImpl: async (url) => {
      if (blocked.includes(new URL(url).host)) { const e = new Error('fetch failed'); (e as { cause?: unknown }).cause = { code: 'ECONNREFUSED' }; throw e; }
      return { status: 200 };
    },
  };
}

describe('network preflight policy', () => {
  test('the shipped list: one target per place, thresholds ordered, alternatives resolve', () => {
    const p = preflightPolicy();
    expect(p.slowMs).toBeLessThan(p.timeoutMs);
    const hosts = p.targets.map((t) => t.host);
    for (const h of ['updates.elanous.ai', 'github.com', 'registry.npmjs.org', 'grant.elanous.ai', 'chatgpt.com', 'auth.openai.com', 'api.openai.com']) expect(hosts).toContain(h);
    expect(p.targets.every((t) => t.alternatives.length > 0)).toBe(true);
    expect(p.targets.find((t) => t.id === 'updates-cdn')!.alternatives).toEqual(['github-mirror', 'kit']);
    expect(p.targets.find((t) => t.id === 'grant-relay')!.alternatives).toEqual(['chatgpt', 'openai-api', 'kit']);
    expect(p.targets.find((t) => t.id === 'chatgpt')!.alternatives).toEqual(['openai-api', 'grant-relay']);
    expect(p.targets.find((t) => t.id === 'openai-auth')!.alternatives).toEqual(['openai-api', 'grant-relay']);
    expect(p.targets.find((t) => t.id === 'openai-api')!.alternatives).toEqual(['chatgpt', 'grant-relay']);
  });
  test('refuses an unknown alternative, a url/host mismatch, slow ≥ timeout', () => {
    const base = { network_preflight: { version: 1, timeout_ms: 8000, slow_ms: 2500, kit_alternative: { ko: 'k', en: 'k' }, // 출처: #47916 graphs/policies/network-preflight.yaml timeout_ms 8000 · slow_ms 2500 (fixture mirrors the shipped values)
      targets: [{ id: 'a', host: 'a.example', url: 'https://a.example/', port: 443, purpose: { ko: 'x', en: 'x' }, required: true, alternatives: ['kit'] }] } };
    expect(parsePreflightPolicy(base).targets).toHaveLength(1);
    const bad = (f: (p: typeof base) => void) => { const c = structuredClone(base); f(c); return () => parsePreflightPolicy(c); };
    expect(bad((c) => { c.network_preflight.targets[0]!.alternatives = ['nope']; })).toThrow(/unknown nope/);
    expect(bad((c) => { c.network_preflight.targets[0]!.url = 'https://b.example/'; })).toThrow(/url\/host/);
    expect(bad((c) => { c.network_preflight.slow_ms = 9000; })).toThrow(/slow_ms/);
  });
});

describe('classify', () => {
  const p = { timeoutMs: 8000, slowMs: 2500 }; // 출처: #47916 graphs/policies/network-preflight.yaml timeout_ms 8000 · slow_ms 2500 (fixture mirrors the shipped values)
  test('pass / slow / blocked by time, 407, errors; TLS errors flag interception', () => {
    expect(classify(p, { ms: 120, httpStatus: 404 }).status).toBe('pass');
    expect(classify(p, { ms: 2500, httpStatus: 200 }).status).toBe('slow');
    expect(classify(p, { ms: 8000, httpStatus: null, error: null }).status).toBe('blocked');
    expect(classify(p, { ms: 50, httpStatus: 407 })).toEqual({ status: 'blocked', reason: 'HTTP 407 (proxy sign-in required)', tlsInterception: false });
    expect(classify(p, { ms: 30, error: 'ECONNREFUSED fetch failed' }).status).toBe('blocked');
    expect(classify(p, { ms: 30, error: 'SELF_SIGNED_CERT_IN_CHAIN self-signed certificate in certificate chain' }).tlsInterception).toBe(true);
  });
});

describe('report', () => {
  test('each policy target independently reports pass, refusal, slow, proxy 407 and TLS interception', async () => {
    const policy = preflightPolicy();
    for (const target of policy.targets) {
      for (const scenario of ['pass', 'refused', 'slow', 'proxy', 'tls'] as const) {
        let now = 0;
        const calls: string[] = [];
        const fetchImpl: FetchLike = async (url, init) => {
          calls.push(`${init.method} ${init.redirect} ${url}`);
          if (url !== target.url) return { status: 200 };
          if (scenario === 'refused') throw new Error('fetch failed', { cause: { code: 'ECONNREFUSED' } });
          if (scenario === 'tls') throw new Error('SELF_SIGNED_CERT_IN_CHAIN');
          if (scenario === 'proxy') return { status: 407 };
          // Let all other probes finish before advancing the shared fake clock.
          if (scenario === 'slow') { await new Promise(resolve => setTimeout(resolve, 0)); now = policy.slowMs; }
          return { status: 200 };
        };
        const report = await runNetworkPreflight({ policy, fetchImpl, now: () => now, platform: 'linux', env: {} });
        expect(calls.sort()).toEqual(policy.targets.map(t => `HEAD manual ${t.url}`).sort());
        const row = report.results.find(r => r.id === target.id)!;
        const expected = scenario === 'pass' ? 'pass' : scenario === 'slow' ? 'slow' : 'blocked';
        expect(row.status).toBe(expected);
        expect(report.results.filter(r => r.id !== target.id).every(r => r.status === 'pass')).toBe(true);
        expect(row.tlsInterception).toBe(scenario === 'tls');
        expect(report.blocked).toEqual(expected === 'blocked' ? [target.id] : []);
        expect(report.slow).toEqual(expected === 'slow' ? [target.id] : []);
        if (expected === 'pass') {
          expect(report.itRequest).toBeNull();
        } else {
          expect(row.alternatives.map(a => a.id)).toEqual(target.alternatives);
          expect(row.alternatives.every(a => a.available)).toBe(true);
          expect(report.itRequest!.ko).toContain(`허용 대상 도메인: ${target.host}`);
          expect(report.itRequest!.en).toContain(`Domains: ${target.host}`);
        }
      }
    }
  });
  test('registry + our domain blocked → both blocked, GitHub mirror and the kit offered, IT text names exactly those hosts', async () => {
    const r = await runNetworkPreflight({ ...network(['registry.npmjs.org', 'updates.elanous.ai']), env: {}, platform: 'linux' });
    expect(r.blocked.sort()).toEqual(['npm-registry', 'updates-cdn']);
    const cdn = r.results.find((x) => x.id === 'updates-cdn')!;
    expect(cdn.alternatives.map((a) => [a.id, a.available])).toEqual([['github-mirror', true], ['kit', true]]);
    const npm = r.results.find((x) => x.id === 'npm-registry')!;
    expect(npm.alternatives.map((a) => [a.id, a.available])).toEqual([['updates-cdn', false], ['github-mirror', true], ['kit', true]]);
    expect(r.itRequest!.ko).toContain('허용 대상 도메인: updates.elanous.ai, registry.npmjs.org');
    const named = /Domains: (.*)$/m.exec(r.itRequest!.en)![1]!.split(', ').sort();
    expect(named).toEqual(['registry.npmjs.org', 'updates.elanous.ai']);
    const text = formatPreflightKo(r);
    expect(text).toContain('차단  updates.elanous.ai:443');
    expect(text).toContain('고객 IT 요청 문안');
  });
  test('slow target: listed as slow, part of the IT text; all pass → no IT text', async () => {
    // real time: the slow host answers after 60 ms against a 30 ms «slow» line (the others at once)
    const policy = { ...preflightPolicy(), slowMs: 30, timeoutMs: 2000 }; // 출처: #47916 real-time scene — a 30 ms «slow» line against a 60 ms answer (test timing, not a bound)
    const fetchImpl: FetchLike = async (url) => {
      if (new URL(url).host === 'chatgpt.com') await new Promise((r) => setTimeout(r, 60));
      return { status: 200 };
    };
    const r = await runNetworkPreflight({ policy, fetchImpl, env: {}, platform: 'linux' });
    expect(r.slow).toEqual(['chatgpt']);
    expect(itRequestText(r.results)!.en).toContain('chatgpt.com (TCP 443, HTTPS)');
    const ok = await runNetworkPreflight({ ...network([]), env: {}, platform: 'linux' });
    expect(ok.itRequest).toBeNull();
    expect(formatPreflightKo(ok)).toContain('모든 대상 통과');
  });
  // WinHttpSettings blobs: DWORD size · counter · flags · n + proxy · m + bypass (what `netsh winhttp set proxy` writes)
  const blob = (flags: number, proxy: string, bypass = '') => {
    const b = Buffer.alloc(20 + proxy.length + bypass.length);
    b.writeUInt32LE(0x18, 0); b.writeUInt32LE(3, 4); b.writeUInt32LE(flags, 8);
    b.writeUInt32LE(proxy.length, 12); b.write(proxy, 16, 'latin1');
    b.writeUInt32LE(bypass.length, 16 + proxy.length); b.write(bypass, 20 + proxy.length, 'latin1');
    return b;
  };
  const DIRECT_HEX = '1800000000000000010000000000000000000000';
  const regRun = (winhttpHex: string | null, user = 'ProxyEnable    REG_DWORD    0x0\n') => (cmd: string, args: string[]) => {
    if (cmd === 'netsh') throw new Error('netsh prose must not be read');
    if (args.includes('WinHttpSettings')) return winhttpHex === null ? null : `\r\nHKEY_LOCAL_MACHINE\\...\\Connections\r\n    WinHttpSettings    REG_BINARY    ${winhttpHex}\r\n`;
    return user;
  };
  test('WinHttpSettings blob: direct (Windows default) · proxy set with bypass · short/inconsistent = no proxy', () => {
    expect(parseWinHttpSettings(Buffer.from(DIRECT_HEX, 'hex'))).toEqual({ proxy: null, bypass: null });
    expect(parseWinHttpSettings(blob(3, 'proxy.corp:8080', '<local>'))).toEqual({ proxy: 'proxy.corp:8080', bypass: '<local>' });
    expect(parseWinHttpSettings(blob(1, 'stale:1'))).toEqual({ proxy: null, bypass: null });
    expect(parseWinHttpSettings(Buffer.from('18000000', 'hex'))).toEqual({ proxy: null, bypass: null });
    const lying = blob(3, 'p:1'); lying.writeUInt32LE(999, 12);
    expect(parseWinHttpSettings(lying).proxy).toBeNull();
  });
  test('proxy: env (credentials stripped), WinHTTP from the registry blob, the user proxy — never netsh prose (Korean Windows)', () => {
    const p = detectProxy({ HTTPS_PROXY: 'http://user:pw@proxy.corp:8080' }, 'win32',
      regRun(blob(3, 'proxy.corp:8080').toString('hex').toUpperCase(), 'ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    proxy.corp:8080\n'));
    expect(p).toEqual({ env: ['HTTPS_PROXY=http://proxy.corp:8080'], winhttp: 'proxy.corp:8080', userProxy: 'proxy.corp:8080', detected: true });
    expect(detectProxy({}, 'win32', regRun(DIRECT_HEX)).detected).toBe(false);
    expect(detectProxy({}, 'win32', regRun(null)).winhttp).toBeNull();
    expect(detectProxy({}, 'linux').detected).toBe(false);
    // the Korean-localized netsh output that the old code misread as «proxy set»: a run that only answers netsh → no proxy
    const koreanNetsh = '현재 WinHTTP 프록시 설정:\n\n    직접 액세스(프록시 서버 없음).\n';
    const onlyNetsh = (cmd: string) => (cmd === 'netsh' ? koreanNetsh : null);
    expect(detectProxy({}, 'win32', onlyNetsh)).toEqual({ env: [], winhttp: null, userProxy: null, detected: false });
  });
  test('the source reads WinHTTP from the registry, not netsh (TS and the standalone ps1)', () => {
    expect(readFileSync(join(ROOT, 'src/cli/network-preflight.ts'), 'utf8')).not.toMatch(/run\('netsh'/);
    const ps1 = readFileSync(PS1, 'utf8');
    expect(ps1).not.toMatch(/& netsh/);
    expect(ps1).toContain('-Name WinHttpSettings');
  });
});

describe('elanous doctor network', () => {
  test('prints the Korean summary, writes both files with --save, exits 1 when a required target is blocked', async () => {
    const out: string[] = []; const codes: number[] = [];
    const report = await runNetworkPreflight({ ...network(['chatgpt.com']), env: {}, platform: 'linux' });
    const program = new Command();
    registerDoctorCommand(program, { out: { log: (l) => out.push(l) }, err: { error: () => undefined }, setExitCode: (c) => codes.push(c), networkPreflight: async () => report });
    const dir = mkdtempSync(join(tmpdir(), 'preflight-out-'));
    try {
      await program.parseAsync(['doctor', 'network', '--save', dir], { from: 'user' });
      expect(out.join('\n')).toContain('차단  chatgpt.com:443');
      expect(existsSync(join(dir, 'network-preflight.json'))).toBe(true);
      expect(JSON.parse(readFileSync(join(dir, 'network-preflight.json'), 'utf8')).blocked).toEqual(['chatgpt']);
      expect(readFileSync(join(dir, 'network-preflight.txt'), 'utf8')).toContain('고객 IT 요청 문안');
      expect(codes).toEqual([1]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('scripts/network-preflight.ps1', () => {
  const ps1 = readFileSync(PS1, 'utf8');
  test('carries exactly the YAML list (run bun scripts/network-preflight-embed.ts after editing the YAML)', () => {
    expect(embed(ps1, YAML_TEXT)).toBe(ps1);
    const json = /\$policyJson = '([^\n]*)'/.exec(ps1)![1]!.replace(/''/g, "'");
    expect(JSON.parse(json).targets.map((t: { id: string }) => t.id)).toEqual(preflightPolicy().targets.map((t) => t.id));
  });
  test('pure ASCII (PowerShell 5.1 reads BOM-less scripts as ANSI) and never sends anything', () => {
    expect(/[^\x00-\x7f]/.test(ps1)).toBe(false);
    expect(ps1).not.toMatch(/Invoke-RestMethod|Method\s*=\s*'POST'|UploadString|UploadFile/);
    expect(ps1).toContain("$req.Method = 'HEAD'");
  });
});

describe('symptom codes (doctor remedy catalog keys)', () => {
  test('failure kinds → one code: TLS interception > DNS > refused > timeout; all pass → ok', async () => {
    const { failureKind, preflightSymptom } = await import('./network-preflight.js');
    expect(failureKind({ reason: 'TLS: SELF_SIGNED_CERT_IN_CHAIN x', tlsInterception: true })).toBe('tls-intercepted');
    expect(failureKind({ reason: 'ENOTFOUND getaddrinfo ENOTFOUND x', tlsInterception: false })).toBe('dns');
    expect(failureKind({ reason: 'no answer in 8000 ms', tlsInterception: false })).toBe('timeout');
    expect(failureKind({ reason: 'HTTP 407 (proxy sign-in required)', tlsInterception: false })).toBe('refused');
    expect(preflightSymptom([])).toBe('ok');
    expect(preflightSymptom(['timeout', 'refused'])).toBe('NET_REFUSED');
    expect(preflightSymptom(['dns', 'tls-intercepted'])).toBe('NET_TLS_INTERCEPTED');
    const r = await runNetworkPreflight({ ...network(['registry.npmjs.org']), env: {}, platform: 'linux' });
    expect(r.code).toBe('NET_REFUSED');
  });
  test('preflightPort: npm refused → named in one line · all DNS → one code · TLS ≠ DNS · four kinds four codes', async () => {
    const endpoints = ['registry.npmjs.org', 'updates.elanous.ai', 'mirror.github'];
    const run = (map: Record<string, 'ok' | 'dns' | 'refused' | 'timeout' | 'tls-intercepted'>) => preflightPort({ endpoints, probe: async (e) => map[e] ?? 'ok' });
    expect(await run({})).toEqual({ code: 'ok', blocked: [], line: 'Network preflight: all 3 endpoints reachable' });
    const npm = await run({ 'registry.npmjs.org': 'refused' });
    expect(npm.blocked).toEqual(['registry.npmjs.org']);
    expect(npm.line).toContain('registry.npmjs.org');
    expect(npm.line.includes('\n')).toBe(false);
    const dns = await run(Object.fromEntries(endpoints.map((e) => [e, 'dns'])));
    expect(dns.blocked).toEqual(endpoints);
    const codes = [npm.code, dns.code, (await run({ 'updates.elanous.ai': 'tls-intercepted' })).code, (await run({ 'mirror.github': 'timeout' })).code];
    expect(new Set(codes).size).toBe(4);
  });
});
