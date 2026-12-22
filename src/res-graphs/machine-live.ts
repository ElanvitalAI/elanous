import { leasesByHost } from '../guardian-agent/hosts.js';
import { readResourceLedger, recordWorldEvents } from '../resource-ledger/resource-ledger.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getSecretAsync } from '../nexus/config/secrets/index.js';
import { cloudHostInventory } from '../fleet/cloud-host-inventory.js';
import { registryHostFor, writeHost } from '../resource-ledger/host-registry.js';
import { loadHostTagSchema } from '../kit/resource-facts/host-tags.js';
import { resourceFacts, type HostFact } from '../kit/resource-facts/index.js';
import { liveRoleCtx, liveWriteRows, originTipEpoch, sweepReadiness } from '../kit/host-readiness/live.js';
import { liveReadinessGate, loadReadinessPolicy, readinessCurrent } from '../kit/host-readiness/index.js';
import { loadVmRosterPolicy, parseWorkSignal } from './vm-roster.js';
import { catchupStep, activeLease, liveDeps, loadFleet, parkBeforeRelease, withdrawMachine, nodeFacts, nodeLaunch, nodeJoin, nodeOnboard, nodeRetire, type SpotDeps, type SpotOffer } from './spot-workers.js';
import { lifecycleHost, machineLifecycle, policy, type DiskGrowth, type MachineEvent, type MachineDoors } from './machine-lifecycle.js';
import { tailnet, type Device } from './tailnet.js';
export { tailnet } from './tailnet.js';
// Legacy fixed workers have no spot owner mark. Bind the inventory to a single running ID before any effect.
const livePorts = {
  inventory: cloudHostInventory,
  run: async (bin: string, ...args: string[]) => (await promisify(execFile)(bin, args, { timeout: 300000 })).stdout,
  network: async () => {
    const key = await getSecretAsync(policy.tailnet_secret);
    if (!key) throw Error('Missing device credential');
    return tailnet(key);
  },
  hosts: (d: SpotDeps) => resourceFacts({ ledgerPath: d.worldLedgerPath, policyFile: d.readiness?.policyFile, fresh: true }).hosts,
};
/** Guest half of a ladder step: idempotent, only ever enlarges. growpart rc 1 = nothing to grow. Scratch on tmpfs — the root may be full. */
const GUEST_GROW = `R=$(findmnt -no SOURCE /); [ "$R" = /dev/root ] && R=$(readlink -f /dev/root)
D=/dev/$(lsblk -no PKNAME "$R" | head -1); P=$(cat "/sys/class/block/$(basename "$R")/partition") || exit 3
S=; [ "$(id -u)" = 0 ] || S="sudo -n"
kb() { df -Pk / | awk 'NR==2 {print $2}'; }
B=$(kb); $S env TMPDIR=/dev/shm growpart "$D" "$P"; [ $? -le 1 ] || exit 4
if [ "$(findmnt -no FSTYPE /)" = xfs ]; then $S xfs_growfs /; else $S resize2fs "$R"; fi || exit 5
echo "guest_kb=$B:$(kb)"`;
type GuestSsh = (script: string) => Promise<{ status: number | null; stdout: string; stderr: string }>;
/** Expand partition ⊕ filesystem to the volume · true = it gained space. SSM first; a VM without the agent is reached over ssh. */
async function growGuest(run: typeof livePorts.run, id: string, regionArgs: string[], ssh?: GuestSsh): Promise<boolean> {
  const gained = (out: string) => {
    const m = /guest_kb=(\d+):(\d+)/.exec(out);
    if (!m) throw Error('no size report');
    return Number(m[2]) > Number(m[1]);
  };
  try {
    const sent = JSON.parse(await run('aws', 'ssm', 'send-command', '--instance-ids', id, '--document-name', 'AWS-RunShellScript',
      '--parameters', JSON.stringify({ commands: [GUEST_GROW] }), '--output', 'json', ...regionArgs))?.Command?.CommandId;
    if (typeof sent !== 'string' || !sent) throw Error('not accepted');
    const args = ['--command-id', sent, '--instance-id', id, ...regionArgs];
    await run('aws', 'ssm', 'wait', 'command-executed', ...args);
    return gained(String(JSON.parse(await run('aws', 'ssm', 'get-command-invocation', ...args, '--output', 'json')).StandardOutputContent ?? ''));
  } catch (cause) {
    if (!ssh) throw Error('Guest grow failed: ssm', { cause });
    const r = await ssh(GUEST_GROW);
    if (r.status !== 0) throw Error('Guest grow failed: ssm · ssh rc=' + r.status + ' ' + r.stderr.trim().slice(-80), { cause });
    return gained(r.stdout);
  }
}
/** One ladder step. The guest is finished first, so a volume that already grew is never resized again for the space it holds.
 *  The provider's own modification state decides the cooldown — a refused resize is «later», not a failure. */
