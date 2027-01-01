// `elanous phone …` — what the settings page of the desktop app and a person in a terminal use to connect a phone:
// can a phone reach this computer (and if not, what to do), one QR, who is connected, end one.
import limits from '../../graphs/policies/phone-keys.yaml';
import { dropPhoneInvite, endPhone, listPhones, makePhoneInvite, phoneInviteState, type PhoneInfo } from '../auth/phone-keys.js';
import { debug } from '../debug/log.js';

export type PhoneRoad = 'ready' | 'headquarters' | 'not-running' | 'start-again' | 'no-tailscale' | 'tailscale-off' | 'not-shared';

export interface PhoneRoadDeps {
  /** This computer is a headquarters or a company server: a QR on a screen does not open it. */
  headquarters: () => Promise<boolean>;
  port: () => Promise<number | undefined>;
  tailscale: () => Promise<{ installed: boolean; alive: boolean; magicDnsHost?: string; binary?: string }>;
  /** `gate`: on a headquarters the address leads to its gate. */
  shared: (binary: string | undefined, port: number, gate: boolean) => Promise<boolean>;
  visitorDoor: (port: number) => Promise<boolean>;
}

/** This computer is a headquarters or a company server. The list of headquarters computers is not part of the app of a member. */
export async function isHeadquarters(): Promise<boolean> {
  if (process.env.ELANOUS_NEXUS_TAILNET_POLICY) return true;
  const { onHq } = await import('../kit/heavy-offload/live.js');
  try { return onHq(); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

const live: PhoneRoadDeps = {
  headquarters: isHeadquarters,
  port: async () => {
    const { resolveDaemonEndpoint } = await import('../nexus/daemon-endpoint.js');
    try { return Number(new URL(resolveDaemonEndpoint()?.baseUrl ?? '').port) || undefined; } catch { return undefined; }
  },
  tailscale: async () => (await import('../nexus/onboarding/tailscale-probe.js')).probeTailscale(),
  shared: async (binary, port, gate) => {
    const gatePort = gate ? (await import('../nexus/universe-ports.js')).loadNexusPortPolicy().production.tailnet_gate : undefined;
    return (await (await import('./tailscale-serve.js')).inspectTailscaleServeMount({ ...(binary ? { binary } : {}), ...(gatePort ? { gatePort } : {}), port, useSudo: false })) === 'mounted';
  },
  visitorDoor: async (port) => (await import('../nexus/api/visitor-door.js')).visitorDoorAnswers(port),
};

/** One sentence for each road: what is in the way and what to do. */
export const PHONE_ROAD_WORDS: Record<Exclude<PhoneRoad, 'ready'>, string> = {
  headquarters: '이 컴퓨터는 본부 서버라 여기서는 휴대폰을 연결하지 않아요. 본부에 등록된 휴대폰만 `elanous phone link --headquarters` 로 연결해요.',
  'not-running': '엘라누스가 아직 켜지지 않았어요. 엘라누스를 켠 뒤 다시 해 보세요.',
  'start-again': '엘라누스를 한 번 껐다 켠 뒤 다시 해 보세요. 새 버전이 켜져야 휴대폰을 연결할 수 있어요.',
  'no-tailscale': '이 컴퓨터에 Tailscale이 없어요. tailscale.com/download 에서 설치하고 휴대폰과 같은 계정으로 로그인해 주세요.',
  'tailscale-off': '이 컴퓨터의 Tailscale이 꺼져 있어요. Tailscale을 켜고 로그인한 뒤 다시 해 보세요.',
  'not-shared': '휴대폰이 이 컴퓨터에 들어올 길이 아직 없어요. `elanous phone share` 로 내 기기에서 접속을 켜 주세요.',
};

/** Which address a phone can reach, or what is missing. Changes nothing. */
export async function phoneRoad(deps: Partial<PhoneRoadDeps> = {}, opts: { headquarters?: boolean } = {}): Promise<{ road: PhoneRoad; base?: string }> {
  const ask = { ...live, ...deps };
  const here = await ask.headquarters();
  if (here !== !!opts.headquarters) return { road: 'headquarters' };
  const port = await ask.port();
  if (!port) return { road: 'not-running' };
  const tailscale = await ask.tailscale();
  if (!tailscale.installed) return { road: 'no-tailscale' };
  if (!tailscale.alive || !tailscale.magicDnsHost) return { road: 'tailscale-off' };
  // A headquarters keeps its own gate in front; there is no visitor door and nothing to switch on.
  if (!here && !await ask.visitorDoor(port)) return { road: 'start-again' };
  if (!await ask.shared(tailscale.binary, port, here)) return { road: 'not-shared' };
  return { road: 'ready', base: `https://${tailscale.magicDnsHost}:${port}` };
}

/** The link of the QR: a code that works once, never a key. */
export function phoneCodeLink(base: string, invite: { code: string; expiresAt: string }, name: string): string {
  const url = new URL(base), until = String(Math.floor(Date.parse(invite.expiresAt) / 1000));
  return `elanous://connect?${new URLSearchParams({ host: url.hostname, port: url.port || '443', tls: url.protocol === 'https:' ? '1' : '0', code: invite.code, until, name })}`;
}

export type PhoneAnswer =
  | { ok: true; road: PhoneRoad; phones: PhoneInfo[] }
  | { ok: true; id: string; qr: string; link: string; expiresAt: string }
  | { ok: true; state: 'waiting' | 'over' | 'connected'; phone?: PhoneInfo }
  | { ok: true }
  | { ok: false; road: PhoneRoad | 'failed' };

/** One question of the settings page, one answer. The QR goes as a picture; `link` stays with the app itself, which hands it to
 *  the clipboard and never to the page (apps/desktop/src/phone-settings.ts). */
export async function answerPhone(ask: 'status' | 'invite' | 'wait' | 'drop' | 'end' | 'share', id = '', deps: Partial<PhoneRoadDeps> & { dir?: string; share?: () => Promise<boolean> } = {}): Promise<PhoneAnswer> {
  const where = deps.dir ? { dir: deps.dir } : {};
  if (ask === 'status') return { ok: true, road: (await phoneRoad(deps)).road, phones: listPhones(where) };
  if (ask === 'invite') {
    const found = await phoneRoad(deps);
    if (!found.base) return { ok: false, road: found.road };
    const invite = makePhoneInvite(where);
    const { qrPng } = await import('../kit/compute-grant/qr.js');
    const link = phoneCodeLink(found.base, invite, await computerName());
    const { phoneOpenAddress } = await import('../nexus/api/phone-open-page.js');
    return { ok: true, id: invite.id, expiresAt: invite.expiresAt, link: phoneOpenAddress(found.base, link), qr: `data:image/png;base64,${qrPng(link, 8).toString('base64')}` }; // not-policy: points per square of the picture
  }
  if (ask === 'wait') {
    const until = Date.now() + limits.wait_ms;
    for (;;) {
      const now = phoneInviteState(id, where);
      if (now.state !== 'waiting' || Date.now() > until) return { ok: true, ...now };
      await Bun.sleep(limits.wait_look_ms); // wait-reason: the person is pointing the phone at the screen
    }
  }
  if (ask === 'drop') { dropPhoneInvite(id, where); return { ok: true }; }
  if (ask === 'end') {
    if (!endPhone(id, where)) return { ok: false, road: 'failed' };
    await (await import('../web-terminal/phone-shell.js')).endShellsWithoutPhone(where).catch(() => 0);
    return { ok: true };
  }
  if (await (deps.headquarters ?? live.headquarters)()) return { ok: false, road: 'headquarters' };
  return await (deps.share ?? shareNow)() ? { ok: true } : { ok: false, road: 'failed' };
}

export async function computerName(): Promise<string> { return (await import('node:os')).hostname().split('.')[0] ?? ''; }

async function shareNow(): Promise<boolean> {
  const { pwaShareEnable } = await import('./pwa-share.js');
  const { autoServe } = await import('../nexus/onboarding/pwa-share-prompt.js');
  const said = await pwaShareEnable({ serveFn: autoServe, out: { log: () => {}, error: () => {} } });
  debug.log('phone.share', said.exitCode === 0 ? 'on' : 'failed', { exitCode: said.exitCode });
  return said.exitCode === 0;
}
