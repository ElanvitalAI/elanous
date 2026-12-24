// WEAVE-OWNER-WINDOW — the weave doors this PC's own Elanous window may open: read and save. One list for the app (which requests
// carry its proof) and for the service (which requests that proof opens). Run, Play, freeze, rollback and import are not here.
const ID = '[A-Za-z0-9][A-Za-z0-9._-]*';
const READ = new RegExp(`^/v1/graphs/(?:v2|${ID}/v2|${ID}/v2/history)$`);
const SAVE = new RegExp(`^/v1/graphs/${ID}/v2/(?:check|apply|layout)$`);

export function isDesktopWeaveRoute(method: string | undefined, pathname: string): boolean {
  return method === 'GET' ? READ.test(pathname) : method === 'POST' && SAVE.test(pathname);
}
