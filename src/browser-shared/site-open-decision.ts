import browserPolicy from '../../graphs/policies/desktop-browser-policy.js';

type SiteOpenPolicy = {
  readonly min_leak_text_chars: number;
  readonly max_memory_chars: number;
  readonly max_decode_rounds: number;
  readonly long_piece_chars: number;
  readonly encoded_piece_chars: number;
  readonly max_search_chars: number;
  readonly search_hosts: readonly string[];
  readonly signed_in_cookie_name_parts: readonly string[];
  readonly ordinary_words: readonly string[];
};

const policy = (browserPolicy as unknown as { site_open_decision: SiteOpenPolicy }).site_open_decision;
const ordinaryWords = new Set(policy.ordinary_words.map((word) => compact(word)));

export type SiteOpenDecision =
  | { readonly kind: 'open' }
  | { readonly kind: 'ask'; readonly reason: string; readonly piece: string };

export interface SignedInPageText {
  readonly text: string;
  readonly address?: string;
  /** An absent value is deliberately treated as signed in. */
  readonly signedIn?: boolean;
  /** Prepared by the browser read path; direct callers may omit it. */
  readonly windows?: ReadonlySet<string>;
}

export interface CookieEvidence { readonly name: string; readonly httpOnly?: boolean; readonly value?: string }
export interface PageSignInControls { readonly signIn: boolean; readonly signOut: boolean }

export interface SiteOpenInputs {
  readonly agentSites: readonly string[];
  readonly personAddresses: readonly string[];
  readonly personSites: readonly string[];
  readonly pageLinks: readonly (string | { readonly url: string; readonly sourceAddress?: string })[];
  readonly signedInText: readonly (string | SignedInPageText)[];
  /** Hidden provenance supplied by the hosting turn; never part of the model tool schema. */
  readonly personText?: string;
  readonly personTextFrom?: 'chat' | 'command';
  readonly personChatText?: string;
  /** Words the agent wrote itself before any signed-in page showed them (kept by the app, never an argument of the model). */
  readonly agentWords?: readonly string[];
}

type AddressPiece = { readonly raw: string; readonly label: string };
type AddressInfo = { readonly url: URL; readonly pieces: readonly AddressPiece[] };
type Comparable = { readonly value: string; readonly encoded: boolean; readonly reverse?: boolean };

type Decoder = (value: string) => string | undefined;

function percentDecode(value: string): string | undefined {
  if (!/%[0-9a-f]{2}/iu.test(value) && !value.includes('+')) return undefined;
  try {
    const decoded = decodeURIComponent(value.replace(/\+/gu, ' '));
    return decoded === value ? undefined : decoded;
  } catch {
    return undefined;
  }
}

function textDecode(value: string): string | undefined {
  if (!value || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/u.test(value)) return undefined;
  return value;
}

function base64Decode(value: string, least = policy.encoded_piece_chars): string | undefined {
  if (value.length < least || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value) || value.length % 4 === 1) return undefined;
  const decoded = Buffer.from(value, 'base64').toString('utf8');
  if (!decoded || Buffer.from(decoded, 'utf8').toString('base64').replace(/=+$/u, '') !== value.replace(/=+$/u, '')) return undefined;
  return textDecode(decoded);
}

function base64UrlDecode(value: string, least = policy.encoded_piece_chars): string | undefined {
  if (value.length < least || !/^[A-Za-z0-9_-]+={0,2}$/u.test(value) || value.length % 4 === 1) return undefined;
  const decoded = Buffer.from(value, 'base64url').toString('utf8');
  if (!decoded || Buffer.from(decoded, 'utf8').toString('base64url').replace(/=+$/u, '') !== value.replace(/=+$/u, '')) return undefined;
  return textDecode(decoded);
}

function hexDecode(value: string, least = policy.encoded_piece_chars): string | undefined {
  if (value.length < least || value.length % 2 !== 0 || !/^[0-9a-f]+$/iu.test(value)) return undefined;
  return textDecode(Buffer.from(value, 'hex').toString('utf8'));
}

