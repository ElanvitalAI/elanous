// FU-RECOVERY-993DA36BF94D9EC48025-20086 — Desktop-build mac signing keychain probe distinguishes rejected and absent identities
// Drives the real desktop-build entrypoint (runDesktopBuild) and probeMacSigning against fake devices in ctx.universeRoot.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { desktopReleasePolicy, runDesktopBuild } from '../../../../scripts/release-loop/desktop-build-node.js';
import { probeMacSigning, type InputRunner } from '../../../../scripts/release-loop/desktop-mac-sign.js';
import type { CommandRunner, GraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const IDENTITY = 'Developer ID Application: Scene (SIM0000001)';
const ENTRY = `  1) ABCD "${IDENTITY}"`;
const VALID_CALL = 'find-identity -v -p codesigning';
const ALL_CALL = 'find-identity -p codesigning';

function makeListingRunner(
  name: 'untrusted' | 'absent' | 'valid' | 'late' | 'never',
  listing: string,
  keychainPath: string,
  extra?: { exports?: string; events?: string[] },
): { run: CommandRunner; calls: string[] } {
  const calls: string[] = [];
  const run: CommandRunner = (command, args) => {
    if (command === 'git' && args[0] === 'clone') {
      mkdirSync(args.at(-1)!, { recursive: true });
      return { status: 0, stdout: '', stderr: '' };
    }
    if (command === 'eln') {
      extra?.events?.push('vault');
      return { status: 0, stdout: extra?.exports ?? '', stderr: '' };
    }
    if (command === 'env' && args.includes('dist:mac')) {
      extra?.events?.push('build');
      throw new Error('synthetic build boundary');
    }
    if (command === 'launchctl' && args.join(' ') === 'managername') {
      calls.push('launchctl managername');
      return { status: 0, stdout: 'Aqua', stderr: '' };
    }
    if (command === 'security' && args[0] === 'find-certificate' && args.at(-1) === keychainPath) {
      calls.push('find-certificate');
      return { status: 1, stdout: '', stderr: '' };
    }
    if (command === 'security' && args.at(-1) === keychainPath) {
      calls.push(args.slice(0, -1).join(' '));
      const validOnly = args.includes('-v');
      const reads = calls.filter(call => call.includes('-v')).length;
      return { status: 0, stdout: validOnly && name !== 'valid' && !(name === 'late' && reads > 2) ? '0 valid identities found' : listing, stderr: '' };
    }
    if (command === 'codesign') {
      calls.push('codesign');
      return { status: 0, stdout: '', stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-MAC-SIGN-KEYCHAIN-PROBE-0421',
    title: 'Desktop-build mac signing keychain probe distinguishes rejected and absent identities',
    async run(ctx) {
      const policy = desktopReleasePolicy();
      const sign = policy.mac_sign;
      const keychainPath = join(ctx.universeRoot, 'release.keychain-db');
      const exports = [
        [sign.identity_secret, IDENTITY],
        [sign.keychain_secret, keychainPath],
        [sign.notary_profile_secret, 'scene'],
        [sign.keychain_password_secret, 'synthetic-password'],
      ].map(([key, value]) => `export ${key}='${value}'`).join('\n');

      try {
        // 1. Drive the real desktop-build entrypoint (runDesktopBuild) for valid, untrusted, and absent.
        const buildCases = [
          ['valid', ENTRY, 'synthetic build boundary', [VALID_CALL, 'codesign']],
          ['untrusted', `  1) AAAA "Other" (CSSMERR_TP_CERT_EXPIRED)\n${ENTRY} (CSSMERR_TP_NOT_TRUSTED)\nprivate detail`,
            'Mac signing probe failed: identity present but not valid for codesigning (CSSMERR_TP_NOT_TRUSTED) in session «Aqua» — check ELANOUS_MAC_SIGN_KEYCHAIN',
            [VALID_CALL, ALL_CALL, 'launchctl managername']],
          ['absent', '  1) AAAA "Other" (CSSMERR_TP_CERT_EXPIRED)',
            'Mac signing probe failed: the identity is not in the signing keychain — check ELANOUS_MAC_SIGN_KEYCHAIN',
            [VALID_CALL, ALL_CALL]],
        ] as const;

        for (const [name, listing, expectedError, expectedCalls] of buildCases) {
          const root = mkdtempSync(join(ctx.universeRoot, `desktop-build-${name}-`));
          const commit = 'a'.repeat(40);
          const version = '1.2.3';
          mkdirSync(join(root, policy.cli_dir), { recursive: true });
          writeFileSync(join(root, policy.cli_dir, policy.cli_package), 'fixture');
          writeFileSync(join(root, policy.release_manifest), JSON.stringify({
            version, tag: `v${version}`, sourceCommit: commit,
            distDir: join(root, policy.cli_dir), publicRepo: 'test/release',
          }));
          const [releaseGraph, buildNode] = ['release-loop', 'desktop-build'];
          const context: GraphContext = {
            graphId: releaseGraph, nodeId: buildNode,
            input: { version, previousVersion: '1.2.2' },
            outputs: { verify: { outcome: 'ok' }, prepare: { out: root, commit }, 'version-release': { commit } },
          };
          const events: string[] = [];
          const { run, calls } = makeListingRunner(name, listing, keychainPath, { exports, events });
          const runInput: InputRunner = () => {
            events.push('keychain');
            return { status: 0 };
          };
          let error = '';
          try {
            await runDesktopBuild(context, run, { runInput });
          } catch (e) {
            error = (e as Error).message;
          } finally {
            rmSync(root, { recursive: true, force: true });
          }
          ctx.recorder.event('desktop.build.mac.sign.probe', { name, calls, events, error });
          assert.equal(error, expectedError, `${name}: expected error "${expectedError}", got "${error}"`);
          assert.deepEqual(calls, [...expectedCalls], `${name}: expected calls ${expectedCalls.join(',')}, got ${calls.join(',')}`);
          if (name === 'valid') {
            assert.equal(events.includes('build'), true, 'valid desktop-build must reach dist:mac build without keychain hard stop');
          }
        }

        // 2. Verify late reread and never-valid cases of MAC-SIGN-KEYCHAIN-PROBE-0421.
        const signing = { keychainPath, identity: IDENTITY, keychainPassword: 'synthetic-password', notaryProfile: 'scene' };
        const probePolicy = { ...sign, identity_rereads: 2, identity_reread_wait_ms: 0 };
        for (const [name, expectedError, expectedCalls] of [
          ['late', '', [VALID_CALL, ALL_CALL, VALID_CALL, VALID_CALL, 'codesign']],
          ['never', 'Mac signing probe failed: identity present but not valid for codesigning (no reason given) in session «Aqua» — check ELANOUS_MAC_SIGN_KEYCHAIN',
            [VALID_CALL, ALL_CALL, VALID_CALL, VALID_CALL, 'find-certificate', 'launchctl managername']],
        ] as const) {
          const { run, calls } = makeListingRunner(name, ENTRY, keychainPath);
          let error = '';
          try {
            probeMacSigning(signing, probePolicy, run, ctx.universeRoot, 1000);
          } catch (e) {
            error = (e as Error).message;
          }
          ctx.recorder.event('mac.sign.probe.reread', { name, calls, error });
          assert.equal(error, expectedError, `${name}: expected error "${expectedError}", got "${error}"`);
          assert.deepEqual(calls, [...expectedCalls], `${name}: expected calls ${expectedCalls.join(',')}, got ${calls.join(',')}`);
        }

        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.message : String(error));
      }
    },
  },
];
