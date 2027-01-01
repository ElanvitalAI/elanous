// ADD-A-SERVER-OVER-SSH — what the app's page and its window say to each other about the working place. The page asks with a plain address
// (`elanous://working-place/<status|here|hq|add|open|end|remove>?name=<a server of the list>`), the window answers with one event. No address, user or token.
export const WORKING_PLACE_URL = 'elanous://working-place/';
export const WORKING_PLACE_EVENT = 'elanous-working-place';
/** apps/pwa/src/lib/terminal-pane-tree.ts listens to it. */
export const TERMINAL_PANES_EVENT = 'elanous:terminal-panes';

export interface WorkingPlaceNews {
  /** null = this computer. */
  readonly current: string | null;
  /** The headquarters of the person's company: `there` = the window shows it, `here` = it can be chosen · null = none for this account. */
  readonly hq?: 'here' | 'there' | null;
  /** `linked` = a connection is there now, whatever is on the screen. */
  readonly places: ReadonlyArray<{ readonly name: string; readonly linked: boolean }>;
}
export function parseWorkingPlaceNews(detail: unknown): WorkingPlaceNews | null {
  const news = detail && typeof detail === 'object' ? detail as { current?: unknown; hq?: unknown; places?: unknown } : null;
  if (!news || !Array.isArray(news.places)) return null;
  const places = (news.places as unknown[]).flatMap((row) => { const { name, linked } = (row ?? {}) as { name?: unknown; linked?: unknown }; return typeof name === 'string' && name ? [{ name, linked: linked === true }] : []; });
  return { current: typeof news.current === 'string' ? news.current : null, hq: news.hq === 'here' || news.hq === 'there' ? news.hq : null, places };
}
export const workingPlaceUrl = (verb: 'status' | 'here' | 'hq' | 'add' | 'open' | 'end' | 'remove', name?: string): string => `${WORKING_PLACE_URL}${verb}${name ? `?name=${encodeURIComponent(name)}` : ''}`;
