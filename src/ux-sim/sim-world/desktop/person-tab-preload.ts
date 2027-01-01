// Runs the shipped preload of a person's tab in a made-up page, as Electron does: before the page's own scripts, from the preferences the
// browser pane gave to the tab. A tab without that preference gets nothing.
import { basename, join } from 'node:path';

const desktop = join(import.meta.dir, '../../../../apps/desktop');

/** `page` is the page's window. `allowed`: may this frame ask for a passkey. `broken`: Electron refuses the page's world. */
export async function runPersonPreload(preferences: Record<string, unknown>, page: any, say: (channel: string) => void,
  { allowed = true, broken = false } = {}): Promise<boolean> {
  if (typeof preferences.preload !== 'string') return false;
  const entry = join(desktop, 'src', basename(preferences.preload).replace(/\.cjs$/, '.ts'));
  const built = await Bun.build({ entrypoints: [entry], target: 'node', format: 'cjs', external: ['electron'] });
  if (!built.success) throw new AggregateError(built.logs, `${basename(entry)} does not build`);
  const electron = {
    ipcRenderer: { send: say },
    contextBridge: { executeInMainWorld: ({ func, args }: { func: () => void; args: unknown[] }) => {
      if (broken) throw new Error('no such world');
      return page.eval(`(${func.toString()})`)(...args);
    } },
  };
  const code = await built.outputs[0]!.text();
  new Function('require', 'document', 'window', code)(() => electron, { featurePolicy: { allowsFeature: () => allowed } }, page);
  return true;
}
