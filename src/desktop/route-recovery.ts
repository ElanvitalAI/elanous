/** Preserve the user's most recent app route while the daemon is unavailable. */
export class RouteRecovery {
  private route: string;

  /** DESKTOP-HOME-FIRST-SCREEN — the window starts on the menu tree's default route (Home); '/app/chat' before it. */
  constructor(initial = '/app/chat') {
    this.route = initial;
  }

  requested(route: string): void {
    this.route = route;
  }

  current(): string {
    return this.route;
  }
}
