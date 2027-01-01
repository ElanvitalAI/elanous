// Exercises the exported booth edit workflow; no desktop brush UI currently calls it.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBoothEditWorkflow, type BoothDesktopBridge, type BoothEditProxyRequest } from '../../../nexus/apps/booth-edit-sample-app.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PICTURE-EDIT-BY-BRUSH-REST-E1',
  title: 'An empty brush edit does not start',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'brush-fixture');
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'photo.png'), 'original');
    const calls: string[] = [];
    const requests: BoothEditProxyRequest[] = [];
    const bridge: BoothDesktopBridge = {
      async snapshotProjectFile() { return null; },
      async deleteProjectFile() {},
      async readProjectFile(path) {
        calls.push('read');
        return { fileName: path, mimeType: 'image/png', width: 10, height: 10, bytesBase64: (await readFile(join(root, path))).toString('base64') };
      },
      async writeProjectFile(path, bytes) { calls.push('write'); await writeFile(join(root, path), bytes); return { savedPath: path, bytes: 6 }; },
      async uploadToOrgBucket(_org, key) { calls.push('upload'); return { key, status: 201 }; },
      async invokeAiProxy(_provider, request) {
        calls.push('proxy'); requests.push(request);
        return { ok: true, provider: 'higgsfield', keySource: 'member-byok', outputUrl: 'fixture', outputBase64: 'ZWRpdGVk', format: 'image/png' };
      },
    };
    const input = { bridge, sourceRelativePath: 'photo.png', instruction: 'Change the wall', generateGlb: false, outputRelativePath: 'out.png', orgId: 'fixture', bucketKey: 'out.png' };
    const diffs: string[] = [];
    try {
      const empty = await runBoothEditWorkflow({ ...input, strokes: [] });
      if (empty.notice !== 'Nothing was painted.' || empty.editedImage !== null || calls.length !== 0) diffs.push(`empty brush: notice=${empty.notice}, edited=${empty.editedImage !== null}, calls=${calls.join(',')}`);
    } catch (error) { diffs.push(`empty input threw: ${String(error)}`); }
    calls.length = 0;
    const painted = await runBoothEditWorkflow({ ...input, strokes: [{ x: 5, y: 5, radius: 2 }] });
    if (calls.join(',') !== 'read,proxy,write,upload' || painted.maskStrokeCount !== 1 || painted.editedImage?.outputBase64 !== 'ZWRpdGVk' || JSON.stringify(requests[0]?.maskStrokes) !== '[{"x":5,"y":5,"radius":2}]') diffs.push(`painted edit changed: calls=${calls.join(',')}, strokes=${painted.maskStrokeCount}, output=${painted.editedImage?.outputBase64}, mask=${JSON.stringify(requests[0]?.maskStrokes)}`);
    ctx.recorder.event('desktop.check', { diffs });
    return diffs.length ? { ok: false, diff: diffs.join('\n') } : { ok: true };
  },
}];
