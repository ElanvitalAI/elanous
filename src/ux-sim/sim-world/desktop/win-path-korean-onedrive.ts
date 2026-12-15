import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { generateIndexKeyPair, signIndex } from '../../../market/signed-index.js';
import { packDirDeterministic } from '../../../market/tgz.js';
import { listMarkets } from '../../../plugins/install/market-fetch.js';
import type { SimWorldScenario } from '../types.js';

function marketFixture(base: string) {
  const source = join(base, 'source');
  const market = join(base, 'markets', 'fixture');
  mkdirSync(source);
  mkdirSync(market, { recursive: true });
  writeFileSync(join(source, 'plugin.json'), JSON.stringify({
    id: 'turn-demo', name: 'turn-demo', version: '1.0.0', main: './plugin.ts', capabilities: [],
  }));
  writeFileSync(join(source, 'plugin.ts'), 'export default {}');
  const asset = join(base, 'note.txt');
  writeFileSync(asset, '홍길동');
  const bytes = packDirDeterministic(source, { extraDirs: [{ from: asset, as: win32.join('docs', '한글 파일.txt') }] });
  const key = '한글 패키지.tgz';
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
  return [{ keyId: keys.keyId, publicKey: keys.publicKey }];
}

const home = 'C:\\Users\\홍길동';
const documents = home + '\\OneDrive\\문서';
const deep = documents + '\\긴 프로젝트 폴더'.repeat(28);

function exercise(...profiles: string[]) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'win-path-')));
  try {
    const fixtures = profiles.map(profile => {
      const local = join(base, ...profile.slice(3).split('\\'));
      mkdirSync(join(local, 'demo'), { recursive: true });
      return { profile, trusted: JSON.stringify(marketFixture(local)) };
    });
    const child = Bun.spawnSync([process.execPath, join(import.meta.dir, 'win-path-korean-onedrive.boundary.ts'),
      base, JSON.stringify(fixtures)], {
      cwd: base, env: { HOME: base, NODE_ENV: 'test', ELANOUS_LANG: 'en', PATH: process.env.PATH },
      stdout: 'pipe', stderr: 'pipe',
    });
    assert.equal(child.exitCode, 0, child.stderr.toString());
    return JSON.parse(child.stdout.toString()) as Record<string, string>[];
  } finally { rmSync(base, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-PATH-KOREAN-ONEDRIVE', title: 'Windows profile paths through state, vault, signed tgz and worktree',
    async run(ctx) {
      for (const row of exercise(home, documents, deep)) {
        ctx.recorder.event('windows.paths', row);
      }
      return { ok: true };
    },
  },
  {
    id: 'WIN-PATH-KOREAN-ONEDRIVE-EDGES', title: 'OneDrive refusal, long path and UTF-8',
    async run(ctx) {
      const configPath = documents + '\\config.json';
      for (const code of ['EACCES', 'EPERM', 'EUNKNOWN']) {
        const warnings: string[] = [];
        const markets = listMarkets({ configPath, platform: 'win32', warn: line => warnings.push(line),
          readConfig(file) { assert.equal(file, configPath); throw Object.assign(new Error(), { code, syscall: 'open', errno: -4094 }); } });
        assert.deepEqual(markets.map(m => m.name), ['elanous']);
        assert.equal(warnings.length, 1);
        assert.ok(warnings[0]!.includes(code));
        ctx.recorder.event('windows.config', { code, warnings, defaults: markets.length });
      }
      const row = exercise(deep)[0]!;
      const bytes = Buffer.from(row.bytes!, 'hex');
      const expected = Buffer.from(row.created! + '\\package\\docs\\한글 파일.txt', 'utf8');
      const check = (actual: Buffer) => assert.deepEqual(actual, expected);
      check(bytes);
      const offset = bytes.indexOf(Buffer.from('홍길동'));
      assert.ok(offset >= 0);
      const cp949 = Buffer.from('c8abb1e6b5bf', 'hex');
      assert.throws(() => check(Buffer.concat([bytes.subarray(0, offset), cp949, bytes.subarray(offset + Buffer.byteLength('홍길동'))])));
      ctx.recorder.event('windows.long', { ...row, cp949Rejected: true });
      return { ok: true };
    },
  },
];
