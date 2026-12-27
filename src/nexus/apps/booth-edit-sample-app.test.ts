// BOOTH-EDIT-SAMPLE-APP (0.4.17 P0 · accelerator · 내부 문서 `ENTERPRISE-SPACE` §3j, §7):
// Verifies:
//   1. Full 5-step synthetic E2E flow: drop booth photo -> paint mask -> BYOK proxy inpaint ->
//      3D GLB generation -> save to project folder & upload to enterprise bucket.
//   2. Graceful PWA fallback notice when Desktop permission bridge is absent.
//   3. Package security & compliance: valid manifest, MIT LICENSE, NOTICE present, listed enterprise
//      catalog record, and ZERO embedded API keys (`inspectPluginSecurity === 'safe'`).

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inspectPluginSecurity } from '../../plugins/core/capability-policy.js';
import { loadPluginManifestFromDir } from '../../plugins/core/manifest.js';
import {
  buildMaskPayload,
  createEnterpriseMarketListing,
  runBoothEditWorkflow,
  type BoothDesktopBridge,
  type BoothEditProxyRequest,
} from './booth-edit-sample-app.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SAMPLE_APP_DIR = join(REPO_ROOT, 'plugins', 'booth-edit-sample-app');

describe('BOOTH-EDIT-SAMPLE-APP (0.4.17 P0): booth photo mask -> BYOK edit -> GLB -> folder & bucket save', () => {
  test('empty brush submissions give one notice without touching the bridge, including repeated and concurrent submissions', async () => {
    const calls: string[] = [];
    const bridge: BoothDesktopBridge = {
      async readProjectFile() { calls.push('read'); throw new Error('read failed'); },
      async writeProjectFile() { calls.push('write'); throw new Error('unexpected write'); },
      async uploadToOrgBucket() { calls.push('upload'); throw new Error('unexpected upload'); },
      async invokeAiProxy() { calls.push('proxy'); throw new Error('unexpected proxy'); },
    };
    const input = { bridge, sourceRelativePath: 'photo.png', strokes: [], instruction: '', generateGlb: true, outputRelativePath: 'out.png', orgId: 'org', bucketKey: 'out.png' };
    const first = await runBoothEditWorkflow(input);
    const second = await runBoothEditWorkflow(input);
    const concurrent = await Promise.all([runBoothEditWorkflow(input), runBoothEditWorkflow(input)]);
    for (const result of [first, second, ...concurrent]) {
      expect(result).toEqual({ mode: 'desktop-bridge', notice: 'Nothing was painted.', loadedFile: 'photo.png', maskStrokeCount: 0, editedImage: null, glbModel: null, savedProjectPath: null, uploadedBucketKey: null });
    }
    expect(calls).toEqual([]);
    const fallback = await runBoothEditWorkflow({ ...input, bridge: null });
    expect(fallback.mode).toBe('pwa-fallback');
    expect(fallback.notice).toBe('Nothing was painted.');
    await expect(runBoothEditWorkflow({ ...input, strokes: [{ x: 1, y: 1, radius: 1 }], instruction: 'edit' })).rejects.toThrow('read failed');
    expect(calls).toEqual(['read']);
  });
  test('executes full 5-step desktop workflow with synthetic BYOK proxy, GLB output, folder save, and org bucket upload', async () => {
    const proxyCalls: BoothEditProxyRequest[] = [];
    const savedFiles: Array<{ path: string; bytesBase64: string }> = [];
    const bucketUploads: Array<{ orgId: string; key: string; contentType: string }> = [];

    const bridge: BoothDesktopBridge = {
      async readProjectFile(relativePath) {
        return {
          fileName: relativePath,
          mimeType: 'image/png',
          width: 1024,
          height: 768,
          bytesBase64: Buffer.from('booth-original-png').toString('base64'),
        };
      },
      async writeProjectFile(relativePath, bytesBase64) {
        savedFiles.push({ path: relativePath, bytesBase64 });
        return { savedPath: relativePath, bytes: Buffer.from(bytesBase64, 'base64').length };
      },
      async uploadToOrgBucket(orgId, key, _bytesBase64, contentType) {
        bucketUploads.push({ orgId, key, contentType });
        return { key, status: 201 };
      },
      async invokeAiProxy(_provider, request) {
        proxyCalls.push(request);
        if (request.operation === 'inpaint') {
          return {
            ok: true,
            provider: 'higgsfield',
            keySource: 'member-byok',
            outputUrl: 'https://proxy.elanous.ai/outputs/booth-edited.png',
            outputBase64: Buffer.from('booth-edited-navy-wall').toString('base64'),
            format: 'image/png',
          };
        }
        return {
          ok: true,
          provider: 'higgsfield',
          keySource: 'member-byok',
          outputUrl: 'https://proxy.elanous.ai/outputs/booth-model.glb',
          outputBase64: Buffer.from('glTF-binary-preview').toString('base64'),
          format: 'model/gltf-binary',
        };
      },
    };

    const result = await runBoothEditWorkflow({
      bridge,
      sourceRelativePath: 'booths/hall-a-draft.png',
      strokes: [
        { x: 200, y: 150, radius: 40 },
        { x: 260, y: 180, radius: 35 },
      ],
      instruction: 'Change back wall color to deep navy and clear logo area',
      generateGlb: true,
      outputRelativePath: 'booths/hall-a-edited.png',
      orgId: 'org-k',
      bucketKey: 'orgs/org-k/files/booths/hall-a-edited.png',
    });

    expect(result.mode).toBe('desktop-bridge');
    expect(result.loadedFile).toBe('booths/hall-a-draft.png');
    expect(result.maskStrokeCount).toBe(2);
    expect(result.editedImage?.keySource).toBe('member-byok');
    expect(result.glbModel?.format).toBe('model/gltf-binary');
    expect(result.savedProjectPath).toBe('booths/hall-a-edited.png');
    expect(result.uploadedBucketKey).toBe('orgs/org-k/files/booths/hall-a-edited.png');

    expect(proxyCalls.map((c) => c.operation)).toEqual(['inpaint', 'image-to-glb']);
    expect(savedFiles).toHaveLength(1);
    expect(bucketUploads).toEqual([
      { orgId: 'org-k', key: 'orgs/org-k/files/booths/hall-a-edited.png', contentType: 'image/png' },
    ]);

    const box = buildMaskPayload(1024, 768, [{ x: 100, y: 100, radius: 20 }]);
    expect(box.strokeCount).toBe(1);
    expect(box.boundingBox).toEqual({
      minX: 80, // Source: 내부 문서 `ENTERPRISE-SPACE` §3j (mask box fixture)
      minY: 80, // Source: 내부 문서 `ENTERPRISE-SPACE` §3j (mask box fixture)
      maxX: 120, // Source: 내부 문서 `ENTERPRISE-SPACE` §3j (mask box fixture)
      maxY: 120, // Source: 내부 문서 `ENTERPRISE-SPACE` §3j (mask box fixture)
    });
  });

  test('falls back cleanly with Desktop guidance when PWA runs without desktop bridge', async () => {
    const res = await runBoothEditWorkflow({
      bridge: null,
      sourceRelativePath: 'booths/hall-a-draft.png',
      strokes: [{ x: 100, y: 100, radius: 20 }],
      instruction: 'Brighten booth lighting',
      generateGlb: false,
      outputRelativePath: 'booths/out.png',
      orgId: 'org-k',
      bucketKey: 'orgs/org-k/files/out.png',
    });
    expect(res.mode).toBe('pwa-fallback');
    expect(res.notice).toContain('Elanous Desktop');
    expect(res.editedImage).toBeNull();
  });

  test('package passes static security scan with zero embedded keys, includes MIT LICENSE & NOTICE, and builds listed org market entry', () => {
    expect(existsSync(join(SAMPLE_APP_DIR, 'LICENSE'))).toBe(true);
    expect(existsSync(join(SAMPLE_APP_DIR, 'NOTICE'))).toBe(true);
    expect(readFileSync(join(SAMPLE_APP_DIR, 'NOTICE'), 'utf8')).toContain('MIT License');

    const loaded = loadPluginManifestFromDir(SAMPLE_APP_DIR, { id: 'booth-edit-sample-app' });
    expect(loaded.manifest.id).toBe('booth-edit-sample-app');
    expect(loaded.manifest.capabilities.map((c) => c.kind)).toEqual([
      'project.files:read',
      'project.files:write',
      'org.bucket:write',
      'ai.proxy:higgsfield',
      'preview:image',
      'preview:glb',
    ]);

    const scan = inspectPluginSecurity(SAMPLE_APP_DIR);
    expect(scan.scan).toBe('safe');
    expect(scan.license).toBe('redistributable');

    const listing = createEnterpriseMarketListing('org-k', { id: loaded.manifest.id, version: loaded.manifest.version, license: 'MIT' });
    expect(listing).toMatchObject({
      pluginId: 'booth-edit-sample-app',
      orgId: 'org-k',
      visibility: 'internal',
      status: 'listed',
      license: 'MIT',
      noticeFile: 'NOTICE',
    });
  });
});
