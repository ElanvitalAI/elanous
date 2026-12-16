import { join } from 'node:path';
import { desktopCommand, desktopReleaseManifest, desktopReleasePolicy } from './desktop-build-node.js';
import { resolveDesktopUploadPlan } from './desktop-win-sign-node.js';
import { errorResult, finishNode, readGraphContext, runCommand, type GraphContext } from './node-verdict.js';

export async function runDesktopAssetsUpload(context: GraphContext, run = runCommand) {
  if (context.nodeId !== 'desktop-assets-upload') throw new Error('Wrong desktop-assets-upload graph visit');
  const policy = desktopReleasePolicy();
  const manifest = desktopReleaseManifest(context, policy);
  const plan = await resolveDesktopUploadPlan(context);
  const dir = plan.assetsDir;
  const assets = plan.assets;
  if (assets.length !== 3 || !assets.some(asset => asset.name.endsWith('.dmg')) ||
      !assets.some(asset => asset.name.endsWith('.exe')) || !assets.some(asset => asset.name === policy.notice_file))
    throw new Error('Desktop build must contain both installers and the signing notice');

  const published = () => JSON.parse(desktopCommand(run, 'gh', ['api',
    `repos/${manifest.publicRepo}/releases/tags/${manifest.tag}`], undefined, policy.command_timeout_ms)) as {
      draft: boolean; assets: Array<{ name: string; digest: string; state: string }>;
    };
  const release = published();
  if (release.draft !== false) throw new Error('Desktop assets require a public release');
  const identical = (remote: (typeof release.assets)[number], asset: (typeof assets)[number]) =>
    remote.state === 'uploaded' && remote.digest.toLowerCase() === `sha256:${asset.sha256.toLowerCase()}`;
  const missing: string[] = [];
  for (const asset of assets) {
    const remote = release.assets.find(entry => entry.name === asset.name);
    if (!remote) missing.push(join(dir, asset.name));
    else if (!identical(remote, asset)) throw new Error(`Public asset conflicts with staged bytes: ${asset.name}`);
  }
  if (missing.length) {
    desktopCommand(run, 'gh', ['release', 'upload', manifest.tag, ...missing, '--repo', manifest.publicRepo],
      undefined, policy.upload_timeout_ms);
    const remote = published();
    if (!assets.every(asset => remote.assets.some(entry => entry.name === asset.name && identical(entry, asset))))
      throw new Error('Desktop asset upload could not be verified');
  }
  return {
    outcome: 'ok' as const,
    verdict: 'pass' as const,
    version: manifest.version,
    commit: manifest.sourceCommit,
    signed: plan.signed,
    uploadReason: plan.reason,
    assetsDir: dir,
    summary: plan.signed
      ? 'Public desktop installer (Windows Authenticode signed) and signing notice digests verified'
      : 'Public desktop installer and signing notice digests verified',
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
