import type { AppServiceHooks } from '../nexus/apps/app-service-runtime.js';

export function appKeeper(_app: string): AppServiceHooks['onExit'] { return undefined; }
