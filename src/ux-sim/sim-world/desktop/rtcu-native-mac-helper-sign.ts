// RTCU-NATIVE-MAC-HELPER-SIGN — test universe: the real release desktop-build node (scripts/release-loop/desktop-build-node.ts)
// runs with a tree that carries the Swift helper package and a built app with Contents/MacOS/elanous-hand. Fakes: git /
// bun / electron-builder output, eln secret env, codesign / stapler / spctl (mac-sign-fake.ts) and `codesign -d -r-` text for
// the app and the helper (same DR · different DR · ad-hoc · helper Team ID ≠ app). Real code under test: the DR gate
// (apps/desktop/scripts/mac-hand-dr.ts) inside the existing MAC-SIGN-NOTARIZE-DESKTOP verify step, the electron-builder
// config (helper at Contents/MacOS/elanous-hand · no new entitlement), the helper build plan (arm64 · universal lipo) and the
// engine's identityVerdict. No real codesign, no notarization, no network. No shadow mode — the shipped release path runs.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { parse } from 'yaml';
import { ADHOC_NOTE, REAPPROVAL_NOTE, compareDesignatedRequirements, macHandDrGate } from '../../../../apps/desktop/scripts/mac-hand-dr.js';
import { PACKAGE_MISSING, buildMacHand, macHandBuildPlan, macHandPolicy } from '../../../../apps/desktop/scripts/build-mac-hand.js';
import { identityVerdict } from '../../../../apps/desktop/src/computer-use-engine.js';
import { desktopReleasePolicy, runDesktopBuild } from '../../../../scripts/release-loop/desktop-build-node.js';
import { readGraphContext, type CommandRunner } from '../../../../scripts/release-loop/node-verdict.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';
import { FAKE_KEYCHAIN_PASSWORD, fakeMacSigning } from '../release/mac-sign-fake.js';

const TEAM = 'SCENE00001';
const OTHER_TEAM = 'SCENE00002';
const devId = (identifier: string, team: string) =>
  `designated => identifier "${identifier}" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = ${team}`;
const adhoc = (seed: string) => `designated => cdhash H"${seed.padEnd(40, '0')}"`;
const APP_DR = devId('ai.elanous.desktop', TEAM);
/** codesign -d -r- texts for app and helper · optional exit status per side (failure injection). */
type DrCase = { app: string; helper: string; appStatus?: number; helperStatus?: number };
/** A certificate-anchored DR without a leaf OU (Team ID not readable). */
const NO_TEAM_DR = (identifier: string) => `designated => identifier "${identifier}" and anchor apple generic`;
const HELPER_DR = devId('elanous-hand', TEAM);

type Ctx = Pick<SimWorldScenarioContext, 'universeRoot' | 'recorder' | 'seed'>;

