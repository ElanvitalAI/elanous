/** SAVED-THINGS — `[[name]]` links, tags and the title of a note. Pure; the page and the server read the same rules. */
export const same = (value: string): string => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/** The names a text points at. `[[name|shown]]` and `[[name#part]]` point at `name`, as Obsidian does; code is not read. */
export function linkedNames(text: string): string[] {
  const plain = text.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ');
  const names = new Map<string, string>();
  for (const found of plain.matchAll(/(?<!!)\[\[([^[\]\n]{1,200})\]\]/g)) {
    const name = found[1]!.split('|')[0]!.split('#')[0]!.trim();
    if (name && !names.has(same(name))) names.set(same(name), name);
  }
  return [...names.values()];
}

/** The thing got another name: every link to the old one follows. */
export function renameLinks(text: string, from: string, to: string): string {
  return text.replace(/\[\[([^[\]\n]{1,200})\]\]/g, (whole, inside: string) => {
    const name = /^[^|#]*/.exec(inside)![0];
    return same(name) === same(from) ? `[[${to}${inside.slice(name.length)}]]` : whole;
  });
}

/** A name that can stand inside `[[ ]]`. */
export const nameOf = (value: string, max = 160): string => value.normalize('NFC').replace(/[[\]|#\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();

export function noteTitle(text: string): string {
  const line = text.split('\n').map((one) => one.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ x]\]\s+)?|\d+[.)]\s+)/i, '').replace(/[*_`~]/g, '').trim()).find(Boolean) ?? '';
  return nameOf(line, 70);
}

export const cleanTag = (value: string): string => value.normalize('NFC').replace(/^#+/, '').replace(/[#,\s]+/g, ' ').trim().slice(0, 30).trim();

export function cleanTags(values: readonly unknown[], max = 12): string[] {
  const tags = new Map<string, string>();
  for (const value of values) {
    const tag = typeof value === 'string' ? cleanTag(value) : '';
    if (tag && !tags.has(same(tag))) tags.set(same(tag), tag);
  }
  return [...tags.values()].slice(0, max);
}

/** Tags a thing gets by itself: what the page says about itself, #words in it, then tags the person already uses that stand in it. */
export function tagsFor(input: { said?: readonly string[]; title: string; text: string; used: readonly string[] }): string[] {
  const hashes = [...`${input.title}\n${input.text.slice(0, 4000)}`.matchAll(/(?:^|\s)#([\p{L}\p{N}_]{1,30})(?=$|[\s.,!?)])/gu)].map((found) => found[1]!).filter((word) => !/^\d+$/.test(word));
  const where = same(`${input.title} ${input.text.slice(0, 4000)}`);
  const known = input.used.filter((tag) => tag.length >= 2 && where.includes(same(tag)));
  const said = (input.said ?? []).filter((tag) => { const word = cleanTag(tag); return word.length >= 2 && word.length <= 20 && word.split(' ').length <= 3; });
  return cleanTags([...hashes, ...known, ...said], 5);
}

const COMMON = new Set(['그리고', '하지만', '있는', '없는', '위한', '대한', '하는', '에서', '으로', 'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'how', 'why', 'are', 'you', 'your', 'video', 'official']);
export const titleWords = (title: string): string[] => [...new Set(same(title).split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 2 && !COMMON.has(word) && !/^\d+$/.test(word)))];
