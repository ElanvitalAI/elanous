import { test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runFakeMemberWebChatJourney } from './fake-member-webchat-journey.js';

/** Optional E4 visual receipt of actual fixture HTML and the observed synthetic chat reply.
 * The chat rendering below is a fixture, not the production webchat application. */
function captureSyntheticJourney(homeHtml: string, userText: string, reply: string): void {
  const output = process.env.ELANOUS_WEBCHAT_CAPTURE_DIR;
  if (!output) return;
  const chrome = process.env.CHROME_BIN || Bun.which('chromium') ||
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (!existsSync(chrome)) throw new Error(`synthetic screenshot browser missing: ${chrome}`);
  mkdirSync(output, { recursive: true });
  const escape = (value: string) => value.replace(/[&<>"']/g, (char) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
  const pages = [
    ['member-home', homeHtml],
    ['webchat-one-roundtrip', `<!doctype html><html lang="ko"><meta charset="utf-8"><title>합성 웹채팅 1왕복</title><style>body{font:20px system-ui;background:#f3f5fb;color:#17203b;margin:60px auto;max-width:800px}main{background:white;border-radius:18px;padding:36px;box-shadow:0 8px 30px #dce1f0}p{padding:18px;border-radius:12px;background:#e9f0ff}p.reply{background:#e3f5e9}small{color:#607090}</style><main><h1>회원 웹채팅 · 합성 월드</h1><small>회원 홈 → 핸들 호스트 세션 교환 → 채팅 쌍 · 가짜 회원, 운영 화면 아님</small><p>사용자: ${escape(userText)}</p><p class="reply">응답 (실제 합성 API): ${escape(reply.slice(0, 1800))}</p></main></html>`],
  ] as const;
  for (const [name, html] of pages) {
    const file = join(output, `${name}.html`);
    const image = join(output, `${name}.png`);
    writeFileSync(file, html);
    const result = spawnSync(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--disable-javascript', '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND', '--window-size=1280,1200', '--hide-scrollbars', `--user-data-dir=${join(output, `chrome-${name}`)}`, `--screenshot=${image}`, pathToFileURL(file).href], { timeout: 30000, stdio: 'ignore' });
    if (result.status !== 0 || !existsSync(image)) throw new Error(`synthetic screenshot ${name} failed: ${result.status ?? result.error?.message}`);
  }
  writeFileSync(join(output, 'receipt.json'), JSON.stringify({ universe: 'test', fixture: 'fake-member-webchat-journey', home: 'member-home.png', roundtrip: 'webchat-one-roundtrip.png', note: 'Rendered synthetic fixture; not a production app screen' }, null, 2) + '\n');
}

test('fake signup and automatically claimed handle reach the product webchat handoff only after a verified pin', async () => {
  const { html, userText, answer } = await runFakeMemberWebChatJourney();
  captureSyntheticJourney(html, userText, answer);
});
