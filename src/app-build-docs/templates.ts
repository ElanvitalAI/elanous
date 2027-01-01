import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateKnowledgePack } from '../knowledge/write.js';

const defaultPack = fileURLToPath(new URL('../../packs/system-architecture-public/', import.meta.url));

/** Select only cards recorded by the architecture planning stage, not arbitrary prose. */
export function diagramTemplateFiles(markdown: string, packRoot = defaultPack): Array<{ path: string; content: string }> {
  const section = /^## Architecture knowledge cards\s*\n((?:- [a-z0-9-]+\s*\n?)*)/mu.exec(markdown);
  if (!section) return [];
  const ids = new Set([...section[1]!.matchAll(/^- ([a-z0-9-]+)\s*$/gmu)].map(match => match[1]));
  validateKnowledgePack(packRoot);
  const manifest = JSON.parse(readFileSync(join(packRoot, 'knowledge-pack.json'), 'utf8')) as { diagrams?: string[] };
  return (manifest.diagrams ?? []).flatMap(path => {
    const content = readFileSync(join(packRoot, path), 'utf8');
    const diagram = JSON.parse(content) as { card: string };
    return ids.has(diagram.card) ? [{ path: `docs/${path}`, content }] : [];
  });
}
