import { createHash } from 'node:crypto';

/** The look of the member page. The policy below allows this one style by its hash and nothing else. */
const STYLE = `:root{--bg:#f5f1e8;--card:#fffdf7;--fg:#191610;--soft:#6b6455;--line:#d9d2c0;--go:#e4572e;--on:#111;color-scheme:light dark}
@media(prefers-color-scheme:dark){:root{--bg:#16140f;--card:#201d17;--fg:#f4efe2;--soft:#b3ab99;--line:#3b362b;--go:#ff7a52}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:var(--bg);color:var(--fg);font:16px/1.6 Pretendard,-apple-system,"Segoe UI","Malgun Gothic",sans-serif;word-break:keep-all}
main{width:100%;max-width:440px;padding:32px 28px;border:1px solid var(--line);border-radius:18px;background:var(--card)}
h1{margin:0;font-size:24px;line-height:1.35;overflow-wrap:anywhere}p{margin:10px 0 0;color:var(--soft)}
a{display:block;margin-top:22px;padding:13px 18px;border-radius:12px;background:var(--go);color:var(--on);font-weight:700;text-align:center;text-decoration:none}a:focus-visible{outline:3px solid var(--fg);outline-offset:3px}`;
const STYLE_HASH = createHash('sha256').update(STYLE).digest('base64');

/** The same static response is used for every valid bare handle; no member lookup. The words must fit an address nobody has:
 * they never say that a person or an owner is there, and search engines keep it out. */
export function handleVisitorPage(handle: string, language: string | null): Response {
  if (!/^[a-z][a-z0-9]{2,19}$/.test(handle)) return new Response(null, { status: 404 });
  const safe = handle.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  const korean = !language || /^\s*ko(?:[-,;]|$)/i.test(language);
  const title = `${safe}.elanous.app`;
  const message = korean ? '이 주소에는 공개된 화면이 없어요.' : 'There is no public page at this address.';
  const login = korean ? '내 주소라면 로그인' : 'Sign in if this address is yours';
  const off = korean ? '내 주소라면 로그인해서 내 컴퓨터가 켜져 있는지 봐 주세요.' : 'If it is yours, sign in and check that your computer is on.';
  const body = `<!doctype html><html lang="${korean ? 'ko' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${STYLE}</style></head><body><main><h1>${title}</h1><p>${message}</p><p>${off}</p><p><a href="https://elanous.ai/members/">${login}</a></p></main></body></html>`;
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(body)); controller.close(); } });
  return new Response(stream, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex', 'vary': 'Accept-Language' },
  });
}
