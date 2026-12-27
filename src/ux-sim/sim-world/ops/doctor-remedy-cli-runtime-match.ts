import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { canonicalJson, kidOf, repairPolicy } from '../../../../apps/desktop/src/doctor-remedy.js';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-REMEDY-CLI-RUNTIME-MATCH',
  title: 'Windows x64 doctor selects the missing Bun runtime without a package',
  async run(ctx) {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const kid = kidOf(spki);
    const bytes = 'Windows x64 Bun fixture';
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const part = (id: string, version: string, arch: string) => ({
      id, kind: 'bun-runtime', symptom: 'BUN_RUNTIME_MISSING', name: 'bun-windows-x64.zip',
      match: { version, arch }, size: bytes.length, sha256, min_app_version: '0.4.19',
    });
    const unsigned = {
      v: 1, kid, sequence: 1, published_at: '2026-12-18T05:00:00Z', hotfix: [],
      parts: [part('old', '1.4.1', 'x64'), part('arm', '1.4.2', 'arm64'), part('win64', '1.4.2', 'x64')],
    };
    const signature = sign(null, Buffer.from(canonicalJson(unsigned)), privateKey).toString('base64');
    const base = 'https://mirror.test/';
    const store = join(ctx.universeRoot, 'parts');
    const run = async (pin: string) => {
      writeFileSync(join(ctx.universeRoot, '.bun-version'), pin);
      const program = new Command();
      let output = '';
      let exit = 0;
      registerDoctorCommand(program, {
        platform: 'win32', arch: 'x64', repositoryRoot: ctx.universeRoot,
        remedyDeps: {
          policy: { ...repairPolicy(), mirrors: [{ id: 'fixture', base }], trustedKeys: [{ kid, spki }] },
          fetchImpl: async url => {
            if (url === base + 'manifest.json') return Response.json({ ...unsigned, signature });
            if (url === base + sha256 + '-bun-windows-x64.zip') return new Response(bytes);
            return new Response(null, { status: 404 });
          },
        },
        out: { log: value => { output = value; } }, setExitCode: code => { exit = code; },
      });
      await program.parseAsync(['doctor', 'remedy', '--symptom', 'BUN_RUNTIME_MISSING',
        '--app-version', '0.4.21', '--store', store, '--json'], { from: 'user' });
      const result = JSON.parse(output);
      ctx.recorder.event('doctor.remedy', { pin, exit, part: result.part?.id, code: result.code });
      return { exit, result };
    };
    const hit = await run('1.4.2\n');
    if (hit.exit !== 0 || !hit.result.ok || hit.result.part?.id !== 'win64' || hit.result.from !== 'fixture'
        || readFileSync(hit.result.path, 'utf8') !== 'Windows x64 Bun fixture') {
      return { ok: false, diff: 'Expected verified win64 without --package, got ' + JSON.stringify(hit) };
    }
    // An empty pin must not reuse the previously verified zip.
    // Exercise the catalog entry without --symptom, using a separate mirror fixture.
    const catalogUnsigned = {
      v: 1, kid, sequence: 2, published_at: '2026-12-19T05:00:00Z', hotfix: [],
      parts: [part('catalog-win64', '1.4.3', 'x64')],
    };
    const catalogSignature = sign(null, Buffer.from(canonicalJson(catalogUnsigned)), privateKey).toString('base64');
    const catalogBase = 'https://catalog-mirror.test/';
    const catalogProgram = new Command();
    let catalogOutput = '';
    let catalogExit = 0;
    let catalogFetches = 0;
    registerDoctorCommand(catalogProgram, {
      platform: 'win32', arch: 'x64', repositoryRoot: ctx.universeRoot,
      remedyDeps: {
        policy: {
          ...repairPolicy(), manifestName: 'manifest.json',
          mirrors: [{ id: 'catalog-fixture', base: catalogBase }], trustedKeys: [{ kid, spki }],
        },
        fetchImpl: async url => {
          catalogFetches++;
          if (url === catalogBase + 'manifest.json') return Response.json({ ...catalogUnsigned, signature: catalogSignature });
          return new Response(null, { status: 404 });
        },
      },
      out: { log: value => { catalogOutput = value; } }, setExitCode: code => { catalogExit = code; },
    });
    // A reverted product must fail without attempting a real network request.
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = Object.assign(async () => { throw new Error('Unexpected global fetch'); }, { preconnect: originalFetch.preconnect });
      await catalogProgram.parseAsync(['doctor', 'remedy', '--app-version', '0.4.21',
        '--store', join(ctx.universeRoot, 'catalog-parts'), '--json'], { from: 'user' });
    } finally {
      globalThis.fetch = originalFetch;
    }
    let catalogResult: any;
    try { catalogResult = JSON.parse(catalogOutput); } catch { catalogResult = null; }
    ctx.recorder.event('doctor.remedy.catalog', { exit: catalogExit, fetches: catalogFetches, output: catalogOutput });
    if (catalogExit !== 0 || catalogFetches !== 1 || catalogResult?.mirrors?.length !== 1
        || catalogResult.mirrors[0]?.id !== 'catalog-fixture'
        || catalogResult.mirrors[0]?.status !== 'verified'
        || catalogResult.mirrors[0]?.published_at !== '2026-12-19T05:00:00Z'
        || catalogResult.mirrors[0]?.parts !== 1 || !Array.isArray(catalogResult.catalog)) {
      return { ok: false, diff: 'Expected one fetch, exit 0, verified catalog-fixture with 1 part and catalog array; observed '
        + JSON.stringify({ exit: catalogExit, fetches: catalogFetches, output: catalogOutput }) };
    }
    const miss = await run('');
    if (miss.exit !== 1 || miss.result.code !== 'REPAIR_PART_NOT_LISTED') {
      return { ok: false, diff: 'Expected empty pin refusal, got ' + JSON.stringify(miss) };
    }
    return { ok: true };
  },
}];
