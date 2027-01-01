// DOCS-MAP-QUIET — what a card of a document is called, in words, and its small preview without the signs of the writing.
const NAMED: Readonly<Record<string, string>> = {
  '00-overview.md': 'One-page summary', '01-requirements.md': 'Requirements', '02-ux.md': 'Screens', 'ux-flow.excalidraw': 'Screen flow', '03-frontend.md': 'Front end',
  '04-backend.md': 'Back end', 'sequence.mmd': 'Order of calls', '05-data.md': 'Data', 'data.mmd': 'Shape of data', '06-runs.md': 'Where it runs',
  '06-runs.excalidraw': 'Where it runs · picture', '06-cloud.md': 'Cloud', '06-cloud.excalidraw': 'Cloud · picture', '07-deploy.md': 'Release',
};
const UML: readonly (readonly [RegExp, string])[] = [[/\/uml\/activity-/u, 'Activity'], [/\/uml\/sequence-/u, 'Order of calls'], [/\/uml\/state-/u, 'States'], [/\/uml\/component\./u, 'Parts of the system'], [/\/uml\/deployment\./u, 'Where it is put']];

/** A word of ours for a file of the set, by its fixed name; else undefined (the card then takes the document's own first heading). */
export const setName = (path: string): string | undefined => NAMED[path.replace(/^docs\//u, '')] ?? UML.find(([name]) => name.test(path))?.[1];
/** The first heading of a text, up to a dash, as a name. */
export const headingName = (text: string): string | undefined => /^#{1,6}\s+(.+)$/mu.exec(text)?.[1]?.split(' — ')[0]?.replace(/[*`_]/gu, '').trim() || undefined;

/** The text as a card shows it: no comment, no rule under a table head, a table row as its cells, a link as its words. */
export function preview(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/gu, '').split('\n')
    .filter((line) => !/^\s*\|?[\s:|-]*-{3,}[\s:|-]*$/u.test(line) && !/^\s*```/u.test(line))
    .map((line) => {
      const row = /^\s*\|(.*)\|\s*$/u.exec(line);
      return (row ? row[1]!.split('|').map((cell) => cell.trim()).filter(Boolean).join(' · ') : line).replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1').replace(/\*\*|__|`/gu, '');
    }).join('\n').trim();
}
