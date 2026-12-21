import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { desktopReleaseManifest, desktopReleasePolicy, runDesktopBuild } from './desktop-build-node.js';
import { macSignSecretNames } from './desktop-mac-sign.js';
import { maskSensitiveOutput, runDesktopWinSign, windowsSignPolicy } from './desktop-win-sign-node.js';
import { runWindowsFeedNode } from './desktop-win-feed-stage.js';
import type { GraphContext } from './node-verdict.js';
import { verifyPassedForDesktop } from '../../src/kit/release-desktop-gate/index.js';

const visits = ['desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish'];
const SIGNED_WINDOWS_BUILDER_RE = /(?:^|\/)windows-signed$/;
const SENSITIVE_ENV_KEY_RE = /secret|password|passwd|token|private_key|signing_key|csc_link|keychain/i;
const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const URL_CREDENTIALS_RE = /(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi;
const INLINE_ASSIGN_SECRET_RE = /\b((?:CSC_KEY_PASSWORD|WIN_CSC_KEY_PASSWORD|AZURE_CLIENT_SECRET|APPLE_SIGN_KEYCHAIN_PASSWORD|ELANOUS_DESKTOP_FEED_SIGNING_KEY|keychain[-_ ]?password|password|secret|token)\s*[:=]\s*)(\S+)/gi;

export function isSignedWindowsBuilder(signing: unknown): signing is string {
  return typeof signing === 'string' && SIGNED_WINDOWS_BUILDER_RE.test(signing.trim());
}

class WindowsPathError extends Error {
  constructor(message: string, readonly windowsSigned: 'unsigned' | 'missing' | 'signed') {
    super(message);
  }
}

export function classifyDailyDesktopError(nodeId: string | undefined, message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('unsigned windows builder') || lower.includes('unsigned fallback') || lower.includes('windows-unsigned')) {
    return 'win-signing-unsigned';
  }
  if (lower.includes('mac signing') || lower.includes('keychain') || lower.includes('notar') || lower.includes('spctl') || lower.includes('stapler') || lower.includes('dist:mac')) {
    return 'mac-signing';
  }
  if (lower.includes('windows signing') || lower.includes('authenticode') || lower.includes('dist:win:signed') || lower.includes('azure') || lower.includes('dpapi') || nodeId === 'desktop-win-sign') {
    return 'win-signing';
  }
  if (lower.includes('feed') || lower.includes('grant') || lower.includes('pointer') || nodeId === 'desktop-win-feed-stage' || nodeId === 'desktop-feed-publish') {
    return 'feed-signing';
  }
  if (lower.includes('exited ') || lower.includes('boot-smoke') || lower.includes('artifact')) {
    return 'build-command';
  }
  if (lower.includes('prerequisite') || lower.includes('invalid desktop visit') || lower.includes('wrong desktop receipt') || lower.includes('release-loop') || lower.includes('identity mismatch')) {
    return 'prerequisite';
  }
  return 'unknown';
}

