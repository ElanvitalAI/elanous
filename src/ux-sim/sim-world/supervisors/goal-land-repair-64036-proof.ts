import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { handleImageEdit } from '../../../nexus/api/image-generate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function rawPng(pixels: number[], width: number, height: number): Promise<Buffer> {
  return sharp(Buffer.from(pixels), { raw: { width, height, channels: 4 } }).png().toBuffer();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64036-PROOF',
  title: 'Source-sized masked image edits skip padded resampling while padded answers still extract',
  async run(ctx) {
    // 4x2 non-square source with distinct row colors, requested at square 1024x1024 so padding is 4x4 (top=1, bottom=1).
    const width = 4;
    const height = 2;
    const sourcePixels = [
      10, 20, 30, 255, 11, 21, 31, 255, 12, 22, 32, 255, 13, 23, 33, 255,
      40, 50, 60, 255, 41, 51, 61, 255, 42, 52, 62, 255, 43, 53, 63, 255,
    ];
    // Paint (1,0) and (2,1) only (alpha=0); keep all other pixels opaque (alpha=255).
    const maskPixels = [
      0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 0, 255,
      0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 255,
    ];
    // Distinct colors on row 0 vs row 1 so vertical resampling of a 4x2 answer into 4x4 + top=1 extract corrupts both rows.
    const sourceSizedEditedPixels = [
      200, 10, 20, 255, 201, 11, 21, 255, 202, 12, 22, 255, 203, 13, 23, 255,
      20, 200, 10, 255, 21, 201, 11, 255, 22, 202, 12, 255, 23, 203, 13, 255,
    ];
    // Padded 4x4 answer: top row black padding, middle 2 rows hold the edited 4x2 canvas, bottom row black padding.
    const blackRow = [0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255];
    const paddedEditedPixels = [
      ...blackRow,
      ...sourceSizedEditedPixels,
      ...blackRow,
    ];

    const [source, mask, sourceSizedAnswer, paddedAnswer] = await Promise.all([
      rawPng(sourcePixels, width, height),
      rawPng(maskPixels, width, height),
      rawPng(sourceSizedEditedPixels, width, height),
      rawPng(paddedEditedPixels, 4, 4),
    ]);

    const expectedPixels = [
      10, 20, 30, 255, 201, 11, 21, 255, 12, 22, 32, 255, 13, 23, 33, 255,
      40, 50, 60, 255, 41, 51, 61, 255, 22, 202, 12, 255, 43, 53, 63, 255,
    ];

    const runEdit = async (vaultDir: string, answerBytes: Buffer, ts: number) => {
      mkdirSync(vaultDir, { recursive: true });
      const res = await handleImageEdit(new Request('http://localhost/v1/image/edit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: 'paint marked pixels',
          sourceBase64: source.toString('base64'),
          maskBase64: mask.toString('base64'),
          size: '1024x1024',
        }),
      }), {
        vault: { root: vaultDir, label: 'sim', isSimulated: true },
        openaiApiKey: () => 'sim-key',
        now: () => ts,
        fetchFn: (async () => Response.json({ data: [{ b64_json: answerBytes.toString('base64') }] })) as unknown as typeof fetch,
      });
      return res;
    };

    // 1) Source-sized answer must not be resampled through the padded canvas (breaks on main without #64036).
    const sourceSizedDir = join(ctx.universeRoot, 'source-sized');
    const first = await runEdit(sourceSizedDir, sourceSizedAnswer, 1_767_139_200_000);
    if (first.status !== 201) {
      return simWorldFailure(`source-sized edit status=${first.status}`, 'expected 201 for source-sized masked edit');
    }
    const firstBody = await first.json() as { ok: boolean; knowledgeId: string; composited?: boolean; compositeError?: string };
    if (!firstBody.ok || firstBody.composited === false || firstBody.compositeError !== undefined) {
      return simWorldFailure(JSON.stringify(firstBody), 'expected ok=true without composite failure');
    }
    const firstSaved = readFileSync(join(sourceSizedDir, firstBody.knowledgeId));
    const firstMeta = await sharp(firstSaved).metadata();
    const firstPixels = [...await sharp(firstSaved).ensureAlpha().raw().toBuffer()];
    if (firstMeta.width !== width || firstMeta.height !== height || JSON.stringify(firstPixels) !== JSON.stringify(expectedPixels)) {
      return simWorldFailure(
        JSON.stringify({ width: firstMeta.width, height: firstMeta.height, got: firstPixels, expected: expectedPixels }),
        'source-sized answer must preserve exact painted and unpainted pixels without padded resampling',
      );
    }

    // 2) Repeated invocation produces identical pixels without clobbering the first record.
    const repeat = await runEdit(sourceSizedDir, sourceSizedAnswer, 1_767_139_201_000);
    if (repeat.status !== 201) {
      return simWorldFailure(`repeat status=${repeat.status}`, 'expected 201 on repeated source-sized edit');
    }
    const repeatBody = await repeat.json() as { ok: boolean; knowledgeId: string; composited?: boolean };
    const repeatPixels = [...await sharp(readFileSync(join(sourceSizedDir, repeatBody.knowledgeId))).ensureAlpha().raw().toBuffer()];
    if (JSON.stringify(repeatPixels) !== JSON.stringify(expectedPixels)) {
      return simWorldFailure(JSON.stringify(repeatPixels), 'repeated edit pixels must match');
    }

    // 3) Padded-sized answer still restores the padded canvas and extracts the source window.
    const paddedDir = join(ctx.universeRoot, 'padded-sized');
    const paddedRes = await runEdit(paddedDir, paddedAnswer, 1_767_139_202_000);
    if (paddedRes.status !== 201) {
      return simWorldFailure(`padded edit status=${paddedRes.status}`, 'expected 201 for padded masked edit');
    }
    const paddedBody = await paddedRes.json() as { ok: boolean; knowledgeId: string; composited?: boolean; compositeError?: string };
    const paddedPixels = [...await sharp(readFileSync(join(paddedDir, paddedBody.knowledgeId))).ensureAlpha().raw().toBuffer()];
    if (!paddedBody.ok || paddedBody.composited === false || paddedBody.compositeError !== undefined || JSON.stringify(paddedPixels) !== JSON.stringify(expectedPixels)) {
      return simWorldFailure(
        JSON.stringify({ paddedBody, paddedPixels, expectedPixels }),
        'padded answer must still extract the source window cleanly',
      );
    }

    // 4) Damaged provider bytes must fail closed and leave the vault untouched.
    const corruptDir = join(ctx.universeRoot, 'corrupt');
    const corruptRes = await runEdit(corruptDir, Buffer.from('not-a-png'), 1_767_139_203_000);
    const corruptBody = await corruptRes.json() as { ok: boolean; error?: string };
    if (corruptRes.status !== 400 || corruptBody.ok !== false || corruptBody.error !== 'image_mask_composite_failed' || readdirSync(corruptDir).length !== 0) {
      return simWorldFailure(
        JSON.stringify({ status: corruptRes.status, corruptBody, files: readdirSync(corruptDir) }),
        'damaged provider image must return 400 image_mask_composite_failed with empty vault',
      );
    }

    ctx.recorder.event('image.edit.source-sized-no-resample', {
      sourceSizedPreserved: true,
      paddedExtracted: true,
      repeatStable: true,
      corruptRejected: true,
    });
    return { ok: true };
  },
}];
