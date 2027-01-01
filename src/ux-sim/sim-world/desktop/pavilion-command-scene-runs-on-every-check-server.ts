import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { downloadPavilionThree, type PavilionFetch } from './pavilion-three.js';

// The injected callable needs no Bun-specific fetch static properties.
declare const fetch: PavilionFetch;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAVILION-COMMAND-SCENE-RUNS-ON-EVERY-CHECK-SERVER',
  title: 'The pavilion command scene runs without desktop packages',
  async run(ctx) {
    {
    const home = join(ctx.universeRoot, 'empty-bun');
    await mkdir(home, { recursive: true });
    const script = join(ctx.universeRoot, 'cold-scene.ts');
    await writeFile(script, `const { prepareSceneThree } = await import(${JSON.stringify(new URL('./pavilion-commands-in-elanous.ts', import.meta.url).href)});\nconst { downloadPavilionThree } = await import(${JSON.stringify(new URL('./pavilion-three.ts', import.meta.url).href)});\nawait prepareSceneThree(${JSON.stringify(ctx.universeRoot)}, parent => downloadPavilionThree(parent, async () => { throw new Error('network refused'); }));\n`);
    const child = Bun.spawn([process.execPath, script], {
      env: { ...process.env, BUN_INSTALL: home, npm_config_registry: 'http://127.0.0.1:1' },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    assert.notEqual(status, 0, 'a failed package retrieval must not pass');
    assert.match(stderr + stdout, /Could not retrieve desktop Three\.js 0\.170\.0; check network access/);
    ctx.recorder.event('desktop.check', { retrievalFailed: true });
    }
    const root = join(import.meta.dir, '../../../..');
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    const desktop = JSON.parse(await readFile(join(root, 'apps/desktop/package.json'), 'utf8'));
    const lock = await readFile(join(root, 'bun.lock'), 'utf8');
    assert.equal(manifest.dependencies.three, '0.170.0', 'root install includes pinned Three.js');
    assert.equal(desktop.devDependencies.three, '0.170.0', 'desktop pins the same Three.js version');
    assert.ok(lock.includes('"three": ["three@0.170.0", "", {}, "sha512-FQK+LEpYc0fBD+J8g6oSEyyNzjp+Q7Ks1C568WWaoMRLW+TkNNWmenWeGgJjV105Gd+p/2ql1ZcjYvNiPZBhuQ=="]'), 'root lock pins the Three.js package checksum');
    const packagePath = process.env.PAVILION_PREPARED_THREE;
    assert.ok(packagePath, 'Three.js was prepared before network isolation');
    const installed = JSON.parse(await readFile(join(packagePath, 'package.json'), 'utf8'));
    assert.equal(installed.version, '0.170.0', 'prepared Three.js has the pinned version');
    const cache = join(ctx.universeRoot, 'empty-bun-install');
    await mkdir(join(cache, 'install/cache'), { recursive: true });
    assert.deepEqual(await readdir(join(cache, 'install/cache')), [], 'the Bun cache starts empty');
    const failures = join(ctx.universeRoot, 'failed-downloads');
    await mkdir(failures, { recursive: true });
    await assert.rejects(downloadPavilionThree(failures, (async () => { throw new Error('network refused'); }) as typeof fetch), /Could not prepare Three\.js 0\.170\.0: network refused/, 'download failure is reported');
    await assert.rejects(downloadPavilionThree(failures, (async () => new Response('wrong package')) as typeof fetch), /SHA-512 checksum mismatch/, 'wrong package checksum is refused');
    assert.deepEqual(await readdir(failures), [], 'failed preparations leave no package behind');
    let started = 0;
    let ready!: () => void;
    let release!: () => void;
    const bothStarted = new Promise<void>(resolve => { ready = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const blocked = (async () => { if (++started === 2) ready(); await gate; throw new Error('network refused'); }) as typeof fetch;
    const concurrent = Promise.allSettled([downloadPavilionThree(failures, blocked), downloadPavilionThree(failures, blocked)]);
    await bothStarted;
    assert.equal((await readdir(failures)).length, 2, 'concurrent preparations have separate directories');
    release();
    assert.deepEqual((await concurrent).map(result => result.status), ['rejected', 'rejected'], 'concurrent failures stay failures');
    assert.deepEqual(await readdir(failures), [], 'concurrent failures clean up independently');
    const script = join(ctx.universeRoot, 'pavilion-check-server.ts');
    await writeFile(script, `import { simWorldScenarios } from ${JSON.stringify(new URL('./pavilion-commands-in-elanous.ts', import.meta.url).href)};\nconst result = await simWorldScenarios[0].run({ universeRoot: ${JSON.stringify(ctx.universeRoot)}, recorder: { event() {} } });\nif (!result.ok) throw new Error('pavilion command scene returned failure');\n`);
    const child = Bun.spawn([process.execPath, script], { env: { ...process.env, BUN_INSTALL: cache, PAVILION_ENTRY_CHILD: '' }, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    assert.equal(status, 0, `original pavilion command scene with an empty Bun cache: ${stderr} ${stdout}`);
    ctx.recorder.event('desktop.check', { childStatus: status });    return { ok: true };
  },
}];
