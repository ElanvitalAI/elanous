import assert from 'node:assert/strict';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  estimateBoothEditCost,
  runBoothEditWorkflow,
  type BoothDesktopBridge,
  type BoothEditProxyRequest,
} from '../../../nexus/apps/booth-edit-sample-app.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as previous } from './picture-edit-by-brush-rest-c3.js';

const OLD_PICTURE = 'old-picture-bytes';
const NEW_PICTURE = 'new-picture-bytes';
const REFUSED_OLD_PICTURE = 'refused-old-picture-bytes';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-PICTURE-EDIT-BY-BRUSH-REST-C3',
  title: 'The brush edit shows cost first and restores the old picture after refusal or failure',
  async run(ctx) {
    const previousResult = await previous[0]!.run(ctx);
    if (!previousResult.ok) return previousResult;

    const root = join(ctx.universeRoot, 'promise-picture');
    const sourceFile = join(root, 'old.png');
    const outputFile = join(root, 'edited.png');
    await mkdir(root, { recursive: true });
    await writeFile(sourceFile, OLD_PICTURE);
    await writeFile(outputFile, OLD_PICTURE);

    const input = {
      sourceRelativePath: 'promise-picture/old.png',
      strokes: [{ x: 20, y: 20, radius: 5 }],
      instruction: 'paint navy',
      generateGlb: false,
      outputRelativePath: 'promise-picture/edited.png',
      orgId: 'sim-org',
      bucketKey: 'promise-picture/edited.png',
    } as const;

    const makeBridge = (failure: 'none' | 'proxy' | 'upload' | 'write', refused = false) => {
      const events: string[] = [];
      let writes = 0;
      let uploads = 0;
      let proxyCalls = 0;
      let shownMaximumUsd: number | null | undefined;
      const bridge: BoothDesktopBridge = {
        showEditCost(estimate) { shownMaximumUsd = estimate.maximumUsd; events.push(`cost:${estimate.label}`); return !refused; },
        async snapshotProjectFile() {
          try { return (await readFile(outputFile)).toString('base64'); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
            throw error;
          }
        },
        async deleteProjectFile() { await unlink(outputFile); },
        async readProjectFile() {
          events.push('read');
          return {
            fileName: 'old.png',
            mimeType: 'image/png',
            width: 100,
            height: 80,
            bytesBase64: (await readFile(sourceFile)).toString('base64'),
          };
        },
        async writeProjectFile(_relativePath, bytesBase64) {
          events.push('write');
          writes += 1;
          await writeFile(outputFile, Buffer.from(bytesBase64, 'base64'));
          if (failure === 'write' && writes === 1) throw new Error('project write failed');
          return { savedPath: input.outputRelativePath, bytes: Buffer.from(bytesBase64, 'base64').length };
        },
        async uploadToOrgBucket(_orgId, key) {
          events.push('upload');
          uploads += 1;
          if (failure === 'upload') throw new Error('bucket upload failed');
          return { key, status: 201 };
        },
        async invokeAiProxy(_provider, request: BoothEditProxyRequest) {
          events.push(`proxy:${request.operation}`);
          proxyCalls += 1;
          if (failure === 'proxy') return { ok: false, provider: 'higgsfield', keySource: 'member-byok', outputUrl: '', outputBase64: '', format: 'image/png' as const };
          return { ok: true, provider: 'higgsfield', keySource: 'member-byok', outputUrl: 'https://sim.test/edited.png', outputBase64: Buffer.from(NEW_PICTURE).toString('base64'), format: 'image/png' as const };
        },
      };
      return { bridge, events, get writes() { return writes; }, get uploads() { return uploads; }, get proxyCalls() { return proxyCalls; }, get shownMaximumUsd() { return shownMaximumUsd; } };
    };

    const check = (label: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('promise-kept-picture-edit.check', { label, actual, expected });
      return JSON.stringify(actual) === JSON.stringify(expected)
        ? null
        : simWorldFailure(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };

    const success = makeBridge('none');
    let failure;
    const result = await runBoothEditWorkflow({ ...input, bridge: success.bridge });
    failure = check('E1 delivered edit remains successful', [result.maskStrokeCount, result.savedProjectPath, result.uploadedBucketKey], [1, input.outputRelativePath, input.bucketKey]);
    if (failure) return failure;
    failure = check('successful edit writes the new picture', (await readFile(outputFile)).toString(), NEW_PICTURE);
    if (failure) return failure;
    failure = check('cost is shown before the first bridge action', success.events[0], `cost:${estimateBoothEditCost(false).label}`);
    if (failure) return failure;

    const legacy = makeBridge('none');
    const legacyBridge: BoothDesktopBridge = {
      showEditCost: legacy.bridge.showEditCost,
      readProjectFile: legacy.bridge.readProjectFile,
      writeProjectFile: legacy.bridge.writeProjectFile,
      uploadToOrgBucket: legacy.bridge.uploadToOrgBucket,
      invokeAiProxy: legacy.bridge.invokeAiProxy,
    };
    const legacyResult = await runBoothEditWorkflow({ ...input, bridge: legacyBridge });
    failure = check('legacy bridge completes painted edit',
      [legacyResult.savedProjectPath, legacyResult.uploadedBucketKey, legacy.events.slice(1), (await readFile(outputFile)).toString()],
      [input.outputRelativePath, input.bucketKey, ['read', 'proxy:inpaint', 'write', 'upload'], NEW_PICTURE]);
    if (failure) return failure;

    await writeFile(outputFile, OLD_PICTURE);
    const proxyFailure = makeBridge('proxy');
    await assert.rejects(runBoothEditWorkflow({ ...input, bridge: proxyFailure.bridge }), /proxied booth image edit failed/);
    failure = check('proxy failure keeps the old picture', (await readFile(outputFile)).toString(), OLD_PICTURE);
    if (failure) return failure;
    failure = check('proxy failure has no save or upload side effect', [proxyFailure.writes, proxyFailure.uploads], [0, 0]);
    if (failure) return failure;

    await writeFile(outputFile, OLD_PICTURE);
    const refused = makeBridge('none');
    await assert.rejects(runBoothEditWorkflow({ ...input, bridge: refused.bridge, strokes: [{ x: 100, y: 20, radius: 5 }] }), /brush stroke/);
    failure = check('refused mask keeps the old picture', (await readFile(outputFile)).toString(), OLD_PICTURE);
    if (failure) return failure;
    failure = check('refused mask does not reach the proxy or save', [refused.proxyCalls, refused.writes, refused.uploads], [0, 0, 0]);
    if (failure) return failure;

    await writeFile(outputFile, 'distinct-output-bytes');
    const distinctOutput = makeBridge('upload');
    await assert.rejects(runBoothEditWorkflow({ ...input, bridge: distinctOutput.bridge }), /bucket upload failed/);
    failure = check('upload failure restores distinct existing output', (await readFile(outputFile)).toString(), 'distinct-output-bytes');
    if (failure) return failure;

    await unlink(outputFile);
    const missingOutput = makeBridge('upload');
    await assert.rejects(runBoothEditWorkflow({ ...input, bridge: missingOutput.bridge }), /bucket upload failed/);
    const outputAfterFailure = await readFile(outputFile).then(() => 'present', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return 'absent';
      throw error;
    });
    failure = check('upload failure removes newly created output', outputAfterFailure, 'absent');
    if (failure) return failure;

    for (const kind of ['upload', 'write'] as const) {
      await writeFile(outputFile, OLD_PICTURE);
      const failed = makeBridge(kind);
      await assert.rejects(runBoothEditWorkflow({ ...input, bridge: failed.bridge }), kind === 'upload' ? /bucket upload failed/ : /project write failed/);
      failure = check(`${kind} failure restores the old picture`, (await readFile(outputFile)).toString(), OLD_PICTURE);
      if (failure) return failure;
    }

    failure = check('C1: The cost is shown before the run and a refused or failed run keeps the old picture', [success.events[0], (await readFile(outputFile)).toString()], [`cost:${estimateBoothEditCost(false).label}`, OLD_PICTURE]);
    if (failure) return failure;
    failure = check('U1: synthetic input reaches runBoothEditWorkflow for success, refusal, and failure', [success.proxyCalls, proxyFailure.proxyCalls, refused.proxyCalls], [1, 1, 0]);
    if (failure) return failure;
    const costRefused = makeBridge('none', true);
    await writeFile(outputFile, REFUSED_OLD_PICTURE);
    await runBoothEditWorkflow({ ...input, bridge: costRefused.bridge });
    const refusedPicture = (await readFile(outputFile)).toString();
    failure = check('refusing the displayed cost starts no model call', costRefused.proxyCalls, 0);
    if (failure) return failure;
    failure = check('refusing the displayed cost keeps the old picture', refusedPicture, REFUSED_OLD_PICTURE);
    if (failure) return failure;
    failure = check('a numeric cost is shown before the run', Number.isFinite(success.shownMaximumUsd), true);
    if (failure) return failure;
    return { ok: true };
  },
}];
