// HOST-SOURCE-ONE-LEDGER — the `eln host list|get --json` door returns host@1 rows from the door's adapter (scene names vm*).
import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { filterHosts, hostRowOf, type FactLike } from '../kit/host-source/index.js';
import { registerHostDoor } from './host-cli.js';
import { parseHostLayout } from '../worker/host-layout.js';

const fact = (host: string, o: Partial<FactLike> = {}): FactLike => ({ host, roles: ['test'], paid: true, paidApproved: true, hq: false, health: 'healthy', source: 'ledger', state: 'active', tags: [], ...o });
const ROWS = [hostRowOf(fact('vm1', { tags: ['cloud:aws'], preemptible: true }), 0.14), hostRowOf(fact('vm2', { paid: false }), null), hostRowOf(fact('vm3', { tags: ['cloud:oracle'] }), 0.5)];

async function run(argv: string[]): Promise<string[]> {
  const out: string[] = [];
  const p = new Command().exitOverride();
  registerHostDoor(p, { list: (q) => filterHosts(ROWS, q), get: (id) => ROWS.find((r) => r.id === id) ?? null, write: (s) => out.push(s) });
  await p.parseAsync(['node', 'eln', ...argv]);
  return out;
}

test('host list --json --lifecycle spot · --provider oracle · get <id> --json', async () => {
  expect((JSON.parse((await run(['host', 'list', '--json', '--lifecycle', 'spot']))[0]!) as Array<{ id: string; v: string }>).map((r) => `${r.v} ${r.id}`)).toEqual(['host@1 vm1']);
  expect((JSON.parse((await run(['host', 'list', '--json', '--provider', 'oracle']))[0]!) as Array<{ id: string }>).map((r) => r.id)).toEqual(['vm3']);
  expect(JSON.parse((await run(['host', 'get', 'vm2', '--json']))[0]!)).toMatchObject({ id: 'vm2', provider: 'local', lifecycle: 'owned' });
});

// HOST-LAYOUT-YAML — `eln host path <kind>`: the read door for the shipped host layout (elan-workdir.yaml host_layout).
test('host path <kind> --json · --absolute · unknown kind refused', async () => {
  const out: string[] = [];
  const p = new Command().exitOverride();
  registerHostDoor(p, { write: (s) => out.push(s), home: '/sim-home' });
  await p.parseAsync(['node', 'eln', 'host', 'path', 'evidence', '--owner', 'HAND-11', '--id', 'pr1', '--json']);
  expect(JSON.parse(out[0]!)).toEqual({ kind: 'evidence', owner: 'HAND-11', id: 'pr1', path: '~/elanous/evidence/HAND-11/pr1', source: 'layout' });
  await p.parseAsync(['node', 'eln', 'host', 'path', 'repo', '--absolute']);
  expect(out[1]).toBe('/sim-home/fleet-repo');
  const before = process.exitCode;
  await p.parseAsync(['node', 'eln', 'host', 'path', 'home-top']);
  expect(out[2]).toContain('unknown kind');
  expect(process.exitCode).toBe(1);
  process.exitCode = before ?? 0;
});

test('host path reads an injected layout (deps.layout)', async () => {
  const dirs = { repo: 'repo', universes: 'universes', work: 'work/<owner>/<id>', worktrees: 'worktrees/<owner>/<id>', evidence: 'evidence/<owner>/<id>', outbox: 'outbox', cache: 'cache/<id>', hq: 'hq/<id>', tmp: 'tmp/<owner>', quarantine: '_quarantine/<id>' };
  const layout = parseHostLayout({ host_layout: { root: '~/sim-root', dirs } }).layout!;
  const out: string[] = [];
  const p = new Command().exitOverride();
  registerHostDoor(p, { write: (s) => out.push(s), layout });
  await p.parseAsync(['node', 'eln', 'host', 'path', 'work', '--owner', 'TF', '--id', 'c1']);
  expect(out).toEqual(['~/sim-root/work/TF/c1']);
});