export async function growRootVolume(run: typeof livePorts.run, id: string, next: (volumeGb: number) => number | null,
  o: { region?: string; ssh?: GuestSsh; wait?: (ms: number) => Promise<void> } = {}): Promise<DiskGrowth> {
  const regionArgs = o.region ? ['--region', o.region] : [];
  const described = JSON.parse(await run('aws', 'ec2', 'describe-instances', '--instance-ids', id, '--output', 'json', ...regionArgs));
  const instance = described.Reservations?.[0]?.Instances?.[0];
  const rootName = instance?.RootDeviceName;
  const mapping = instance?.BlockDeviceMappings?.find((b: { DeviceName?: string }) => b.DeviceName === rootName);
  const volumeId = mapping?.Ebs?.VolumeId;
  if (instance?.InstanceId !== id || typeof volumeId !== 'string' || !volumeId.startsWith('vol-')) throw Error('Root volume unverified');
  const volume = JSON.parse(await run('aws', 'ec2', 'describe-volumes', '--volume-ids', volumeId, '--output', 'json', ...regionArgs)).Volumes?.[0];
  if (volume?.VolumeId !== volumeId || volume.State !== 'in-use') throw Error('Volume not in use');
  const volumeGb = Number(volume.Size);
  if (!Number.isInteger(volumeGb) || volumeGb < 1) throw Error('Volume size unverified');
  const change = async (): Promise<string> => JSON.parse(await run('aws', 'ec2', 'describe-volumes-modifications', '--filters', 'Name=volume-id,Values=' + volumeId,
    '--output', 'json', ...regionArgs)).VolumesModifications?.[0]?.ModificationState ?? '';
  let targetGb: number | undefined;
  try {
    if (await growGuest(run, id, regionArgs, o.ssh)) return { outcome: 'expanded', volumeGb };
    const target = next(volumeGb);
    if (target === null) return { outcome: 'capped', volumeGb };
    if (!Number.isInteger(target) || target <= volumeGb) throw Error('Invalid grow target');
    targetGb = target;
    if (['modifying', 'optimizing'].includes(await change())) return { outcome: 'cooldown', volumeGb, targetGb };
    try {
      await run('aws', 'ec2', 'modify-volume', '--volume-id', volumeId, '--size', String(target), '--output', 'json', ...regionArgs);
    } catch (cause) {
      const text = String((cause as { stderr?: string }).stderr ?? '') + String((cause as Error).message);
      if (/VolumeModificationRateExceeded|IncorrectModificationState|maximum modification rate/i.test(text)) return { outcome: 'cooldown', volumeGb, targetGb };
      throw cause;
    }
    // The guest sees the new size once the change leaves «modifying».
    for (let i = 0; i < 24 && await change() === 'modifying'; i++) await (o.wait ?? Bun.sleep)(policy.poll_seconds * 1000);
    if (!await growGuest(run, id, regionArgs, o.ssh)) throw Error('Volume resized, guest not expanded');
    return { outcome: 'grown', volumeGb, targetGb };
  } catch (cause) {
    return { outcome: 'error', volumeGb, targetGb, error: cause instanceof Error ? cause.message : String(cause) };
  }
}
async function checkDisks(run: typeof livePorts.run, id: string, region?: string) {
  const response = await run('aws', 'ec2', 'describe-instances', '--instance-ids', id, '--output', 'json',
    ...(region ? ['--region', region] : []));
  const instance = JSON.parse(response).Reservations[0].Instances[0];
  // EC2 deletes the attached volumes with the instance. Never override an explicit retention policy.
  if (instance.InstanceId !== id || !instance.BlockDeviceMappings.length ||
      instance.BlockDeviceMappings.some((b: { Ebs?: { DeleteOnTermination: boolean } }) => b.Ebs?.DeleteOnTermination !== true))
    throw Error('Disk retention exception');
}
async function fixedTermination(h: HostFact, d: SpotDeps, { inventory: census, run }: typeof livePorts) {
  const schema = loadHostTagSchema(), inventory = await census();
  const matches = inventory.hosts.filter(i => i.state === 'running' && h.tags?.includes('cloud:' + i.provider)
    && registryHostFor(i, [h], schema) === h.host);
  const vm = matches[0];
  if (matches.length !== 1 || !vm || vm.protected) throw Error('Unverified fixed worker');
  if (vm.provider === 'aws') {
    const aws = (...args: string[]) => run('aws', 'ec2', ...args, '--instance-ids', vm.id, '--output', 'json');
    const protection = JSON.parse(await run('aws', 'ec2', 'describe-instance-attribute', '--instance-id', vm.id,
      '--attribute', 'disableApiTermination', '--output', 'json'));
    if (protection.DisableApiTermination?.Value !== false) throw Error('Termination protection');
    await checkDisks(run, vm.id);
    return async () => { await aws('terminate-instances'); await aws('wait', 'instance-terminated'); };
  }
  const { project, impersonate } = d.policy.providers.gcp;
  const gc = (...args: string[]) => run('gcloud', 'compute', 'instances', ...args, '--project', project, '--impersonate-service-account', impersonate, '--format=json');
  const rows = JSON.parse(await gc('list', '--filter', 'name=' + vm.name));
  if (rows.length !== 1 || String(rows[0].id) !== vm.id || rows[0].deletionProtection) throw Error('Protected or changed');
  const zone = rows[0].zone.split('/').pop();
  return async () => {
    if (String(JSON.parse(await gc('describe', vm.name, '--zone', zone)).id) !== vm.id) throw Error('Instance changed');
    await gc('delete', vm.name, '--zone', zone, '--delete-disks=all', '--quiet');
  };
}
export function machineBusy(d: SpotDeps, old: string) {
  const batches = d.placedBatches?.(), jobs = d.deskJobs?.();
  return !!leasesByHost(readResourceLedger(d.worldLedgerPath))[old] || !batches || !jobs || !!batches[old] || !!activeLease(d.leases(), old, new Date())
    || jobs.some(j => j.status === 'running' && (j.host ?? j.runner?.host) === old);
}

