import type { AppServiceHooks } from '../nexus/apps/app-service-runtime.js';

export function appLog(_app: string): AppServiceHooks['onOutput'] { return undefined; }
