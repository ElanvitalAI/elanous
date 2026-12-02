import { join } from 'node:path';
import {
  assertZeroLongLivedKeyOutput,
  buildCloudAccessTunnelArgv,
  createCloudVmRemoteTabController,
  scanForLongLivedKeys,
  type CloudAccessPathConfig,
  type CloudVmHost,
  type CloudVmPayload,
} from '../../../fleet/cloud-vm-remote-tab.js';
import { createFakeCloudVm } from '../../fake-cloud-vm.js';
import { recordHeartbeat } from '../../../nexus/host-registry/store.js';
import type { SimWorldDeviceDef, SimWorldScenario } from '../types.js';

interface CapturedTunnel {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly output: string;
}
interface FakeCloudTunnelDevice {
  readonly captures: CapturedTunnel[];
  open(config: CloudAccessPathConfig): Promise<{ id: string; command: readonly string[]; env: Readonly<Record<string, string>>; output: string }>;
  close(tunnelId: string): void;
}

// 출처: machine-infra world registry; this device models argv/output only and never spawns a provider CLI.
export const simWorldDevices: readonly SimWorldDeviceDef<FakeCloudTunnelDevice>[] = [{
  id: 'FAKE-CLOUD-VM-TUNNEL',
  title: 'fake gcp-iap-first cloud VM tunnel',
  create(ctx) {
    const captures: CapturedTunnel[] = [];
    return {
      captures,
      async open(config) {
        const argv = buildCloudAccessTunnelArgv(config);
        const output = `fake tunnel ready for ${config.kind}`;
        const env = Object.freeze({ CLOUDSDK_CORE_PROJECT: config.kind === 'gcp-iap' ? config.project : 'not-used' });
        captures.push({ argv: [...argv], env, output });
        return { id: `fake-tunnel-${ctx.seed}`, command: argv, env, output };
      },
      close(tunnelId) {
        captures.push({ argv: ['fake-tunnel', 'close', tunnelId], env: Object.freeze({}), output: 'fake tunnel closed' });
      },
    };
  },
}];

const CLOUD_PATH: CloudAccessPathConfig = {
  kind: 'gcp-iap', project: 'sim-project', zone: 'us-central1-a', instance: 'sim-cloud-vm',
  remotePort: 22, localPort: 2200, // 출처: fake IAP port-forward fixture; no provider is contacted.
};
const ONE_DEMAND = 1; // 출처: cell acceptance requires one pending-demand autostart.

