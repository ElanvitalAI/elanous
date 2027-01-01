// Isolated CLI process: fake the terminal device and process table, not the authorization preflight.
import { mock } from 'bun:test';
import { resolve } from 'node:path';
import { Command } from 'commander';

const [stateRoot, prJson, head] = process.argv.slice(2);
if (!stateRoot || !prJson || !head) throw new Error('missing CLI fixture input');
const pr = JSON.parse(prJson);
const proxyPath = resolve(import.meta.dir, '../../../proxy/proxy-identity.ts');
const proxy = await import(proxyPath);
const real = { ...proxy };
mock.module(proxyPath, () => ({ ...real,
  defaultProcLookup: () => (pid: number) => ({ pid, ppid: 1, uid: 1000, start: '1', name: 'bun' }),
  defaultProcMeta: () => () => ({ uid: 1000, ppid: 1, argv0: 'bun' }),
}));
Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
const { registerLandCommands } = await import('../../../cli/land-graph-cli.js');
const program = new Command();
registerLandCommands(program, () => ({ stateRoot, prNow: async (n: number) => n === pr.number ? pr : null }) as never);
await program.parseAsync(['land', 'waive-review', String(pr.number), '--head', head, '--reason', 'capsule-refusal: Human inspected the refusal'], { from: 'user' });
