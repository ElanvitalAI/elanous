// NETWORK-PREFLIGHT-CHECK — a company network that blocks the npm registry AND our own domain (대표 12-18 «우리 도메인도 허용 요청
// 구조면 기업 정책에 막힌다»): the preflight names both as blocked, offers what still works (the GitHub mirror · the offline repair
// kit) and hands IT one request naming exactly the blocked domains.
// Real parts: the real policy (graphs/policies/network-preflight.yaml), runNetworkPreflight, the Korean formatter and the IT text;
// the network is a fake fetch that refuses registry.npmjs.org and updates.elanous.ai like a firewall (ECONNREFUSED).
// C1 both blocked, everything else passes · C2 each blocked target offers an available alternative (GitHub mirror and/or kit) ·
// C3 the IT request names exactly the blocked domains · mutation — the alternatives dropped from the policy → C2 RED.
// 🔗 내부 문서 `DESKTOP-APP`
import type { SimWorldScenario } from '../types.js';
import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { embed, PS1 } from '../../../../scripts/network-preflight-embed.js';
import { formatPreflightKo, preflightPolicy, runNetworkPreflight, type FetchLike, type PreflightPolicy, type PreflightReport } from '../../../cli/network-preflight.js';

const BLOCKED = ['registry.npmjs.org', 'updates.elanous.ai'];
const firewall: FetchLike = async (url) => {
  if (BLOCKED.includes(new URL(url).host)) {
    const e = new Error('fetch failed');
    (e as { cause?: unknown }).cause = { code: 'ECONNREFUSED' };
    throw e;
  }
  return { status: 200 };
};

