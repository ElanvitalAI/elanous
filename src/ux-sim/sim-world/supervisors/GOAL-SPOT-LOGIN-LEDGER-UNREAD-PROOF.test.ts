// SPOT-LOGIN-LEDGER-UNREAD: the shipped codex-mirror graph, its shipped nodes and the real graph runner, twice in one universe. The first run
// mirrors and leaves its record. Then the spot fleet ledger cannot be read. Only `eln` is replaced: it writes down what it was asked.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { realRunBash, runGraph } from '../../../graph-runner/runner.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';

const repo = resolve(import.meta.dir, '../../../..');

for (const [name, spoil] of [['broken', (p: string) => writeFileSync(p, '{')], ['missing', (p: string) => rmSync(p)]] as const) {
  test(`a ${name} spot fleet ledger after a good run: no login goes out and the autopsy names the read, not the old run`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'mirror-graph-')), sent = join(root, 'sent.txt');
    try {
      const at = (...p: string[]) => { const f = join(root, ...p); mkdirSync(resolve(f, '..'), { recursive: true }); return f; };
      const fleet = at('seat/RES/graph-state/spot-workers/fleet.json'); writeFileSync(fleet, JSON.stringify({ workers: [{ host: 'rented', market: 'spot' }] }));
      const world = at('world.jsonl'), when = new Date().toISOString();
      recordWorldEvents(['rented', 'kept'].map(host => ({ event: 'world-actor', at: when, by: 'loop:guardian', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES',
        meta: { roles: ['hand', 'gate'], tags: ['role:hand', 'role:gate'], health: 'healthy', registryHealth: 'ready', registryState: 'active' } } })) as never, world);
      writeFileSync(at('runtime/bin/elanous.mjs'), `import { appendFileSync } from 'node:fs'; const a = process.argv.slice(2);
if (a[0] === 'codex') { appendFileSync(${JSON.stringify(sent)}, a.at(-1) + '\\n'); console.log('codex=1'); } else console.log('[]');\n`);
      const env = { ...process.env, ELANOUS_STATE_DIR: at('state', 'x', '..'), ELANOUS_SEAT_STATE: join(root, 'seat'), RESOURCE_FACTS_LEDGER: world };
      const bash = realRunBash(() => true);
      const walk = () => runGraph(join(repo, 'graphs/triggers/codex-mirror.yaml'), { quiet: true, deps: { root: env.ELANOUS_STATE_DIR, runBash: async (body: string, o: { env?: NodeJS.ProcessEnv }) => {
        return bash(body, { cwd: repo, env: { ...env, ...o.env, ELANOUS_STATE_DIR: env.ELANOUS_STATE_DIR, ELANOUS_RUNTIME_ROOT: join(root, 'runtime') } });
      } } as never });
      const lines = (p: string) => existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : [];
      const autopsy = () => lines(join(env.ELANOUS_STATE_DIR, 'loop-agents/guardian/autopsy.jsonl')).map(l => (JSON.parse(l) as { cls: string }).cls);

      expect((await walk()).path).toEqual(['relay-renew', 'targets', 'push', 'verify', 'relay-verify', 'done']);
      expect(lines(sent)).toEqual(['kept']); expect(autopsy()).toEqual([]);
      spoil(fleet);
      expect((await walk()).path).toEqual(['relay-renew', 'targets', 'autopsy', 'failed']);
      expect(lines(sent)).toEqual(['kept']);
      expect(autopsy()).toEqual(['targets-failed']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
}
