// DESKTOP-OPEN-SITE-SIDE-BROWSER (대표 12-07 22:2x · minih 0.4.8-dev.0): «apple.com 사이트 열어줘» in the desktop chat went
// down the research route — the answer listed search links («브라우저에서 실제로 열렸는지는 미확인») and the side browser
// never opened. A line that asks to OPEN or SHOW a site is the person's own request to see that page: it skips research
// and the side browser opens beside the chat. The agent's own browser work (a lookup the person did not ask to watch)
// stays unseen (DESKTOP-SIMPLE-MODE) — only this person-asked open reveals the pane.
//
// The verdict is deterministic and narrow: an open/show verb AND a site target (a web address, or a site noun such as
// 사이트·홈페이지·website), and NO lookup verb (찾아·알아봐·검색·search…). «apple 신제품 찾아줘» stays research;
// «config.ts 열어줘» is a file (no web TLD); «3페이지 보여줘» has no site noun.

/** Open/show verbs: Korean stems (열어줘·열어봐·띄워줘·보여줘·들어가줘·접속해줘) and English phrases. */
const OPEN_VERB_KO = /(열어|띄워|보여\s*줘|보여\s*주|보여\s*봐|들어가\s*줘|들어가\s*봐|접속해)/u;
const OPEN_VERB_EN = /\b(open|show\s+me|pull\s+up|go\s+to|visit|navigate\s+to|bring\s+up)\b/i;

/** A lookup verb makes the line a question to research, even when it also says «open». */
const LOOKUP_VERB = /(찾아|알아\s*봐|알아\s*보|조사|검색|요약|정리해|분석|비교|알려\s*줘|뭐야|무엇|\b(search|find|look\s+up|research|summari[sz]e|compare|what|why|how)\b)/iu;

/** Site nouns — a place on the web, not a file or a page number. */
const SITE_NOUN = /(사이트|홈페이지|웹\s*사이트|웹\s*페이지|브라우저|\b(website|homepage|web\s*page|site|browser)\b)/iu;

/** Common web TLDs: «apple.com» is a site, «config.ts» / «notes.md» are files. */
const WEB_TLDS = 'com|net|org|io|ai|dev|app|co|kr|jp|cn|uk|de|fr|us|ca|au|in|gov|edu|me|so|xyz|tv|info|biz|cloud|tech|site|page|gg|ly|to|fm|news|blog|store|shop';
const WEB_ADDRESS = new RegExp(
  String.raw`(?:https?:\/\/\S+|\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+|\b(?:[a-z0-9-]+\.)+(?:${WEB_TLDS})(?![a-z0-9-])(?:\/\S*)?)`,
  'iu',
);

/** True when the person asks to open/show a web page or site (and not to look something up). */
export function isBrowserOpenRequest(text: string | undefined): boolean {
  const line = text?.trim() ?? '';
  if (!line) return false;
  // An explicit browser destination takes precedence over a follow-up lookup on that page.
  if (WEB_ADDRESS.test(line) && /^(?:please\s+)?(?:browse\s+(?:to\s+)?https?:\/\/|(?:open|visit|navigate to)\s+\S+\s+in (?:the |my )?(?:side |desktop )?browser\b|브라우저에서\s+\S+\s*열어)/iu.test(line)) return true;
  if (!(OPEN_VERB_KO.test(line) || OPEN_VERB_EN.test(line))) return false;
  if (LOOKUP_VERB.test(line)) return false;
  return WEB_ADDRESS.test(line) || SITE_NOUN.test(line);
}

/** The site the line names («apple.com 사이트 열어줘» → apple.com), lower-case and without «www.», or undefined
 *  («애플 홈페이지 보여줘» names none). */
export function requestedSiteHost(text: string | undefined): string | undefined {
  const m = (text ?? '').match(WEB_ADDRESS);
  return m ? hostOf(m[0]) : undefined;
}

/** True when `url` is on the site `host` (the same host or a subdomain of it, «www.» ignored). */
export function isOnSite(url: unknown, host: string): boolean {
  if (typeof url !== 'string') return false;
  const h = hostOf(url);
  return h !== undefined && (h === host || h.endsWith(`.${host}`));
}

function hostOf(address: string): string | undefined {
  const trimmed = address.trim().replace(/[.,!?)\]」»]+$/u, '');
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`).hostname.toLowerCase();
    return host.replace(/^www\./, '') || undefined;
  } catch {
    return undefined;
  }
}
