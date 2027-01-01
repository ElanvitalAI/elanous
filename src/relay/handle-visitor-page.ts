import { createHash } from 'node:crypto';
import { appWindow, appWindowWords, safariAddress } from '../members/app-window.js';
import { enrollmentPolicy } from './enrollment-policy.js';

/** The look of the member page. The policy below allows this one style by its hash and nothing else. */
const STYLE = `:root{--bg:#f5f1e8;--card:#fffdf7;--fg:#191610;--soft:#6b6455;--line:#d9d2c0;--go:#e4572e;--on:#111;color-scheme:light dark}
@media(prefers-color-scheme:dark){:root{--bg:#16140f;--card:#201d17;--fg:#f4efe2;--soft:#b3ab99;--line:#3b362b;--go:#ff7a52}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:var(--bg);color:var(--fg);font:16px/1.6 Pretendard,-apple-system,"Segoe UI","Malgun Gothic",sans-serif;word-break:keep-all}
main{width:100%;max-width:440px;padding:32px 28px;border:1px solid var(--line);border-radius:18px;background:var(--card)}
h1{margin:0;font-size:24px;line-height:1.35;overflow-wrap:anywhere}p,ol{margin:10px 0 0;color:var(--soft)}ol{padding-left:22px}li+li{margin-top:4px}
a{display:block;margin-top:22px;padding:13px 18px;border-radius:12px;background:var(--go);color:var(--on);font-weight:700;text-align:center;text-decoration:none}a:focus-visible,button:focus-visible{outline:3px solid var(--fg);outline-offset:3px}
button,a.soft{display:block;width:100%;margin-top:10px;padding:12px 18px;border:1px solid var(--line);border-radius:12px;background:none;color:var(--fg);font:inherit;font-weight:600;text-align:center;cursor:pointer}aside{margin-top:22px;padding-top:18px;border-top:1px solid var(--line)}aside b{display:block}`;
const STYLE_HASH = createHash('sha256').update(STYLE).digest('base64');
/** Only for a window inside another app: it copies the address of the sign-in page and says how that went. The same text for everybody, allowed by its hash. */
const COPY = `const b=document.querySelector('button'),s=document.querySelector('[role=status]');b.onclick=async()=>{let ok=true;try{await navigator.clipboard.writeText(b.dataset.address)}catch{ok=false}s.textContent=ok?b.dataset.yes:b.dataset.no}`;
const COPY_HASH = createHash('sha256').update(COPY).digest('base64');

/** The same static response is used for every valid bare handle; no member lookup. The words must fit an address nobody has:
 * they never say that a person or an owner is there, and search engines keep it out. `outdated` is part of the address that is asked
 * for, so anybody can see those words at any name; only the way there is decided by a right ticket. */
export function handleVisitorPage(handle: string, language: string | null, outdated = false, userAgent: string | null = null): Response {
  if (!/^[a-z][a-z0-9]{2,19}$/.test(handle)) return new Response(null, { status: 404 });
  const korean = !language || /^\s*ko(?:[-,;]|$)/i.test(language);
  const title = `${handle}.elanous.app`;
  const say = korean ? {
    lead: outdated ? '내 컴퓨터의 엘라누스를 업데이트해 주세요.' : '이 주소에는 공개된 화면이 없어요.',
    yours: outdated ? '컴퓨터는 켜져 있지만, 이렇게 들어오기에는 엘라누스가 예전 버전이에요.' : '내 주소라면 이렇게 해 보세요.',
    steps: outdated ? ['그 컴퓨터에서 엘라누스를 열어요.', '새 버전이 있다고 나오면 업데이트를 눌러요.', '아래 단추를 눌러 다시 로그인해요.']
      : ['내 컴퓨터를 켜거나 잠자기에서 깨워요.', '그 컴퓨터에서 엘라누스를 열고, 업데이트가 있으면 받아요.', '아래 단추를 눌러 로그인해요.'],
    again: '다시 해 보기',
  } : {
    lead: outdated ? 'Please update Elanous on your computer.' : 'There is no public page at this address.',
    yours: outdated ? 'The computer is on, but its version of Elanous is too old for this way in.' : 'If it is yours, try this.',
    steps: outdated ? ['Open Elanous on that computer.', 'When it offers a new version, press update.', 'Press the button below and sign in again.']
      : ['Turn your computer on, or wake it up.', 'Open Elanous on it, and install an update if there is one.', 'Press the button below and sign in.'],
    again: 'Try again',
  };
  const win = appWindow(userAgent ?? ''), to = enrollmentPolicy.signInPageUrl;
  const leave = appWindowWords(korean, win.browser), safari = safariAddress(to, win.browser);
  // In another app's window the person leaves for the real browser before signing in: no finger works there, and the sign-in would stay behind in that app.
  const way = win.inside ? `<aside><b>${leave.title}</b><p>${leave.line}</p>${safari ? `<a href="${safari}">${leave.open}</a>` : ''}<button type="button" data-address="${to}" data-yes="${leave.copied}" data-no="${leave.notCopied}">${leave.copy}</button><p role="status"></p><a class="soft" href="${to}">${leave.here}</a></aside><script>${COPY}</script>`
    : `<a href="${to}">${say.again}</a>`;
  const body = `<!doctype html><html lang="${korean ? 'ko' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${STYLE}</style></head><body><main><h1>${title}</h1><p>${say.lead}</p><p>${say.yours}</p><ol>${say.steps.map((step) => `<li>${step}</li>`).join('')}</ol>${way}</main></body></html>`;
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(body)); controller.close(); } });
  return new Response(stream, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; style-src 'sha256-${STYLE_HASH}';${win.inside ? ` script-src 'sha256-${COPY_HASH}';` : ''} base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex', 'vary': 'Accept-Language, User-Agent' },
  });
}
