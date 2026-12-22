import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { releaseShowcase } from '../../../../scripts/release-loop/release-showcase.js';
import type { GraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import { showcaseFeatures } from '../../../video-pipeline/showcase-features.js';
import type { SimWorldScenario } from '../types.js';

const base = 'GOAL-COEVO-DAILY-PROMO-VIDEO-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = ['', '-RETRY', '-BAD-RENDER'].map(suffix => ({
  id: base + suffix,
  title: suffix === '-RETRY' ? 'Repeated publication keeps one internal film'
    : suffix ? 'A broken rerender preserves the review copy' : 'An offline AV adapter leaves a private review film',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'promo-'));
    try {
      const version = '1.2.3';
      const event = { input: { version }, outputs: { publish: { outcome: 'ok', tag: 'v' + version,
        showcaseFeatures: showcaseFeatures('## Features\n- Export a scene\n- Preview the result') } } } as unknown as GraphContext;
      const fixture = readFileSync(join(import.meta.dir, '../desktop/fixtures/higgsfield.mp4'));
      let external = 0;
      const ports = { root, review: { measure: async () => [] },
        encode(dir: string) {
          if (readFileSync(join(dir, '0.png')).equals(readFileSync(join(dir, '1.png'))))
            throw new Error('Missing distinct feature cards');
          return fixture;
        },
        store: async () => { external++; return 'https://delivery.invalid/film'; },
        send: async () => { external++; },
      };
      const first = await releaseShowcase(event, ports);
      const folder = join(root, 'release', version, 'review');
      const file = join(folder, 'showcase.mp4');
      if (first.internalDraft !== file || first.review?.status !== 'needs-human' || first.videos !== 0)
        return { ok: false, diff: JSON.stringify(first) };
      const broken = suffix === '-BAD-RENDER';
      const last = !suffix ? first : await releaseShowcase(event, broken
        ? { ...ports, encode: () => Buffer.from('truncated') } : ports);
      const files = readdirSync(folder);
      ctx.recorder.event('release.internal-film', { files, external, summary: last.summary });
      if (external || files.join() !== 'showcase.mp4' || !readFileSync(file).equals(fixture)
        || (statSync(file).mode & 0o077) || last.internalDraft !== (broken ? undefined : file)
        || (broken && !last.summary.endsWith('render failed')))
        return { ok: false, diff: JSON.stringify({ files, external, last }) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}));
