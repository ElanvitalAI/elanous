import { deepStrictEqual, equal } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runDesktopFeedGraphNode } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-FEED-UPLOAD-SA',
  title: 'Desktop feed pins the caller and impersonates the upload service account',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'feed');
    const folder = join(root, 'dev/mac-arm64');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(root, 'pointer.json'), JSON.stringify({
      v: 1, channels: { dev: { version: '1.0.0-dev.4' } }, published_at: '2026-12-05T10:00:00Z',
      kid: 'test-key', signature: 'fixture-signature',
    }));
    writeFileSync(join(folder, 'dev-mac.yml'), 'version: 1.0.0-dev.4\npath: Elanous-arm64.zip\n');
    writeFileSync(join(folder, 'Elanous-arm64.zip'), 'archive');
    writeFileSync(join(folder, 'Elanous-arm64.zip.blockmap'), 'blockmap');
    writeFileSync(join(root, 'config.json'), JSON.stringify({ release: { desktopFeed: {
      uploadAccount: 'caller@example.org', uploadServiceAccount: 'feed-publisher@demo-project.iam.gserviceaccount.com',
    } } }));
    const flags = ['--account=caller@example.org', '--impersonate-service-account=feed-publisher@demo-project.iam.gserviceaccount.com'];
    const graph = parse(readFileSync(join(import.meta.dir, '../../../../graphs/release/desktop-feed-publish.yaml'), 'utf8'));
    const context = join(root, 'context.json');
    const outputs: Record<string, Record<string, unknown>> = { route: { choice: 'publish' } };
    const calls: string[][] = [];
    const invoke = (nodeId: string, overrides = {}) => {
      writeFileSync(context, JSON.stringify({ graphId: graph.graph_id, nodeId, input: { stagedDir: root }, outputs }));
      return runDesktopFeedGraphNode({
        env: { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: context, ...overrides },
        fetchFeed: async () => new Response(null, { status: 404 }),
        finish: (node, _, result) => {
          outputs[node] = result;
          ctx.recorder.event(node, result);
          return result.outcome === 'ok' ? 0 : 1;
        },
        run: (command, args) => {
          calls.push([command, ...args]);
          // Force an immutable retry and reject the mismatched remote object.
          return { status: args[1] === 'cp' ? 1 : 0, stdout: '{}', stderr: '' };
        },
      });
    };
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      equal(await invoke('plan'), 0);
      deepStrictEqual(outputs.plan?.uploadArgs, flags);
      deepStrictEqual(outputs.plan?.uploadIdentitySource, { account: 'config', serviceAccount: 'config' });
      deepStrictEqual(outputs.plan?.identityWarnings, []);
      equal(await invoke('upload', { ELANOUS_DESKTOP_FEED_UPLOAD_ACCOUNT: 'other@example.org' }), 1);
      equal(outputs.upload?.failureClass, 'plan-changed');
      equal(calls.length, 0);
      equal(await invoke('upload'), 1);
      equal(outputs.upload?.failureClass, 'immutable-object-conflict');
      deepStrictEqual(calls.map(call => call.slice(0, call[2] === 'cp' ? 5 : 6)), [
        ['gcloud', 'storage', 'cp', ...flags],
        ['gcloud', 'storage', 'objects', 'describe', ...flags],
      ]);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    } finally {
      if (previous) setElanousConfigDir(previous, source);
      else resetElanousConfigDir();
    }
  },
}];
