import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildStudioMcpBundle } from '../../../../apps/desktop/scripts/build-main.js';

test('a relocated Studio MCP handles initialize using the installed module URL', async () => {
  // Node reports argv[1] through the real path; macOS /tmp is a link to /private/tmp.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'studio-relocation-')));
  try {
    const build = join(root, 'build');
    const installed = join(root, 'Studio #1');
    await buildStudioMcpBundle(build);
    renameSync(build, installed);
    const entry = join(installed, 'entry.cjs');
    const bundle = readFileSync(entry, 'utf8');
    const repo = resolve(import.meta.dir, '../../../..');
    for (const origin of [repo, JSON.stringify(repo).slice(1, -1), pathToFileURL(repo).href]) {
      expect(bundle.includes(origin)).toBe(false);
    }

    // Observe real URL conversions while the relocated server starts from a different cwd.
    const probe = join(root, 'observe.cjs');
    writeFileSync(probe, `
      const url = require('node:url');
      const convert = url.fileURLToPath;
      url.fileURLToPath = function (value, ...args) {
        const path = convert(value, ...args);
        if (path === process.argv[1]) process.stderr.write(JSON.stringify(String(value)) + '\\n');
        return path;
      };
      require('node:module').syncBuiltinESMExports();
    `);
    const seats = join(root, 'seats.json');
    writeFileSync(seats, JSON.stringify({ seats: [], pending: [] }));
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    const { stdout, stderr, status } = spawnSync('node', ['--require', probe, entry, '--seats', seats], {
      cwd: root, input: input + '\n', encoding: 'utf8',
    });
    expect(status).toBe(0);
    expect(stderr.split('\n')).toContain(JSON.stringify(pathToFileURL(entry).href));
    expect(JSON.parse(stdout)).toMatchObject({ id: 1, result: { serverInfo: { name: expect.any(String) } } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