export async function observeMachine(root: string, h: HostFact, event: MachineEvent, d = liveDeps(), ports = livePorts) {
  const old = h.host;
  const worker = loadFleet(d.root).workers.find(w => w.host === old && !w.endedAt);
  if (worker?.transport === 'gateway') {
    // The watch node owns missed beats and retirement. Never run tailnet repair on an SSH sweep result.
    await (await import('./spot-workers.js')).nodeWatch(d);
    return;
  }
  let net: Awaited<ReturnType<typeof tailnet>> | undefined, device: Device, terminate: () => Promise<void>;
  const prepare = async (retiring = false) => {
    if (loadVmRosterPolicy().protect.includes(old) || h.hq || !h.paidApproved) throw Error('Protected worker');
    if (worker) {
      // A drain cut short leaves the row «draining» (12-22 aws9: every later attempt was refused without a name).
      const interrupted = worker.state === 'draining' && worker.why === 'Machine lifecycle';
      const missing = [worker.state !== 'ready' && !interrupted ? 'state=' + worker.state : '', worker.instanceId ? '' : 'instanceId',
        worker.tailnetIp ? '' : 'tailnetIp'].filter(Boolean);
      // Its replacement may already serve (aws9): a second one would raise the count, and nobody recorded which one it was.
      if (interrupted && !retiring) throw Error('Interrupted drain without a recorded replacement');
      if (missing.length) throw Error('Unverified worker: ' + missing.join(', '));
      if (worker.provider === 'aws') await checkDisks(ports.run, worker.instanceId!, worker.region);
    } else if (h.preemptible) throw Error('Missing fleet identity');
    net = await ports.network();
    device = await net.lookup(old);
    if (worker?.tailnetIp && !device.addresses.includes(worker.tailnetIp)) throw Error('Device changed');
    terminate = worker ? async () => {
      const out = await nodeRetire(d, old);
      if (out.outcome !== 'ok' || !Array.isArray(out.done) || !out.done.includes(old)) throw Error('Termination failed');
    } : await fixedTermination(h, d, ports);
  };
  const write = (host: string, op: 'set' | 'add' | 'retire', health?: string, addTags?: string[]) => {
    const plan = writeHost({ host, op, kind: 'vm', by: 'loop:guardian', reason: 'Machine lifecycle ' + old, health, addTags }, { ledgerPath: d.worldLedgerPath });
    if (!['applied', 'noop'].includes(plan.result)) throw Error(plan.why);
  };
  // The replacement's billing follows the offer it launched on, never the old row's tag.
  const tags = (h.tags ?? []).filter(t => !t.startsWith('cloud-name:') && !t.startsWith('billing:'));
  const offers = [...d.policy.offers, ...d.policy.replaceOffers, d.policy.drillOffer];
  const offer = offers.find(o => worker ? o.id === worker.offerId : o.market === 'on-demand' && tags.includes('cloud:' + o.provider));
  // Fixed VMs are being reduced: the same machine type on spot first, the old offer only when spot has none.
  const spotFirst = offer?.market === 'on-demand' ? [...offers.filter(o => o.market === 'spot' && o.provider === offer.provider && o.type === offer.type), offer]
    : offer ? [offer] : [];
  const ssh = d.readiness && ((script: string, ms = 120_000) => d.readiness!.ssh(old, script, ms));
  /** Work the ledgers cannot see (an agent started over ssh). An unread signal is work: a retirement deletes the disk. */
  const guestBusy = async () => {
    const r = d.resAsync ? await d.resAsync('signal', old, 'machine-lifecycle') : d.res('signal', old, 'machine-lifecycle');
    return r.status !== 0 || (parseWorkSignal(r.stdout, loadVmRosterPolicy())?.jobBusy ?? true);
  };
  return machineLifecycle(root, lifecycleHost(h, worker), event, {
    // FIXED-REPLACEMENT-STAYS-FIXED (12-21: aws6's replacement launched as a disposable spot row and the spot guard retired it
    // 5 min after live): a fixed VM (no spot fleet row, or a fixed one) is replaced by a fixed row — only the spot guard's own
    // disposable workers come back disposable.
    ...enrollment(!worker || worker.fixed ? { ...d, fixed: true } : d, spotFirst, h.roles, tags, () => ports.hosts(d), worker?.stage ?? 'replacement', prepare),
    async repair() {
      if (worker && worker.state !== 'ready' || h.registryHealth && !['ready', 'degraded'].includes(h.registryHealth))
        throw Error('Worker unavailable for repair');
      if ((await catchupStep(d, old)).status !== 0) throw Error('Worker catch-up failed');
      return 'ok';
    },
    async live(host) {
      if (loadFleet(d.root).workers.some(w => w.host === host && w.transport === 'gateway' && w.state === 'ready')) return;
      if (host !== old) return write(host, 'add', 'ready', [...tags,
        loadFleet(d.root).workers.find(w => w.host === host)?.market === 'spot' ? 'billing:spot' : 'billing:ondemand']);
      if (worker && worker.state !== 'ready' || !d.readiness || !d.worldLedgerPath) throw Error('Worker unavailable');
      const plan = writeHost({ host, op: 'set', by: 'loop:guardian', reason: 'Readiness recovered', health: 'ready' }, {
        ledgerPath: d.worldLedgerPath, guard: row => row?.state === 'active' && row.health === h.registryHealth
          && row.registryHealthRevision === h.registryHealthRevision,
      });
      if (!['applied', 'noop'].includes(plan.result)) throw Error(plan.why);
      // A health transition invalidates the previous probe. Measure against the new revision.
      try {
        const policy = loadReadinessPolicy();
        const report = await sweepReadiness({ policy, done: liveReadinessGate().done, hosts: ports.hosts(d).filter(f => f.host === host),
          tipEpoch: d.readiness.tipEpoch ?? originTipEpoch(policy), role: d.readiness.role ?? liveRoleCtx(),
          ssh: d.readiness.ssh, now: () => new Date(), writeRows: rows => liveWriteRows(rows, d.worldLedgerPath) });
        if (report.results[0]?.outcome !== 'ready' || report.writeFailed.length) throw Error('Recovery probe failed');
        const updated = ports.hosts(d).find(f => f.host === host);
        if (!updated || updated.registryHealth !== 'ready' || readinessCurrent(updated)?.verdict !== 'ready')
          throw Error('Readiness changed during recovery');
      } catch (error) {
        writeHost({ host, op: 'set', by: 'loop:guardian', reason: 'Recovery probe failed', health: 'degraded' }, {
          ledgerPath: d.worldLedgerPath, guard: row => row?.state === 'active' && row.health === 'ready'
            && row.registryHealthRevision === plan.after?.registryHealthRevision,
        });
        throw error;
      }
    },
    async withdraw() {
      if (!net) await prepare(true);
      write(old, 'set', 'degraded');
      if (worker) {
        withdrawMachine(d, worker);
        if (!worker.fixed && d.stateRoot) await parkBeforeRelease(d.stateRoot, old, +d.now);
      }
    },
    busy: async () => machineBusy(d, old) || !!worker?.fixed && event.outcome !== 'unreachable' && await guestBusy(),
    serving(fresh) {
      const f = ports.hosts(d).find(x => x.host === fresh);
      return f?.registryHealth === 'ready' && readinessCurrent(f)?.verdict === 'ready';
    },
    hold: () => write(old, 'set', 'degraded'),
    ...(ssh ? { async reclaim() {
      const r = await ssh(`PATH="${loadReadinessPolicy().sweep.pathPrefix}:$PATH"; export PATH
eln capsule ws sweep --json >/dev/null 2>&1; echo "free_kb=$(df -Pk / | awk 'NR==2 {print $4}')"`, 300_000);
      const kb = /free_kb=(\d+)/.exec(r.stdout)?.[1];
      return kb ? Number(kb) / 1024 / 1024 : null;
    } } : {}),
    retire() {
      write(old, 'retire');
      recordWorldEvents([{ event: 'world-actor', at: new Date().toISOString(), by: 'loop:guardian',
        actor: { id: 'vm:' + old, kind: 'vm', host: old, mode: 'owner', declaredState: 'off', meta: { registryState: 'retired', registryHealth: 'retired' } } }], d.worldLedgerPath);
    },
    deleteDevice: () => net!.remove(device),
    terminate: () => terminate(),
    reuse: host => net!.rename(host, device.name.split('.')[0]!),
    escalate: step => d.askOp?.('machine:' + old, 'Machine lifecycle stopped at ' + step + ' for ' + old + '. Check the ledger before retrying.'),
    async growDisk(next) {
      if (worker?.provider !== 'aws' || !worker.instanceId) return { outcome: 'no-door', volumeGb: null };
      return growRootVolume(ports.run, worker.instanceId, next, { region: worker.region, ssh });
    },
  });
}