/** The verdict a person (and IT) acts on — null = right, otherwise what is wrong. */
export function judge(report: PreflightReport): string | null {
  const blockedHosts = report.results.filter((r) => r.status === 'blocked').map((r) => r.host).sort();
  if (blockedHosts.join() !== [...BLOCKED].sort().join()) return `blocked = ${blockedHosts.join()}`;
  for (const r of report.results.filter((x) => x.status === 'blocked')) {
    const usable = r.alternatives.filter((a) => a.available).map((a) => a.id);
    if (!usable.includes('kit') || (r.host === 'updates.elanous.ai' && !usable.includes('github-mirror'))) return `${r.host}: no usable alternative (${usable.join() || 'none'})`;
  }
  const named = /Domains: (.*)$/m.exec(report.itRequest?.en ?? '')?.[1]?.split(', ').sort() ?? [];
  if (named.join() !== [...BLOCKED].sort().join()) return `IT request names ${named.join()}`;
  const korean = /허용 대상 도메인: (.*)$/m.exec(report.itRequest?.ko ?? '')?.[1]?.split(', ').sort() ?? [];
  if (korean.join() !== [...BLOCKED].sort().join()) return `Korean IT request: expected ${[...BLOCKED].sort().join()}; observed ${korean.join()}`;
  if (!formatPreflightKo(report).includes('고객 IT 요청 문안')) return 'Korean summary has no IT request';
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NETWORK-PREFLIGHT-CHECK',
  title: 'Network preflight: registry and our domain blocked → named, alternatives offered, one IT request for exactly those domains',
  async run(ctx) {
    const report = await runNetworkPreflight({ fetchImpl: firewall, env: {}, platform: 'linux' });
    const verdict = judge(report);
    ctx.recorder.event('desktop.network-preflight.blocked-two', { blocked: report.blocked, verdict });
    if (verdict) return { ok: false, diff: verdict };
    // Exercise the shipped command without supplying a precomputed report. Only the network is faked.
    const originalFetch = globalThis.fetch;
    const output: string[] = [];
    const exits: number[] = [];
    try {
      globalThis.fetch = firewall as unknown as typeof fetch;
      const program = new Command();
      registerDoctorCommand(program, { out: { log: (line) => { output.push(line); } }, setExitCode: (code) => { exits.push(code); } });
      await program.parseAsync(['doctor', 'network', '--json'], { from: 'user' });
    } finally {
      globalThis.fetch = originalFetch;
    }
    let commandReport: PreflightReport;
    try { commandReport = JSON.parse(output.join('\n')) as PreflightReport; }
    catch { return { ok: false, diff: `doctor network: expected JSON report; observed ${output.join('\n')}` }; }
    const commandVerdict = judge(commandReport);
    ctx.recorder.event('desktop.network-preflight.doctor', { blocked: commandReport.blocked, verdict: commandVerdict, exits });
    if (commandVerdict) return { ok: false, diff: `doctor network: expected both blocked hosts, usable alternatives and IT request; observed ${commandVerdict}` };
    if (exits.join() !== '1') return { ok: false, diff: `doctor network: expected exit 1; observed ${exits.join() || 'no exit code'}` };
    const script = readFileSync(PS1, 'utf8');
    const yaml = readFileSync(join(process.cwd(), 'graphs/policies/network-preflight.yaml'), 'utf8');
    if (embed(script, yaml) !== script) return { ok: false, diff: 'PowerShell embedded policy differs from YAML; run bun scripts/network-preflight-embed.ts' };
    // A changed embedded threshold must be caught by the same comparison, without touching the shipped script.
    const staleScript = script.replace(/"timeout_ms":(\d+)/, (_match, value: string) => `"timeout_ms":${Number(value) + 1}`);
    if (staleScript === script || embed(staleScript, yaml) === staleScript) {
      return { ok: false, diff: 'embedded policy mutation: expected mismatch with YAML; observed no mismatch' };
    }
    // mutation — a policy without alternatives must turn the verdict RED (the scene can tell the fix apart)
    const bare: PreflightPolicy = { ...preflightPolicy(), targets: preflightPolicy().targets.map((t) => ({ ...t, alternatives: [] })) };
    const mutated = judge(await runNetworkPreflight({ policy: bare, fetchImpl: firewall, env: {}, platform: 'linux' }));
    ctx.recorder.event('desktop.network-preflight.mutation', { verdict: mutated });
    if (!mutated) return { ok: false, diff: 'mutation (no alternatives) still judged right' };
    // Korean Windows direct access must not be mistaken for a configured proxy.
    const direct = await runNetworkPreflight({ fetchImpl: firewall, env: {}, platform: 'win32',
      run: (cmd, args) => cmd === 'netsh' ? '직접 액세스(프록시 서버 없음).' :
        args.includes('WinHttpSettings') ? 'WinHttpSettings    REG_BINARY    4600000000000000010000000000000000000000' : null });
    ctx.recorder.event('desktop.network-preflight.windows-direct', { proxy: direct.proxy });
    if (direct.proxy.detected || direct.proxy.winhttp !== null) {
      return { ok: false, reason: 'Direct Windows access must not report a proxy', diff: JSON.stringify(direct.proxy) };
    }
    for (const host of ['grant.elanous.ai', 'chatgpt.com', 'auth.openai.com', 'api.openai.com']) {
      const r = await runNetworkPreflight({
        fetchImpl: async (url) => {
          if (new URL(url).host === host) throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
          return { status: 200 };
        },
        env: {},
        platform: 'linux',
      });
      const row = r.results.find((x) => x.host === host);
      if (!row || row.status !== 'blocked' || !row.alternatives.some((a) => a.available)) {
        return { ok: false, reason: `${host} has no usable alternative`, diff: JSON.stringify(row?.alternatives ?? []) };
      }
      if (!r.itRequest?.ko.includes(`허용 대상 도메인: ${host}`) || !r.itRequest?.en.includes(`Domains: ${host}`)) {
        return { ok: false, reason: `${host} missing from IT request`, diff: JSON.stringify(r.itRequest) };
      }
    }
    // Exercise classification through the shipped preflight, with only the network faked.
    for (const fault of ['407', 'tls'] as const) {
      const host = 'updates.elanous.ai';
      const r = await runNetworkPreflight({ env: {}, platform: 'linux', fetchImpl: async (url) => {
        if (new URL(url).host !== host) return { status: 200 };
        if (fault === '407') return { status: 407 };
        throw Object.assign(new Error('fetch failed'), { cause: { code: 'SELF_SIGNED_CERT_IN_CHAIN' } });
      } });
      const row = r.results.find((x) => x.host === host);
      const hint = fault === '407' ? row?.reason?.includes('proxy') : row?.tlsInterception && formatPreflightKo(r).includes('회사 프록시가 HTTPS');
      if (row?.status !== 'blocked' || !hint) return { ok: false, diff: `${fault}: expected blocked and proxy hint; observed ${JSON.stringify(row)}` };
    }
    // A clock-controlled slow network must name all affected hosts, offer alternatives,
    // and make only bodyless HEAD probes (no report transmission).
    const policy = preflightPolicy();
    let ticks = 0;
    const requests: { url: string; method: string; redirect: string; body: boolean }[] = [];
    const slow = await runNetworkPreflight({ env: { HTTPS_PROXY: 'http://proxy.invalid:8080' }, platform: 'linux',
      now: () => ticks++ < policy.targets.length ? 0 : policy.slowMs,
      fetchImpl: async (url, init) => {
        requests.push({ url, method: init.method, redirect: init.redirect, body: 'body' in init });
        return { status: 200 };
      } });
    const expectedHosts = policy.targets.map((t) => t.host).sort().join(', ');
    const koHosts = /허용 대상 도메인: (.*)$/m.exec(slow.itRequest?.ko ?? '')?.[1]?.split(', ').sort().join(', ');
    const enHosts = /Domains: (.*)$/m.exec(slow.itRequest?.en ?? '')?.[1]?.split(', ').sort().join(', ');
    if (slow.results.length !== policy.targets.length || slow.results.some((r) => r.status !== 'slow' || r.ms !== policy.slowMs || !r.alternatives.some((a) => a.available)) || koHosts !== expectedHosts || enHosts !== expectedHosts || !slow.proxy.detected) {
      return { ok: false, diff: `slow network: expected every policy target slow with ms, proxy, alternative and exact bilingual domains; observed ${JSON.stringify(slow)}` };
    }
    if (requests.length !== policy.targets.length || requests.some((r) => r.method !== 'HEAD' || r.redirect !== 'manual' || r.body)) {
      return { ok: false, diff: `network: expected one bodyless HEAD per target and no report transmission; observed ${JSON.stringify(requests)}` };
    }
    return { ok: true };
  },
}];
