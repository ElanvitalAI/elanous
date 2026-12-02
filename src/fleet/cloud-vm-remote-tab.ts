/** Cloud VM remote-tab transport. Provider access is expressed as argv only; this module never spawns commands. */

export type CloudAccessPathConfig =
  | { readonly kind: 'gcp-iap'; readonly project: string; readonly zone: string; readonly instance: string; readonly remotePort: number; readonly localPort: number }
  | { readonly kind: 'aws-ssm'; readonly instanceId: string; readonly region: string; readonly remotePort: number; readonly localPort: number }
  | { readonly kind: 'relay'; readonly relayUrl: string; readonly hostId: string };

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/;
function literal(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !SAFE.test(value) || value.startsWith('-') || /[\s\0;&|`$<>\\'"(){}\[\]!#?*]/.test(value)) throw new Error(`${label} must be a safe literal`);
}
const MAX_TCP_PORT = 65535; // not-policy: RFC 793 TCP 16-bit port upper bound (출처: RFC 793 1..65535)
function port(value: unknown, label: string): asserts value is number {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_TCP_PORT) throw new Error(`${label} must be a valid TCP port`);
}
export function validateCloudAccessPath(config: CloudAccessPathConfig): void {
  if (!config || typeof config !== 'object') throw new Error('cloud access path is required');
  if (config.kind === 'gcp-iap') {
    literal(config.project, 'project'); literal(config.zone, 'zone'); literal(config.instance, 'instance');
    port(config.remotePort, 'remotePort'); port(config.localPort, 'localPort'); return;
  }
  if (config.kind === 'aws-ssm') {
    literal(config.instanceId, 'instanceId'); literal(config.region, 'region');
    port(config.remotePort, 'remotePort'); port(config.localPort, 'localPort'); return;
  }
  if (config.kind === 'relay') {
    literal(config.hostId, 'hostId');
    let url: URL;
    try { url = new URL(config.relayUrl); } catch { throw new Error('relayUrl must be a loopback or tailnet URL'); }
    const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
    const tailnet = hostname.endsWith('.ts.net') || hostname.endsWith('.tailnet') || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.(\d{1,3})\.(\d{1,3})$/.test(hostname);
    if (!['http:', 'https:'].includes(url.protocol) || (!loopback && !tailnet) || url.username || url.password || url.search || url.hash) throw new Error('relayUrl must be a loopback or tailnet URL without credentials');
    return;
  }
  throw new Error('unsupported cloud access path');
}

export function buildCloudAccessTunnelArgv(config: CloudAccessPathConfig): readonly string[] {
  validateCloudAccessPath(config);
  if (config.kind === 'gcp-iap') return ['gcloud', 'compute', 'start-iap-tunnel', config.instance, String(config.remotePort), '--project', config.project, '--zone', config.zone, '--local-host-port', `127.0.0.1:${config.localPort}`, '--quiet'];
  if (config.kind === 'aws-ssm') return ['aws', 'ssm', 'start-session', '--target', config.instanceId, '--region', config.region, '--document-name', 'AWS-StartPortForwardingSession', '--parameters', `portNumber=${config.remotePort},localPortNumber=${config.localPort}`];
  return ['relay', 'connect', '--url', config.relayUrl, '--host', config.hostId];
}

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /"?private_key"?\s*:\s*"?[^\s",}]+/i,
  /\bsk-[A-Za-z0-9_-]{12,}\b/,
  /-----BEGIN OPENSSH PRIVATE KEY-----/i,
];
export interface SecretScanFinding { readonly source: string; readonly pattern: string; }
export function scanForLongLivedKeys(values: unknown, source = 'value'): SecretScanFinding[] {
  const findings: SecretScanFinding[] = [];
  const visit = (value: unknown, path: string): void => {
    if (typeof value === 'string') {
      for (const pattern of SECRET_PATTERNS) if (pattern.test(value)) findings.push({ source: path, pattern: pattern.source });
    } else if (Array.isArray(value)) value.forEach((item, index) => visit(item, `${path}[${index}]`));
    else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { visit(key, `${path}.key`); visit(item, `${path}.${key}`); }
  };
  visit(values, source);
  return findings;
}
export function assertZeroLongLivedKeyOutput(values: unknown, source = 'value'): void {
  const findings = scanForLongLivedKeys(values, source);
  if (findings.length) throw new Error(`long-lived key material refused (${findings.map((row) => row.source).join(', ')})`);
}

export interface CloudVmHost { readonly name: string; readonly baseUrl: string; readonly route?: 'ssh' | 'relay' | 'vm'; readonly accessPath?: CloudAccessPathConfig; readonly installedSha?: string; readonly seat?: string; }
export interface CloudVmTunnel { readonly id: string; readonly output?: unknown; readonly command?: readonly string[]; readonly env?: Readonly<Record<string, string>>; }
export interface CloudVmPayload { readonly ws: string; readonly cwd: string; readonly command: readonly string[]; readonly title?: string; readonly from: string; readonly cols?: number; readonly rows?: number; }
export interface CloudVmClosePayload { readonly address: string; readonly from: string; }
export interface CloudVmRoute { readonly kind: 'vm' | 'relay'; readonly newPane: (host: CloudVmHost, payload: CloudVmPayload) => Promise<{ status: number; body: unknown }>; readonly closePane: (host: CloudVmHost, payload: CloudVmClosePayload) => Promise<{ status: number; body: unknown }>; }
export interface CloudVmControllerOptions {
  readonly vmControl: { status(host: CloudVmHost): 'running' | 'stopped' | 'parked'; start(host: CloudVmHost, reason: string): Promise<void> | void; stop(host: CloudVmHost, reason: string): Promise<void> | void };
  readonly tunnel: { open(config: CloudAccessPathConfig): Promise<CloudVmTunnel>; close(tunnelId: string): Promise<void> | void };
  readonly relay: { forwardNew(host: CloudVmHost, tunnel: CloudVmTunnel | undefined, payload: CloudVmPayload): Promise<{ status: number; body: unknown }>; forwardClose(host: CloudVmHost, tunnel: CloudVmTunnel | undefined, payload: CloudVmClosePayload): Promise<{ status: number; body: unknown }> };
  readonly registerHost: (entry: { host: string; installedSha: string; nowMs: number; seat?: string }) => void;
  readonly costPolicy: { paidVmApproved(host: string): boolean };
  readonly pressurePolicy: { shouldAutostart(host: string, pendingDemand: number): boolean };
  readonly idleTimeoutMs: number;
  readonly now: () => number;
  readonly approvedLiveTunnel?: boolean;
  readonly accessPathForHost?: (host: CloudVmHost) => CloudAccessPathConfig | undefined;
}

export function createCloudVmRemoteTabController(options: CloudVmControllerOptions) {
  if (!Number.isFinite(options.idleTimeoutMs) || options.idleTimeoutMs < 0) throw new Error('idleTimeoutMs must be nonnegative');
  const stats = { pressureAutostart: 0, idleStop: 0, relayNewCount: 0, relayCloseCount: 0, hostRegistrations: 0, longLivedKeyLeaks: 0 };
  const audit: Array<Record<string, unknown>> = [];
  const state = new Map<string, { host: CloudVmHost; tunnel?: CloudVmTunnel; active: number; idleSince: number }>();
  const auditSafe = (event: Record<string, unknown>) => { try { assertZeroLongLivedKeyOutput(event, 'audit'); } catch (error) { stats.longLivedKeyLeaks++; throw error; } audit.push(event); };
  const vmRoute: CloudVmRoute = {
    kind: 'vm',
    async newPane(host, payload) {
      const accessPath = host.accessPath ?? options.accessPathForHost?.(host);
      if (!accessPath) throw new Error('vm host has no cloud access path');
      validateCloudAccessPath(accessPath);
      if (accessPath.kind === 'relay') throw new Error('vm route requires a cloud tunnel access path');
      // Refuse before VM control: an unavailable/unapproved tunnel must never incur a paid VM start.
      if (!options.approvedLiveTunnel) throw new Error('live cloud tunnel refused: explicit approval required');
      let row = state.get(host.name);
      if (!row) { row = { host, active: 0, idleSince: options.now() }; state.set(host.name, row); }
      const vmStatus = options.vmControl.status(host);
      if (vmStatus !== 'running') {
        if (!options.costPolicy.paidVmApproved(host.name)) throw new Error(`paid VM start refused: ${host.name} is not approved`);
        if (!options.pressurePolicy.shouldAutostart(host.name, 1)) throw new Error(`VM pressure autostart refused: ${host.name}`);
        await options.vmControl.start(host, 'pressure-autostart'); stats.pressureAutostart++;
      }
      const argv = buildCloudAccessTunnelArgv(accessPath);
      try { assertZeroLongLivedKeyOutput({ argv }, 'tunnel.argv'); }
      catch (error) { stats.longLivedKeyLeaks++; throw error; }
      const tunnel = await options.tunnel.open(accessPath);
      try { assertZeroLongLivedKeyOutput({ command: tunnel.command ?? argv, env: tunnel.env ?? {}, output: tunnel.output ?? '' }, 'tunnel'); }
      catch (error) { stats.longLivedKeyLeaks++; await options.tunnel.close(tunnel.id); throw error; }
      row.tunnel = tunnel;
      options.registerHost({ host: host.name, installedSha: host.installedSha ?? 'unknown', nowMs: options.now(), ...(host.seat ? { seat: host.seat } : {}) });
      stats.hostRegistrations++;
      auditSafe({ event: 'host-registered', host: host.name, at: options.now(), command: argv });
      const result = await options.relay.forwardNew(host, tunnel, payload);
      if (result.status === 200) { row.active++; row.idleSince = options.now(); stats.relayNewCount++; }
      return result;
    },
    async closePane(host, payload) {
      const row = state.get(host.name);
      const result = await options.relay.forwardClose(host, row?.tunnel, payload);
      if (result.status === 200) { row && (row.active = Math.max(0, row.active - 1)); stats.relayCloseCount++; if (row?.active === 0) row.idleSince = options.now(); }
      auditSafe({ event: 'pane-close', host: host.name, address: payload.address, at: options.now() });
      return result;
    },
  };
  const relayRoute: CloudVmRoute = {
    kind: 'relay',
    async newPane(host, payload) { const result = await options.relay.forwardNew(host, undefined, payload); if (result.status === 200) stats.relayNewCount++; return result; },
    async closePane(host, payload) { const result = await options.relay.forwardClose(host, undefined, payload); if (result.status === 200) stats.relayCloseCount++; return result; },
  };
  return {
    createVmRoute: () => vmRoute,
    createRelayRoute: () => relayRoute,
    async reapIdle(nowMs = options.now()) {
      let stopped = 0;
      for (const [name, row] of state) {
        if (row.active !== 0 || options.vmControl.status(row.host) !== 'running') continue;
        if (nowMs - row.idleSince < options.idleTimeoutMs) continue;
        if (row.tunnel) { await options.tunnel.close(row.tunnel.id); row.tunnel = undefined; }
        await options.vmControl.stop(row.host, 'idle-stop'); stats.idleStop++; stopped++;
        auditSafe({ event: 'idle-stop', host: name, at: nowMs });
      }
      return stopped;
    },
    metrics: () => ({ ...stats }),
    auditEvents: () => audit.map((event) => ({ ...event })),
  };
}