function enrollment(d: SpotDeps, offers: readonly SpotOffer[], roles: HostFact['roles'], tags: string[],
  hosts: () => readonly HostFact[], replacementStage: string, prepare?: () => Promise<void>):
  Pick<MachineDoors, 'provision' | 'join' | 'verify'> {
  const launch = { ...d, replacementStage, policy: { ...d.policy, onboard: {
    ...d.policy.onboard, registerRoles: [...roles], registerTags: tags,
  } } };
  return {
    async provision() {
      await prepare?.();
      if (!offers.length || offers.some(o => !o.imageFamily)) throw Error('Missing golden offer');
      if (prepare) await nodeFacts(launch);
      let why = '';
      for (const offer of offers) {
        const out = await nodeLaunch(launch, offer);
        if (out.outcome === 'ok' && typeof out.host === 'string') return out.host;
        why = String(out.why ?? out.outcome);
      }
      throw Error('Launch failed: ' + why);
    },
    async join(host) { if ((await nodeJoin(launch, host)).outcome !== 'ok') throw Error('Join failed'); },
    async verify(host) {
      if ((await nodeOnboard(launch, host)).outcome !== 'ok') return false;
      const worker = loadFleet(d.root).workers.find(w => w.host === host);
      if (worker?.transport === 'gateway') return worker.state === 'ready' && !!worker.lastHeartbeat;
      const fresh = hosts().find(f => f.host === host);
      return !!fresh && readinessCurrent(fresh)?.verdict === 'ready' && roles.every(r => fresh.roles.includes(r));
    },
  };
}