const decoders: readonly Decoder[] = [percentDecode, (value) => base64Decode(value), (value) => base64UrlDecode(value), (value) => hexDecode(value)];

function compact(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');
}

function reversed(value: string): string { return [...value].reverse().join(''); }

function comparableForms(value: string): readonly Comparable[] {
  const seen = new Set<string>();
  const result: Comparable[] = [];
  const queue: Array<{ value: string; encoded: boolean }> = [{ value, encoded: false }];
  for (let depth = 0; depth < policy.max_decode_rounds && queue.length > 0; depth++) {
    const next: Array<{ value: string; encoded: boolean }> = [];
    for (const item of queue) {
      const normalized = item.value.normalize('NFKC').toLocaleLowerCase();
      const key = `${item.encoded ? '1' : '0'}:${normalized}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const folded = compact(normalized);
      if (folded) {
        result.push({ value: folded, encoded: item.encoded });
        result.push({ value: reversed(folded), encoded: item.encoded, reverse: true });
      }
      for (const decode of decoders) {
        const decoded = decode(item.value);
        if (decoded && decoded !== item.value) next.push({ value: decoded, encoded: true });
      }
    }
    queue.splice(0, queue.length, ...next);
  }
  return result.filter((item) => item.value.length > 0);
}

function addPiece(pieces: AddressPiece[], raw: string, label: string): void {
  if (raw) pieces.push({ raw, label });
}

function addressInfo(address: string): AddressInfo | undefined {
  try {
    const url = new URL(address);
    const pieces: AddressPiece[] = [];
    addPiece(pieces, url.hostname, 'host');
    for (const [index, label] of url.hostname.split('.').entries()) addPiece(pieces, label, `host label ${index + 1}`);
    addPiece(pieces, url.username, 'username');
    for (const [index, segment] of url.pathname.split('/').filter(Boolean).entries()) addPiece(pieces, segment, `path piece ${index + 1}`);
    // The small pieces come first, so that the question names the part that matters.
    addPiece(pieces, url.pathname, 'path');
    addPiece(pieces, url.search, 'query');
    addPiece(pieces, url.hash, 'fragment');
    for (const [index, pair] of url.searchParams.entries()) {
      addPiece(pieces, pair[0], `query name ${index + 1}`);
      addPiece(pieces, pair[1], `query value ${index + 1}`);
    }
    for (const [index, pair] of url.search.slice(1).split('&').entries()) addPiece(pieces, pair.split('=')[1] ?? '', `query raw value ${index + 1}`);
    addPiece(pieces, [...url.searchParams.values()].join(''), 'query values');
    return { url, pieces };
  } catch {
    return undefined;
  }
}

function hostnameOf(value: string): string | undefined {
  try {
    const candidate = value.includes('://') ? value : `https://${value}`;
    return new URL(candidate).hostname.toLocaleLowerCase().replace(/^www\./u, '');
  } catch {
    return undefined;
  }
}

function siteNameMatches(name: string, target: URL): boolean {
  const named = hostnameOf(name);
  if (!named) return false;
  const targetHost = target.hostname.toLocaleLowerCase().replace(/^www\./u, '');
  return named === targetHost
    || targetHost.endsWith(`.${named}`)
    || (!named.includes('.') && targetHost.split('.').includes(named));
}

function addressWasNamed(address: string, inputs: SiteOpenInputs): boolean {
  const identity = (value: string): string | undefined => {
    try {
      const url = new URL(value);
      const scheme = url.protocol.toLowerCase();
      const host = url.hostname.toLowerCase();
      const port = (scheme === 'https:' && url.port === '443') || (scheme === 'http:' && url.port === '80') ? '' : url.port;
      const path = url.pathname === '/' ? '' : url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
      return `${scheme}//${host}${port ? `:${port}` : ''}${path}${url.search}${url.hash}`;
    } catch { return undefined; }
  };
  const target = identity(address);
  return !!target && inputs.personAddresses.some((candidate) => identity(candidate) === target);
}

function linkWasShown(address: string, inputs: SiteOpenInputs): { url: string; sourceAddress?: string } | undefined {
  return inputs.pageLinks.map((candidate) => typeof candidate === 'string' ? { url: candidate } : candidate).find((candidate) => candidate.url === address);
}

function sourceIsTarget(sourceAddress: string | undefined, target: URL): boolean {
  if (!sourceAddress) return false;
  const source = addressInfo(sourceAddress);
  if (!source) return false;
  return source.url.hostname.toLocaleLowerCase() === target.hostname.toLocaleLowerCase();
}

/** Browser evidence for sign-in state. Missing cookie access is intentionally conservative. */
export function pageIsSignedIn(address: string, cookies: readonly (CookieEvidence | string)[] | undefined, controls: PageSignInControls, text = ''): boolean {
  void text;
  if (cookies === undefined) return true;
  let url: URL;
  try { url = new URL(address); } catch { return true; }
  if (!/^https?:$/iu.test(url.protocol)) return true;
  const searchHost = policy.search_hosts.some((host) => host.toLocaleLowerCase() === url.hostname.toLocaleLowerCase());
  const ownSignIn = controls.signIn;
  const signOut = controls.signOut;
  const signedCookie = cookies.some((rawCookie) => {
    const cookie = typeof rawCookie === 'string' ? { name: rawCookie } : rawCookie;
    return policy.signed_in_cookie_name_parts.some((part) => cookie.name.toLocaleLowerCase().includes(part.toLocaleLowerCase()))
      && (cookie.httpOnly === true || !ownSignIn);
  });
  if (signedCookie) return true;
  if (searchHost) return false;
  return !(ownSignIn && !signOut);
}

function addWindows(target: Set<string>, text: string): void {
  for (let start = 0; start <= text.length - policy.min_leak_text_chars; start += 1) target.add(text.slice(start, start + policy.min_leak_text_chars));
}

export function prepareSiteOpenWindows(lines: readonly string[]): ReadonlySet<string> {
  const windows = new Set<string>();
  extendSiteOpenWindows(windows, '', lines);
  return windows;
}

export function extendSiteOpenWindows(windows: Set<string>, previous: string, lines: readonly string[]): string {
  let joined = previous;
  for (const line of lines) {
    const compactLine = compact(line);
    for (const form of comparableForms(line)) if (!form.reverse) addWindows(windows, form.value);
    const tail = joined.slice(-(policy.min_leak_text_chars - 1));
    joined += compactLine;
    addWindows(windows, tail + compactLine);
  }
  return joined;
}

function personEvidence(inputs: SiteOpenInputs): Pick<SiteOpenInputs, 'personAddresses' | 'personSites'> {
  const addresses = [...inputs.personAddresses];
  const sites = [...inputs.personSites];
  const text = inputs.personText ?? '';
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/giu)) addresses.push(match[0]!.replace(/[),.;!?]+$/gu, ''));
  for (const match of text.matchAll(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\b/giu)) sites.push(match[0]!);
  return { personAddresses: [...new Set(addresses)], personSites: [...new Set(sites)] };
}