function failed(diff: string) {
  return { ok: false as const, diff, reason: diff };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLOUD-VM-REMOTE-TAB',
  title: 'Cloud VM remote tab: approval, gcp-iap tunnel, relay, Nexus heartbeat, idle stop',
  devices: ['FAKE-CLOUD-VM-TUNNEL'],
  async run(ctx) {
    const suffix = Math.floor(ctx.random() * 10_000); // 출처: deterministic per-run host-name suffix.
    const hostName = `cloud-vm-${ctx.seed}-${suffix}`;
    const vmId = `vm-${ctx.seed}-${suffix}`;
    const vm = createFakeCloudVm();
    vm.createFromImage({ id: vmId, imageDigest: 'sha256:sim-image', hourlyCost: 0, readyAfterMs: 0, terminationProtected: true }); // 출처: local fake fixture, zero-cost and no cloud API.
    vm.stop(vmId);
    const tunnel = ctx.device<FakeCloudTunnelDevice>('FAKE-CLOUD-VM-TUNNEL');
    const host: CloudVmHost = {
      name: hostName, baseUrl: 'http://100.64.0.10:8790', route: 'vm', accessPath: CLOUD_PATH,
      installedSha: 'sim-installed-sha', seat: 'UX',
    };
    const vmControlEvents: string[] = [];
    const vmControl = {
      status: (_host: CloudVmHost) => vm.status(vmId).state === 'parked' ? 'parked' as const : 'running' as const,
      start: (_host: CloudVmHost, reason: string) => { vmControlEvents.push(`start:${reason}`); vm.resume(vmId); },
      stop: (_host: CloudVmHost, reason: string) => { vmControlEvents.push(`stop:${reason}`); vm.stop(vmId); },
    };
    const relayEvents: string[] = [];
    const relay = {
      async forwardNew(_host: CloudVmHost, activeTunnel: { id: string } | undefined, _payload: CloudVmPayload) {
        relayEvents.push(activeTunnel ? 'vm-new' : 'relay-new');
        if (activeTunnel) vm.openLease(vmId);
        return { status: 200, body: { address: `${hostName}/w/pane` } };
      },
      async forwardClose(_host: CloudVmHost, activeTunnel: { id: string } | undefined) {
        relayEvents.push(activeTunnel ? 'vm-close' : 'relay-close');
        if (activeTunnel) vm.closeLease(vmId);
        return { status: 200, body: { message: 'closed' } };
      },
    };
    const idleWindowMs = 5_000; // 출처: one deterministic idle-stop interval for this scenario.
    const simBaseClockMs = 1_900_000_000_000; // 출처: fixed simulated ledger time, independent of wall clock.
    const ledgerPath = join(ctx.universeRoot, 'nexus', 'host-registry.json');
    const makeController = (approved: boolean, approvedLiveTunnel = true) => createCloudVmRemoteTabController({
      vmControl,
      tunnel,
      relay,
      registerHost: ({ host: name, installedSha, nowMs, seat }) => {
        recordHeartbeat(name, installedSha, nowMs, { path: ledgerPath, seat });
      },
      costPolicy: { paidVmApproved: () => approved },
      pressurePolicy: { shouldAutostart: (_name, pendingDemand) => pendingDemand === ONE_DEMAND },
      idleTimeoutMs: idleWindowMs,
      now: () => simBaseClockMs,
      approvedLiveTunnel, // Explicitly approves only the fake tunnel; this is not a real paid-VM approval.
    });
    const deniedController = makeController(false, true);
    let denied = false;
    try {
      await deniedController.createVmRoute().newPane(host, { ws: 'sim', cwd: '/tmp', command: ['eln'], from: 'sim/UX' });
    } catch (error) {
      denied = error instanceof Error && error.message.includes('paid VM start refused');
    }
    if (!denied || vmControlEvents.some((event) => event.startsWith('start:')) || deniedController.metrics().pressureAutostart !== 0) {
      return failed('unapproved paid VM was not refused before any start');
    }

    const unapprovedTunnelController = makeController(true, false);
    let tunnelDenied = false;
    try {
      await unapprovedTunnelController.createVmRoute().newPane(host, { ws: 'sim', cwd: '/tmp', command: ['eln'], from: 'sim/UX' });
    } catch (error) {
      tunnelDenied = error instanceof Error && error.message.includes('live cloud tunnel refused');
    }
    if (!tunnelDenied || vmControlEvents.some((event) => event.startsWith('start:')) || unapprovedTunnelController.metrics().pressureAutostart !== 0) {
      return failed('unapproved cloud tunnel was not refused before VM start');
    }

    const controller = makeController(true, true);
    const vmRoute = controller.createVmRoute();
    const created = await vmRoute.newPane(host, { ws: 'sim', cwd: '/tmp', command: ['eln'], from: 'sim/UX' });
    if (created.status !== 200 || controller.metrics().pressureAutostart !== ONE_DEMAND) return failed('approved demand did not create exactly one VM remote pane');
    if (tunnel.captures.length !== ONE_DEMAND || tunnel.captures[0]?.argv[0] !== 'gcloud' || !tunnel.captures[0]?.argv.includes('--quiet')) return failed('gcp-iap-first tunnel was not used');

    const relayRoute = controller.createRelayRoute();
    const relayHost: CloudVmHost = { name: `relay-${hostName}`, baseUrl: 'http://localhost:8790', route: 'relay' };
    const relayNew = await relayRoute.newPane(relayHost, { ws: 'sim', cwd: '/tmp', command: ['eln'], from: 'sim/UX' });
    const relayClose = await relayRoute.closePane(relayHost, { address: `${relayHost.name}/w/pane`, from: 'sim/UX' });
    if (relayNew.status !== 200 || relayClose.status !== 200 || !relayEvents.includes('relay-new') || !relayEvents.includes('relay-close')) return failed('standalone relay route did not forward new and close');

    const registry = JSON.parse(await Bun.file(ledgerPath).text()) as { hosts?: Record<string, { installedSha?: string; seat?: string }> };
    if (registry.hosts?.[hostName]?.installedSha !== 'sim-installed-sha' || registry.hosts[hostName]?.seat !== 'UX') return failed('Nexus host registry did not record the VM heartbeat');
    const vmClose = await vmRoute.closePane(host, { address: `${hostName}/w/pane`, from: 'sim/UX' });
    if (vmClose.status !== 200) return failed('VM route close failed');
    const stopped = await controller.reapIdle(simBaseClockMs + idleWindowMs + 1); // 출처: just beyond the idle threshold.
    const fakeEvents = vm.events();
    if (stopped !== ONE_DEMAND || controller.metrics().idleStop !== ONE_DEMAND || vm.status(vmId).state !== 'parked') return failed('idle reaper did not stop the VM exactly once');
    if (fakeEvents.some((event) => event.type === 'forbidden-terminate')) return failed('VM terminate was attempted instead of stop');
    const leakFindings = scanForLongLivedKeys({ tunnel: tunnel.captures, audit: controller.auditEvents(), vmEvents: fakeEvents });
    try {
      assertZeroLongLivedKeyOutput({ tunnel: tunnel.captures, audit: controller.auditEvents(), vmEvents: fakeEvents }, 'sim-world');
    } catch {
      return failed('long-lived key material appeared in tunnel or audit records');
    }
    if (controller.metrics().longLivedKeyLeaks !== 0 || leakFindings.length !== 0) return failed('long-lived key leak metric was not zero');
    return { ok: true };
  },
}];
