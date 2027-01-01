// A link tapped in Telegram, KakaoTalk or Instagram opens in that app's own window. The phone gives no finger there and keeps no sign-in,
// so the page must say so and lead to the real browser with everything the address carried.
// Every function here stands alone (no import, nothing from outside of it): pages without a bundler write it into their script with toString().

export interface AppWindow {
  /** A window inside another app, as far as its name tells. A window can hide it: then the refused finger says it (`refusalName`). */
  readonly inside: boolean;
  /** The browser to name; null where there is no phone in play. */
  readonly browser: 'Safari' | 'Chrome' | null;
}

/** `home` = started from the home screen (navigator.standalone): it also lacks the browser's name, but the finger works there. */
export function appWindow(userAgent: string, home = false): AppWindow {
  const android = /Android/.test(userAgent), apple = !android && /iPhone|iPad|iPod|Macintosh/.test(userAgent);
  const named = /Telegram|KAKAOTALK|Instagram|FBAN|FBAV|FB_IAB|Line\/|NAVER\(|DaumApps|Twitter|TikTok|musical_ly|Snapchat|LinkedInApp|Slack|WhatsApp/i.test(userAgent);
  const nameless = apple && /AppleWebKit\//.test(userAgent) && !/Safari\//.test(userAgent);
  return { inside: !home && (named || nameless || (android && /; wv\)/.test(userAgent))), browser: android ? 'Chrome' : apple ? 'Safari' : null };
}

/** The error's own name and nothing else of it: letters, short. Safe to show and to write down; the address never is. */
export function refusalName(error: unknown): string {
  const name = error && typeof error === 'object' ? String((error as { name?: unknown }).name ?? '') : '';
  return /^[A-Za-z]{1,40}$/.test(name) ? name : 'unnamed';
}

/** The address of a button that leaves for Safari from inside an app, or null where there is none. Not every app obeys it: «copy» always stands beside it. */
export function safariAddress(address: string, browser: AppWindow['browser']): string | null {
  return browser === 'Safari' && /^https:\/\//.test(address) ? `x-safari-${address}` : null;
}

export interface AppWindowWords { readonly title: string; readonly line: string; readonly open: string; readonly copy: string; readonly copied: string; readonly notCopied: string; readonly here: string; /** After a refused finger in a window that did not tell its name. */ readonly maybe: string }

export function appWindowWords(korean: boolean, browser: AppWindow['browser']): AppWindowWords {
  const safari = browser !== 'Chrome';
  return korean ? {
    title: `이 창에서는 지문이 안 돼요. ${safari ? '사파리로' : '크롬으로'} 열어 주세요.`,
    line: '다른 앱 안에서 열린 창이에요. 주소를 복사해서 브라우저의 주소칸에 붙여 넣어도 돼요.',
    open: safari ? '사파리로 열기' : '크롬으로 열기', copy: '주소 복사',
    copied: '복사했어요. 브라우저의 주소칸에 붙여 넣어 주세요.', notCopied: '복사하지 못했어요. 이 창의 메뉴에서 브라우저로 열어 주세요.', here: '그래도 여기서 해 보기',
    maybe: `다른 앱 안에서 열린 창이면 지문이 안 돼요. 주소를 복사해서 ${safari ? '사파리로' : '크롬으로'} 열어 주세요.`,
  } : {
    title: `Your finger does not work in this window. Please open it in ${safari ? 'Safari' : 'Chrome'}.`,
    line: 'This window belongs to another app. You can also copy the address and paste it into your browser.',
    open: safari ? 'Open in Safari' : 'Open in Chrome', copy: 'Copy the address',
    copied: 'Copied. Paste it into the address bar of your browser.', notCopied: 'Could not copy. Use the menu of this window to open it in your browser.', here: 'Try it here anyway',
    maybe: `Your finger does not work in a window of another app. Copy the address and open it in ${safari ? 'Safari' : 'Chrome'}.`,
  };
}
