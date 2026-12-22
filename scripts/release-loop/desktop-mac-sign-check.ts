#!/usr/bin/env bun
/**
 * The Mac signing check of `desktop-build`, alone: configuration, dedicated keychain, unlock, valid identity, one test signature.
 * The rehearsal runs it in the session that later runs the release (the 0.4.21 and 0.4.23 Mac installers were lost to a check that
 * passed in every other session). Nothing is built, notarized or published.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopReleasePolicy } from './desktop-build-node.js';
import { assertDedicatedSigningKeychain, probeMacSigning, resolveMacSigning, runWithInput, unlockMacKeychain, type InputRunner } from './desktop-mac-sign.js';
import { currentSession, runInLoginSession } from './login-session.js';
import { runCommand, type CommandRunner } from './node-verdict.js';

/** Returns the refusal, or null when this session can sign. The messages carry configuration names only. */
export function checkMacSigning(run: CommandRunner = runCommand, runInput: InputRunner = runWithInput, elnBin = 'eln'): string | null {
  const { mac_sign: policy, command_timeout_ms: timeoutMs } = desktopReleasePolicy();
  const scratch = mkdtempSync(join(tmpdir(), 'mac-sign-check-'));
  try {
    const signing = resolveMacSigning(policy, run, elnBin, timeoutMs);
    assertDedicatedSigningKeychain(signing, policy);
    unlockMacKeychain(signing, runInput, timeoutMs);
    probeMacSigning(signing, policy, run, scratch, timeoutMs);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    // The same door as desktop-build: the release graph ticks from cron, and only the login session can sign.
    const code = await runInLoginSession({ name: 'mac-sign-check', script: import.meta.path, args: [], timeoutMs: 4 * desktopReleasePolicy().command_timeout_ms }); // vault · unlock · identity · signature
    if (code !== null) process.exitCode = code;
    else {
      const refusal = checkMacSigning();
      if (refusal) console.error(`[desktop-mac-sign-check] ${refusal}`);
      else console.log(`[desktop-mac-sign-check] this session («${currentSession()}») can sign the Mac app`);
      process.exitCode = refusal ? 1 : 0;
    }
  } catch (error) {
    console.error(`[desktop-mac-sign-check] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
