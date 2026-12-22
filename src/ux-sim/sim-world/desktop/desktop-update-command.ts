// DESKTOP-UPDATE-COMMAND — `eln desktop update` installs only our signed installer, and says plainly when it does nothing.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { canonicalJson, kidOf } from '../../../../apps/desktop/src/doctor-remedy.js';
import { generateElectronUpdaterFeed } from '../../../../apps/desktop/src/win-sign-update.js';
import { registerDesktopCommand, type DesktopUpdateDeps } from '../../../cli/desktop-update-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-UPDATE-COMMAND',
  title: 'eln desktop update downloads, verifies and starts only the signed Windows installer',
  async run(ctx) {
    const exitCode = process.exitCode;
    try {
      const base = 'https://updates.elanous.ai/feed/', version = '0.4.24', publisher = 'Elanous Publisher';
      const name = `Elanous-${version}-windows-x64-setup.exe`;
      const artifactPath = join(ctx.universeRoot, name);
      writeFileSync(artifactPath, 'MZ signed installer');
      const { yaml } = generateElectronUpdaterFeed({ version, artifactPath, releaseDate: '2026-12-22T01:00:00.000Z' });
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
      const unsigned = { v: 1, kid: kidOf(spki), channels: { stable: { win32: { app: 'elanous', version, signature: 'valid', timestamped: true,
        sha256: createHash('sha256').update(readFileSync(artifactPath)).digest('hex'), publisherName: publisher, url: `${base}stable/win-x64/${name}` } } } };
      const signature = sign(null, Buffer.from(canonicalJson(unsigned)), privateKey).toString('base64');
      let downloads = 0, bytes = readFileSync(artifactPath), pointer: object = { ...unsigned, signature };
      const staged = join(ctx.universeRoot, 'temp');
      mkdirSync(staged);
      const eln = async (args: string[], deps: DesktopUpdateDeps = {}) => {
        const lines: string[] = [], launched: string[] = [];
        downloads = 0;
        const program = new Command();
        registerDesktopCommand(program, {
          platform: 'win32', locale: 'en-US', tempRoot: staged, trustedKeys: [{ kid: kidOf(spki), spki }],
          installed: async () => '0.4.23', write: line => lines.push(line),
          verifySignature: async () => ({ valid: true, publisher, timestamped: true }),
          launch: async file => { assert.deepEqual(readFileSync(file), readFileSync(artifactPath)); launched.push(file); },
          fetch: async url => {
            const path = String(url).slice(base.length);
            if (path === 'pointer.json') return Response.json(pointer);
            if (path === 'stable/win-x64/latest.yml') return new Response(yaml);
            assert.equal(path, `stable/win-x64/${name}`);
            downloads += 1;
            return new Response(new Uint8Array(bytes));
          }, ...deps,
        });
        await program.parseAsync(['desktop', 'update', ...args], { from: 'user' });
        const code = process.exitCode;
        ctx.recorder.event('desktop.update', { args, code, lines, launched: launched.length, downloads });
        return { code, text: lines.join('\n'), launched: launched.length, downloads };
      };

      const check = await eln(['--check']);
      assert.deepEqual([check.code, check.launched, check.downloads], [0, 0, 0]);
      assert.match(check.text, /0\.4\.23 → 0\.4\.24[\s\S]*eln desktop update/);
      const same = await eln([], { installed: async () => version, locale: 'ko-KR' });
      assert.deepEqual([same.code, same.launched, same.downloads, same.text], [0, 0, 0, '최신 버전입니다 (Elanous 0.4.24).']);

      const refusals: Array<[string, DesktopUpdateDeps, RegExp]> = [
        ['unsigned', { verifySignature: async () => ({ valid: false }) }, /did not pass the signature check/],
        ['other signer', { verifySignature: async () => ({ valid: true, publisher: 'Someone else', timestamped: true }) }, /did not pass/],
        ['unreadable version', { installed: async () => { throw new Error('Get-ItemProperty: access denied'); } }, /could not be read, so nothing was installed.*access denied/],
        ['no temp folder', { tempRoot: join(ctx.universeRoot, 'not-there') }, /could not be downloaded.*ENOENT/],
        ['check breaks', { verifySignature: async () => { throw new Error('powershell gone'); } }, /Nothing was installed.*powershell gone/],
        ['no app', { installed: async () => null }, /not installed/],
        ['mac', { platform: 'darwin' }, /Check for Updates/],
        ['wsl', { platform: 'linux' }, /Windows terminal/],
        ['cannot start', { launch: async () => { throw new Error('EACCES'); } }, /could not be started/],
      ];
      for (const [label, deps, text] of refusals) {
        const refused = await eln([], deps);
        assert.deepEqual([refused.code, refused.launched], [1, 0], label);
        assert.match(refused.text, text, label);
      }
      bytes = Buffer.from('MZ changed on the way');
      const changed = await eln([]);
      assert.deepEqual([changed.code, changed.launched], [1, 0]);
      assert.match(changed.text, /hash-mismatch/);
      bytes = readFileSync(artifactPath);
      pointer = { ...unsigned, signature: Buffer.alloc(64).toString('base64') };
      const forged = await eln([]);
      assert.deepEqual([forged.code, forged.launched, forged.downloads], [1, 0, 0]);
      pointer = { ...unsigned, signature };
      assert.deepEqual(readdirSync(staged), [], 'a refused download leaves nothing behind');

      const installed = await eln([]);
      assert.deepEqual([installed.code, installed.launched, installed.downloads], [0, 1, 1]);
      assert.match(installed.text, /settings and data stay/);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? String(error) : String(error));
    } finally { process.exitCode = exitCode ?? 0; }
  },
}];
