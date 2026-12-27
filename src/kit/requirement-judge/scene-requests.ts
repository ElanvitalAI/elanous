/** Index the sent ledger once per round, including old per-reason request keys. */
export function indexSceneRequests(sent: Readonly<Record<string, string>>) {
  const homes = new Map<string, Set<string>>();
  const requests = new Set<string>();
  const addHome = (id: string, world: string, scene: string) => {
    let refs = homes.get(id);
    if (!refs) homes.set(id, refs = new Set());
    refs.add(`${world}/${scene}`);
  };
  for (const key of Object.keys(sent)) {
    if (key.startsWith('scene-home:')) {
      try { const [id, world, scene] = JSON.parse(key.slice('scene-home:'.length)) as string[]; if (id && world && scene) addHome(id, world, scene); } catch { /* ignore old state */ }
    } else if (key.startsWith('sim-request:')) {
      const suffix = key.slice('sim-request:'.length);
      for (let colon = suffix.indexOf(':'); colon >= 0; colon = suffix.indexOf(':', colon + 1)) requests.add(suffix.slice(0, colon));
    }
  }
  const forCell = (id: string) => homes.get(id) ?? [];
  const hasHome = (id: string, world: string, scene: string) => homes.get(id)?.has(`${world}/${scene}`) ?? false;
  return { forCell, hasHome, requests, addHome };
}
