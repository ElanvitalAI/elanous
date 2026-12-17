import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { desktopReleaseManifest, desktopReleasePolicy, runDesktopBuild } from './desktop-build-node.js';
import { runDesktopWinSign } from './desktop-win-sign-node.js';
import { runWindowsFeedNode } from './desktop-win-feed-stage.js';
import type { GraphContext } from './node-verdict.js';

const visits = ['desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish'];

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
  requireSuccess('verify');
  const context: GraphContext = {
    graphId: 'release-loop', nodeId, runId: commit, input: { version, previousVersion: '', app: 'elanous' },
    outputs: { prepare: { out, commit }, 'version-release': { commit }, verify: { outcome: 'ok' } },
  };
  desktopReleaseManifest(context, desktopReleasePolicy());
  for (const id of visits.slice(0, visits.indexOf(nodeId))) {
    requireSuccess(id);
    const prior = JSON.parse(readFileSync(output(id), 'utf8'));
    if (prior.version !== version || prior.commit !== commit || prior.outcome !== 'ok') throw new Error('Wrong desktop receipt');
    context.outputs[id] = prior;
  }

  let result: Record<string, unknown> = {};
  const evidence: Record<string, unknown> = { version, commit };
  if (nodeId === 'desktop-build') {
    const build = await deps.build(context);
    result = { outcome: build.outcome, version, commit, assetsDir: build.assetsDir, assets: build.assets };
  } else if (nodeId === 'desktop-win-sign') {
    const { outcome, verdict, signed, verification, assetsDir, assets, warning } = await deps.sign(context);
    if (warning || !signed || verification?.signature !== 'valid' || !verification.timestamped || !verification.publisherCn) throw new Error('Unsigned fallback');
    result = { outcome, verdict, signed, verification, assetsDir, assets, version, commit };
    Object.assign(evidence, { signed, assetsDir, signature: verification.signature, timestamped: true, sha256: verification.sha256 });
  } else {
    await deps.feed(context, { finish(_node, _version, value) { result = value; return 0; } });
    if (nodeId === 'desktop-win-feed-stage') evidence.stagedDir = result.stagedDir;
    else Object.assign(evidence, { feedRunId: result.feedRunId, feedStatus: result.feedStatus });
  }
  if (result.outcome !== 'ok' || result.warning) throw new Error('Incomplete desktop visit');
  writeFileSync(output(nodeId), JSON.stringify(result), { mode: 0o600, flag: 'wx' });
  writeFileSync(receipt, JSON.stringify(evidence), { flag: 'wx' });
}
