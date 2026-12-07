import { readFileSync } from 'node:fs';
import type { SimWorldScenario } from '../types.js';

const canonicalPath = '/feed/pointer.json';
const documents = [
  'docs/conductor/DESKTOP-UPDATE-ARCHITECTURE.md',
  'docs/manual/MANUAL-desktop-sign-publish-update.md',
];

interface FeedPointerObservation {
  readonly synthetic: true;
  readonly document: string;
  readonly paths: readonly string[];
}

function observeFeedPointer(document: string, markdown: string): FeedPointerObservation {
  // These two existing sentences explicitly reject the legacy channel-specific path.
  const guidance = markdown
    .replace('채널별 pointer(`/feed/<channel>/pointer.json`)는 쓰지 않는다.', '')
    .replace('⛔ 채널별 `/feed/<channel>/pointer.json` 은 없다.', '');
  const paths = [...new Set(guidance.match(/\/feed\/(?:[^\s`"'()\/]+\/)*pointer\.json\b/gu) ?? [])];
  return { synthetic: true, document, paths };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FEED-PATH-CANONICAL-POINTER',
    title: 'Desktop update design and manual specify one canonical feed pointer',
    async run(ctx) {
      const failures: string[] = [];
      for (const document of documents) {
        const markdown = readFileSync(new URL(`../../../../${document}`, import.meta.url), 'utf8');
        const observation = observeFeedPointer(document, markdown);
        ctx.recorder.event('desktop.feed_pointer.document', { ...observation });
        if (observation.paths.length !== 1 || observation.paths[0] !== canonicalPath) {
          failures.push(`${document}: expected only ${canonicalPath}, found ${JSON.stringify(observation.paths)}`);
        }
      }
      return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
    },
  },
];
