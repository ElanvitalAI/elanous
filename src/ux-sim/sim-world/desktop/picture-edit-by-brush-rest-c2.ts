// Partial evidence only: the existing booth-edit path rejects invalid masks.
// This does not demonstrate Design/Atelier parity.
import assert from 'node:assert/strict';
import { runBoothEditWorkflow, type BoothDesktopBridge, type BoothEditProxyRequest } from '../../../nexus/apps/booth-edit-sample-app.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PICTURE-EDIT-BY-BRUSH-REST-C2',
  title: 'Reject invalid brush strokes before an existing booth edit',
  async run(ctx) {
    const calls: BoothEditProxyRequest[] = [];
    const bridge: BoothDesktopBridge = {
      async readProjectFile(fileName) { return { fileName, mimeType: 'image/png', width: 100, height: 80, bytesBase64: 'cGhvdG8=' }; },
      async invokeAiProxy(_provider, request) {
        calls.push(request);
        return { ok: true, provider: 'higgsfield', keySource: 'member-byok', outputUrl: 'https://example.test/out', outputBase64: 'ZWRpdA==', format: 'image/png' };
      },
      async writeProjectFile(savedPath) { return { savedPath, bytes: 4 }; },
      async uploadToOrgBucket(_orgId, key) { return { key, status: 201 }; },
    };
    const input = { bridge, sourceRelativePath: 'source.png', strokes: [{ x: 10, y: 20, radius: 5 }], instruction: ' navy ', generateGlb: false, outputRelativePath: 'out.png', orgId: 'org', bucketKey: 'out.png' };
    const result = await runBoothEditWorkflow(input);
    assert.deepEqual(calls, [{ operation: 'inpaint', imageBase64: 'cGhvdG8=', maskStrokes: [{ x: 10, y: 20, radius: 5 }], instruction: 'navy' }]);
    assert.equal(result.savedProjectPath, 'out.png');
    assert.equal(result.maskStrokeCount, 1);
    await assert.rejects(runBoothEditWorkflow({ ...input, strokes: [{ x: NaN, y: 20, radius: 5 }] }), /brush stroke/);
    await assert.rejects(runBoothEditWorkflow({ ...input, strokes: [{ x: 100, y: 20, radius: 5 }] }), /brush stroke/);
    assert.equal(calls.length, 1);
    ctx.recorder.event('booth.brush.validated', { calls: calls.length });
    return { ok: true };
  },
}];
