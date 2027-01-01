import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { isStableVersion } from './release-version.js';
import { desktopDigest, desktopCommand, desktopReleaseManifest, desktopReleasePolicy } from './desktop-build-node.js';
import { resolveDesktopUploadPlan, windowsPendingPath } from './desktop-win-sign-node.js';
import { loadFeedPolicy } from './desktop-feed-publish.js';
import { verifyInstaller, type Verifier } from './desktop-win-feed-stage.js';
import { nodeOutput, errorResult, finishNode, readGraphContext, runCommand, type GraphContext } from './node-verdict.js';

export async function runDesktopAssetsUpload(context: GraphContext, run = runCommand, verifier: Verifier = {}) {
  if (context.nodeId !== 'desktop-assets-upload') throw new Error('Wrong desktop-assets-upload graph visit');
  const policy = desktopReleasePolicy();
  const manifest = desktopReleaseManifest(context, policy);
  const plan = await resolveDesktopUploadPlan(context);
  if (!plan.signed && plan.assets.some(asset => /\.exe$/i.test(asset.name))) throw new Error('Refusing to publish an unsigned Windows installer');
  const dir = plan.assetsDir;
  const macFailed = context.outputs['desktop-build']?.outcome === 'error';
  const macReason = String(context.outputs['desktop-build']?.summary ?? 'Mac build error');
  const macDir = macFailed ? '' : nodeOutput(context, 'desktop-build', 'assetsDir');
  const mac = context.outputs['desktop-build']?.macUpdate as {
    zip: string; sha512: string; blockmapSha256: string;
  } | undefined;
  if (!isStableVersion(manifest.version) || (!macFailed && (!mac || !/^[\w.+-]+\.zip$/.test(mac.zip))))
    throw new Error('Expected a stable Mac update build receipt');
  const yaml = 'latest-mac.yml';
  const assets = plan.assets.map(asset => ({ ...asset, dir }));
  if (!macFailed && mac) {
    const zipPath = join(macDir, mac.zip);
    const sha512 = await desktopDigest(zipPath, 'sha512', 'base64');
    const blockmap = mac.zip + '.blockmap';
    const mapDigest = await desktopDigest(join(macDir, blockmap), 'sha256', 'hex');
    const yamlPath = join(macDir, yaml);
    const yamlDigest = await desktopDigest(yamlPath, 'sha256', 'hex');
    const info = parse(readFileSync(yamlPath, 'utf8'));
    if (info?.version !== manifest.version || info.path !== mac.zip || info.sha512 !== sha512 ||
        mac.sha512 !== sha512 || !Array.isArray(info.files) || info.files.length !== 1 ||
        info.files[0]?.url !== mac.zip || info.files[0].sha512 !== sha512 ||
        info.files[0].size !== lstatSync(zipPath).size || mapDigest !== mac.blockmapSha256)
      throw new Error('latest-mac.yml or Mac artifacts do not match the release build');
    assets.push(
      { name: mac.zip, sha256: await desktopDigest(zipPath, 'sha256', 'hex'), dir: macDir },
      { name: blockmap, sha256: mapDigest, dir: macDir },
      { name: yaml, sha256: yamlDigest, dir: macDir },
    );
  }

  const published = () => JSON.parse(desktopCommand(run, 'gh', ['api',
    `repos/${manifest.publicRepo}/releases/tags/${manifest.tag}`], undefined, policy.command_timeout_ms)) as {
      draft: boolean; assets: Array<{ name: string; digest: string; state: string }>;
    };
  const release = published();
  if (release.draft !== false) throw new Error('Desktop assets require a public release');
  const identical = (remote: (typeof release.assets)[number], asset: (typeof assets)[number]) =>
    remote.state === 'uploaded' && remote.digest.toLowerCase() === `sha256:${asset.sha256.toLowerCase()}`;
  const missing: typeof assets = [];
  for (const asset of assets) {
    const remote = release.assets.find(entry => entry.name === asset.name);
    if (!remote) missing.push(asset);
    else if (!identical(remote, asset)) throw new Error(`Public asset conflicts with staged bytes: ${asset.name}`);
  }
  // gh uploads files concurrently. Verify the archives before advertising the update.
  for (const metadata of [false, true]) {
    const batch = missing.filter(asset => (asset.name === yaml) === metadata);
    if (!batch.length) continue;
    // UNSIGNED-WINDOWS-NEVER-OUT: the file itself is asked again right before it goes out, not the receipt of the signing step.
    for (const asset of batch.filter(asset => /\.exe/i.test(asset.name)))
      verifyInstaller(join(asset.dir, asset.name), String((context.outputs['desktop-win-sign']?.verification as { publisherCn?: unknown } | undefined)?.publisherCn), asset.sha256.toLowerCase(), loadFeedPolicy(), verifier);
    const files = batch.map(asset => join(asset.dir, asset.name));
    desktopCommand(run, 'gh', ['release', 'upload', manifest.tag, ...files, '--repo', manifest.publicRepo],
      undefined, policy.upload_timeout_ms);
    const remote = published();
    const required = metadata ? assets : assets.filter(asset => asset.name !== yaml);
    if (!required.every(asset => remote.assets.some(entry => entry.name === asset.name && identical(entry, asset))))
      throw new Error('Desktop asset upload could not be verified');
  }
  // Every other release step already finished in this run, so a resumed Windows visit ends after its own upload.
  const windowsOnly = existsSync(windowsPendingPath(context));
  return {
    outcome: windowsOnly ? 'partial' as const : 'ok' as const,
    verdict: 'pass' as const,
    version: manifest.version,
    commit: manifest.sourceCommit,
    signed: plan.signed,
    uploadReason: plan.reason,
    assetsDir: dir,
    macSkipped: macFailed,
    ...(macFailed ? { macReason } : {}),
    summary: macFailed ? `Mac skipped (${macReason}); ${plan.signed ? 'signed Windows assets verified' : `Windows skipped (${plan.reason})`}` : plan.signed
      ? 'Public desktop installer (Windows Authenticode signed) and signing notice digests verified'
      : `Mac desktop assets verified. Windows skipped (${plan.reason}); the last signed version stays live.`,
    assets: assets.map(asset => asset.name),
  };
}

if (import.meta.main) {
  try {
    const context = readGraphContext();
    process.exitCode = finishNode('desktop-assets-upload', context.input.version, await runDesktopAssetsUpload(context));
  } catch (error) {
    process.exitCode = finishNode('desktop-assets-upload', '', errorResult(error));
  }
}