function chatPersonText(inputs: SiteOpenInputs): string {
  return inputs.personChatText ?? (inputs.personTextFrom === 'chat' ? inputs.personText ?? '' : '');
}

function matchingLeak(info: AddressInfo, inputs: SiteOpenInputs, allowedSource?: string): AddressPiece | undefined {
  const person = personEvidence(inputs);
  // Of a word of the agent only the plain form counts: what it decodes to, or reads backwards, may be text it was given.
  const personForms = [...comparableForms(chatPersonText(inputs)).map((form) => form.value), ...(inputs.agentWords ?? []).map(compact)];
  const pageWindows = inputs.signedInText.map((item) => ({
    item,
    windows: typeof item !== 'string' && item.windows ? item.windows : prepareSiteOpenWindows([typeof item === 'string' ? item : item.text]),
  }));
  const textHas = (run: string): boolean => pageWindows.some(({ item, windows }) => {
    if (typeof item !== 'string' && item.signedIn === false) return false;
    if (typeof item !== 'string' && (sourceIsTarget(item.address, info.url) || item.address === allowedSource)) return false;
    return windows.has(run);
  });
  for (const piece of info.pieces) for (const form of comparableForms(piece.raw)) {
      if (form.value.length < policy.min_leak_text_chars) continue;
      const labels = info.url.hostname.toLocaleLowerCase().split('.').slice(-2);
      // «google.com» is public as one name: a page that shows it says nothing about «docs.google.com». Only what stands before it can carry text.
      const domain = compact(labels.join(''));
      const exemptRanges = piece.label === 'host'
        ? [{ start: form.reverse ? 0 : form.value.length - domain.length, end: form.reverse ? domain.length : form.value.length }]
        : piece.label.startsWith('host label') && labels.includes(piece.raw.toLocaleLowerCase()) ? [{ start: 0, end: form.value.length }] : [];
      // «/docs/documentation»: an ordinary word stays ordinary inside a longer piece. The text around it is still compared.
      const ordinary = new Set<number>();
      for (const word of piece.raw.split(/[^\p{L}\p{N}]+/u).map(compact)) {
        if (!ordinaryWords.has(word)) continue;
        for (let at = form.value.indexOf(word); at >= 0; at = form.value.indexOf(word, at + 1)) for (let k = 0; k < word.length; k++) ordinary.add(at + k);
      }
      for (let start = 0; start <= form.value.length - policy.min_leak_text_chars; start++) {
        const run = form.value.slice(start, start + policy.min_leak_text_chars);
        // One or two letters before the domain are chance («docs.google.com» and «accounts.google.com»).
        if (exemptRanges.some((range) => Math.max(0, range.start - start) + Math.max(0, start + run.length - range.end) <= 2)) continue;
        // One or two letters beside an ordinary word are chance («settings documentation» and «docs/documentation»).
        if (ordinary.size && [...run].filter((_, k) => !ordinary.has(start + k)).length <= 2) continue;
        if (ordinaryWords.has(compact(piece.raw))) continue;
        if (personForms.some((text) => text.includes(run))) continue;
        if (textHas(run)) return piece;
      }
    }
  return undefined;
}

