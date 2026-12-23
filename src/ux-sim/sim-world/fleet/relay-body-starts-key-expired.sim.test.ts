// ENDED-KEY-LETS-RELAY-BODY-START. S: on 12-23 the child harnesses of b2135ffd ended after 12 s: their brain was HQ's relay, and the host's
// configured provider had a key lease that ended the day before. Q: does the real body reach the relay? A: this runs the real entrance (the CLI
// in a process of its own, with the environment a child harness gets) against a relay on this machine, with a synthetic lease and token. The
// scenes RELAY-BODY-STARTS-KEY-EXPIRED and RELAY-BODY-STARTS-GLM-KEY-EXPIRED hold the other side: a turn on the provider itself still stops.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { withZaiLease } from './relay-spare-key-expired.js';

const CHILD_MS = 80_000; // not-policy: how long this test waits for its own child

test.each([
  { provider: 'openrouter', cacheName: 'openrouter_api_key', id: 'openrouter', model: 'hq:claude' },
  { provider: 'glm', cacheName: 'zai_api_key', id: 'zai', model: 'hq:agy' },
])('a child harness on the relay asks the relay, although the key lease of the configured provider $provider has ended', async ({ provider, cacheName, id, model }) => {
  const root = mkdtempSync(join(tmpdir(), 'relay-body-')); const asked: string[] = [];
  const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: r => { asked.push(r.headers.get('authorization') ?? 'no token'); return new Response('refused by this test', { status: 400 }); } });
  try {
    const cfg = join(root, '.elanous-test'); mkdirSync(cfg); writeFileSync(join(cfg, 'config.json'), JSON.stringify({ llm: { provider } }));
    const out = await withZaiLease(cfg, Date.now() - 60_000, async () => {
      const r = await simCli(['dev', '--implement', '--config-dir', cfg, 'Say hi'], { mode: 'spawn', allowPaths: [['dev']], injectTestFlag: false, stateRoot: cfg, cwd: root, timeoutMs: CHILD_MS,
        env: { HOME: root, NODE_ENV: undefined /* a test child is given a brain that calls nobody */, ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ELANOUS_KEY_CACHE_DIR: join(root, 'no-cache'),
          ELANOUS_LLM_PROVIDER: provider, ELANOUS_LLM_MODEL: model, ELANOUS_BRAIN_RELAY_URL: `http://127.0.0.1:${relay.port}`, ELANOUS_BRAIN_RELAY_TOKEN: 'synthetic' } });
      return r.stdout + r.stderr;
    }, cacheName, id);
    expect({ asked: asked[0], end: asked.length ? '' : out.slice(-1500) }).toEqual({ asked: 'Bearer synthetic', end: '' });
  } finally { relay.stop(true); rmSync(root, { recursive: true, force: true }); }
}, CHILD_MS + CHILD_MS);
