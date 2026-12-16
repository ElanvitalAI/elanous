/** Fresh environment for scenes and tests. Only explicitly supplied values cross into the fixture. */
export function fakeEnv(overrides: Partial<NodeJS.ProcessEnv> = {}): NodeJS.ProcessEnv {
  return { ...overrides, NODE_ENV: overrides.NODE_ENV ?? 'test' };
}
