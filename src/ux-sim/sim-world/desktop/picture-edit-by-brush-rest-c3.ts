// PICTURE-EDIT-BY-BRUSH-REST-C3 — Brush edit shows its cost first and preserves the old picture on refusal or failure.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  estimateBoothEditCost,
  runBoothEditWorkflow,
  type BoothDesktopBridge,
  type BoothEditProxyRequest,
} from '../../../nexus/apps/booth-edit-sample-app.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PICTURE-EDIT-BY-BRUSH-REST-C3',
  title: 'Brush edit shows its cost first and preserves the old picture on refusal or failure',
  async run(ctx) {
    const sourceFile = join(ctx.universeRoot, 'picture', 'old.png');
    const outputFile = join(ctx.universeRoot, 'picture', 'edited.png');
    const oldPicture = 'old-picture-bytes';
    await mkdir(join(ctx.universeRoot, 'picture'), { recursive: true });
    await writeFile(sourceFile, oldPicture);

    const makeBridge = (failed: boolean) => {
      const events: string[] = [];
      let writes = 0;
      let uploads = 0;
      let proxyCalls = 0;
      const bridge: BoothDesktopBridge = {
        showEditCost(estimate) { events.push(`cost:${estimate.label}`); },
        async snapshotProjectFile() { return null; },
        async deleteProjectFile() {},
        async readProjectFile() {
          events.push('read');
          return { fileName: sourceFile, mimeType: 'image/png', width: 100, height: 80, bytesBase64: (await readFile(sourceFile)).toString('base64') };
        },
        async writeProjectFile(relativePath, bytesBase64) {
          events.push('write');
          writes += 1;
          await writeFile(outputFile, Buffer.from(bytesBase64, 'base64'));
          return { savedPath: relativePath, bytes: Buffer.from(bytesBase64, 'base64').length };
        },
        async uploadToOrgBucket(_orgId, key) {
          events.push('upload');
          uploads += 1;
          return { key, status: 201 };
        },
        async invokeAiProxy(_provider, request: BoothEditProxyRequest) {
          events.push(`proxy:${request.operation}`);
          proxyCalls += 1;
          if (failed) return { ok: false, provider: 'higgsfield', keySource: 'member-byok', outputUrl: '', outputBase64: '', format: 'image/png' as const };
          return { ok: true, provider: 'higgsfield', keySource: 'member-byok', outputUrl: 'https://sim.test/edited.png', outputBase64: Buffer.from('new-picture-bytes').toString('base64'), format: 'image/png' as const };
        },
      };
      return { bridge, events, get writes() { return writes; }, get uploads() { return uploads; }, get proxyCalls() { return proxyCalls; } };
    };

    const input = {
      sourceRelativePath: 'picture/old.png', strokes: [{ x: 20, y: 20, radius: 5 }], instruction: 'paint navy', generateGlb: false,
      outputRelativePath: 'picture/edited.png', orgId: 'sim-org', bucketKey: 'picture/edited.png',
    } as const;
    const success = makeBridge(false);
    const result = await runBoothEditWorkflow({ ...input, bridge: success.bridge });
    const check = (label: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('picture-edit.check', { label, actual, expected });
      return JSON.stringify(actual) === JSON.stringify(expected) ? null : simWorldFailure(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    let failure = check('C1 cost is shown before the run', success.events[0], `cost:${estimateBoothEditCost(false).label}`);
    if (failure) return failure;
    failure = check('E1: the piece of PICTURE-EDIT-BY-BRUSH already delivered stays as it is when C3 is added', [result.maskStrokeCount, result.savedProjectPath], [1, 'picture/edited.png']);
    if (failure) return failure;
    const failed = makeBridge(true);
    await assert.rejects(runBoothEditWorkflow({ ...input, bridge: failed.bridge }), /proxied booth image edit failed/);
    failure = check('C1 failed run keeps the old picture', (await readFile(sourceFile)).toString(), oldPicture);
    if (failure) return failure;
    failure = check('C1 failed run performs no save or upload', [failed.writes, failed.uploads], [0, 0]);
    if (failure) return failure;

    const refused = makeBridge(false);
    await assert.rejects(runBoothEditWorkflow({ ...input, bridge: refused.bridge, strokes: [{ x: 100, y: 20, radius: 5 }] }), /brush stroke/);
    failure = check('C1 refused run keeps the old picture', (await readFile(sourceFile)).toString(), oldPicture);
    if (failure) return failure;
    failure = check('C1 refused run performs no save or upload', [refused.writes, refused.uploads, refused.proxyCalls], [0, 0, 0]);
    if (failure) return failure;
    failure = check('C1: The cost is shown before the run and a refused or failed run keeps the old picture', [success.events[0], (await readFile(sourceFile)).toString(), [failed.writes, failed.uploads], [refused.writes, refused.uploads]], [`cost:${estimateBoothEditCost(false).label}`, oldPicture, [0, 0], [0, 0]]);
    if (failure) return failure;
    failure = check('U1: a synthetic input for C3 of PICTURE-EDIT-BY-BRUSH at the real entry point: The cost is shown before the run and a refused or failed run keeps the old picture', [success.events[0], (await readFile(sourceFile)).toString(), success.proxyCalls, failed.proxyCalls, refused.proxyCalls], [`cost:${estimateBoothEditCost(false).label}`, oldPicture, 1, 1, 0]);
    if (failure) return failure;
    return { ok: true };
  },
}];
