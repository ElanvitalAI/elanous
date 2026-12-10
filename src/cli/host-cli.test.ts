// HOST-SOURCE-ONE-LEDGER — the `eln host list|get --json` door returns host@1 rows from the door's adapter (scene names vm*).
import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { filterHosts, hostRowOf, type FactLike } from '../kit/host-source/index.js';
import { registerHostDoor } from './host-cli.js';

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
