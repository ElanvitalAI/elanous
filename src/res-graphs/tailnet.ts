export type Device = { id: string; hostname: string; name: string; addresses: string[]; connectedToControl?: boolean; tags?: string[] };
export async function tailnet(key: string, request = fetch) {
  const api = async (path: string, method = 'GET', body?: string) => {
    const response = await request('https://api.tailscale.com/api/v2/' + path, {
      method, body, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Basic ' + Buffer.from(key + ':').toString('base64'), 'Content-Type': 'application/json' },
    });
    if (!response.ok) throw Error('Tailscale HTTP ' + response.status);
    return response;
  };
  const devices = async (): Promise<Device[]> => (await (await api('tailnet/-/devices')).json()).devices;
  const lookup = async (host: string) => {
    const matches = (await devices()).filter(d => d.hostname === host || d.name.split('.')[0] === host);
    if (matches.length !== 1 || !matches[0]?.id) throw Error('Ambiguous tailnet identity');
    return matches[0];
  };
  return { devices, lookup, async remove(device: Device) {
    await api('device/' + encodeURIComponent(device.id), 'DELETE');
    if ((await devices()).some(d => d.id === device.id || d.name === device.name)) throw Error('Device or tailnet name remains');
  }, async rename(host: string, name: string) {
    const device = await lookup(host);
    await api('device/' + encodeURIComponent(device.id) + '/name', 'POST', JSON.stringify({ name }));
    if ((await lookup(name)).id !== device.id) throw Error('Name not assigned');
  } };
}

/** A missing device is success on retry; duplicate names remain a hard failure. */
export async function removeTailnetHost(net: Awaited<ReturnType<typeof tailnet>>, host: string) {
  const matches = (await net.devices()).filter(d => d.hostname === host || d.name.split('.')[0] === host);
  if (!matches.length) return;
  if (matches.length !== 1 || !matches[0]?.id) throw Error('Ambiguous tailnet identity');
  await net.remove(matches[0]);
}

export async function liveTailnet() {
  const { getSecretAsync } = await import('../nexus/config/secrets/index.js');
  const { policy } = await import('./machine-lifecycle.js');
  const key = await getSecretAsync(policy.tailnet_secret);
  if (!key) throw Error('Missing device credential');
  return tailnet(key);
}

/** Sweep only tagged, offline devices whose latest fleet row confirms completed spot retirement. */
export async function sweepRetiredSpotDevices(net: Awaited<ReturnType<typeof tailnet>>,
  workers: readonly import('./spot-workers.js').SpotWorker[], tag: string, apply = false) {
  if (!tag.startsWith('tag:')) throw Error('Missing spot ownership tag');
  const latest = new Map(workers.map(w => [w.host, w]));
  const candidates = (await net.devices()).filter(device => {
    const w = latest.get(device.hostname);
    return device.connectedToControl === false && device.tags?.includes(tag) && w && !w.fixed &&
      w.market === 'spot' && w.transport !== 'gateway' && !!w.endedAt &&
      ['retired', 'gone', 'failed'].includes(w.state);
  });
  const removed: string[] = [];
  for (const device of candidates) {
    // Re-read identity and liveness at the deletion boundary, not just at the initial listing.
    const fresh = await net.lookup(device.hostname);
    if (fresh.id !== device.id || fresh.connectedToControl !== false || !fresh.tags?.includes(tag))
      throw Error('Spot device changed during cleanup');
    if (apply) await net.remove(fresh);
    removed.push(device.hostname);
  }
  return { apply, hosts: removed };
}
