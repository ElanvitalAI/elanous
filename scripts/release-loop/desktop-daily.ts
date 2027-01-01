import { publishMacFeed } from './desktop-mac-feed.js';
import { checkPlatformFeed } from './release-feed-check.js';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DesktopCommandError, desktopReleaseManifest, desktopReleasePolicy, runDesktopBuild } from './desktop-build-node.js';
import { macSignSecretNames } from './desktop-mac-sign.js';
import { LoginJobBusy, runInLoginSession, type LoginSessionDeps } from './login-session.js';
import { SigningLeaseError } from './desktop-sign-lease.js';
import { hasVerifiedWindowsSignature, isSignedWindowsBuilder, maskSensitiveOutput, runDesktopWinSign, windowsSignPolicy } from './desktop-win-sign-node.js';
import { runWindowsFeedNode } from './desktop-win-feed-stage.js';
import type { GraphContext } from './node-verdict.js';
import { desktopVerdictRecorded, verifyPassedForDesktop } from '../../src/kit/release-desktop-gate/index.js';

const visits = ['desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish'];
/** The Mac visits: both run in the login session. The second one writes the public Mac feed from what the first one built. */
const MAC_FEED = 'desktop-mac-feed', macVisits = ['desktop-build', MAC_FEED];
const known = (id: string): boolean => visits.includes(id) || id === MAC_FEED;
/** DESKTOP-SIGNED-BEFORE-PUBLISH: these two write no public address, so from 0.4.27 on they need the prepared package of this cut and no published release. */
const buildsOnly = (id: string): boolean => id === 'desktop-build' || id === 'desktop-win-sign' || id === 'desktop-win-feed-stage';
const SENSITIVE_ENV_KEY_RE = /secret|password|passwd|token|private_key|signing_key|csc_link|keychain/i;
const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const URL_CREDENTIALS_RE = /(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi;
const INLINE_ASSIGN_SECRET_RE = /\b((?:CSC_KEY_PASSWORD|WIN_CSC_KEY_PASSWORD|AZURE_CLIENT_SECRET|APPLE_SIGN_KEYCHAIN_PASSWORD|ELANOUS_DESKTOP_FEED_SIGNING_KEY|keychain[-_ ]?password|password|secret|token)\s*[:=]\s*)(\S+)/gi;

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
  if (lower.includes('feed') || lower.includes('grant') || lower.includes('pointer') || nodeId === 'desktop-win-feed-stage' || nodeId === 'desktop-feed-publish' || nodeId === MAC_FEED) {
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
): { causeKind: string; cause: string; maskedOutput?: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const causeKind = error instanceof SigningLeaseError ? error.causeKind : classifyDailyDesktopError(nodeId, raw);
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

  const mask = (text: string) => maskSensitiveOutput(text, secrets)
    .replace(PEM_PRIVATE_KEY_RE, '[REDACTED]')
    .replace(URL_CREDENTIALS_RE, '$1[REDACTED]@')
    .replace(INLINE_ASSIGN_SECRET_RE, '$1[REDACTED]');
  const masked = mask(raw).replace(/\s+/g, ' ').trim() || `Desktop visit ${nodeId || 'unknown'} failed`;
  // Signing: what failed stands first, the machine's own last words stand at the end. Both are kept.
  const signed = masked.length > 500 ? `${masked.slice(0, 180)} … ${masked.slice(-317)}` : masked;
  return { causeKind, cause: nodeId === 'desktop-win-sign' ? signed : nodeId === 'desktop-build' ? masked.slice(-500) : masked.slice(0, 500),
    ...(error instanceof DesktopCommandError ? { maskedOutput: mask(error.output) } : {}) };
}

// The daily executor runs separate processes. Only the public receipt goes to the ledger.
/** The last check of the Windows publish. Scenes bind it to their in-memory CDN. */
type CheckWindowsFeed = (version: string) => Promise<unknown>;

// Private node outputs (including the publisher identity) stay in the run's logs directory.
export async function runDailyDesktop(restOfArgs: string[], receipt: string | undefined,
  deps: { build: typeof runDesktopBuild; sign: typeof runDesktopWinSign; feed: typeof runWindowsFeedNode; checkWindowsFeed?: CheckWindowsFeed }
    = { build: runDesktopBuild, sign: runDesktopWinSign, feed: runWindowsFeedNode }, macFeed = publishMacFeed) {
  const [nodeId, version, out, cut, ...args] = restOfArgs;
  if (!nodeId || !known(nodeId) || !version || !out || !cut || !receipt ||
      receipt !== join(dirname(receipt), nodeId + '.receipt.json')) throw new Error('Invalid desktop visit');
  const logs = dirname(receipt);
  const output = (id: string) => join(logs, id + '.output.json');
  rmSync(receipt, { force: true });
  rmSync(output(nodeId), { force: true });
  const commit = readFileSync(cut, 'utf8').trim();
  const requireSuccess = (id: string) => {
    if (readFileSync(join(logs, id + '.rc'), 'utf8').trim() !== '0') throw new Error('Failed prerequisite: ' + id);
  };
  // Loaded here: the signing check uses this file too, and needs nothing of the release graph.
  const { desktopBuiltBeforePublish, desktopRequiresCliVersion } = await import('../../src/release-loop/release-graph-exec.js');
  const early = desktopBuiltBeforePublish(version);
  const dryRun = process.env.ELANOUS_RELEASE_DRY_RUN === '1' || args.includes('--dry-run');
  // A public address is written only on the graph's recorded verdict for this version (`publish` done). Before 0.4.27: verify rc 0 is enough.
  // In a dry-run rehearsal, `rehearsal` is the dry-run publish anchor instead of `cli-version` and `publish`.
  if (dryRun) {
    if (!buildsOnly(nodeId)) requireSuccess('rehearsal');
  } else {
    if (desktopRequiresCliVersion(version) && (!early || !buildsOnly(nodeId))) requireSuccess('cli-version');
    if (!(early && buildsOnly(nodeId)) && !(desktopRequiresCliVersion(version) && !early) && !(early ? desktopVerdictRecorded : verifyPassedForDesktop)(logs, version))
      throw new Error('Failed prerequisite: ' + (early ? 'publish' : 'verify'));
  }
  const context: GraphContext = {
    graphId: 'release-loop', nodeId, runId: commit, input: { version, previousVersion: '', app: 'elanous', ...(dryRun ? { dryRun: true } : {}) },
    outputs: { prepare: { out, commit }, 'version-release': { commit }, verify: { outcome: 'ok' } },
  };
  desktopReleaseManifest(context, desktopReleasePolicy());
  // Windows builds directly from the verified cut. Mac receipts never authorize a feed.
  for (const id of nodeId === MAC_FEED ? ['desktop-build'] : visits.slice(visits.indexOf('desktop-win-sign'), visits.indexOf(nodeId))) {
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
    // Everything the feed visit checks again: the signed files, their digests and the proof of Apple's checks.
    result = { ...build, version, commit };
    evidence.outcome = 'ok';
    // An older release has no Mac feed step: its build visit still writes the feed itself.
    if (!early) Object.assign(evidence, await macFeed(context, build));
    if (build.signing) evidence.signing = build.signing;
    evidence.windowsSigned = build.signing ? 'unsigned' : 'missing';
  } else if (nodeId === MAC_FEED) {
    result = await macFeed(context, context.outputs['desktop-build']!) as Record<string, unknown>;
    Object.assign(evidence, { outcome: 'ok', macFeedVerified: result.macFeedVerified });
  } else if (nodeId === 'desktop-win-sign') {
    const signOut = await deps.sign(context);
    const { outcome, verdict, signed, signing, verification, assetsDir, assets, warning, summary } = signOut;
    const verified = signed && verification?.signature === 'valid' && verification.timestamped && verification.publisherCn;
    const path = !signing ? 'missing' : verified && isSignedWindowsBuilder(signing) ? 'signed' : 'unsigned';
    if (!verified || warning || outcome !== 'ok') {
      throw new WindowsPathError(`${verified ? 'Windows signing incomplete' : 'Unsigned fallback'}: ${summary}`, path);
    }
    if (path !== 'signed') {
      throw new WindowsPathError(`Unsigned Windows builder path: ${String(signing ?? 'missing')}`, path);
    }
    if (!verification || !hasVerifiedWindowsSignature({ signed, signing, verification, assets })) throw new WindowsPathError('Windows signing proof does not match the installer', 'missing');
    evidence.windowsSigned = path;
    if (signOut.serviceStart) evidence.serviceStartOk = signOut.serviceStart.ok;
    if (signOut.serviceStart && !signOut.serviceStart.ok) evidence.serviceNotTried = (signOut.serviceStart.detail ?? 'no reason given').slice(0, 1500);
    result = { outcome, verdict, signed, signing, verification, assetsDir, assets, version, commit, ...(signOut.serviceStart ? { serviceStart: signOut.serviceStart } : {}) };
    const installer = assets.find(asset => asset.name.endsWith('.exe') && asset.sha256.toLowerCase() === verification.sha256.toLowerCase());
    if (!installer) throw new WindowsPathError('Signed installer missing from assets', 'missing');
    Object.assign(evidence, { signed, signing, assetsDir, installer: installer.name, signature: verification.signature, timestamped: true, sha256: verification.sha256 });
  } else {
    await deps.feed(context, { finish(_node, _version, value) { result = value; return 0; } });
    if (nodeId === 'desktop-feed-publish' && result.outcome === 'ok') {
      // The Mac feed is judged by the Mac step (publishMacFeed). A missing Mac row never reddens a published Windows feed.
      await (deps.checkWindowsFeed ?? (async (v) => {
        if (!dryRun) return checkPlatformFeed('win32', v);
        const { dryRunFeedPolicy, loadFeedPolicy } = await import('./desktop-feed-publish.js');
        return checkPlatformFeed('win32', v, dryRunFeedPolicy(loadFeedPolicy()));
      }))(version);
    }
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
    checkWindowsFeed?: CheckWindowsFeed;
    macFeed?: typeof publishMacFeed;
    logError?: (line: string) => void;
    secrets?: Readonly<Record<string, string>>;
    env?: NodeJS.ProcessEnv;
  },
): Promise<number> {
  const [nodeId, version, , cut] = args;
  let previous: { receipt: Buffer; output: Buffer; outputPath: string } | undefined;
  if (nodeId && known(nodeId) && receipt && receipt === join(dirname(receipt), nodeId + '.receipt.json')) {
    try {
      const priorReceipt = readFileSync(receipt);
      const parsed = JSON.parse(priorReceipt.toString()) as { outcome?: string; version?: string; commit?: string };
      const outputPath = join(dirname(receipt), nodeId + '.output.json');
      const priorOutput = readFileSync(outputPath);
      const output = JSON.parse(priorOutput.toString()) as { outcome?: string; version?: string; commit?: string };
      if (parsed.outcome === 'ok' && output.outcome === 'ok' && parsed.version && parsed.commit &&
          parsed.version === version && cut && readFileSync(cut, 'utf8').trim() === parsed.commit &&
          output.version === parsed.version && output.commit === parsed.commit) {
        previous = { receipt: priorReceipt, output: priorOutput, outputPath };
      }
    } catch { /* no complete prior success to preserve */ }
  }
  try {
    await runDailyDesktop(args, receipt, {
      build: deps?.build ?? runDesktopBuild,
      sign: deps?.sign ?? runDesktopWinSign,
      feed: deps?.feed ?? runWindowsFeedNode,
      checkWindowsFeed: deps?.checkWindowsFeed,
    }, deps?.macFeed);
    return 0;
  } catch (error) {
    const { causeKind, cause, maskedOutput } = sanitizeDailyError(error, nodeId, deps?.secrets, deps?.env);
    if (nodeId === 'desktop-build' && maskedOutput !== undefined && receipt && receipt === join(dirname(receipt), 'desktop-build.receipt.json')) {
      try {
        const log = join(dirname(receipt), 'desktop-build.full.log');
        rmSync(log, { force: true });
        writeFileSync(log, maskedOutput, { mode: 0o600, flag: 'wx' });
      } catch { (deps?.logError ?? console.error)('[desktop-build] could not write masked full log'); }
    }
    const logError = deps?.logError ?? console.error;
    logError(`[${nodeId || 'desktop'}] causeKind=${causeKind} cause=${cause}`);
    logError(`${macVisits.includes(nodeId ?? '') ? 'Mac' : 'Windows'} desktop release incomplete. Check the preceding receipt and signing or feed configuration.`);
    if (previous && receipt) {
      try {
        writeFileSync(previous.outputPath, previous.output, { mode: 0o600 });
        writeFileSync(receipt, previous.receipt);
      } catch { /* keep CLI exit code non-zero if restoration fails */ }
    } else if (nodeId && known(nodeId) && receipt && receipt === join(dirname(receipt), nodeId + '.receipt.json')) {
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

/**
 * One desktop visit as the release graph starts it. The Mac visit signs, so it runs in the login session (the graph ticks from
 * cron). A refusal, or a job that ends without its own receipt, leaves the same failed receipt as any other Mac failure; an
 * complete earlier success is available to the child for restoration. The Windows visits stay where they are.
 */
export async function runDailyDesktopVisit(script: string, args: string[], receipt: string | undefined, session: LoginSessionDeps = {},
  deps: Parameters<typeof runDailyDesktopCli>[2] = {}): Promise<number> {
  const visit = args[0] ?? '';
  if (!macVisits.includes(visit)) return runDailyDesktopCli(args, receipt, deps);
  let { build, macFeed } = deps;
  let priorStat: ReturnType<typeof statSync> | undefined;
  try {
    const code = await runInLoginSession({ name: `${visit}-${args[1]}`, script, args: ['--daily', ...args],
      timeoutMs: desktopReleasePolicy().login_session_timeout_ms, beforeStart: () => {
        if (!receipt) return;
        try {
          const prior = JSON.parse(readFileSync(receipt, 'utf8'));
          const output = JSON.parse(readFileSync(join(dirname(receipt), `${visit}.output.json`), 'utf8'));
          if (prior.outcome === 'ok' && output.outcome === 'ok' && prior.version && prior.commit &&
              output.version === prior.version && output.commit === prior.commit) {
            priorStat = statSync(receipt);
            return;
          }
        } catch { /* no complete prior success */ }
        rmSync(receipt, { force: true });
      } }, session);
    if (code !== null && receipt && (!existsSync(receipt) || (priorStat && (() => {
      const current = statSync(receipt);
      return current.ino === priorStat.ino && current.ctimeMs === priorStat.ctimeMs;
    })()))) throw new Error(`Mac signing job exited ${code} without a receipt`);
    if (code !== null) return code;
  } catch (error) {
    if (error instanceof LoginJobBusy) { (deps.logError ?? console.error)(`[${visit}] ${error.message}`); return 1; }
    build = async () => { throw error; };
    macFeed = async () => { throw error; };
  }
  return runDailyDesktopCli(args, receipt, { ...deps, build, macFeed });
}
