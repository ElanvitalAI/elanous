/** CHAT-READS-THE-PAGE-IN-FRONT — only the chat inside the desktop app has a page beside it. */
export function besidePage(message: string, typed: string | undefined, agent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): { besidePage?: { said: number } } {
  return typed && agent.includes('Electron/') && message.endsWith(typed) ? { besidePage: { said: typed.length } } : {};
}
