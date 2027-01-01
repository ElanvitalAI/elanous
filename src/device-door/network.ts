// Which network this computer is on, named by its router: the same 192.168.0.x is found in many houses and cafés, the same router is not.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import type { Network } from './door-switch.js';

const PRIVATE = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/u, ASK_MS = 3_000; // not-policy: two small questions to this very computer
const ask = (program: string, args: readonly string[]): Promise<string> => new Promise((done) => {
  execFile(program, [...args], { timeout: ASK_MS, windowsHide: true }, (error, text) => done(error ? '' : String(text)));
});
/** The hardware address of the router, in one spelling, from what `arp` says; null when it has not answered yet. */
export function routerMark(text: string, router: string): string | null {
  const row = text.split('\n').find((l) => l.replace(/[()]/gu, ' ').split(/\s+/u).includes(router)), mark = row && /\b(?:[0-9a-f]{1,2}[:-]){5}[0-9a-f]{1,2}\b/iu.exec(row)?.[0];
  return mark ? mark.toLowerCase().split(/[:-]/u).map((p) => p.padStart(2, '0')).join(':') : null;
}
/** The way out: the router and this computer's own address towards it. */
export const macRoute = (text: string): { router: string; face: string } | null => { const router = /^\s*gateway:\s*(\S+)/mu.exec(text)?.[1], face = /^\s*interface:\s*(\S+)/mu.exec(text)?.[1]; return router && face ? { router, face } : null; };
export const windowsRoute = (text: string): { router: string; address: string } | null => {
  const rows = [...text.matchAll(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+(?:\.\d+){3})\s+(\d+(?:\.\d+){3})\s+(\d+)/gmu)].sort((a, b) => Number(a[3]) - Number(b[3]));
  return rows[0] ? { router: rows[0][1]!, address: rows[0][2]! } : null;
};

/** Null = no home network here now, or its router cannot be named: then the door stays shut. */
export async function thisNetwork(platform: NodeJS.Platform = process.platform): Promise<Network | null> {
  let router: string | undefined, address: string | undefined, table = '';
  if (platform === 'darwin') {
    const out = macRoute(await ask('/sbin/route', ['-n', 'get', 'default']));
    router = out?.router; address = out ? networkInterfaces()[out.face]?.find((a) => a.family === 'IPv4')?.address : undefined;
    if (router && PRIVATE.test(router)) table = await ask('/usr/sbin/arp', ['-n', router]);
  } else if (platform === 'win32') {
    const system = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\`, out = windowsRoute(await ask(`${system}route.exe`, ['print', '-4', '0.0.0.0']));
    router = out?.router; address = out?.address;
    if (router && PRIVATE.test(router)) table = await ask(`${system}arp.exe`, ['-a', router]);
  }
  const mark = router && address && PRIVATE.test(address) ? routerMark(table, router) : null;
  return mark && address ? { id: createHash('sha256').update(`elanous-network-1 ${mark} ${router}`).digest('hex').slice(0, 16), address } : null;
}
/** Changes when this computer joins, leaves or changes a network. Costs nothing, so it can be looked at often. */
export const networkFaces = (): string => JSON.stringify(Object.entries(networkInterfaces()).map(([n, all]) => [n, all?.filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address)]));
