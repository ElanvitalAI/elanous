import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  FORBIDDEN_FORK_MARKER,
  PROVENANCE_RECORD_RELATIVE_PATH,
  gitGrepProductForkTraces,
  scanDirectoryForForkTraces,
  validateProvenanceRecord,
} from '../../../../scripts/ratchets/oss-cleanroom-fork-gate.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const SCENE_ID = ['OSS-CLEANROOM', 'CLAUDE', 'CODE', 'FORK'].join('-');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: SCENE_ID,
    title: 'OSS cleanroom gate verifies zero non-public fork product traces and full 56-file provenance record',
    async run(ctx) {
      // 1. Fake dirty workspace inside ctx.universeRoot: must catch new traces in src/ and apps/ while ignoring *.test.ts
      const dirtyRoot = join(ctx.universeRoot, `dirty-${ctx.seed}`);
      mkdirSync(join(dirtyRoot, 'src'), { recursive: true });
      mkdirSync(join(dirtyRoot, 'apps/pwa'), { recursive: true });
      writeFileSync(join(dirtyRoot, 'src/example.ts'), `// ported from ${FORBIDDEN_FORK_MARKER.toUpperCase()}\nexport const a = 1;\n`);
      writeFileSync(join(dirtyRoot, 'apps/pwa/view.tsx'), `// ref: ${FORBIDDEN_FORK_MARKER}\nexport const View = () => null;\n`);
      writeFileSync(join(dirtyRoot, 'src/example.test.ts'), `const guard = '${FORBIDDEN_FORK_MARKER}';\n`);

      const dirtyHits = scanDirectoryForForkTraces(dirtyRoot);
      const dirtyFiles = dirtyHits.map((h) => h.file);
      ctx.recorder.event('cleanroom.dirty-scan', { dirtyFiles });
      if (dirtyFiles.length !== 2 || dirtyFiles[0] !== 'apps/pwa/view.tsx' || dirtyFiles[1] !== 'src/example.ts') {
        return {
          ok: false,
          diff: `dirty fixture expected ["apps/pwa/view.tsx","src/example.ts"], got ${JSON.stringify(dirtyFiles)}`,
          reason: 'cleanroom gate missed injected regression trace',
        };
      }

      // 2. Fake clean workspace inside ctx.universeRoot: clean-room rewrite yields 0 product traces
      const cleanRoot = join(ctx.universeRoot, `clean-${ctx.seed}`);
      mkdirSync(join(cleanRoot, 'src'), { recursive: true });
      mkdirSync(join(cleanRoot, 'apps/pwa'), { recursive: true });
      writeFileSync(join(cleanRoot, 'src/example.ts'), '// Independent implementation (no code taken)\nexport const a = 1;\n');
      writeFileSync(join(cleanRoot, 'apps/pwa/view.tsx'), '// Independent UI component\nexport const View = () => null;\n');

      const cleanHits = scanDirectoryForForkTraces(cleanRoot);
      ctx.recorder.event('cleanroom.clean-scan', { count: cleanHits.length });
      if (cleanHits.length !== 0) {
        return {
          ok: false,
          diff: `clean fixture expected 0 hits, got ${cleanHits.length}`,
          reason: 'cleanroom gate false positive on clean fixture',
        };
      }

      // 3. Real repository check: 0 product traces in src/ and apps/, and 56-file provenance record valid
      const repoGitHits = gitGrepProductForkTraces(REPO_ROOT);
      const repoDirHits = scanDirectoryForForkTraces(REPO_ROOT);
      const provenanceMarkdown = readFileSync(join(REPO_ROOT, PROVENANCE_RECORD_RELATIVE_PATH), 'utf8');
      const provenance = validateProvenanceRecord(provenanceMarkdown);

      ctx.recorder.event('cleanroom.repo-scan', {
        gitHits: repoGitHits.length,
        dirHits: repoDirHits.length,
        provenanceEntries: provenance.entries.length,
        provenanceOk: provenance.ok,
      });
      ctx.recorder.event('simkit.metric', { name: 'dirty_caught', value: dirtyHits.length });
      ctx.recorder.event('simkit.metric', { name: 'repo_product_hits', value: repoDirHits.length });
      ctx.recorder.event('simkit.metric', { name: 'provenance_entries', value: provenance.entries.length });

      if (repoGitHits.length !== 0) {
        return {
          ok: false,
          diff: `git grep expected 0 product files in src/ apps/, got ${JSON.stringify(repoGitHits)}`,
          reason: 'product trace present in repo',
        };
      }
      if (repoDirHits.length !== 0) {
        return {
          ok: false,
          diff: `directory scan expected 0 product hits in src/ apps/, got ${repoDirHits.length}`,
          reason: 'directory scan hit present in repo',
        };
      }
      if (!provenance.ok || provenance.entries.length !== 56) {
        return {
          ok: false,
          diff: `provenance expected ok=true and 56 entries, got ok=${provenance.ok} entries=${provenance.entries.length}. Each entry is a licence decision: a new one is read by a person, then change the number here in the same PR.`,
          reason: 'provenance record incomplete',
        };
      }

      return { ok: true };
    },
  },
];