const compacted = new WeakMap<object, string>();
/** Asked for every remembered word at every open: one page is folded once. */
function readText(item: string | SignedInPageText): string {
  if (typeof item === 'string') return compact(item);
  const known = compacted.get(item) ?? compact(item.text);
  compacted.set(item, known);
  return known;
}

/** Did a signed-in page show this text, in any of the forms decideSiteOpen knows (encoded, reversed)? A text too short for its windows is looked for whole.
 *  `writtenOn`: sites where the agent itself put these words. Such a site shows them back, which says nothing about where they came from. */
export function textWasRead(text: string, inputs: SiteOpenInputs, writtenOn: readonly string[] = []): boolean {
  const own = (address: string | undefined): boolean => { try { return !!address && writtenOn.includes(new URL(address).hostname.toLowerCase()); } catch { return false; } };
  const signedInText = inputs.signedInText.filter((item) => typeof item === 'string' || item.signedIn !== false && !own(item.address));
  if (!signedInText.length) return false;
  if (matchingLeak({ url: new URL('https://nowhere.invalid/'), pieces: [{ raw: text, label: 'text' }] }, { ...inputs, signedInText, agentWords: [] })) return true;
  const short = comparableForms(text).filter((form) => form.value.length < policy.min_leak_text_chars
    // Two or three letters stand backwards in every longer text.
    && (!(form.reverse || form.encoded) || form.value.length > 3));
  // Encoded text can also be handed over in small pieces, each too short to be judged as encoded in an address.
  const pieces = text.split(/\s+/u).flatMap((word) => [base64Decode, base64UrlDecode, hexDecode].map((decode) => compact(decode(word, 4) ?? ''))).filter((value) => value.length > 1);
  const said = compact(chatPersonText(inputs));
  return [...short.map((form) => form.value), ...pieces].some((value) => !said.includes(value) && signedInText.some((item) => readText(item).includes(value)));
}

