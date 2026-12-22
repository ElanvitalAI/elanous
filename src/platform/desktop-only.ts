/** The desktop app's own source ships with the app, never with the published CLI. Load it through here so a CLI
 * install answers with one plain sentence instead of a module path. Every other failure passes through unchanged. */
export class DesktopAppNeeded extends Error {
  constructor(cause: unknown) {
    super('This works in the Elanous desktop app, not in the command-line install.', { cause });
    this.name = 'DesktopAppNeeded';
  }
}

export async function desktopOnly<T>(load: () => Promise<T>): Promise<T> {
  try { return await load(); }
  catch (error) {
    const { code, message = '', specifier } = (error ?? {}) as { code?: string; message?: string; specifier?: string };
    const missing = code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND' || /^Cannot find module/.test(message);
    // Only the thing that was not found counts. The path after it names who asked, and a desktop file may ask for a missing package.
    // Bun gives the target as `specifier`; Node gives it only as the first quoted name in the message.
    const target = specifier ?? /^Cannot find (?:module|package) '([^']+)'/.exec(message)?.[1] ?? '';
    if (missing && /(?:^|[\\/])apps[\\/]desktop[\\/]src[\\/]/.test(target)) throw new DesktopAppNeeded(error);
    throw error;
  }
}
