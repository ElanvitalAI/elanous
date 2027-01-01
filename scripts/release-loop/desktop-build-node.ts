import { preserveBuildNotes } from './desktop-user-notes.js';
import { createHash } from 'node:crypto';
import { createReadStream, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { stringify, parse } from 'yaml';
import type { ReleaseManifest } from '../../src/cli/release-cli.js';
import { assertDedicatedSigningKeychain, macBuildEnv, probeMacSigning, resolveMacSigning, runWithInput, unlockMacKeychain, verifyMacHelper, withMacHelperNoticeLine, verifyMacRelease, withMacNoticeLine, type InputRunner, type MacHelperPolicy, type MacSigning, type MacSignPolicy } from './desktop-mac-sign.js';
import { releaseLedgerRoot } from '../../src/instance/resolve.js';
import { packedLinks } from '../../src/version/packed-links.js';
import { errorResult, finishNode, nodeOutput, readGraphContext, runCommand, type CommandRunner, type GraphContext } from './node-verdict.js';

interface DesktopReleasePolicy {
  desktop_dir: string;
  checkout_dir: string;
  assets_dir: string;
  staged_feed_dir: string;
  dependencies_dir: string;
  builder_output: string;
  cli_dir: string;
  cli_package: string;
  release_manifest: string;
  notice_file: string;
  notice: string;
  install_timeout_ms: number;
  build_timeout_ms: number;
  command_timeout_ms: number;
  login_session_timeout_ms: number;
  upload_timeout_ms: number;
  feed_target: string;
  feed_manifest: string;
  feed_channel: 'dev';
  feed_signing_key_env: string;
  feed_signing_kid_env: string;
  mac_sign: MacSignPolicy;
  mac_helper: MacHelperPolicy;
}

export function desktopReleasePolicy(): DesktopReleasePolicy {
  return parse(readFileSync(new URL('../../graphs/policies/desktop-release-assets.yaml', import.meta.url), 'utf8'));
}

export function desktopReleaseManifest(context: GraphContext, policy: DesktopReleasePolicy): ReleaseManifest {
  if (context.graphId !== 'release-loop' || context.outputs.verify?.outcome !== 'ok')
    throw new Error('Desktop publishing requires the verified release-loop visit');
  const out = nodeOutput(context, 'prepare', 'out');
  if (!isAbsolute(out)) throw new Error('Expected an absolute prepared release directory');
  const manifest = JSON.parse(readFileSync(join(out, policy.release_manifest), 'utf8')) as ReleaseManifest;
  const commit = nodeOutput(context, 'version-release', 'commit');
  if (manifest.version !== context.input.version || manifest.tag !== `v${manifest.version}` ||
      manifest.sourceCommit !== commit || nodeOutput(context, 'prepare', 'commit') !== commit ||
      !/^[0-9a-f]{40}$/.test(commit) || manifest.distDir !== join(out, policy.cli_dir) ||
      !/^[\w.-]+\/[\w.-]+$/.test(manifest.publicRepo)) throw new Error('Prepared release identity mismatch');
  return manifest;
}

export class DesktopCommandError extends Error {
  constructor(message: string, public output: string) { super(message); }
}

export function desktopCommand(run: CommandRunner, program: string, args: string[], cwd: string | undefined, timeout: number): string {
  const result = run(program, args, cwd, timeout);
  if (result.status !== 0) {
    const windows = args.includes('dist:win');
    const detail = [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join('\n');
    // The gates of dist.ts say why on stdout, after pages of codesign lines on stderr: without this line the reason was lost (12-23 22:13).
    const refused = result.stdout.split('\n').filter(line => /^\[[\w-]+\] FAIL\b/.test(line)).join(' · ').slice(0, 1500);
    const meaningful = detail.split(/\r?\n/).filter(line => /error|notarization|errSec/i.test(line)).at(-1);
    const tail = detail.slice(-2000);
    throw new DesktopCommandError(`${windows ? 'dist:win' : program} exited ${result.status}: ${refused && `${refused} · `}${tail}${meaningful && !tail.endsWith(meaningful) ? `\n${meaningful}` : ''}`,
      `--- stderr ---\n${result.stderr}\n--- stdout ---\n${result.stdout}`);
  }
  return result.stdout.trim();
}

export async function desktopDigest(file: string, algorithm: 'sha256' | 'sha512', encoding: 'hex' | 'base64'): Promise<string> {
  if (!lstatSync(file).isFile()) throw new Error(`Desktop artifact must be a regular file: ${file}`);
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}

function singleArtifact(dir: string, extension: string): string {
  const names = readdirSync(dir).filter(name => name.endsWith(extension));
  const [name] = names;
  if (names.length !== 1 || !name || !/^[\w.+-]+$/.test(name))
    throw new Error(`Expected one safe ${extension} artifact`);
  return name;
}

export interface DesktopBuildDeps {
  /** stdin runner for the keychain unlock (the password never goes to argv). */
  readonly runInput?: InputRunner;
  readonly elnBin?: string;
  /** RTCU-NATIVE-MAC-HELPER-SIGN DR history folder · default = release ledger root ⊕ policy mac_helper.dr_history_dir. */
  readonly drHistoryDir?: string;
}

// Keep the Mac update independent of the installer set selected by Windows signing approval.
export async function stageMacUpdate(output: string, assetsDir: string, version: string) {
  const zip = singleArtifact(output, '.zip');
  for (const name of [zip, `${zip}.blockmap`]) copyFileSync(join(output, name), join(assetsDir, name));
  const zipPath = join(assetsDir, zip);
  const sha512 = await desktopDigest(zipPath, 'sha512', 'base64');
  writeFileSync(join(assetsDir, 'latest-mac.yml'), stringify({
    version, files: [{ url: zip, sha512, size: lstatSync(zipPath).size }], path: zip, sha512,
  }));
  return { zip, sha512, blockmapSha256: await desktopDigest(zipPath + '.blockmap', 'sha256', 'hex') };
}

export class SourceLinkPreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceLinkPreflightError';
  }
}