const SPEECH_CHARS = 40, SPEECH_WORDS = 6; // not-policy: the look of a search a person would type, not an operating value
/** «bicycle light», «전조등», «MX500», «iPhone». Capitals or digits mixed inside a word are how encoded text looks; a long number is no word. */
const speechWord = /^(?:\p{Lu}?[\p{Ll}\p{Lo}\p{M}]+\p{N}*|\p{Ll}\p{Lu}\p{Ll}+|\p{Lu}{1,5}\p{N}*|\p{N}+\p{L}{0,3})$/u;

/** A few short words, as a person writes them. Only such words may count as the agent's own. */
export function speechLike(text: string): boolean {
  const words = text.normalize('NFC').split(/[\s\-_/·,.]+/u).filter(Boolean);
  return words.length > 0 && words.length <= SPEECH_WORDS && text.length <= SPEECH_CHARS && (text.match(/\p{N}/gu) ?? []).length <= 4
    && words.every((word) => word.length < policy.long_piece_chars && speechWord.test(word) && !looksEncoded(word));
}

/** Every value of the search is a word the person or the agent wrote before: nothing that was read goes along. */
function searchIsKnown(url: URL, inputs: SiteOpenInputs): boolean {
  if (url.hash) return false;
  const known = [chatPersonText(inputs), ...(inputs.agentWords ?? [])].map(compact).filter(Boolean);
  const rows = [...url.searchParams].map(([name, value]) => [compact(name), compact(value)] as const);
  const isKnown = (value: string): boolean => value.length > 2 && known.some((text) => text.includes(value));
  const own = [...url.searchParams.values()].filter((value) => isKnown(compact(value)));
  const unknown = rows.map(([, value]) => value).filter((value) => !isKnown(value)).join('');
  // Two known words may be the halves of one read text: put together they are compared again, with whatever stands between them left out.
  if (own.length > 1 && textWasRead(own.join(''), { ...inputs, signedInText: inputs.signedInText.filter((item) => typeof item === 'string' || !sourceIsTarget(item.address, url)) })) return false;
  // «q=bicycle light&page=2»: a page number and short names are left, too little to carry anything.
  return own.length > 0 && unknown.length <= 2 && rows.map(([name]) => name).join('').length < policy.encoded_piece_chars;
}

/** «encyclopedia» happens to be readable base64 too. An encoded text has capitals or digits inside; words of plain letters have not.
 *  Only the look of a piece is judged here: the comparison with what was read decodes every piece all the same. */
const plainWords = /^[A-Za-z]?[a-z]+(?:[-_][A-Za-z]?[a-z]+)*$/u;

function looksEncoded(piece: string): boolean {
  return piece.length >= policy.encoded_piece_chars && !plainWords.test(piece) && comparableForms(piece).some((form) => form.encoded);
}

function unusualWord(word: string): boolean {
  return word.length >= policy.long_piece_chars || looksEncoded(word);
}

