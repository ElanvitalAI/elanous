import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { featureTable, validFeatureRow, type FeatureRow } from '../src/members/feature-access.js';

type RootCommand = { name(): string; aliases(): string[] };
export function restrictedFeatureIds(rows: readonly FeatureRow[], commands: readonly RootCommand[] = []): string[] {
  const restricted = new Set(rows.filter(row => !validFeatureRow(row) || row.tier !== 'everyone' || row.state !== 'open').map(row => row.id));
  for (const command of commands) if (restricted.has(command.name())) for (const alias of command.aliases()) restricted.add(alias);
  return [...restricted].sort();
}

export function featureIndexSource(rows: readonly FeatureRow[], commands: readonly RootCommand[] = []): string {
  return `// Generated from graphs/policies/feature-access.yaml by scripts/generate-feature-access-index.ts.\nexport const FEATURE_ACCESS_RESTRICTED: readonly string[] = ${JSON.stringify(restrictedFeatureIds(rows, commands))};\n`;
}

if (import.meta.main) {
  // Only the generation step needs the command tree; ordinary CLI startup reads the tiny generated list.
  const commands = restrictedFeatureIds(featureTable).length ? (await import('../src/index.js')).program.commands : [];
  writeFileSync(resolve(import.meta.dir, '../src/members/feature-access-index.ts'), featureIndexSource(featureTable, commands));
}