export async function runMacHelperSignScene(ctx: Ctx): Promise<SimWorldScenarioOutcome> {
  const checks: Array<[string, boolean]> = [];
  const check = (name: string, pass: boolean) => { checks.push([name, pass]); ctx.recorder.event('desktop.mac-helper-sign.check', { name, pass }); };

  // ── pure gate: same · changed · ad-hoc · team mismatch ─────────────────────────────────────────────────────────────
  check('same DR → same', compareDesignatedRequirements(APP_DR, `Executable=/x\n${APP_DR}\n`) === 'same');
  check('other identifier → changed', compareDesignatedRequirements(APP_DR, devId('ai.elanous.other', TEAM)) === 'changed');
  check('other team → changed', compareDesignatedRequirements(APP_DR, devId('ai.elanous.desktop', OTHER_TEAM)) === 'changed');
  check('ad-hoc now → adhoc', compareDesignatedRequirements(APP_DR, adhoc('ab')) === 'adhoc');
  // the real linker-signed helper prints its implicit DR commented (`# designated => cdhash …` · HQ 12-18 receipt)
  check('implicit ad-hoc DR → adhoc, not unsigned', macHandDrGate({ previous: null, current: { app: `# ${adhoc('c1')}`, helper: `# ${adhoc('c2')}` } }).verdict === 'adhoc');
  check('no previous → changed', compareDesignatedRequirements(null, APP_DR) === 'changed');
  const adhocGate = macHandDrGate({ previous: null, current: { app: adhoc('aa'), helper: adhoc('bb') } });
  check('ad-hoc build → 시험판 · 권한 재요청', adhocGate.verdict === 'adhoc' && adhocGate.note === ADHOC_NOTE);
  // ad-hoc has no Team ID → the engine's identity is unverified → execution modes are refused (실행 모드 0)
  check('ad-hoc → engine identity unverified', identityVerdict(adhocGate.teamIds) === 'unverified');
  const mismatchGate = macHandDrGate({ previous: null, current: { app: APP_DR, helper: devId('elanous-hand', OTHER_TEAM) } });
  check('helper team ≠ app → identity-mismatch', mismatchGate.verdict === 'identity-mismatch');
  check('identity-mismatch → engine refuses', identityVerdict(mismatchGate.teamIds) === 'mismatch');
  const sameGate = macHandDrGate({ previous: { app: APP_DR, helper: HELPER_DR }, current: { app: APP_DR, helper: HELPER_DR } });
  check('same app ⊕ helper → no note · engine same', sameGate.verdict === 'same' && sameGate.note === null && identityVerdict(sameGate.teamIds) === 'same');

  // ── electron-builder config: helper at Contents/MacOS/elanous-hand · no new entitlement · Info strings ───────────────
  const desktopDir = new URL('../../../../apps/desktop/', import.meta.url).pathname;
  const helperPolicy = macHandPolicy();
  const requireHere = createRequire(import.meta.url);
  const loadConfig = (packagePresent: boolean) => {
    const module: { exports: Record<string, any> } = { exports: {} };
    const realFs = requireHere('node:fs');
    const fs = { ...realFs, existsSync: (path: string) => path.endsWith('Package.swift') ? packagePresent : realFs.existsSync(path) };
    const packCalls: string[][] = [];
    runInNewContext(readFileSync(join(desktopDir, 'electron-builder.config.cjs'), 'utf8'), {
      module, __dirname: desktopDir.replace(/\/$/, ''), process: { env: {} },
      require(id: string) {
        if (id === 'node:fs') return fs;
        if (id === 'node:child_process') return { execFileSync: (program: string, args: string[]) => { packCalls.push([program, ...args]); return ''; } };
        return requireHere(id);
      },
    });
    return { config: module.exports, packCalls };
  };
  const withHelper = loadConfig(true);
  check('helper copied to Contents/MacOS/elanous-hand', JSON.stringify(withHelper.config.mac.extraFiles) ===
    JSON.stringify([{ from: helperPolicy.staged_path, to: 'MacOS/elanous-hand' }]));
  check('hardened runtime kept · entitlements file unchanged', withHelper.config.mac.hardenedRuntime === true &&
    withHelper.config.mac.entitlements === 'build/entitlements.mac.plist' && withHelper.config.mac.entitlementsInherit === 'build/entitlements.mac.plist');
  const entitlementKeys = [...readFileSync(join(desktopDir, 'build/entitlements.mac.plist'), 'utf8').matchAll(/<key>([^<]+)<\/key>/g)].map(m => m[1]);
  check('no screen/accessibility entitlement added', !entitlementKeys.some(key => /screen|accessib|automation/i.test(key!)));
  check('Info.plist usage strings', Boolean(withHelper.config.mac.extendInfo.NSScreenCaptureUsageDescription && withHelper.config.mac.extendInfo.NSAccessibilityUsageDescription));
  withHelper.config.beforePack({ electronPlatformName: 'darwin', arch: 3 });
  withHelper.config.beforePack({ electronPlatformName: 'darwin', arch: 4 });
  check('beforePack builds the helper per arch', withHelper.packCalls.length === 2 &&
    withHelper.packCalls[0]!.slice(-2).join(' ') === '--arch arm64' && withHelper.packCalls[1]!.slice(-2).join(' ') === '--arch universal');
  const noHelper = loadConfig(false);
  noHelper.config.beforePack({ electronPlatformName: 'darwin', arch: 3 });
  check('no package → no helper · no build', noHelper.config.mac.extraFiles.length === 0 && noHelper.packCalls.length === 0);

  // ── helper build plan: arm64 · universal = lipo ⊕ Intel note · package missing named ───────────────────────────────
  const arm = macHandBuildPlan('/scene', 'arm64', helperPolicy, a => `/bin/${a}`);
  check('arm64 = one swift release build', arm.steps.length === 1 && arm.steps[0]!.args.join(' ').includes('-c release --arch arm64') && arm.notes.length === 0);
  const universal = macHandBuildPlan('/scene', 'universal', helperPolicy, a => `/bin/${a}`);
  check('universal = two builds ⊕ lipo ⊕ Intel unverified note', universal.steps.length === 3 && universal.steps[2]!.program === 'lipo' &&
    universal.notes[0] === helperPolicy.intel_unverified_notice_line);
  let missing = '';
  try { buildMacHand(join(ctx.universeRoot, 'no-package'), 'arm64', () => { throw new Error('must not run'); }); } catch (error) { missing = String(error); }
  check('package missing → «PROTOCOL 칸 착지 전»', missing.includes(PACKAGE_MISSING));

  // ── the real release build node: same · changed · no previous · team mismatch · ad-hoc ─────────────────────────────
  const policy = desktopReleasePolicy();
  const version = `0.4.${19 + ctx.seed}`;
  const previousVersion = `0.4.${18 + ctx.seed}`;
  const commit = 'c'.repeat(40);
  const prepared = join(ctx.universeRoot, 'prepared');
  const distDir = join(prepared, policy.cli_dir);
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, policy.cli_package), 'candidate CLI');
  writeFileSync(join(prepared, policy.release_manifest), JSON.stringify({ version, tag: `v${version}`, sourceCommit: commit, distDir, publicRepo: 'example/elanous' }));
  const graph = parse(readFileSync(new URL('../../../../graphs/release/release-loop.yaml', import.meta.url), 'utf8')) as {
    graph_id: string; nodes: Array<{ node_id: string; recipe?: string }>;
  };
  const buildNode = graph.nodes.find(node => node.recipe === 'cmd:desktop-build')!.node_id;
  const contextPath = join(ctx.universeRoot, 'release-context.json');
  writeFileSync(contextPath, JSON.stringify({ graphId: graph.graph_id, nodeId: buildNode, input: { version, previousVersion },
    outputs: { prepare: { outcome: 'ok', out: prepared, commit }, 'version-release': { commit }, verify: { outcome: 'ok' } } }));
  const context = () => readGraphContext({ NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath, ELANOUS_CONFIG_DIR: ctx.universeRoot });

  const runner = (dr: DrCase, argv: string[][]): CommandRunner => {
    const fake = fakeMacSigning(policy.mac_sign);
    return (program, args, cwd) => {
      argv.push([program, ...args]);
      if (program === 'codesign' && args[0] === '-d' && args[1] === '-r-') {
        const path = args.at(-1)!;
        const isHelper = path.endsWith(helperPolicy.bundle_path);
        return { status: (isHelper ? dr.helperStatus : dr.appStatus) ?? 0, stdout: isHelper ? dr.helper : dr.app, stderr: `Executable=${path}\n` };
      }
      const signed = fake.handle(program, args);
      if (signed) return signed;
      const ok = { status: 0, stdout: '', stderr: '' };
      if (program === 'git') {
        if (args[0] === 'clone') {
          const tree = args.at(-1)!;
          mkdirSync(join(tree, policy.desktop_dir, helperPolicy.package_dir), { recursive: true });
          writeFileSync(join(tree, policy.desktop_dir, helperPolicy.package_dir, 'Package.swift'), '// scene package');
        }
        return ok;
      }
      if (program === 'bun') return ok;
      if (program === 'env') {
        if (args.includes('install')) return ok;
        const dir = join(cwd!, policy.builder_output);
        mkdirSync(dir, { recursive: true });
        if (args.includes('dist:mac')) {
          fake.makeApp(dir);
          const macos = join(dir, 'mac-arm64', policy.mac_sign.app_bundle, 'Contents', 'MacOS');
          mkdirSync(macos, { recursive: true });
          writeFileSync(join(macos, 'elanous-hand'), 'fixture helper');
          for (const ext of ['dmg', 'zip', 'zip.blockmap']) writeFileSync(join(dir, `Elanous-${version}-arm64.${ext}`), `fixture ${ext}`);
        } else writeFileSync(join(dir, `Elanous-${version}-windows-x64-setup.exe`), 'fixture exe');
        return ok;
      }
      throw new Error(`unexpected synthetic command ${program} ${args.join(' ')}`);
    };
  };
  const history = join(ctx.universeRoot, 'dr-history');
  const writePrevious = (dr: { app: string; helper: string } | null) => {
    rmSync(history, { recursive: true, force: true });
    if (!dr) return;
    mkdirSync(history, { recursive: true });
    writeFileSync(join(history, `${previousVersion}.json`), JSON.stringify({ schema: 1, version: previousVersion, ...dr, verdict: 'same' }));
  };
  const release = async (dr: DrCase) => {
    const argv: string[][] = [];
    try {
      const result = await runDesktopBuild(context(), runner(dr, argv), { runInput: fakeMacSigning(policy.mac_sign).runInput, drHistoryDir: history });
      const notice = readFileSync(join(result.assetsDir, policy.notice_file), 'utf8');
      rmSync(join(result.assetsDir, '..'), { recursive: true, force: true });
      return { result, notice, argv, error: '' };
    } catch (error) {
      return { result: null, notice: '', argv, error: String(error) };
    }
  };
  const reapprovalLine = policy.mac_helper.reapproval_notice_line;

  writePrevious({ app: APP_DR, helper: HELPER_DR });
  const same = await release({ app: APP_DR, helper: HELPER_DR });
  ctx.recorder.event('desktop.mac-helper-sign.release', { case: 'same', verdict: same.result?.macHelper.verdict ?? same.error });
  check('release same → no re-approval line', same.result?.macHelper.verdict === 'same' && !same.notice.includes(reapprovalLine));
  check('helper strictly verified in the bundle', same.argv.some(a => a[0] === 'codesign' && a[1] === '--verify' && a[2] === '--strict' && a[3]!.endsWith('Contents/MacOS/elanous-hand')));
  const recorded = existsSync(join(history, `${version}.json`)) ? JSON.parse(readFileSync(join(history, `${version}.json`), 'utf8')) : null;
  check('this release DR recorded for the next one', recorded?.app === APP_DR && recorded?.helper === HELPER_DR && !JSON.stringify(recorded).includes('Executable='));

  writePrevious({ app: devId('ai.elanous.desktop', OTHER_TEAM), helper: HELPER_DR });
  const changed = await release({ app: APP_DR, helper: HELPER_DR });
  ctx.recorder.event('desktop.mac-helper-sign.release', { case: 'changed', verdict: changed.result?.macHelper.verdict ?? changed.error });
  check('release changed → 권한 재승인 필요 ⊕ notice line', changed.result?.macHelper.verdict === 'changed' &&
    changed.result.macHelper.note === REAPPROVAL_NOTE && changed.notice.includes(reapprovalLine) &&
    changed.notice.split('\n').indexOf(reapprovalLine) === changed.notice.split('\n').findIndex(line => line.startsWith('macOS:')) + 1);

  writePrevious({ app: APP_DR, helper: devId('elanous-hand-renamed', TEAM) });
  const renamed = await release({ app: APP_DR, helper: HELPER_DR });
  check('helper identifier changed → changed', renamed.result?.macHelper.verdict === 'changed' && renamed.notice.includes(reapprovalLine));

  writePrevious(null);
  const first = await release({ app: APP_DR, helper: HELPER_DR });
  check('no previous record → changed (conservative)', first.result?.macHelper.verdict === 'changed' &&
    first.result.macHelper.reasons?.includes('no previous release record') === true);

  for (const [name, dr, verdict] of [
    ['team mismatch', { app: APP_DR, helper: devId('elanous-hand', OTHER_TEAM) }, 'identity-mismatch'],
    ['ad-hoc', { app: adhoc('a1'), helper: adhoc('b1') }, 'adhoc'],
    // r1 must (a): a failed `codesign -d -r-` that still printed DR-looking text is refused (exit status read) —
    // the app is read first, so the helper-only failure is its own row (r1b: app OK · helper rc≠0 with plausible text).
    ['helper dr read failed', { app: APP_DR, helper: HELPER_DR, helperStatus: 1 }, 'DR read failed (codesign -d -r- exit 1): helper'],
    ['app dr read failed', { app: APP_DR, helper: HELPER_DR, appStatus: 1 }, 'DR read failed (codesign -d -r- exit 1): app'],
    // r1 must (b): Team ID unreadable on both sides is not «the same team» (null === null refused).
    ['team id unreadable', { app: NO_TEAM_DR('ai.elanous.desktop'), helper: NO_TEAM_DR('elanous-hand') }, 'identity-mismatch'],
  ] as const) {
    writePrevious({ app: APP_DR, helper: HELPER_DR });
    const refused = await release(dr);
    ctx.recorder.event('desktop.mac-helper-sign.release', { case: name, verdict: refused.error ? 'refused' : 'passed' });
    check(`release ${name} → refused (fail-closed)`, refused.result === null && refused.error.includes(verdict) &&
      readdirSync(prepared).filter(entry => entry.startsWith('desktop-')).length === 0);
    check(`${name} refusal prints no secret`, !refused.error.includes(FAKE_KEYCHAIN_PASSWORD));
  }
  const everything = JSON.stringify([same, changed, first].map(r => ({ result: r.result, argv: r.argv })));
  check('keychain password never in argv or receipts', !everything.includes(FAKE_KEYCHAIN_PASSWORD));

  const failed = checks.filter(([, pass]) => !pass).map(([name]) => name);
  return failed.length ? simWorldFailure(`failed: ${failed.join(' | ')}`, failed[0]) : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-NATIVE-MAC-HELPER-SIGN',
  title: 'Mac hand helper ships in the app, rides the Developer ID signing path, and the release build gates on the app/helper designated requirement',
  run: ctx => runMacHelperSignScene(ctx),
}];
