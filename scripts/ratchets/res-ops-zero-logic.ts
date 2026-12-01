// RES-OPS-ZERO-LOGIC-RATCHET (RES-OPS-SCRIPTS-ABSORB · 0.4.2 P1):
// Enforces that:
//   1. All 4 operational resource script families (host-maint, vm-auto, res-util, train-manager) are mapped in
//      `graphs/policies/res-ops-scripts-map.yaml` to existing kit modules and thin wrappers.
//   2. Every file under `scripts/res-ops/` is registered in the mapping table (no unmapped shadow ops scripts).
//   3. Every thin wrapper has 0 logic lines (only shebang, comments, blank lines, the single `runResOpsCli` import,
//      and the single `process.exitCode = await runResOpsCli('<scriptId>', process.argv.slice(2));` delegation).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadResOpsScriptMap } from '../../src/kit/res-ops/registry.js';

const REQUIRED_SCRIPT_IDS = ['host-maint', 'vm-auto', 'res-util', 'train-manager'] as const;
const ALLOWED_IMPORT = /^import\s+\{\s*runResOpsCli\s*\}\s+from\s+['"]\.\.\/\.\.\/src\/kit\/res-ops\/cli\.js['"];?$/;
const ALLOWED_DELEGATE = (scriptId: string): RegExp =>
  new RegExp(`^process\\.exitCode\\s*=\\s*await\\s+runResOpsCli\\(['"]${scriptId}['"],\\s*process\\.argv\\.slice\\(2\\)\\);?$`);

/** Count non-boilerplate logic lines in a thin wrapper (must be 0). */
export function countThinWrapperLogicLines(source: string, scriptId: string): {
  readonly logicLines: readonly string[];
  readonly hasImport: boolean;
  readonly hasDelegate: boolean;
} {
  const logicLines: string[] = [];
  let hasImport = false;
  let hasDelegate = false;
  const delegateRe = ALLOWED_DELEGATE(scriptId);

  for (const raw of source.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#!') || line.startsWith('//')) continue;
    if (ALLOWED_IMPORT.test(line)) {
      hasImport = true;
      continue;
    }
    if (delegateRe.test(line)) {
      hasDelegate = true;
      continue;
    }
    logicLines.push(line);
  }
  return { logicLines, hasImport, hasDelegate };
}

/** Return ratchet violations (empty array = PASS). */
export function checkResOpsZeroLogicRatchet(repoRoot: string): string[] {
  const violations: string[] = [];
  let doc: ReturnType<typeof loadResOpsScriptMap>;
  try {
    doc = loadResOpsScriptMap(repoRoot);
  } catch (error) {
    return [`res-ops-map:unreadable:${error instanceof Error ? error.message : String(error)}`];
  }

  const mappedIds = new Set(doc.scripts.map((s) => s.scriptId));
  for (const req of REQUIRED_SCRIPT_IDS) {
    if (!mappedIds.has(req)) {
      violations.push(`res-ops-map:missing-required-script:${req}`);
    }
  }

  const registeredWrappers = new Set<string>();
  for (const entry of doc.scripts) {
    registeredWrappers.add(entry.thinWrapper);
    const kitPath = join(repoRoot, entry.kitModule);
    if (!existsSync(kitPath)) {
      violations.push(`res-ops-kit:missing:${entry.scriptId}:${entry.kitModule}`);
    }
    const wrapperPath = join(repoRoot, entry.thinWrapper);
    if (!existsSync(wrapperPath)) {
      violations.push(`res-ops-wrapper:missing:${entry.scriptId}:${entry.thinWrapper}`);
      continue;
    }
    const source = readFileSync(wrapperPath, 'utf8');
    const scan = countThinWrapperLogicLines(source, entry.scriptId);
    if (!scan.hasImport) {
      violations.push(`res-ops-wrapper:missing-cli-import:${entry.thinWrapper}`);
    }
    if (!scan.hasDelegate) {
      violations.push(`res-ops-wrapper:missing-delegate:${entry.thinWrapper}`);
    }
    if (scan.logicLines.length > 0) {
      violations.push(
        `res-ops-wrapper:non-zero-logic:${entry.thinWrapper}:lines=${scan.logicLines.length}:${scan.logicLines[0]}`,
      );
    }
  }

  const wrapperDir = join(repoRoot, 'scripts', 'res-ops');
  if (existsSync(wrapperDir)) {
    for (const file of readdirSync(wrapperDir).sort()) {
      if (file.startsWith('.')) continue;
      const rel = `scripts/res-ops/${file}`;
      if (!registeredWrappers.has(rel)) {
        violations.push(`res-ops-wrapper:unregistered:${rel}`);
      }
    }
  }

  return violations;
}
