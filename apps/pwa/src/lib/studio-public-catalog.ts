import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseStudio, validatePublicStudios, type StudioDeclaration } from '../../../../src/plugins/core/studio';

/** Build the public catalog from the same bundled studio declarations as the in-app shelf. */
export function publicStudios(root = resolve(process.cwd(), '../..')): StudioDeclaration[] {
  const folder = join(root, 'plugins');
  const manifests: Array<{ studio?: StudioDeclaration }> = [];
  for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    let text: string;
    try { text = readFileSync(join(folder, entry.name, 'plugin.json'), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    let manifest: { studio?: unknown };
    try { manifest = JSON.parse(text) as { studio?: unknown }; }
    catch (error) { throw new Error(`cannot read studio declaration: ${entry.name}`, { cause: error }); }
    if (manifest.studio !== undefined) {
      const studio = parseStudio(manifest.studio, `${entry.name}.studio`);
      if (studio.web) manifests.push({ studio });
    }
  }
  return validatePublicStudios(manifests);
}
