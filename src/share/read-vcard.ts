// A vCard is untrusted shared material. Pick only the fields a person agreed to share;
// never carry a photo, birthday, note, or an unrecognised property into the card.
export interface SharedPerson {
  readonly name: string;
  readonly phones: readonly string[];
  readonly mails: readonly string[];
  readonly company?: string;
}

const unescapeValue = (value: string): string => value.replace(/\\([nN,;\\])/g, (_, c: string) => c === 'n' || c === 'N' ? '\n' : c);

/** Reads one complete vCard. Unsupported encodings are refused rather than guessed. */
export function readVCard(input: string): SharedPerson | undefined {
  const lines = input.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  if (lines.filter((s) => /^BEGIN:VCARD$/i.test(s)).length !== 1 || lines.filter((s) => /^END:VCARD$/i.test(s)).length !== 1) return undefined;
  const begin = lines.findIndex((s) => /^BEGIN:VCARD$/i.test(s)), end = lines.findIndex((s) => /^END:VCARD$/i.test(s));
  if (end <= begin) return undefined;
  let name = '', company = '';
  const phones: string[] = [], mails: string[] = [];
  for (const line of lines.slice(begin + 1, end)) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const header = line.slice(0, colon), property = header.split(';')[0]!.split('.').pop()!.toUpperCase();
    if (!['FN', 'TEL', 'EMAIL', 'ORG'].includes(property)) continue;
    if (/;ENCODING=(?!8BIT(?:;|$))/i.test(header) || /;CHARSET=(?!UTF-8(?:;|$))/i.test(header)) return undefined;
    const value = unescapeValue(line.slice(colon + 1)).trim();
    if (!value) continue;
    if (property === 'FN' && !name) name = value;
    if (property === 'ORG' && !company) company = value;
    if (property === 'TEL') phones.push(value);
    if (property === 'EMAIL') mails.push(value);
  }
  return name ? { name, phones, mails, ...(company ? { company } : {}) } : undefined;
}
