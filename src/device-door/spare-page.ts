import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pageJoinCode, pageLine } from '../../scripts/device-door/page-line.js';

/** Build a standalone copy of the living-room screen. The address is public network routing information, not a device key. */
export async function sparePage(address: string): Promise<string> {
  if (!/^(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::[0-9]{1,5})?$/u.test(address)) throw new Error('Invalid device door address');
  const home = resolve(import.meta.dir, '../../apps/stage-devices/tv/home');
  const asset = (name: string) => readFile(join(home, name), 'utf8');
  const [css, gallery, shown, screen, mine, line, code] = await Promise.all([asset('home.css'), asset('gallery.js'), asset('shown.js'), asset('home.js'), asset('mine.js'), pageLine(), pageJoinCode()]);
  const original = "kind: kind, name: kind === 'lg' ? '거실 화면' : '모니터'";
  if (!mine.includes(original) || !mine.includes('} else { H.cover = cover; H.draw(); }')) throw new Error('The television screen has changed; the spare page cannot be built');
  const client = mine.replace(original, "kind: 'lg', name: '예비 화면'").replace('} else { H.cover = cover; H.draw(); }', `} else { join(${JSON.stringify(address)}); }`);
  const script = (text: string) => `<script>${text.replace(/<\/script/giu, '<\\/script')}</script>`;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=1920"><title>Spare screen</title><style>${css.replace(/@font-face\s*\{[^}]*\}/gu, '').replace(/<\/style/giu, '<\\/style')}</style></head><body><nav></nav><main></main>${script(gallery)}${script(shown)}${script(screen)}${script(line)}${script(code)}${script(client)}</body></html>`;
}