export function sanitizeDailyError(
  error: unknown,
  nodeId?: string,
  extraSecrets: Readonly<Record<string, string>> = {},
  env: NodeJS.ProcessEnv = process.env,
): { causeKind: string; cause: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const causeKind = classifyDailyDesktopError(nodeId, raw);
  const secrets: Record<string, string> = {};
  const addSecret = (key: string, val: string | undefined) => {
    if (typeof val === 'string' && val.trim().length >= 3) secrets[key] = val;
  };
  try {
    const rp = desktopReleasePolicy();
    for (const key of macSignSecretNames(rp.mac_sign)) addSecret(key, env[key]);
    addSecret(rp.feed_signing_key_env, env[rp.feed_signing_key_env]);
    addSecret(rp.feed_signing_kid_env, env[rp.feed_signing_kid_env]);
  } catch { /* ignore policy read error during fallback masking */ }
  try {
    for (const key of windowsSignPolicy().secret_names) addSecret(key, env[key]);
  } catch { /* ignore policy read error during fallback masking */ }
  for (const [key, val] of Object.entries(env)) {
    if (SENSITIVE_ENV_KEY_RE.test(key)) addSecret(key, val);
  }
  for (const [key, val] of Object.entries(extraSecrets)) addSecret(key, val);

  let masked = maskSensitiveOutput(raw, secrets);
  masked = masked
    .replace(PEM_PRIVATE_KEY_RE, '[REDACTED]')
    .replace(URL_CREDENTIALS_RE, '$1[REDACTED]@')
    .replace(INLINE_ASSIGN_SECRET_RE, '$1[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!masked) masked = `Desktop visit ${nodeId || 'unknown'} failed`;
  return { causeKind, cause: nodeId === 'desktop-build' || nodeId === 'desktop-win-sign' ? masked.slice(-500) : masked.slice(0, 500) };
}

// The daily executor runs separate processes. Only the public receipt goes to the ledger.
// Private node outputs (including the publisher identity) stay in the run's logs directory.
export async function runDailyDesktop([nodeId, version, out, cut]: string[], receipt: string | undefined,
  deps = { build: runDesktopBuild, sign: runDesktopWinSign, feed: runWindowsFeedNode }) {
  if (!nodeId || !visits.includes(nodeId) || !version || !out || !cut || !receipt ||
      receipt !== join(dirname(receipt), nodeId + '.receipt.json')) throw new Error('Invalid desktop visit');
  const logs = dirname(receipt);
  const output = (id: string) => join(logs, id + '.output.json');
  rmSync(receipt, { force: true });
  rmSync(output(nodeId), { force: true });
  const commit = readFileSync(cut, 'utf8').trim();
  const requireSuccess = (id: string) => {
    if (readFileSync(join(logs, id + '.rc'), 'utf8').trim() !== '0') throw new Error('Failed prerequisite: ' + id);
  };
  // DESKTOP-GATE-RESPECT-VERIFY-SOFTFAIL: verify rc 0, or the graph's recorded gate verdict (soft-fail · mark).
  if (!verifyPassedForDesktop(logs, version)) throw new Error('Failed prerequisite: verify');
  const context: GraphContext = {
    graphId: 'release-loop', nodeId, runId: commit, input: { version, previousVersion: '', app: 'elanous' },
    outputs: { prepare: { out, commit }, 'version-release': { commit }, verify: { outcome: 'ok' } },
  };
  desktopReleaseManifest(context, desktopReleasePolicy());
  // Windows builds directly from the verified cut. Mac receipts never authorize a feed.
  for (const id of visits.slice(visits.indexOf('desktop-win-sign'), visits.indexOf(nodeId))) {
    requireSuccess(id);
    const prior = JSON.parse(readFileSync(output(id), 'utf8'));
    if (prior.version !== version || prior.commit !== commit || prior.outcome !== 'ok') throw new Error('Wrong desktop receipt');
    if (id === 'desktop-win-sign' && !isSignedWindowsBuilder(prior.signing)) {
      throw new Error(`Unsigned Windows builder path: ${String(prior.signing ?? 'missing')}`);
    }
    context.outputs[id] = prior;
  }

  let result: Record<string, unknown> = {};
  const evidence: Record<string, unknown> = { version, commit };
  if (nodeId === 'desktop-build') {
    const build = await deps.build(context);
    result = { outcome: build.outcome, version, commit, assetsDir: build.assetsDir, assets: build.assets, signing: build.signing };
    if (build.signing) evidence.signing = build.signing;
    evidence.windowsSigned = build.signing ? 'unsigned' : 'missing';
  } else if (nodeId === 'desktop-win-sign') {
    const { outcome, verdict, signed, signing, verification, assetsDir, assets, warning, summary } = await deps.sign(context);
    const verified = signed && verification?.signature === 'valid' && verification.timestamped && verification.publisherCn;
    const path = !signing ? 'missing' : verified && isSignedWindowsBuilder(signing) ? 'signed' : 'unsigned';
    if (!verified || warning || outcome !== 'ok') {
      throw new WindowsPathError(`${verified ? 'Windows signing incomplete' : 'Unsigned fallback'}: ${summary}`, path);
    }
    if (path !== 'signed') {
      throw new WindowsPathError(`Unsigned Windows builder path: ${String(signing ?? 'missing')}`, path);
    }
    evidence.windowsSigned = path;
    result = { outcome, verdict, signed, signing, verification, assetsDir, assets, version, commit };
    Object.assign(evidence, { signed, signing, assetsDir, signature: verification.signature, timestamped: true, sha256: verification.sha256 });
  } else {
    await deps.feed(context, { finish(_node, _version, value) { result = value; return 0; } });
    if (nodeId === 'desktop-win-feed-stage') evidence.stagedDir = result.stagedDir;
    else Object.assign(evidence, { feedRunId: result.feedRunId, feedStatus: result.feedStatus });
  }
  if (result.outcome !== 'ok' || result.warning) throw new Error('Incomplete desktop visit');
  writeFileSync(output(nodeId), JSON.stringify(result), { mode: 0o600, flag: 'wx' });
  writeFileSync(receipt, JSON.stringify(evidence), { flag: 'wx' });
}

export async function runDailyDesktopCli(
  args: string[],
  receipt: string | undefined,
  deps?: {
    build?: typeof runDesktopBuild;
    sign?: typeof runDesktopWinSign;
    feed?: typeof runWindowsFeedNode;
    logError?: (line: string) => void;
    secrets?: Readonly<Record<string, string>>;
    env?: NodeJS.ProcessEnv;
  },
): Promise<number> {
  const [nodeId, version, , cut] = args;
  try {
    await runDailyDesktop(args, receipt, {
      build: deps?.build ?? runDesktopBuild,
      sign: deps?.sign ?? runDesktopWinSign,
      feed: deps?.feed ?? runWindowsFeedNode,
    });
    return 0;
  } catch (error) {
    const { causeKind, cause } = sanitizeDailyError(error, nodeId, deps?.secrets, deps?.env);
    const logError = deps?.logError ?? console.error;
    logError(`[${nodeId || 'desktop'}] causeKind=${causeKind} cause=${cause}`);
    logError('Windows desktop release incomplete. Check the preceding receipt and signing or feed configuration.');
    if (nodeId && visits.includes(nodeId) && receipt && receipt === join(dirname(receipt), nodeId + '.receipt.json')) {
      let commit: string | undefined;
      if (cut) {
        try { commit = readFileSync(cut, 'utf8').trim() || undefined; } catch { /* cut may be unreadable */ }
      }
      try {
        writeFileSync(receipt, JSON.stringify({
          nodeId,
          ...(version ? { version } : {}),
          ...(commit ? { commit } : {}),
          outcome: 'fail',
          verdict: 'fail',
          ...(nodeId === 'desktop-build' || nodeId === 'desktop-win-sign'
            ? { windowsSigned: error instanceof WindowsPathError ? error.windowsSigned : 'missing' } : {}),
          causeKind,
          cause,
        }), { flag: 'w' });
      } catch { /* keep CLI exit code non-zero even if receipt directory is unwritable */ }
    }
    return 1;
  }
}
