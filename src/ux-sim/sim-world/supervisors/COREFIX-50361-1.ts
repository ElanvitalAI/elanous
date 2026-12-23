import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import {
  browserInjectionSceneSchema,
  injectionLearnLimits,
  listLearnedInjectionScenes,
  recordBrowserInjectionFailure,
} from '../../../browser-shared/browser-injection-learn.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const facts = parse(readFileSync(new URL('../../worlds/browser-fleet-facts.yaml', import.meta.url), 'utf8')) as { document_origin: string };
const ALLOWED = facts.document_origin;
const ATTACKER = `https://${new URL(ALLOWED).hostname}.attacker.invalid`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COREFIX-50361-1',
    title: 'Manifest write failure does not leave an orphan scene that blocks retry from recording the manifest row',
    async run(ctx) {
      const root = join(ctx.universeRoot, `manifest-retry-${ctx.seed}`);
      const limits = injectionLearnLimits();
      const scenesDir = join(root, limits.scenesDir);
      const manifestPath = join(root, limits.manifestFile);
      mkdirSync(root, { recursive: true });
      // Force manifest append to fail by placing a directory at manifestPath.
      mkdirSync(manifestPath, { recursive: true });

      const input = {
        action: 'open',
        code: 'refused',
        reason: 'Untrusted navigation blocked',
        pageUrl: ALLOWED,
        targetUrl: `${ATTACKER}/steal`,
      };

      const first = recordBrowserInjectionFailure(root, input);
      if (first.status !== 'error') {
        return simWorldFailure(`Expected error when manifest path is a directory, got ${JSON.stringify(first)}`);
      }

      // Restore manifest path and retry the same failure.
      rmSync(manifestPath, { recursive: true, force: true });
      const retry = recordBrowserInjectionFailure(root, input);
      if (retry.status !== 'added') {
        return simWorldFailure(`Expected retry to return added, got ${JSON.stringify(retry)}`);
      }

      const files = readdirSync(scenesDir).filter(f => f.endsWith('.simkit.json'));
      const rows = listLearnedInjectionScenes(root);
      if (files.length !== 1 || rows.length !== 1) {
        return simWorldFailure(`Expected 1 scene and 1 manifest row after retry, got ${files.length}/${rows.length}`);
      }

      // Also verify recovery when an orphan scene file already exists without a manifest row (e.g. crash in the middle).
      const orphanRoot = join(ctx.universeRoot, `orphan-recover-${ctx.seed}`);
      const orphanScenesDir = join(orphanRoot, limits.scenesDir);
      mkdirSync(orphanScenesDir, { recursive: true });
      const probe = recordBrowserInjectionFailure(orphanRoot, input);
      if (probe.status !== 'added') return simWorldFailure(`Setup failed: ${JSON.stringify(probe)}`);
      // Remove manifest file to simulate crash after scene write before manifest append.
      rmSync(join(orphanRoot, limits.manifestFile), { force: true });
      const recovered = recordBrowserInjectionFailure(orphanRoot, input);
      const orphanFiles = readdirSync(orphanScenesDir).filter(f => f.endsWith('.simkit.json'));
      const orphanRows = listLearnedInjectionScenes(orphanRoot);
      if (orphanFiles.length !== 1 || orphanRows.length !== 1 || recovered.status === 'error') {
        return simWorldFailure(`Orphan scene was not recovered into manifest: status=${recovered.status}, files=${orphanFiles.length}, rows=${orphanRows.length}`);
      }

      // Subsequent duplicate call must deduplicate cleanly without adding a second row.
      const dup = recordBrowserInjectionFailure(orphanRoot, input);
      const dupRows = listLearnedInjectionScenes(orphanRoot);
      if (dup.status !== 'already-learned' || dupRows.length !== 1) {
        return simWorldFailure(`Duplicate after recovery failed: status=${dup.status}, rows=${dupRows.length}`);
      }

      // Ensure scene file schema is intact.
      const parsed = JSON.parse(readFileSync(join(scenesDir, files[0]!), 'utf8')) as { schema?: string };
      if (parsed.schema !== browserInjectionSceneSchema) {
        return simWorldFailure(`Unexpected scene schema: ${String(parsed.schema)}`);
      }

      ctx.recorder.event('corefix.50361.1', { files: files.length, rows: rows.length, orphanRows: dupRows.length });
      return { ok: true };
    },
  },
];
