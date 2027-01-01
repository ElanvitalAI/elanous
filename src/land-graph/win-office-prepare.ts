import { vmUuid } from './win-scenario-prlctl-transport.js';
import type { OfficeDeps, OfficeMember } from './win-office.js';

/** Synchronous carrier and journal operations run on the one event-loop writer. Each
 * clone finishes before another clone starts; only guest preparation is concurrent.
 * Admission is bounded by the up-front RAM check and by the requested member count. */
export async function prepareOfficeMembers(d: {
  members: OfficeMember[]; base: string; baseId: string; snapshotId: string;
  policy: OfficeDeps['policy']; run: OfficeDeps['run']; prepare: OfficeDeps['prepare']; register: OfficeDeps['register'];
  census(): { name: string; uuid: string }[]; call(args: string[]): string; stop(name: string): void;
  cleanup(members: OfficeMember[]): void; save(): void; failed(reason: string): void;
}) {
  const failures: string[] = [];
  const member = async (m: OfficeMember, retry: boolean): Promise<void> => {
    try {
      if (d.census().some(r => r.name === m.name)) throw Error('Clone name already exists');
      d.call(['clone', d.base, '--name', m.name, '--linked', '--id', d.snapshotId, '--detach-external-hdd', 'yes']);
      const uuid = vmUuid(d.run, m.name);
      if (!uuid || uuid === d.baseId) throw Error('needs-human: clone identity unknown');
      m.uuid = uuid; m.phase = 'booting'; d.save();
      d.stop(uuid);
      d.call(['set', uuid, '--memsize', String(d.policy.per_vm_gb * 1024)]);
      d.call(['start', uuid]);
      await d.prepare(uuid);
      d.call(['snapshot', uuid, '--name', d.policy.snapshot]);
      d.register(m.name, true);
      m.phase = 'prepared'; d.save();
    } catch (e) {
      const reason = String(e);
      d.cleanup([m]);
      if (m.phase !== 'retired') throw Error(`${reason}; cleanup pending: ${m.name}`);
      if (!retry) {
        const replacement: OfficeMember = { name: `${m.name}-retry`, phase: 'creating' };
        d.members.push(replacement); d.save();
        return member(replacement, true);
      }
      failures.push(`${m.name}: ${reason}`);
      d.failed(failures.join('; '));
    }
  };
  const results = await Promise.allSettled(d.members.slice().map(m => member(m, false)));
  const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failure) throw failure.reason;
}
