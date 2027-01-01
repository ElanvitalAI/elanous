// Plain job titles for guest screens: strip inner workflow words, seat names, and graph names deterministically.
export const FALLBACK_PLAIN_TITLE = '글 한 편';

const KNOWN_SEATS = ['COO', 'CMO', 'CTO', 'CXO', 'CEO', 'CFO', 'CSO'] as const;
const KNOWN_GRAPHS = [
  'short-text',
  'guest-translation',
  'guest-drawing',
  'guest-posters',
  'guest-toast',
  'guest-book',
  'guest-words',
  'house-answer',
  'seat-answer',
  'lecture-note',
  'field-feed',
  'youtube-summary',
  'card-followup',
  'geo-check',
] as const;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

const stripToken = (text: string, token: string): string => {
  const trimmed = token.trim();
  if (!trimmed) return text;
  const escaped = escapeRegExp(trimmed);
  const pattern = /^[a-z0-9-]+$/iu.test(trimmed)
    ? new RegExp(`(?<![a-z0-9-])${escaped}(?![a-z0-9-])`, 'giu')
    : new RegExp(`(?:^|(?<=[\\s\\[({·\\-—:,/|]))${escaped}(?=$|[\\s\\])},·\\-—:|/])`, 'giu');
  return text.replace(pattern, ' ');
};

export function plainTitle(
  raw: string,
  context?: { readonly seat?: string; readonly graphId?: string },
): string {
  let text = raw.normalize('NFC');

  for (const token of [
    ...(context?.seat ? [context.seat] : []),
    ...(context?.graphId ? [context.graphId] : []),
    ...KNOWN_SEATS,
    ...KNOWN_GRAPHS,
  ]) {
    text = stripToken(text, token);
  }

  text = text
    .replace(/및\s*사람\s*확인/gu, ' ')
    .replace(/사람\s*확인/gu, ' ')
    .replace(/\b(?:and\s+)?human\s+approval\b/giu, ' ')
    .replace(/작성/gu, ' ')
    .replace(/초안/gu, ' ')
    .replace(/\bdraft\b/giu, ' ');

  let prev: string;
  do {
    prev = text;
    text = text
      .replace(/\(\s*[,·\-—:/|]*\s*\)/gu, ' ')
      .replace(/\[\s*[,·\-—:/|]*\s*\]/gu, ' ')
      .replace(/\{\s*[,·\-—:/|]*\s*\}/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
      .replace(/^(?:및|and)(?=$|[\s·\-—:,/|])/iu, '')
      .replace(/(?<=^|[\s·\-—:,/|])(?:및|and)$/iu, '')
      .replace(/^[\s·\-—:,/|]+|[\s·\-—:,/|]+$/gu, '')
      .trim();
  } while (text !== prev);

  // Brackets, punctuation and symbols alone are not a name for something made.
  return /[\p{L}\p{N}]/u.test(text) ? text : FALLBACK_PLAIN_TITLE;
}
