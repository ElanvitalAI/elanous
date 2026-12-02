// ── pwa-connect-link — 기존 tailscale serve 포워드를 인식하는 1회용 원격 연결 링크 발급 ──
//
// `elanous nexus pwa connect-link` 가 `runNexusShow()` 에 tailnet URL 이 없더라도
// `tailscale serve status --json` 에 해당 포트의 live loopback forward(localhost / 127.0.0.1 / [::1])가
// 이미 존재하면 기존 규칙을 덮어쓰거나 reset 하지 않고 `mounted` 로 인식해 1회용 링크를 발급한다.

import { issueSetupLinkToken } from '../auth/setup-link-tokens.js';
import { probeTailscale, type TailscaleProbe } from '../nexus/onboarding/tailscale-probe.js';
import { runNexusShow, type NexusShowOpts, type NexusShowResult } from './nexus-show.js';
import { inspectTailscaleServeMount, type TailscaleServeMountStatus } from './tailscale-serve.js';

export interface ConnectLinkDeps {
  readonly runShowFn?: (opts: NexusShowOpts) => Promise<NexusShowResult>;
  readonly inspectMountFn?: (port: number, binary?: string) => Promise<TailscaleServeMountStatus>;
  readonly probeTailscaleFn?: () => Promise<TailscaleProbe>;
  readonly issueTokenFn?: () => { readonly token: string };
  readonly fallbackPort?: number;
}

export type ConnectLinkResult =
  | { readonly ok: true; readonly url: string; readonly source: 'nexus-show' | 'existing-tailscale-serve'; readonly port: number }
  | { readonly ok: false; readonly reason: 'no-remote-url' };

function extractPortFromUrl(urlText: string | undefined): number | undefined {
  if (!urlText) return undefined;
  try {
    const parsed = new URL(urlText);
    const port = Number(parsed.port);
    return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 원격 접속용 1회용 연결 링크(`https://<tailnet-host>:<port>/app/live-run#t=<token>`)를 발급한다.
 * 기존 Tailscale Serve 포워드가 이미 있으면 규칙을 건드리지 않고 그대로 재사용한다.
 */
export async function issuePwaConnectLink(
  deps: ConnectLinkDeps = {},
): Promise<ConnectLinkResult> {
  const runShow = deps.runShowFn ?? runNexusShow;
  const shown = await runShow({ format: 'json', out: { log: () => {}, error: () => {} } });

  const port =
    extractPortFromUrl(shown.urls?.pwa.tailnet) ??
    extractPortFromUrl(shown.urls?.pwa.loopback) ??
    deps.fallbackPort;

  let pwaUrl = shown.urls?.pwa.tailnet;
  let source: 'nexus-show' | 'existing-tailscale-serve' = 'nexus-show';

  if (!pwaUrl && port !== undefined) {
    const probe = await (deps.probeTailscaleFn ?? probeTailscale)();
    const host = probe.magicDnsHost ?? probe.hostname ?? probe.ips?.[0];
    if (probe.installed && probe.alive && host) {
      const mountStatus = await (
        deps.inspectMountFn ??
        ((targetPort, binary) => inspectTailscaleServeMount({ port: targetPort, binary, useSudo: true }))
      )(port, probe.binary);
      if (mountStatus === 'mounted') {
        pwaUrl = `https://${host}:${port}/app/`;
        source = 'existing-tailscale-serve';
      }
    }
  }

  if (!pwaUrl || port === undefined) {
    return { ok: false, reason: 'no-remote-url' };
  }

  const { token } = (deps.issueTokenFn ?? issueSetupLinkToken)();
  const base = pwaUrl.replace(/\/app\/?$/, '').replace(/\/$/, '');
  return {
    ok: true,
    url: `${base}/app/live-run#t=${encodeURIComponent(token)}`,
    source,
    port,
  };
}
