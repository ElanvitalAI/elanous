// DESKTOP-ELN-NO-SETUP (대표 12-06 15:5x «왜 물어보나 · 브라우저 때문에 영향받으면 안 됨 · 바로 eln CLI 로 들어가야죠») — a terminal the
// desktop app opened (a desktop pane: the daemon spawns it with this marker) is already inside the app that holds the web
// app. An `eln` started there goes straight to its chat screen: no «Elanous is also running in the background» line, no
// «Choose setup» chooser, no provider menu (the chat's first turn names the next step when nothing is set up yet — the same
// path an els pane takes). A plain terminal keeps the first-run flow as it is.

/** Set to `1` in the shell of every desktop pane (src/desktop-overview/live-panes.ts desktopPaneSpawnEnv). */
export const ENV_DESKTOP_TERMINAL = 'ELANOUS_DESKTOP_TERMINAL';

export function insideDesktopTerminal(env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): boolean {
  return env[ENV_DESKTOP_TERMINAL] === '1';
}
