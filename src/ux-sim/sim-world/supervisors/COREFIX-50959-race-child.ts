import * as fs from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { mock } from 'bun:test';

const real = { ...fs };
const [mode, kind, dir] = process.argv.slice(2);
const pr = kind === 'envelope' ? 501 : 502;
const now = 1_798_000_000_000;
const oldHead = 'a'.repeat(40);
const newHead = 'b'.repeat(40);
let triggered = false;
let checks = 0;
let competingBusy: boolean | undefined;
if (mode === 'old' || mode === 'fenced') {
  mock.module('node:fs', () => ({ ...real, existsSync: (p: fs.PathLike) => {
    const result = real.existsSync(p);
    if (result && String(p).includes(`${pr}.lk/`)) checks++;
    if (!triggered && result && String(p).includes(`${pr}.lk/`) && (mode === 'old' || checks === 2)) {
      triggered = true;
      const expired = new Date(0);
      real.utimesSync(p, expired, expired);
      const child = spawnSync(process.execPath, [import.meta.filename, 'new', kind!, dir!], { encoding: 'utf8' });
      if (child.status !== 0) throw new Error(`successor failed: ${child.stderr} ${child.stdout}`);
      competingBusy = JSON.parse(child.stdout).busy;
    }
    return result;
  } }));
}
const route = await import('../../../kit/fleet-harvest-route/index.js');
const policy = route.parseHarvestRoutePolicy(Bun.YAML.parse(real.readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-harvest-route.yaml'), 'utf8')));
const paths = route.harvestPaths(dir!, policy);
const at = mode === 'new-after' ? now + 2 * 60 * 60_000 : now;
const successor = mode === 'new' || mode === 'new-after';
const envelope = (head: string) => ({ pr, head, at: new Date(at).toISOString(), cell: null, receipt: null, missing: [] });
let busy: boolean | undefined;
if (mode === 'setup') {
  route.writeEnvelope(paths, envelope(oldHead), policy, now);
} else if (kind === 'envelope') {
  busy = route.updateEnvelope(paths, pr, at, policy, () => envelope(successor ? newHead : oldHead)).busy;
} else {
  busy = route.claimHarvest(paths, { pr, head: successor ? newHead : oldHead, by: successor ? 'shell' : 'fleet' }, at, policy).busy;
}
console.log(JSON.stringify({ triggered, busy, competingBusy }));
