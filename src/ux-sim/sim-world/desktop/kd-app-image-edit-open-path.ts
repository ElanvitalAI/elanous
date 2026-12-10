// KD-APP-IMAGE-EDIT-1 — A pasted photo path is recognized
// Exercises the real `pasteImagePath` + `createContextRegistry` contract against real PNG/JPEG files in `ctx.universeRoot`.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pasteImagePath } from '../../../clipboard/image-path-paste.js';
import { createContextRegistry } from '../../../context.js';
import type { SimWorldScenario } from '../types.js';

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'KD-APP-IMAGE-EDIT-OPEN-PATH',
    title: 'A pasted photo path is recognized',
    async run(ctx) {
      const photosDir = join(ctx.universeRoot, `photos-s${ctx.seed}`);
      mkdirSync(photosDir, { recursive: true });
      const boothPng = join(photosDir, 'booth front.png');
      const heroJpg = join(photosDir, 'Hero Shot.JPG');
      const spoofedPng = join(photosDir, 'not-a-photo.png');
      const missingPng = join(photosDir, 'missing.png');
      writeFileSync(boothPng, PNG_HEAD);
      writeFileSync(heroJpg, JPEG_HEAD);
      writeFileSync(spoofedPng, 'plain text pretending to be png');

      const registry = createContextRegistry();
      ctx.recorder.step('paste-existing-photos');
      const first = await pasteImagePath(`'${boothPng}'`, { registry });
      const dedup = await pasteImagePath(boothPng, { registry });
      const second = await pasteImagePath(`"${heroJpg}"`, { registry });

      ctx.recorder.step('reject-invalid-paths');
      const spoofed = await pasteImagePath(spoofedPng, { registry });
      const missing = await pasteImagePath(missingPng, { registry });

      ctx.recorder.event('image-edit.open-path', {
        firstKind: first.kind,
        firstToken: first.kind === 'image' ? first.token : null,
        dedupNew: dedup.kind === 'image' ? dedup.isNew : null,
        secondToken: second.kind === 'image' ? second.token : null,
        secondFormat: second.kind === 'image' ? second.format : null,
        spoofedReason: spoofed.kind === 'text' ? spoofed.reason : null,
        missingReason: missing.kind === 'text' ? missing.reason : null,
      });

      if (first.kind !== 'image' || first.token !== '[Image #1]' || first.format !== 'png'
        || first.attachment.sourcePath !== realpathSync(boothPng) || !first.isNew) {
        return { ok: false, reason: 'existing PNG photo path was not recognized', diff: JSON.stringify(first) };
      }
      if (dedup.kind !== 'image' || dedup.token !== '[Image #1]' || dedup.isNew) {
        return { ok: false, reason: 're-pasting existing PNG photo path did not dedup', diff: JSON.stringify(dedup) };
      }
      if (second.kind !== 'image' || second.token !== '[Image #2]' || second.format !== 'jpeg'
        || second.attachment.sourcePath !== realpathSync(heroJpg)) {
        return { ok: false, reason: 'quoted uppercase JPEG photo path was not recognized', diff: JSON.stringify(second) };
      }
      if (spoofed.kind !== 'text' || spoofed.reason !== 'not-an-image'
        || missing.kind !== 'text' || missing.reason !== 'not-found') {
        return { ok: false, reason: 'invalid photo path was not rejected with expected reason', diff: JSON.stringify({ spoofed, missing }) };
      }
      if (registry.attachments.size !== 2) {
        return { ok: false, reason: `expected 2 attachments, got ${registry.attachments.size}`, diff: `size=${registry.attachments.size}` };
      }
      ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0 });
      return { ok: true };
    },
  },
];
