import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/** The commands of one tier in catalog/external-commands.yaml, by name. A catalog that gives none is an error, never an empty list to compare with. */
export function catalogCommands(catalogPath: string, tier: string): string[] {
  const rows = (parse(readFileSync(catalogPath, 'utf8')) as { commands?: { name?: unknown; tier?: unknown }[] } | null)?.commands;
  const names = (Array.isArray(rows) ? rows : []).filter(row => row?.tier === tier).map(row => {
    if (typeof row.name !== 'string' || !row.name) throw new Error(`${catalogPath}: a «${tier}» command has no name`);
    return row.name;
  });
  if (!names.length) throw new Error(`${catalogPath}: no «${tier}» command was read`);
  return names.sort();
}
