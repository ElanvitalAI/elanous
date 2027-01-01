import type { AppServiceBinding, AppServiceHooks } from '../nexus/apps/app-service-runtime.js';
import { DEFAULT_APP_RUN_POLICY } from './policy.js';
import { noteState } from './state.js';

export function appSleep(_app: string): AppServiceHooks['onExit'] { return undefined; }

export interface IdleAppControllerOptions {
  readonly appSlug: string;
  readonly stateRoot?: string;
  readonly initialService?: AppServiceBinding;
  readonly wake?: () => Promise<AppServiceBinding>;
  readonly stillAuthorized: () => boolean | Promise<boolean>;
  readonly isActive: () => boolean;
  readonly idleTimeoutMs?: number;
  readonly healthPeriodMs?: number;
  readonly onSleep?: (stopped: AppServiceBinding) => void;
  readonly onWake?: (started: AppServiceBinding) => void;
}

export interface IdleAppController {
  current(): AppServiceBinding | undefined;
  sleepState(): { readonly asleep: boolean; readonly since?: number };
  acquire(): Promise<AppServiceBinding>;
  release(): void;
  sleepNow(): Promise<boolean>;
  dispose(): void;
}

/**
 * Manages idle sleep and single-flight wake for a dynamic app service.
 * When idle, the child process is stopped (no running process) and `sleepState`
 * reports `asleep: true`. Concurrent visits arriving while waking share one
 * start promise and all receive the woken service.
 */
export function createIdleAppController(options: IdleAppControllerOptions): IdleAppController {
  const healthPeriodMs = options.healthPeriodMs ?? DEFAULT_APP_RUN_POLICY.sleep?.healthPeriodMs ?? 60_000; // source: graphs/policies/app-run.yaml
  let service = options.initialService;
  let asleepSince: number | undefined = service ? undefined : Date.now();
  let waking: Promise<AppServiceBinding> | undefined;
  let stopping: Promise<void> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = 0;
  let disposed = false;

  const clearIdleTimer = () => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const recordAsleep = (at: number) => {
    if (!options.stateRoot) return;
    noteState(options.stateRoot, options.appSlug, {
      state: 'asleep',
      observedAt: at,
      healthPeriodMs,
      asleepSince: at,
      restartsToday: 0,
    });
  };

  const recordAlive = (at: number) => {
    if (!options.stateRoot) return;
    noteState(options.stateRoot, options.appSlug, {
      state: 'alive',
      observedAt: at,
      healthPeriodMs,
      aliveSince: at,
      restartsToday: 0,
      lastHealth: { ok: true, at },
    });
  };

  const sleepNow = async (): Promise<boolean> => {
    clearIdleTimer();
    if (disposed || inFlight > 0 || waking || !service || !options.wake) return false;
    const running = service;
    service = undefined;
    const now = Date.now();
    asleepSince = now;
    recordAsleep(now);
    options.onSleep?.(running);
    const stopPromise = running.stop().finally(() => {
      if (stopping === stopPromise) stopping = undefined;
    });
    stopping = stopPromise;
    await stopPromise;
    return true;
  };

  const scheduleIdleTimer = () => {
    clearIdleTimer();
    const timeoutMs = options.idleTimeoutMs;
    if (disposed || timeoutMs === undefined || timeoutMs <= 0 || !service || !options.wake || inFlight > 0 || waking) return;
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      void sleepNow().catch(() => {});
    }, timeoutMs);
    idleTimer.unref?.();
  };

  if (service) scheduleIdleTimer();
  else recordAsleep(asleepSince!);

  return {
    current: () => service,
    sleepState: () => service
      ? { asleep: false }
      : { asleep: true, ...(asleepSince !== undefined ? { since: asleepSince } : {}) },
    async acquire(): Promise<AppServiceBinding> {
      clearIdleTimer();
      inFlight += 1;
      try {
        if (disposed || !options.isActive()) throw new Error('Unavailable');
        if (service) return service;
        if (!options.wake) throw new Error('Unavailable');
        if (!waking) {
          waking = (async () => {
            if (stopping) await stopping;
            if (disposed || !options.isActive() || !await options.stillAuthorized()) {
              throw new Error('Unavailable');
            }
            const started = await options.wake!();
            if (disposed || !options.isActive() || !await options.stillAuthorized()) {
              await started.stop().catch(() => {});
              throw new Error('Unavailable');
            }
            service = started;
            asleepSince = undefined;
            recordAlive(Date.now());
            options.onWake?.(started);
            return started;
          })().finally(() => {
            waking = undefined;
          });
        }
        return await waking;
      } catch (error) {
        inFlight = Math.max(0, inFlight - 1);
        if (inFlight === 0) scheduleIdleTimer();
        throw error;
      }
    },
    release(): void {
      inFlight = Math.max(0, inFlight - 1);
      if (inFlight === 0) scheduleIdleTimer();
    },
    sleepNow,
    dispose(): void {
      disposed = true;
      clearIdleTimer();
    },
  };
}
