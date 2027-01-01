export interface PersonalFieldDocumentation {
  field: string;
  purpose: string;
  retention: string;
}

/** Validate the declared field inventory in the architecture data section.
 * This validates documentation, not whether the inventory covers the source. */
export function personalFieldDocumentation(markdown: string): PersonalFieldDocumentation[] | null {
  const section = /^##[ \t]+dataModel(?:[ \t][^\n]*)?\r?\n([\s\S]*?)(?=^##[ \t]|$(?![\s\S]))/mu.exec(markdown)?.[1];
  if (!section) return null;
  const prose = section.replace(/^\s*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\s*\1[^\n]*$/gmu, '');
  if (/\b(?:no database|without (?:a )?database|does not (?:use|need|require) (?:a )?database)\b/iu.test(prose)) return null;
  const lines = section.split(/\r?\n/u);
  const rows: string[][] = [];
  let fenced = false;
  for (const line of lines) {
    if (/^\s*(?:`{3,}|~{3,})/u.test(line)) { fenced = !fenced; continue; }
    if (!fenced && /^\s*\|/u.test(line)) rows.push(line.trim().replace(/^\||\|$/gu, '').split('|').map(cell => cell.trim()));
    else rows.push([]);
  }
  const fields: PersonalFieldDocumentation[] = [];
  let tables = 0;
  for (let index = 0; index < rows.length; index++) {
    if (rows[index]?.map(cell => cell.toLowerCase()).join('|') !== 'field|purpose|retention') continue;
    tables++;
    const separator = rows[++index];
    if (!separator || separator.length !== 3 || separator.some(cell => !/^:?-{3,}:?$/u.test(cell))) return null;
    while (rows[index + 1]?.length) {
      const cells = rows[++index]!;
      if (cells.length !== 3 || cells.some(cell => !cell || /\b(?:unknown|tbd|todo|unspecified|undecided)\b|^(?:n\/?a|none|[-?]+)$/iu.test(cell))) return null;
      if (/[<>`\[\]\\]|!\[|\]\(/u.test(cells[0]!)) return null;
      fields.push({ field: cells[0]!, purpose: cells[1]!, retention: cells[2]! });
    }
  }
  if (tables !== 1 || !fields.length || new Set(fields.map(item => item.field.toLocaleLowerCase())).size !== fields.length) return null;
  return fields;
}

/** The language the app speaks to its visitors and its owner: the language of the request (the same rule as the question card). */
export type DutyLang = 'ko' | 'en';
export const dutyLang = (ask: unknown): DutyLang => typeof ask === 'string' && /[가-힣]/u.test(ask) ? 'ko' : 'en';

const WORDS = {
  en: { title: 'Information collected', lead: 'This app collects the following information.', field: 'Field', purpose: 'Purpose', retention: 'Retention', nav: 'Privacy' },
  ko: { title: '수집하는 정보', lead: '이 앱은 아래 정보를 받습니다.', field: '항목', purpose: '쓰는 까닭', retention: '보관 기간', nav: '개인정보' },
} as const;

/** The file name of the page is the same in every language; its words and the words of its link are the app's own language. */
export const DISCLOSURE_FILE = 'information-collected.html';
export function personalDataLink(lang: DutyLang = 'en'): string {
  return `<a href="/${DISCLOSURE_FILE}">${WORDS[lang].title}</a>`;
}
export function personalDataNav(lang: DutyLang = 'en'): string {
  return `<nav aria-label="${WORDS[lang].nav}">${personalDataLink(lang)}</nav>`;
}

/** Render only the declared inventory, never application-provided HTML. */
export function personalDataDisclosure(fields: readonly PersonalFieldDocumentation[], lang: DutyLang = 'en'): string {
  const html = (value: string) => value.replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
  const w = WORDS[lang];
  const rows = fields.map(field => `<tr><th scope="row">${html(field.field)}</th><td>${html(field.purpose)}</td><td>${html(field.retention)}</td></tr>`).join('\n');
  return `<!doctype html>\n<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${w.title}</title></head><body><main><h1>${w.title}</h1><p>${w.lead}</p><table><thead><tr><th>${w.field}</th><th>${w.purpose}</th><th>${w.retention}</th></tr></thead><tbody>\n${rows}\n</tbody></table></main></body></html>\n`;
}

/** What was looked at in a build that keeps personal information. Each is something this build can really see in its own files. */
export interface PersonalDataSeen { table: boolean; document: boolean; page: boolean; linked: boolean; frontend: boolean }

/** What a build can see of its own files (the table, 내부 문서 `05-data`, the page, the link on the first page). */
export function personalDataSeen(markdown: string, files: readonly { path: string; content: string }[], frontendRoot: string | undefined, lang: DutyLang): PersonalDataSeen {
  const index = frontendRoot ? files.find(file => file.path === `${frontendRoot}/index.html`) : undefined;
  return {
    table: personalFieldDocumentation(markdown) !== null,
    document: files.some(file => file.path === 'docs/05-data.md'),
    frontend: frontendRoot !== undefined,
    page: frontendRoot !== undefined && files.some(file => file.path === `${frontendRoot}/${DISCLOSURE_FILE}`),
    linked: !!index && index.content.includes(personalDataLink(lang)),
  };
}

/** The parts a repair round can still make: they follow from a table that is there. A missing table is not one of them (the plan is fixed by then). */
export function personalDataMissing(seen: PersonalDataSeen): string[] {
  return [...(!seen.document ? ['docs/05-data.md'] : []),
    ...(seen.table && seen.frontend && !seen.page ? [DISCLOSURE_FILE] : []),
    ...(seen.table && seen.frontend && seen.page && !seen.linked ? ['the link to ' + DISCLOSURE_FILE + ' on the first page'] : [])];
}

/** One plain line for the person, in their language: what was made and looked at, and what nobody here can check. Never a refusal. */
export function personalDataNotice(seen: PersonalDataSeen, lang: DutyLang): string {
  const made = seen.table && seen.page && seen.linked;
  if (lang === 'ko') {
    return (made ? '이 앱은 개인정보를 받습니다. «수집하는 정보» 페이지와 첫 화면의 링크, 데이터 문서(docs/05-data.md)는 만들어졌고 확인했습니다.'
      : seen.table ? '이 앱은 개인정보를 받습니다. 어떤 정보를 왜, 얼마나 보관하는지는 데이터 문서(docs/05-data.md)에 적었지만, 방문자에게 보이는 «수집하는 정보» 페이지는 만들지 못했습니다.'
        : '이 앱은 개인정보를 받습니다. 어떤 정보를 왜, 얼마나 보관하는지 적은 표를 만들지 못해 «수집하는 정보» 페이지가 없습니다. 공개하기 전에 그 내용을 직접 적어 주세요.')
      + ' 삭제가 실제로 되는지, 기록(로그)에 개인정보가 남지 않는지는 저희가 확인하지 못했습니다. 공개하기 전에 직접 확인해 주세요.';
  }
  return (made ? 'This app takes personal information. The page «Information collected», its link on the first page and the data document (docs/05-data.md) were made and checked.'
    : seen.table ? 'This app takes personal information. What is kept, why and for how long is written in the data document (docs/05-data.md), but the page «Information collected» for visitors could not be made.'
      : 'This app takes personal information. The table of what is kept, why and for how long could not be made, so there is no page «Information collected». Please write it yourself before you open the app to others.')
    + ' Whether deleting really works and whether personal information stays out of the logs could not be checked here. Please check both yourself before you open the app to others.';
}
