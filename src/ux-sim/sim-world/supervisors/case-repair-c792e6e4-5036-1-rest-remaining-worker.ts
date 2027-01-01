// A separate shipping process; only GitHub is faked. Used by the SimKit race fixture.
import { closeSync, existsSync, openSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveShipToHq, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';

const [hq, root, head, mode, id] = process.argv.slice(2) as [string, string, string, string, string];
let synchronized = false;
const gh = (args: string[]) => {
  if (args[1] === 'list') {
    if (mode === 'closed' && args[args.indexOf('--head') + 1] === `fleet/cell-${head}` && args[args.indexOf('--state') + 1] === 'all') {
      return { ok: true, stdout: Buffer.from(JSON.stringify([{ number: 19, url: 'https://forge.invalid/pull/19', state: 'CLOSED', headRefOid: head }])), stderr: Buffer.alloc(0), exitCode: 0, maybeTruncated: false };
    }
    if (mode === 'race' && !synchronized) {
      synchronized = true;
      writeFileSync(join(root, `ready-${id}`), 'ready');
      const until = Date.now() + 15_000;
      while (readdirSync(root).filter(s => s.startsWith('ready-')).length < 2) {
        if (Date.now() > until) throw Error('race barrier timed out');
        Bun.sleepSync(10);
      }
    }
    return { ok: true, stdout: Buffer.from('[]'), stderr: Buffer.alloc(0), exitCode: 0, maybeTruncated: false };
  }
  if (mode === 'cut') process.exit(71); // The shipping process dies after push, before PR creation.
  const branch = args[args.indexOf('--head') + 1]!;
  const file = join(root, `pr-${Buffer.from(branch).toString('base64url')}`);
  let created = false;
  try { const fd = openSync(file, 'wx'); closeSync(fd); created = true; } catch (error) { if (!existsSync(file)) throw error; }
  const url = 'https://forge.invalid/pull/42';
  return { ok: created, stdout: Buffer.from(created ? url : ''), stderr: Buffer.from(created ? '' : `already exists: ${url}`), exitCode: created ? 0 : 1, maybeTruncated: false };
};
const base = loadFleetConductorPolicy();
const result = liveShipToHq({ host: 'worker', branch: 'fleet/cell', goalId: 'CELL', title: 'Change', body: 'Sim', expectedHead: head, securityCommit: head }, { ...base, ship: { ...base.ship, labels: [] } }, hq, gh);
process.stdout.write(JSON.stringify(result));
