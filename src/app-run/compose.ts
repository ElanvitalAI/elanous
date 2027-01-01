import { appValues } from './values.js';
import { appLog } from './log.js';
import { appKeeper } from './keeper.js';
import { appSleep } from './sleep.js';
import type { AppServiceHooks } from '../nexus/apps/app-service-runtime.js';

export function composeHooks(app: string): AppServiceHooks {
  const onOutput = appLog(app);
  const keeper = appKeeper(app);
  const onSleep = appSleep(app);
  return {
    env: () => appValues(app),
    onOutput,
    onExit: (code, signal) => {
      try { keeper?.(code, signal); }
      finally { onSleep?.(code, signal); }
    },
  };
}
