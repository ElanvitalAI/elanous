// NETWORK-PREFLIGHT-CHECK — a company network that blocks the npm registry AND our own domain (대표 12-18 «우리 도메인도 허용 요청
// 구조면 기업 정책에 막힌다»): the preflight names both as blocked, offers what still works (the GitHub mirror · the offline repair
// kit) and hands IT one request naming exactly the blocked domains.
// Real parts: the real policy (graphs/policies/network-preflight.yaml), runNetworkPreflight, the Korean formatter and the IT text;
// the network is a fake fetch that refuses registry.npmjs.org and updates.elanous.ai like a firewall (ECONNREFUSED).
// C1 both blocked, everything else passes · C2 each blocked target offers an available alternative (GitHub mirror and/or kit) ·
// C3 the IT request names exactly the blocked domains · mutation — the alternatives dropped from the policy → C2 RED.
// 🔗 내부 문서 `DESKTOP-APP`
import type { SimWorldScenario } from '../types.js';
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
    return { ok: true };
  },
}];
