import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { SimWorldScenario } from '../types.js';

const desktop = join(import.meta.dir, '../../../../apps/desktop');
const config = join(desktop, 'electron-builder.config.cjs');
const load = createRequire(config);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAC-NOTARY-INVALID-HELPER-SIGN',
  title: 'Verify nested macOS signatures before submission and retain Invalid notary logs',
  async run(ctx) {
    const app = join(ctx.universeRoot, 'Elanous.app');
    mkdirSync(join(app, 'Contents/Frameworks/Elanous Helper.app'), { recursive: true });
    const context = { electronPlatformName: 'darwin', appOutDir: ctx.universeRoot,
      packager: { appInfo: { productFilename: 'Elanous' } } };
    let valid = false;
    let archive = '';
    const calls: string[] = [];
    function execFileSync(file: string, args: string[]) {
      calls.push(file === 'xcrun' ? args.slice(0, 2).join(' ') : file);
      if (file === 'codesign') {
        assert.deepEqual([...args], ['--verify', '--deep', '--strict', '--verbose=2', app]);
        if (!valid) throw new Error('Elanous Helper.app: invalid signature');
      } else if (file === 'ditto') {
        assert.equal(args[3], app);
        archive = args[4]!;
      } else if (file === 'xcrun' && args[1] === 'submit') {
        assert.equal(args[2], archive);
        return '{"id":"job-42","status":"Invalid"}';
      } else if (file === 'xcrun' && args[1] === 'log') {
        assert.deepEqual([...args], ['notarytool', 'log', 'job-42', '--keychain-profile', 'fixture']);
        return '{"issues":[{"path":"Elanous Helper.app","message":"Signature rejected"}]}';
      } else throw new Error('Unexpected build command');
    }
    const module = { exports: {} as { afterSign(context: unknown): void } };
    runInNewContext(readFileSync(config, 'utf8'), {
      module, __dirname: desktop, process: { env: { ELANOUS_NOTARY_PROFILE: 'fixture' } },
      require(id: string) {
        if (id === 'node:child_process') return { execFileSync };
        if (id === 'node:os') return { tmpdir: () => ctx.universeRoot };
        return load(id);
      },
    });
    const sign = () => module.exports.afterSign(context);
    assert.throws(sign, /Elanous Helper.app: invalid signature/);
    assert.deepEqual(calls, ['codesign']);
    ctx.recorder.event('invalid-helper', { calls: [...calls] });
    calls.length = 0;
    valid = true;
    assert.throws(sign, /notarization not accepted: Invalid/);
    assert.deepEqual(calls, ['codesign', 'ditto', 'notarytool submit', 'notarytool log']);
    assert.equal(existsSync(join(archive, '..')), false);
    const receipt = JSON.parse(readFileSync(join(ctx.universeRoot, 'Elanous.app.notary-job-42.json'), 'utf8'));
    assert.deepEqual(receipt, { status: 'Invalid', id: 'job-42',
      notaryLog: { issues: [{ path: 'Elanous Helper.app', message: 'Signature rejected' }] } });
    ctx.recorder.event('invalid-notarization', { calls, receipt });
    return { ok: true };
  },
}];
