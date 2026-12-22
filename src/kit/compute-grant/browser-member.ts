// WIN-OUTBOUND-PULL-WORKER provides the device identity and capability vector.
// An older worker or a closed desktop cannot accept a browser assignment.
export async function browserCapabilities(platform: NodeJS.Platform, capabilities: string[]) {
  const current = capabilities.filter(value => value !== 'body:browser');
  if (platform === 'win32') {
    const { desktopBrowserBridgePresent } = await import('../../tool-runtime/desktop-browser-runtimes.js');
    if (desktopBrowserBridgePresent()) current.push('body:browser');
  }
  return current;
}

export function browserMemberReady(seat: { pool: string; kind?: string; capabilities?: unknown }, ready: boolean) {
  return ready && seat.pool === 'owned' && seat.kind === 'device-ed25519' &&
    Array.isArray(seat.capabilities) && seat.capabilities.includes('os:windows') &&
    seat.capabilities.includes('body:browser');
}
