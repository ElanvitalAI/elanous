import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { generateIndexKeyPair, signIndex } from '../../../market/signed-index.js';
import { packDirDeterministic, readMarketTgz } from '../../../market/tgz.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import type { SimWorldScenario } from '../types.js';

const folder = '자료'.repeat(16);
const note = folder + '/한글 파일.txt';
const files = new Map([
  ['plugin.json', Buffer.from('{"id":"turn-demo","name":"turn-demo","version":"1.0.0","main":"./plugin.ts","capabilities":[]}')],
  ['plugin.ts', Buffer.from('export default {}')],
  [note, Buffer.from('설치 확인\n')],
]);

function member(gnu: boolean, type: string, name: string, data: Buffer) {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100);
  header.write('0000644\0' + '0000000\0'.repeat(2), 100);
  header.write(data.length.toString(8).padStart(11, '0'), 124);
  header.write('00000000000', 136);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write(gnu ? 'ustar  \0' : 'ustar\0' + '00', 257);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return Buffer.concat([header, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}

function archive(...members: Buffer[]) {
  return gzipSync(Buffer.concat([...members, Buffer.alloc(1024)]));
}

function pax(value: string, key = 'path') {
  const tail = ' ' + key + '=' + value + '\n';
  const bytes = Buffer.byteLength(tail);
  let length = bytes;
  while (length !== bytes + String(length).length) length = bytes + String(length).length;
  return member(false, 'x', 'PaxHeader', Buffer.from(length + tail));
}

function artifact(base: string, format: 'ustar' | 'gnu' | 'pax') {
  if (format === 'ustar') {
    const source = join(base, 'source');
    mkdirSync(source);
    for (const [path, data] of files) writeFileSync(join(base, path === note ? 'asset' : 'source/' + path), data);
    return packDirDeterministic(source, { extraDirs: [{ from: join(base, 'asset'), as: note }] });
  }
  const gnu = format === 'gnu';
  const extended = gnu ? member(true, 'L', '././@LongLink', Buffer.from(note + '\0')) : pax(note);
  return archive(extended, member(gnu, '0', 'fallback', files.get(note)!),
    member(gnu, '0', 'plugin.json', files.get('plugin.json')!), member(gnu, '0', 'plugin.ts', files.get('plugin.ts')!));
}

async function install(base: string, bytes: Uint8Array) {
  const market = join(base, 'markets', 'fixture');
  mkdirSync(market, { recursive: true });
  const key = 'demo.tgz';
  writeFileSync(join(market, key), bytes);
  const index = Buffer.from(JSON.stringify({
    name: 'fixture', interface: { displayName: 'Fixture' }, sequence: 1,
    plugins: [{ name: 'turn-demo', version: '1.0.0', source: { source: 'local', path: 'source' },
      artifact: { key, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
      'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } } }],
  }));
  const keys = generateIndexKeyPair();
  writeFileSync(join(market, 'marketplace.json'), index);
  writeFileSync(join(market, 'index.sig'), signIndex(index, keys.privateKeyPem, keys.keyId));
  return installPlugin('turn-demo@fixture', {
    root: join(base, 'root'), marketDir: join(base, 'markets'), configPath: join(base, 'config.json'),
    trustedKeys: [{ keyId: keys.keyId, publicKey: keys.publicKey }], yes: true,
    fetcher: (async () => { throw new Error('offline fixture'); }) as unknown as typeof fetch,
  });
}

// Limit the platform override to a dedicated child. The filesystem stays native.
if (import.meta.main) {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  for (const format of ['ustar', 'gnu', 'pax'] as const) {
    const base = join(process.cwd(), format);
    mkdirSync(base);
    const installed = await install(base, artifact(base, format));
    const names = (dir: string) => readdirSync(dir).map(name => name.normalize('NFC')).sort();
    assert.deepEqual(names(installed.path), ['plugin.json', 'plugin.ts', folder]);
    assert.deepEqual(names(join(installed.path, folder)), ['한글 파일.txt']);
    for (const [path, data] of files) assert.deepEqual(readFileSync(join(installed.path, path)), data);
  }
  console.log('ustar gnu pax verified');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-TGZ-GNU-PAX', title: 'Windows installs identical signed ustar, GNU and PAX trees',
    async run(ctx) {
      const base = realpathSync(mkdtempSync(join(tmpdir(), 'win-tgz-')));
      try {
        const result = Bun.spawnSync([process.execPath, import.meta.path], {
          cwd: base, env: { HOME: base, USERPROFILE: base, NODE_ENV: 'test', PATH: process.env.PATH },
          stdout: 'pipe', stderr: 'pipe',
        });
        assert.equal(result.exitCode, 0, result.stderr.toString());
        assert.ok(result.stdout.toString().includes('ustar gnu pax verified'));
        ctx.recorder.event('tgz.installed', { formats: ['ustar', 'gnu', 'pax'], paths: [...files.keys()] });
        return { ok: true };
      } finally { rmSync(base, { recursive: true, force: true }); }
    },
  },
  {
    id: 'WIN-TGZ-GNU-PAX-EDGES', title: 'Reject links, devices, traversal and excess output',
    async run(ctx) {
      const limit = 4096; // fixture budget in bytes
      const types = ['K', '1', '2', '3', '4', '6'];
      const long = member(true, 'L', '././@LongLink', Buffer.from(note + '\0'));
      for (const type of types) {
        const special = member(true, type, 'entry', Buffer.alloc(0));
        assert.throws(() => readMarketTgz(archive(special), limit), /links or special files/);
        assert.throws(() => readMarketTgz(archive(long, special), limit), /links or special files/);
      }
      const file = member(false, '0', 'safe', files.get(note)!);
      const extensions = [long, pax(note)];
      for (const first of extensions) {
        for (const second of extensions) {
          assert.throws(() => readMarketTgz(archive(first, second, file), limit), /invalid tar extension/);
        }
      }
      for (const path of ['../escape', '/absolute', 'C:/absolute']) {
        assert.throws(() => readMarketTgz(archive(pax(path), file), limit), /unsafe plugin path/);
      }
      assert.deepEqual(readMarketTgz(archive(pax('1.5', 'mtime'), file), limit),
        [{ path: 'safe', data: Buffer.from('설치 확인\n'), directory: false }]);
      assert.throws(() => readMarketTgz(archive(pax('1', 'unknown'), file), limit), /unsupported PAX key/);
      const valid = archive(pax(note), file);
      assert.deepEqual(readMarketTgz(valid, limit), [{ path: note, data: Buffer.from('설치 확인\n'), directory: false }]);
      assert.throws(() => readMarketTgz(valid, 512));
      ctx.recorder.event('tgz.rejected', { types, limit, path: note });
      return { ok: true };
    },
  },
];