export function expansionDoors(d: SpotDeps, offer: SpotOffer | undefined, name: string, roles: HostFact['roles'],
  tags: string[], hosts: () => readonly HostFact[]): MachineDoors {
  const forbidden = (): never => { throw Error('Scale-out has no old worker'); };
  return {
    ...enrollment({ ...d, fixed: true, newHost: () => name }, offer ? [offer] : [], roles, tags, hosts, 'scale-out'),
    live(host) {
      const plan = writeHost({ host, op: 'add', kind: 'vm', by: 'loop:guardian', reason: 'Scale-out', health: 'ready',
        addTags: tags }, { ledgerPath: d.worldLedgerPath });
      if (!['applied', 'noop'].includes(plan.result)) throw Error(plan.why);
      recordWorldEvents([{ event: 'world-actor', at: new Date().toISOString(), by: 'loop:guardian',
        actor: { id: 'vm:' + host, kind: 'vm', host, mode: 'owner', meta: { paid: true, paidApproved: true,
          preemptible: false, lifecycle: 'owned', roles: [...roles] } } }], d.worldLedgerPath);
    },
    escalate: step => d.askOp?.('machine:scale-out', 'Fixed VM expansion held for ' + roles.join() + ': ' + step),
    withdraw: forbidden, busy: forbidden, retire: forbidden, deleteDevice: forbidden, terminate: forbidden, reuse: forbidden,
  };
}
