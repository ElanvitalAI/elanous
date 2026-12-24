/** Environment for a local-only object existence probe, never for object reads or fetches. */
export function noLazyFetchEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_NO_LAZY_FETCH: '1' };
}
