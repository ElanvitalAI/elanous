import { join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { nexusRootDir } from '../nexus/paths.js';
import { QuickTextError, QuickTexts } from '../quick/texts.js';
import { writeClipboardText } from '../clipboard/index.js';

/** The two local hands never forward the shared text to another device. */
export async function quickHand(id: string, text: string): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!text.trim()) return { status: 400, body: { error: 'needs-text' } };
  if (id === 'clipboard.put') {
    const ok = await writeClipboardText(text);
    return ok ? { status: 200, body: { ok: true, id, answers: false } } : { status: 409, body: { error: 'no-clipboard', said: '이 컴퓨터에는 복사할 곳이 없어요' } };
  }
  let store: QuickTexts | undefined;
  try {
    store = new QuickTexts(nexusRootDir(), join(getElanousConfigDir(), 'desktop', 'snippets.json'));
    store.addShared(text);
    return { status: 200, body: { ok: true, id, answers: false } };
  } catch (error) {
    return error instanceof QuickTextError ? { status: 400, body: { error: error.code } } : { status: 503, body: { error: 'unavailable' } };
  } finally { store?.close(); }
}
