// SERVICE-IN-ONE-FILE: the existing compiled-program selector must not select a
// program made for a different Bun version. This does not establish that the
// Windows desktop ships or starts a standalone service executable.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { compiledCli } from './directory-lease.js';

test('compiled program selection is pinned to the Bun version', () => {
  const root = mkdtempSync(join(tmpdir(), 'compiled-service-version-'));
  try {
    const version = join(root, 'versions', '1.0.0');
    const bin = join(version, 'node_modules', 'elanous', 'bin');
    const file = join(version, 'compiled', 'bin', 'elanous.mjs');
    mkdirSync(bin, { recursive: true });
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'example');
    writeFileSync(join(version, 'compiled', 'ready.json'), JSON.stringify({
      bun: '1.4.2', platform: 'win32-x64', roots: ['nexus run'], bytes: 7,
    }));
    const call = {
      packageBin: bin, argv: ['bun', 'elanous.mjs', 'nexus', 'run'], execArgv: [],
      env: {}, bun: '1.4.2', platform: 'win32-x64', channel: false,
    };
    expect(compiledCli(call)).toBe(file);
    expect(compiledCli({ ...call, bun: '1.4.3' })).toBeNull();
    expect(compiledCli({ ...call, platform: 'linux-x64' })).toBeNull();
    writeFileSync(file, '');
    writeFileSync(join(version, 'compiled', 'ready.json'), JSON.stringify({
      bun: '1.4.2', platform: 'win32-x64', roots: ['nexus run'], bytes: 0,
    }));
    expect(compiledCli(call)).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
