// The guardian's review of the machines has the disk of every server under its line read, and names the kind that grew. Made up: the servers,
// their answers and the clock. Shipped: the review, the choice of the short servers, the comparison, the kept file and the pulse's own wiring.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { livePulseDeps } from '../../../guardian-agent/pulse.js';
import { lookAtDisks, readDiskLooks, shortOfDisk } from '../../../guardian/disk-look.js';
import { runMachineReview, type MachineReviewRow } from '../../../guardian/machine-review.js';
import type { SshPort } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-NAMES-WHAT-FILLS-A-DISK',
  title: 'The review of the machines reads the servers under their disk line and names the kind that grew',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    let now = new Date(Date.UTC(2026, 11, 28, 0, 0));
    const host = (name: string, more: Partial<HostFact> = {}): HostFact => ({ host: name, roles: ['gate'], tags: ['role:gate', 'cloud:x'], paid: true, paidApproved: true, preemptible: false, hq: false,
      health: 'healthy', registryHealth: 'ready', state: 'active', load1: 20, ncpu: 8, priority: 1, source: 'ledger', ...more } as HostFact);
    const hosts = [host('hq-machine', { hq: true, paid: false }), host('roomy'), host('short-a'), host('short-b')];
    const room = (free: Record<string, number>) => {
      mkdirSync(join(root, 'loop-agents/heal'), { recursive: true });
      writeFileSync(join(root, 'loop-agents/heal/room.json'), JSON.stringify({ at: now.toISOString(),
        hosts: Object.fromEntries(Object.entries(free).map(([h, freeGb]) => [h, { stage: 'act', reading: { freeGb, totalGb: 484 } }])) }));
    };
    // What each server's own `eln hand workspace disk --json` answers. A command that is not that reading is refused.
    let folders = 60, closed = false;
    const asked: string[] = [];
    const ssh: SshPort = async (name, script) => {
      asked.push(name);
      assert.equal(script, 'bash -lc "eln hand workspace disk --json"', 'only the reading may be asked of a server');
      if (name === 'short-b') return { status: 1, stdout: '', stderr: "error: unknown command 'disk'", startMs: 0, endMs: 0 };
      const kinds = [{ kind: 'work_folders', gb: folders, seconds: 1, largest: [{ name: 'run-7', gb: 12 }] }, { kind: 'records', gb: 90, seconds: 1, largest: [] },
        closed ? { kind: 'old_versions', gb: null, why: 'closed', seconds: 1, largest: [] } : { kind: 'old_versions', gb: 5, seconds: 1, largest: [] }];
      return { status: 0, stdout: JSON.stringify({ total: 484, free: 484 - 300 - folders, used: 300 + folders, unnamed: null, kinds }), stderr: '', startMs: 0, endMs: 0 };
    };
    const started: string[][] = [];
    const review = async (): Promise<Record<string, MachineReviewRow>> => {
      const ran = runMachineReview(root, now, hosts.map(h => ({ host: h.host, reachable: true, load1: 20, ncpu: 8, memAvailGb: 20 })), { facts: () => hosts, events: () => [], waiting: () => ({}), testMachines: () => [], post: () => 1,
        lookAtDisks: all => started.push(shortOfDisk(root, now, all)) });
      assert.equal(ran.ran, true);
      return Object.fromEntries(ran.state.rows.map(row => [row.host, row]));
    };
    const read = () => lookAtDisks(root, new Date(+now + 180_000), started.at(-1)!, ssh, 1000);
    const later = () => { now = new Date(+now + 121 * 60_000); };

    room({ 'hq-machine': 10, 'short-a': 40, 'short-b': 20, roomy: 200 });
    let rows = await review();
    assert.deepEqual(started, [['short-a', 'short-b']], 'only servers under their line are read, and never the headquarters');
    assert.equal(rows['short-a']!.disk, 'under its disk line, not read yet');
    assert.equal(rows.roomy!.disk, undefined);
    await read();
    assert.deepEqual(asked.sort(), ['short-a', 'short-b']);

    later(); room({ 'short-a': 30, 'short-b': 20 }); folders = 95; closed = true;
    rows = await review();
    assert.match(rows['short-a']!.disk!, /the most is in records \(90 GB\), first reading/u);
    assert.match(rows['short-b']!.disk!, /not read: its install cannot read this yet/u, 'a server that cannot answer must say so');
    await read();

    later(); room({ 'short-a': 30, 'short-b': 20 });
    rows = await review();
    ctx.recorder.event('guardian.disk-look', { said: rows['short-a']!.disk });
    assert.match(rows['short-a']!.disk!, /work_folders grew by 35 GB to 95 GB since 2026-12-28T00:03:00\.000Z, most in run-7 · not measured to the end: old_versions/u);
    assert.equal('old_versions' in readDiskLooks(root)!.hosts['short-a']!.kinds, false, 'a kind that was not measured must not be kept as a size');

    later(); // HEAL has not measured since: an old measurement starts nothing
    await review();
    assert.deepEqual(started.length, 3);

    // The pulse itself runs this review. An older second one stood before it, wrote its time into the same record, and so this one never ran.
    const pulse = livePulseDeps(now);
    try { pulse.machineReview!([], () => 1); } finally { pulse.close(); }
    const kept = JSON.parse(readFileSync(join(pulse.stateRoot, 'loop-agents/guardian/state.json'), 'utf8')) as { machineReview?: Record<string, unknown> };
    assert.ok(kept.machineReview?.at && 'waiting' in kept.machineReview, 'the pulse did not run the review of this file');
    return { ok: true };
  },
}];
