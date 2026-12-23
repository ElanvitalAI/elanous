// DESKTOP-UPDATE-FIND-INSTALLED — Windows per-user install lists DisplayName «Elanous» (no version suffix);
// `eln desktop update --check` must find it and report the installed version 0.4.25, while refusing unrelated apps.
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { resolve } from 'node:path';
import { Command } from 'commander';
import { canonicalJson, kidOf } from '../../../../apps/desktop/src/doctor-remedy.js';
import { registerDesktopCommand, type DesktopUpdateDeps } from '../../../cli/desktop-update-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type UninstallRow = { DisplayName: string; DisplayVersion: string };

const SCENARIO_ID = 'DESKTOP-UPDATE-FIND-INSTALLED';
const PS_CHILD_PATH = resolve(import.meta.dir, '../../../platform/win-powershell-child.cjs');

/** Synthetic Windows HKCU Uninstall registry + PowerShell `-match` evaluator (OS boundary only). */
function evaluateUninstallQuery(args: string[] | string, rows: readonly UninstallRow[]): { stdout: string } {
  const command = Array.isArray(args) ? args[args.length - 1] ?? '' : args;
  const matchExpr = /\$_\.DisplayName\s+-match\s+'([^']+)'/.exec(command)?.[1];
  if (!matchExpr) throw new Error(`unexpected PowerShell command: ${command}`);
  const re = new RegExp(matchExpr, 'i');
  const hit = rows.find((row) => re.test(row.DisplayName));
  return { stdout: hit ? `${hit.DisplayVersion}\n` : '' };
}

function makeSignedFetch(version: string, spki: string, privateKey: KeyObject): DesktopUpdateDeps['fetch'] {
  const unsigned = {
    v: 1,
    kid: kidOf(spki),
    channels: {
      stable: {
        win32: {
          app: 'elanous',
          version,
          signature: 'valid',
          timestamped: true,
          sha256: '0'.repeat(64),
          publisherName: 'Elanous Publisher',
          url: `https://updates.elanous.ai/feed/stable/win-x64/Elanous-${version}-windows-x64-setup.exe`,
        },
      },
    },
  };
  const signature = sign(null, Buffer.from(canonicalJson(unsigned)), privateKey).toString('base64');
  const payload = JSON.stringify({ ...unsigned, signature });
  return async () => new Response(payload, { status: 200, headers: { 'content-type': 'application/json' } });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENARIO_ID,
  title: 'eln desktop update --check finds Windows DisplayName Elanous at 0.4.25 and rejects non-matching apps',
  async run(ctx) {
    const prevExitCode = process.exitCode;
    const origPsMod = { ...(await import('../../../platform/win-powershell-child.cjs')) };
    let registryRows: UninstallRow[] = [];
    mock.module(PS_CHILD_PATH, () => ({
      ...origPsMod,
      spawnWindowsPowerShell: async (_run: unknown, args: string[] | string) => evaluateUninstallQuery(args, registryRows),
    }));

    try {
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
      const trustedKeys = [{ kid: kidOf(spki), spki }];

      const runCheck = async (rows: UninstallRow[], feedVersion: string, extra: DesktopUpdateDeps = {}) => {
        registryRows = rows;
        const lines: string[] = [];
        process.exitCode = 0;
        const program = new Command();
        registerDesktopCommand(program, {
          platform: 'win32',
          locale: 'en-US',
          trustedKeys,
          fetch: makeSignedFetch(feedVersion, spki, privateKey),
          write: (line) => lines.push(line),
          ...extra,
        });
        await program.parseAsync(['node', 'eln', 'desktop', 'update', '--check']);
        return { code: process.exitCode ?? 0, text: lines.join('\n') };
      };

      // C1: Windows PC with 0.4.25 installed under DisplayName «Elanous» (no version suffix) reports 0.4.25.
      const upToDate = await runCheck([{ DisplayName: 'Elanous', DisplayVersion: '0.4.25' }], '0.4.25');
      assert.equal(upToDate.code, 0, `expected exit 0, got ${upToDate.code}: ${upToDate.text}`);
      assert.match(upToDate.text, /Elanous 0\.4\.25 is up to date/);

      const available = await runCheck([{ DisplayName: 'Elanous', DisplayVersion: '0.4.25' }], '0.4.26');
      assert.equal(available.code, 0, `expected exit 0, got ${available.code}: ${available.text}`);
      assert.match(available.text, /0\.4\.25 → 0\.4\.26/);

      const legacyName = await runCheck([{ DisplayName: 'Elanous 0.4.25', DisplayVersion: '0.4.25' }], '0.4.25');
      assert.equal(legacyName.code, 0);
      assert.match(legacyName.text, /Elanous 0\.4\.25 is up to date/);

      // E1: Unrelated products, empty registry, unreadable version, and non-Windows platforms refuse cleanly.
      const otherProducts = await runCheck([
        { DisplayName: 'Elanous Atelier', DisplayVersion: '0.4.25' },
        { DisplayName: 'Elanous Atelier 0.4.25', DisplayVersion: '0.4.25' },
        { DisplayName: 'My Elanous', DisplayVersion: '0.4.25' },
      ], '0.4.25');
      assert.equal(otherProducts.code, 1);
      assert.match(otherProducts.text, /not installed/);

      const empty = await runCheck([], '0.4.25');
      assert.equal(empty.code, 1);
      assert.match(empty.text, /not installed/);

      const unreadable = await runCheck([{ DisplayName: 'Elanous', DisplayVersion: 'not-a-semver' }], '0.4.25');
      assert.equal(unreadable.code, 1);
      assert.match(unreadable.text, /could not be read/);

      const mac = await runCheck([{ DisplayName: 'Elanous', DisplayVersion: '0.4.25' }], '0.4.25', { platform: 'darwin' });
      assert.equal(mac.code, 1);
      assert.match(mac.text, /Check for Updates/);

      ctx.recorder?.event('desktop-update-find-installed', {
        seed: ctx.seed,
        upToDate: upToDate.text,
        available: available.text,
        otherProducts: otherProducts.text,
      });

      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? String(error) : String(error));
    } finally {
      mock.module(PS_CHILD_PATH, () => origPsMod);
      process.exitCode = prevExitCode ?? 0;
    }
  },
}];
