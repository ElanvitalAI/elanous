import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { generateDesktopLicenseManifest } from '../../../../apps/desktop/scripts/bundled-licenses.js';
import { fetchMinGit } from '../../../../apps/desktop/scripts/fetch-mingit.js';
import gitPack from '../../../../graphs/policies/bundled-git.yaml';
import type { SimWorldScenario } from '../types.js';

function makeStoreZip(entries: ReadonlyArray<{ name: string; content: string }>): Uint8Array<ArrayBuffer> {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.from(entry.content, 'utf8');
    const crc = Bun.hash.crc32(dataBuf) >>> 0;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, dataBuf);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);

    offset += local.length + dataBuf.length;
  }
  const cdSize = centrals.reduce((sum, buf) => sum + buf.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  const raw = Buffer.concat([...locals, ...centrals, eocd]);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  out.set(raw);
  return out;
}

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const rawGitPolicy = gitPack as Record<string, unknown>;
const desktopDir = resolve(import.meta.dir, '../../../../apps/desktop');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NATIVE-EDGES-1215-BUNDLE',
    title: 'MinGit fetch extracts fixture ZIP, skips cache hit, rejects incomplete/out-of-policy URLs and lists GPL-2.0-only row',
    async run(ctx) {
      const root = mkdtempSync(join(tmpdir(), 'win-edges-bundle-'));
      try {
        const zipBytes = makeStoreZip([
          { name: 'cmd/git.exe', content: 'fake-git-binary' },
          { name: 'usr/bin/sh.exe', content: 'fake-sh-binary' },
        ]);
        const sha256 = sha256Hex(zipBytes);
        const policy = { ...rawGitPolicy, sha256 };
        const fetchedUrls: string[] = [];
        const fetchImpl = async (url: string) => {
          fetchedUrls.push(url);
          return new Response(zipBytes, { status: 200 });
        };

        const vendorDir = join(root, 'vendor-ok');
        const first = await fetchMinGit(undefined, { policy, vendorDir, fetchImpl, log() {} });
        assert.deepEqual(fetchedUrls, [
          'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip',
        ]);
        assert.equal(first.version, '2.56.1.2');
        assert.equal(first.sha256, sha256);
        assert.equal(first.sizeBytes, 29);
        assert.equal(first.sizeMB, 0.000029);
        assert.equal(first.cached, undefined);
        assert.equal(readFileSync(join(vendorDir, 'mingit', 'cmd', 'git.exe'), 'utf8'), 'fake-git-binary');
        assert.equal(readFileSync(join(vendorDir, 'mingit', 'usr', 'bin', 'sh.exe'), 'utf8'), 'fake-sh-binary');

        // Matching version + SHA-256 hits cache with 0 additional fetches.
        const second = await fetchMinGit(undefined, { policy, vendorDir, fetchImpl, log() {} });
        assert.equal(fetchedUrls.length, 1);
        assert.equal(second.version, '2.56.1.2');
        assert.equal(second.sha256, sha256);
        assert.equal(second.sizeBytes, 29);
        assert.equal(second.sizeMB, 0.000029);
        assert.equal(second.cached, true);

        // Incomplete archives (missing sh.exe or missing git.exe) are rejected even when SHA-256 matches policy.
        let rejectedIncomplete = 0;
        for (const [label, entries] of [
          ['no-sh', [{ name: 'cmd/git.exe', content: 'only-git' }]],
          ['no-git', [{ name: 'usr/bin/sh.exe', content: 'only-sh' }]],
        ] as const) {
          const incompleteDir = join(root, `vendor-${label}`);
          const badZip = makeStoreZip(entries);
          await assert.rejects(
            () => fetchMinGit(undefined, {
              policy: { ...rawGitPolicy, sha256: sha256Hex(badZip) },
              vendorDir: incompleteDir,
              fetchImpl: async () => new Response(badZip, { status: 200 }),
              log() {},
            }),
            /missing Git or sh executable/,
          );
          assert.equal(existsSync(join(incompleteDir, 'mingit')), false);
          assert.equal(existsSync(join(incompleteDir, 'mingit.size.json')), false);
          rejectedIncomplete += 1;
        }

        // URLs outside bundled-git policy are rejected before any fetch call.
        let blockedFetches = 0;
        const rejectFetch = async () => {
          blockedFetches += 1;
          return new Response(new Uint8Array(), { status: 200 });
        };
        const urlDir = join(root, 'vendor-url');
        await assert.rejects(
          () => fetchMinGit(undefined, {
            policy: { ...rawGitPolicy, url: 'https://untrusted.example/MinGit-{version}-64-bit.zip' },
            vendorDir: urlDir,
            fetchImpl: rejectFetch,
            log() {},
          }),
          /URL outside bundled-git policy/,
        );
        await assert.rejects(
          () => fetchMinGit(undefined, {
            policy: { ...rawGitPolicy, url: 'http://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-{version}-64-bit.zip' },
            vendorDir: urlDir,
            fetchImpl: rejectFetch,
            log() {},
          }),
          /bundled-git/,
        );
        await assert.rejects(
          () => fetchMinGit('https://untrusted.example/MinGit.zip', {
            vendorDir: urlDir,
            fetchImpl: rejectFetch,
            log() {},
          }),
          /URL outside bundled-git policy/,
        );
        assert.equal(blockedFetches, 0);

        // bundled-licenses includes the MinGit GPL-2.0-only row with canonical source URL.
        const manifest = await generateDesktopLicenseManifest(desktopDir);
        const minGitRow = manifest.packages.find(row => row.name === 'MinGit');
        assert.deepEqual(minGitRow, {
          name: 'MinGit',
          dir: 'vendor/mingit',
          license: 'GPL-2.0-only',
          source: 'https://github.com/git-for-windows/git/tree/v2.56.1.windows.2',
        });

        ctx.recorder.event('win-native-edges.bundle', {
          version: '2.56.1.2',
          cached: true,
          rejectedIncomplete,
          rejectedUrls: 3,
          license: 'GPL-2.0-only',
          source: 'https://github.com/git-for-windows/git/tree/v2.56.1.windows.2',
        });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
