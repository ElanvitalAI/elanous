import type { Command } from 'commander';
import { buildBotWallUrl, resolveTailnetHost, type TailnetProbe } from '../bots/screen-url.js';
import policy from '../../graphs/policies/desktop-browser-policy.js';
import { debug } from '../debug/log.js';

export interface RemoteSupportDeps {
  probe?: TailnetProbe;
  fetch?: typeof fetch;
  record?: (code: string) => void;
}

/** Connect to the existing tailnet viewer, not a new input or authentication service.
 * A reachable viewer is not proof of a VNC login. Credentials stay in the viewer.
 * No automatic control, machine provisioning, retries or input injection. */
export function registerRemoteSupport(browser: Command, log: (text: string) => void,
  exit: (code: number) => void, deps: RemoteSupportDeps = {}) {
  browser.command('remote-support').allowExcessArguments(false)
    .description('Connect to a tailnet desktop viewer for remote support')
    .requiredOption('--host <host>', 'Tailnet peer or SSH alias')
    .option('--control', 'Request control in the viewer; VNC authentication is still required')
    .action(async ({ host, control }: { host: string; control?: boolean }) => {
      let result: Record<string, unknown>;
      try {
        // Reject options and URLs before the alias reaches ssh -G.
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(host)) throw new Error('invalid-host');
        const probe = deps.probe ?? (await import('../bots/screen-probe.js')).defaultTailnetProbe;
        const peer = await resolveTailnetHost(host, probe);
        if (peer.kind !== 'ok' || !/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(peer.host)) {
          result = { ok: false, code: 'tailnet-unavailable', output: 'Check Tailscale connectivity and the host alias, then retry.' };
        } else {
          const url = buildBotWallUrl(peer.host, [{ kind: 'screen', personaId: 'Support', label: 'Support', botNumber: 0 }])!;
          const configured = Number(policy.handoff.screen_probe_ms);
          const timeout = Number.isFinite(configured) ? Math.max(250, Math.min(10000, configured)) : 250;
          const response = await (deps.fetch ?? fetch)(url, {
            method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(timeout),
          });
          result = response.ok
            ? { ok: true, code: 'viewer-reachable', url: url + (control ? '&control=1' : ''),
              mode: control ? 'control-requested' : 'view-only',
              output: 'Open the support link and authenticate in the viewer. Desktop session is not yet verified.' }
            : { ok: false, code: 'viewer-unavailable', output: 'Check the desktop viewer and its Tailscale Serve route, then retry.' };
        }
      } catch {
        result = { ok: false, code: 'connection-failed', output: 'Check the host, Tailscale and desktop viewer, then retry.' };
      }
      // Record only the outcome, never credentials or a user-supplied URL.
      (deps.record ?? (code => debug.log('rtcu.remote-support', code, {})))(String(result.code));
      log(JSON.stringify(result));
      if (result.ok !== true) exit(1);
    });
}
