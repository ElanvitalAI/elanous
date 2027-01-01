import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { packedServiceSmoke } from './packed-service-smoke.js';
import { readGraphFile } from '../../src/graph-v2/graph-document.js';

test('relocated archive starts one file, refuses build path references, reports a slow service', async () => {
  const root = mkdtempSync(join(tmpdir(), 'packed-service-test-'));
  try {
    const build = join(root, 'build'), modules = join(build, 'node_modules'), pkg = join(modules, 'elanous');
    mkdirSync(join(pkg, 'service'), { recursive: true });
    const host = join(root, 'host');
    mkdirSync(join(host, '@img', `sharp-${process.platform === 'darwin' ? 'darwin' : process.platform}-${process.arch}`), { recursive: true });
    const archive = join(root, 'tree.tgz');
    const pack = (code: string) => {
      writeFileSync(join(pkg, 'service', 'elanous.js'), code);
      const p = spawnSync('tar', ['-czf', archive, '-C', build, 'node_modules']);
      expect(p.status).toBe(0);
    };
    pack(`const port = Number(process.argv.at(-1)); Bun.serve({port, hostname:'127.0.0.1', fetch: () => new Response('ok')});`);
    await packedServiceSmoke(archive, { timeoutMs: 5000, hostModules: host });
    // The real service does not start when it has a state folder of its own and no folder for its tools. Nothing of this computer's Elanous reaches it.
    process.env.ELANOUS_MADE_UP_HERE = 'x';
    try {
      pack(`const e = process.env, names = ['ELANOUS_STATE_DIR', 'ELANOUS_TOOL_CWD', 'ELANOUS_HOME', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE'];
        const bad = names.filter(name => !e[name] || !e[name].startsWith(e.HOME));
        if (bad.length || e.ELANOUS_MADE_UP_HERE || !e.HOME.includes('packed-service-smoke-') || !require('node:fs').statSync(e.ELANOUS_TOOL_CWD).isDirectory()) throw new Error('not in a place of its own: ' + bad);
        Bun.serve({port: Number(process.argv.at(-1)), hostname:'127.0.0.1', fetch: () => new Response('ok')});`);
      await packedServiceSmoke(archive, { timeoutMs: 5000, hostModules: host });
    } finally { delete process.env.ELANOUS_MADE_UP_HERE; }
    const missing = join(build, 'private-file');
    pack(`require('node:fs').readFileSync(${JSON.stringify(missing)});`);
    rmSync(build, { recursive: true });
    await expect(packedServiceSmoke(archive, { timeoutMs: 5000, hostModules: host })).rejects.toThrow('private-file');
    mkdirSync(join(pkg, 'service'), { recursive: true });
    pack(`console.error('waiting for startup'); setInterval(() => {}, 1000);`);
    await expect(packedServiceSmoke(archive, { timeoutMs: 600, hostModules: host })).rejects.toThrow('still running');
    await expect(packedServiceSmoke(archive, { timeoutMs: 600, hostModules: host })).rejects.toThrow('waiting for startup');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 20000);

test('both release graphs refuse a failed packed service before publication', async () => {
  for (const name of ['release-loop.yaml', 'release-loop-fanout.yaml']) {
    const graph = readGraphFile(join(import.meta.dir, '../../graphs/release', name));
    expect(graph.nodes.find((n: any) => n.node_id === 'packed-service').recipe).toBe('cmd:packed-service');
    const prepare = graph.edges.find((e: any) => e.from === 'prepare');
    const smoke = graph.edges.find((e: any) => e.from === 'packed-service');
    expect(prepare.map.ok).toBe('packed-service');
    expect(smoke.map).toEqual({ ok: 'upgrade', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  }
});