export function desktopBuildErrorResult(error: unknown) {
  if (error instanceof SourceLinkPreflightError) {
    return { outcome: 'fail' as const, verdict: 'fail' as const, causeKind: 'source-links' as const, summary: error.message };
  }
  return errorResult(error);
}

/** Seconds, before any build or lease: a link in the build's source fails on the Windows signing host only after the VM is paid for. */
export function refuseSourceLinks(listing: string): void {
  const links = packedLinks(listing);
  if (links.length) throw new SourceLinkPreflightError(`The release source holds ${links.length} symbolic link(s) the Windows build cannot copy: ${links.slice(0, 20).join(', ')}. Commit real files instead.`);
}

/** The Windows installer of this build is not signed. It never carries the name or the ending of the one that goes out: no publish step takes it. */
export const UNSIGNED_SUFFIX = '.unsigned';

export async function runDesktopBuild(context: GraphContext, run = runCommand, deps: DesktopBuildDeps = {}) {
  if (context.nodeId !== 'desktop-build') throw new Error('Wrong desktop-build graph visit');
  const policy = desktopReleasePolicy();
  const manifest = desktopReleaseManifest(context, policy);
  const work = mkdtempSync(join(nodeOutput(context, 'prepare', 'out'), 'desktop-'));
  const tree = join(work, policy.checkout_dir);
  const app = join(tree, policy.desktop_dir);
  const output = join(app, policy.builder_output);
  const assetsDir = join(work, policy.assets_dir);
  const stagedDir = join(work, policy.staged_feed_dir);
  // Only the build commands are recorded. The read of the signing secrets and the keychain steps go through `run` itself: their
  // answers hold the values, and the log stays on the disk after the failure.
  const outputLog: string[] = [];
  let signing: MacSigning | undefined;
  const recorded: CommandRunner = (program, args, cwd, timeout) => {
    const result = run(program, args, cwd, timeout);
    outputLog.push(`--- ${program} stdout ---\n${result.stdout}\n--- ${program} stderr ---\n${result.stderr}`);
    return result;
  };
  try {
    desktopCommand(run, 'git', ['clone', '--shared', '--no-checkout', '.', tree], undefined, policy.command_timeout_ms);
    refuseSourceLinks(desktopCommand(run, 'git', ['ls-tree', '-r', manifest.sourceCommit], tree, policy.command_timeout_ms));
    desktopCommand(run, 'git', ['checkout', '--detach', manifest.sourceCommit], tree, policy.command_timeout_ms);
    symlinkSync(join(process.cwd(), policy.dependencies_dir), join(tree, policy.dependencies_dir), 'dir');
    mkdirSync(join(tree, policy.cli_dir), { recursive: true });
    copyFileSync(join(manifest.distDir, policy.cli_package), join(tree, policy.cli_dir, policy.cli_package));
    const buildEnv = ['-u', policy.feed_signing_key_env, '-u', policy.feed_signing_kid_env];
    // Both installers are built in this tree; include cross-platform optional native packages
    // (notably sharp-win32-x64) as well as the host's macOS packages.
    desktopCommand(recorded, 'env', [...buildEnv, 'bun', 'install', '--no-save', '--os=*', '--cpu=*'], app, policy.install_timeout_ms);
    // MAC-SIGN-NOTARIZE-DESKTOP — Developer ID sign + notarize + staple (electron-builder hooks) or fail: no ad-hoc release build.
    signing = resolveMacSigning(policy.mac_sign, run, deps.elnBin ?? 'eln', policy.command_timeout_ms);
    // RELEASE-SIGNING-KEYCHAIN-AUTO-UNLOCK: a release-only keychain (never the GUI-only login one) · unlocked each run · probed
    assertDedicatedSigningKeychain(signing, policy.mac_sign);
    unlockMacKeychain(signing, deps.runInput ?? runWithInput, policy.command_timeout_ms);
    probeMacSigning(signing, policy.mac_sign, run, tree, policy.command_timeout_ms);
    for (const target of ['mac', 'win']) {
      desktopCommand(recorded, 'env', [...buildEnv, '-u', 'CSC_LINK', '-u', 'CSC_NAME', '-u', 'WIN_CSC_LINK', '-u', 'ELANOUS_NOTARY_PROFILE',
        '-u', 'ELANOUS_NOTARY_KEYCHAIN', '-u', 'CSC_KEYCHAIN', 'CSC_IDENTITY_AUTO_DISCOVERY=false', `ELANOUS_RELEASE_VERSION=${manifest.version}`,
        ...(target === 'mac' ? macBuildEnv(signing, policy.mac_sign) : []),
        'bun', 'run', `dist:${target}`, '--publish', 'never'],
      app, policy.build_timeout_ms);
    }
    const macSign = verifyMacRelease(output, signing, policy.mac_sign, run, policy.command_timeout_ms);
    // RTCU-NATIVE-MAC-HELPER-SIGN — helper in the bundle ⊕ strict signature ⊕ app/helper DR against the previous release.
    const macHelper = verifyMacHelper({ desktopDir: app, output, version: manifest.version, previousVersion: context.input.previousVersion,
      historyDir: deps.drHistoryDir ?? join(releaseLedgerRoot(), policy.mac_helper.dr_history_dir) }, policy.mac_sign, policy.mac_helper,
    run, policy.command_timeout_ms);
    // DESKTOP-MAIN-BOOT-NODE-SAFE — the main bundle the installers carry must load under Node (Electron's runtime) before any
    // installer is staged: a load-time throw is an app that never opens a window (12-15 · join(import.meta.dir) under Node).
    desktopCommand(recorded, 'bun', ['scripts/boot-smoke.ts', 'dist/main.js'], app, policy.command_timeout_ms);

    mkdirSync(assetsDir);
    const dmg = singleArtifact(output, '.dmg'), exe = singleArtifact(output, '.exe');
    const installers = [dmg, exe + UNSIGNED_SUFFIX];
    copyFileSync(join(output, dmg), join(assetsDir, dmg));
    copyFileSync(join(output, exe), join(assetsDir, exe + UNSIGNED_SUFFIX));
    // The DR record stays in the release ledger history and this receipt.
    writeFileSync(join(assetsDir, policy.notice_file), withMacHelperNoticeLine(withMacNoticeLine(policy.notice, policy.mac_sign.notice_line), macHelper.noticeLine));
    const assets = await Promise.all([...installers, policy.notice_file].map(async name => ({
      name, sha256: await desktopDigest(join(assetsDir, name), 'sha256', 'hex'),
    })));

    const targetDir = join(stagedDir, policy.feed_channel, policy.feed_target);
    mkdirSync(targetDir, { recursive: true });
    const macUpdate = await stageMacUpdate(output, assetsDir, manifest.version);
    for (const name of [macUpdate.zip, `${macUpdate.zip}.blockmap`])
      copyFileSync(join(assetsDir, name), join(targetDir, name));
    copyFileSync(join(assetsDir, 'latest-mac.yml'), join(targetDir, policy.feed_manifest));
    const notesErrors = preserveBuildNotes(tree, stagedDir);
    return { ...(notesErrors.length ? { notesErrors } : {}), outcome: 'ok' as const, verdict: 'pass' as const, version: manifest.version,
      commit: manifest.sourceCommit, assetsDir, stagedDir, assets, macUpdate, signing: 'mac-developer-id-notarized/windows-unsigned', macSign, macHelper,
      summary: 'Desktop installers and macOS update staged with signing notice' };
  } catch (error) {
    if (error instanceof DesktopCommandError) {
      if (outputLog.length) error.output = outputLog.join('\n');
      // The build tools get the profile and the keychain path and may print them.
      for (const value of Object.values(signing ?? {})) if (value) error.output = error.output.split(value).join('[REDACTED]');
    }
    rmSync(work, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

if (import.meta.main && process.argv[2] === '--daily') {
  const { runDailyDesktopVisit } = await import('./desktop-daily.js');
  process.exitCode = await runDailyDesktopVisit(import.meta.path, process.argv.slice(3), process.env.ELANOUS_RELEASE_STEP_RECEIPT);
} else if (import.meta.main) {
  try {
    const context = readGraphContext();
    const build = await runDesktopBuild(context);
    const { publishMacFeed } = await import('./desktop-mac-feed.js');
    await publishMacFeed(context, build);
    process.exitCode = finishNode('desktop-build', context.input.version, build);
  } catch (error) {
    process.exitCode = finishNode('desktop-build', '', desktopBuildErrorResult(error));
  }
}
