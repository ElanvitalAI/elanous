import { samePane } from './desktop-work-embed';

/** The pages of the app live under this folder of the site (`basePath` in next.config.ts). `<Link>` and the router add it by themselves; a full load does not. */
const APP = '/app';

/** The whole address of a page of the app: «/bots/detail?id=x» → «/app/bots/detail/?id=x». Pages are files of folders, so the path ends with a slash. */
export function appPage(path: string): string {
  const inApp = path === APP || path.startsWith(`${APP}/`) ? path : `${APP}${path}`;
  return inApp.replace(/^([^?#]*[^/?#])(?=[?#]|$)/u, '$1/');
}

/** Loads a page of the app where this one stands. Without the folder the person is left with the service's bare error text (12-29: a new secretary). */
export function openAppPage(path: string, go: (url: string) => void = (url) => window.location.assign(url)): void {
  go(samePane(appPage(path)));
}
