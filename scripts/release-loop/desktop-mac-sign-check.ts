#!/usr/bin/env bun
/**
 * The Mac signing check of `desktop-build`, alone: configuration, dedicated keychain, unlock, valid identity, one test signature.
 * The rehearsal runs it in the session that later runs the release (the 0.4.21 and 0.4.23 Mac installers were lost to a check that
 * passed in every other session). Nothing is built, notarized or published.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { desktopReleasePolicy } from './desktop-build-node.js';
import { sanitizeDailyError } from './desktop-daily.js';
import { assertDedicatedSigningKeychain, probeMacSigning, resolveMacSigning, runWithInput, unlockMacKeychain, type InputRunner } from './desktop-mac-sign.js';
import { currentSession, runInLoginSession, type LoginSessionDeps } from './login-session.js';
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

function writeMacSignCheckReceipt(
  receiptPath: string | undefined,
  outcome: 'ok' | 'fail',
  error?: unknown,
  secrets: Readonly<Record<string, string>> = {},
): void {
  if (!receiptPath) return;
  try {
    mkdirSync(dirname(receiptPath), { recursive: true });
    if (outcome === 'ok') {
      writeFileSync(receiptPath, `${JSON.stringify({ nodeId: 'mac-sign-check', outcome: 'ok' })}\n`, { flag: 'w' });
      return;
    }
    const sanitized = sanitizeDailyError(error, 'mac-sign-check', secrets);
    const causeKind = sanitized.causeKind === 'unknown' ? 'mac-signing' : sanitized.causeKind;
    writeFileSync(receiptPath, `${JSON.stringify({
      nodeId: 'mac-sign-check',
      outcome: 'fail',
      causeKind,
      cause: sanitized.cause,
    })}\n`, { flag: 'w' });
  } catch { /* keep CLI exit code even if receipt path is unwritable */ }
}

export async function runMacSignCheckCli(
  receiptPath: string | undefined = process.env.ELANOUS_RELEASE_STEP_RECEIPT,
  deps: {
    run?: CommandRunner;
    runInput?: InputRunner;
    elnBin?: string;
    session?: LoginSessionDeps;
    runInSession?: typeof runInLoginSession;
    log?: (line: string) => void;
    logError?: (line: string) => void;
    secrets?: Readonly<Record<string, string>>;
  } = {},
): Promise<number> {
  const log = deps.log ?? console.log;
  const logError = deps.logError ?? console.error;
  const runInSession = deps.runInSession ?? runInLoginSession;
  try {
    // The same door as desktop-build: the release graph ticks from cron, and only the login session can sign.
    const code = await runInSession({
      name: 'mac-sign-check',
      script: import.meta.path,
      args: [],
      timeoutMs: 4 * desktopReleasePolicy().command_timeout_ms, // vault · unlock · identity · signature
      beforeStart: () => { if (receiptPath) rmSync(receiptPath, { force: true }); },
    }, deps.session);
    if (code !== null) {
      if (code !== 0 && receiptPath && !existsSync(receiptPath)) {
        writeMacSignCheckReceipt(receiptPath, 'fail', new Error(`Mac signing check exited ${code} without a receipt`), deps.secrets);
      }
      if (code === 0 && receiptPath) {
        let successfulReceipt = false;
        try {
          const receipt: unknown = JSON.parse(readFileSync(receiptPath, 'utf8'));
          successfulReceipt = !!receipt && typeof receipt === 'object' && !Array.isArray(receipt)
            && (receipt as { outcome?: unknown }).outcome === 'ok';
        } catch { /* a missing or broken child receipt is not success */ }
        if (!successfulReceipt) {
          const error = new Error('Mac signing check exited 0 without a successful receipt');
          logError(`[desktop-mac-sign-check] ${error.message}`);
          writeMacSignCheckReceipt(receiptPath, 'fail', error, deps.secrets);
          return 1;
        }
      }
      return code;
    }
    const refusal = checkMacSigning(deps.run, deps.runInput, deps.elnBin);
    if (refusal) {
      logError(`[desktop-mac-sign-check] ${refusal}`);
      writeMacSignCheckReceipt(receiptPath, 'fail', new Error(refusal), deps.secrets);
      return 1;
    }
    log(`[desktop-mac-sign-check] this session («${currentSession(deps.session?.launchctl)}») can sign the Mac app`);
    writeMacSignCheckReceipt(receiptPath, 'ok');
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logError(`[desktop-mac-sign-check] ${message}`);
    writeMacSignCheckReceipt(receiptPath, 'fail', error, deps.secrets);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await runMacSignCheckCli();
}