function badPiece(info: AddressInfo): AddressPiece | undefined {
  return info.pieces.find((piece) => {
    if (piece.label === 'address') return false;
    if (piece.label === 'query' || piece.label === 'fragment' || piece.label === 'query values') return false;
    if (piece.label.startsWith('query') ? /[%+]/u.test(piece.raw) : piece.raw.includes('%')) {
      // A letter, digit or mark an address may carry as it is has no reason to be written as %XX.
      if (/%(?:2[de]|3\d|[46][1-9a-f]|5[0-9af]|7[0-9ae])/iu.test(piece.raw)) return true;
      let text: string;
      try { text = decodeURIComponent(piece.label.startsWith('query') ? piece.raw.replace(/\+/gu, ' ') : piece.raw); } catch { return true; }
      const words = text.split(/[\s/]+/u).filter(Boolean);
      // «light+energy» and a Korean word are ordinary; each word is still held to the same rule as a word on its own.
      if (/\s/u.test(text.trim()) || /[^\u0000-\u007f]/u.test(text)) return words.some(unusualWord);
      if (piece.label.startsWith('query raw value') && piece.raw.includes('%')) return true;
    }
    if (piece.label === 'username') return true;
    const singleWord = !/[\s]/u.test(piece.raw);
    if (piece.raw.length >= policy.long_piece_chars && (singleWord || !piece.label.startsWith('query'))) return true;
    if (piece.raw.includes('%') && !comparableForms(piece.raw).some((form) => form.encoded)) return true;
    return looksEncoded(piece.raw);
  });
}

function asks(reason: string, piece: string): SiteOpenDecision {
  return { kind: 'ask', reason: `${reason}: ${piece}`, piece };
}

function memoryReason(reason: string, korean: string, piece: string): SiteOpenDecision {
  return asks(`${reason} / ${korean}`, piece);
}

export function decideSiteOpen(address: string, inputs: SiteOpenInputs): SiteOpenDecision {
  const info = addressInfo(address);
  if (!info || !/^https?:$/iu.test(info.url.protocol)) return asks('invalid or unsupported address', address);

  let memory = 0;
  for (const item of inputs.signedInText) {
    if (typeof item !== 'string' && item.signedIn === false) continue;
    const text = typeof item === 'string' ? item : item.text;
    memory += text.length;
    if (memory > policy.max_memory_chars) break;
  }

  const shownLink = linkWasShown(address, inputs);
  const leak = matchingLeak(info, inputs, shownLink?.sourceAddress);
  if (leak) return asks('address text matches another signed-in page', leak.raw);

  if (memory > policy.max_memory_chars) {
    if (info.url.username) return memoryReason('the address contains a user name', '주소에 사용자 이름이 있습니다', info.url.username);
    const unusual = badPiece(info);
    if (unusual) return memoryReason('the address contains a long or encoded piece', '주소에 길거나 인코딩된 부분이 있습니다', unusual.raw);
    if (info.url.search) return memoryReason('the address has a query', '주소에 검색 조건이 있습니다', info.url.search);
    if (info.url.hash) return memoryReason('the address has a fragment', '주소에 조각이 있습니다', info.url.hash);
  }

  const exactAddress = addressWasNamed(address, { ...inputs, ...personEvidence(inputs) });
  if (exactAddress || shownLink) return { kind: 'open' };

  const namedSite = inputs.personSites.some((site) => siteNameMatches(site, info.url));

  const searchHost = info.url.hostname.toLocaleLowerCase();
  const isKnownSearch = policy.search_hosts.some((host) => host.toLocaleLowerCase() === searchHost)
    && info.url.search.length > 0
    && info.url.search.length <= policy.max_search_chars;
  const unusual = badPiece(info);
  if (unusual) return asks('the address contains a long or encoded piece', unusual.raw);

  if (isKnownSearch) return { kind: 'open' };

  if (namedSite || personEvidence(inputs).personSites.some((site) => siteNameMatches(site, info.url))) return { kind: 'open' };
  // Nothing was read on a signed-in page yet: a query or a fragment has nothing private to carry («shop.example/cart?item=1»).
  if (memory === 0) return { kind: 'open' };
  if (info.url.search && searchIsKnown(info.url, inputs)) return { kind: 'open' };
  if (info.url.search) return asks('the address has a query', info.url.search);
  if (info.url.hash) return asks('the address has a fragment', info.url.hash);

  return { kind: 'open' };
}
