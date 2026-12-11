import { isAbsolute, join } from 'node:path';
import { desktopCommand, desktopDigest, desktopReleaseManifest, desktopReleasePolicy } from './desktop-build-node.js';
import { errorResult, finishNode, nodeOutput, readGraphContext, runCommand, type GraphContext } from './node-verdict.js';

export async function runDesktopAssetsUpload(context: GraphContext, run = runCommand) {
  if (context.nodeId !== 'desktop-assets-upload') throw new Error('Wrong desktop-assets-upload graph visit');
  const policy = desktopReleasePolicy();
  const manifest = desktopReleaseManifest(context, policy);
  const build = context.outputs['desktop-build'];
  if (build?.outcome !== 'ok' || build.version !== manifest.version || build.commit !== manifest.sourceCommit)
    throw new Error('Desktop build receipt is missing or belongs to another cut');
  const dir = nodeOutput(context, 'desktop-build', 'assetsDir');
  if (!isAbsolute(dir) || !Array.isArray(build.assets)) throw new Error('Invalid desktop build receipt');
  const assets = build.assets as Array<{ name: string; sha256: string }>;
  if (assets.length !== 3 || !assets.some(asset => asset.name.endsWith('.dmg')) ||
      !assets.some(asset => asset.name.endsWith('.exe')) || !assets.some(asset => asset.name === policy.notice_file))
    throw new Error('Desktop build must contain both installers and the signing notice');
  for (const { name, sha256 } of assets) {
    if (!/^[\w.+-]+$/.test(name) || await desktopDigest(join(dir, name), 'sha256', 'hex') !== sha256)
      throw new Error('Desktop asset changed after build');
  }

  const published = () => JSON.parse(desktopCommand(run, 'gh', ['api',
    `repos/${manifest.publicRepo}/releases/tags/${manifest.tag}`], undefined, policy.command_timeout_ms)) as {
      draft: boolean; assets: Array<{ name: string; digest: string; state: string }>;
    };
  const release = published();
  if (release.draft !== false) throw new Error('Desktop assets require a public release');
  const identical = (remote: (typeof release.assets)[number], asset: (typeof assets)[number]) =>
    remote.state === 'uploaded' && remote.digest === `sha256:${asset.sha256}`;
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
  return { outcome: 'ok' as const, verdict: 'pass' as const, version: manifest.version, commit: manifest.sourceCommit,
    summary: 'Public desktop installer and signing notice digests verified', assets: assets.map(asset => asset.name) };
}

if (import.meta.main) {
  try {
    const context = readGraphContext();
    process.exitCode = finishNode('desktop-assets-upload', context.input.version, await runDesktopAssetsUpload(context));
  } catch (error) {
    process.exitCode = finishNode('desktop-assets-upload', '', errorResult(error));
  }
}
