// HANDLE-JOOSUNG-PERSONAL-SPACE-1121 (0.4.16 P0) — a member handle's personal space and its official journey.
//
// One handle (e.g. «joosung») owns one personal space:
//   webchat  https://<handle>.<domain>              (the bare handle host the relay pins to the member)
//   apps     https://<app><sep><handle>.<domain>/   (the relay's public app host; parsePublicAppHost is the last word)
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { parsePublicAppHost } from '../relay/relay-server.js';

export interface PersonalSpacePolicy {
  readonly publicDomain: string;
  readonly appSeparator: string;
  readonly handleMin: number;
  readonly handleMax: number;
}

const DEFAULT_POLICY_URL = new URL('../../graphs/policies/member-personal-space.yaml', import.meta.url);

/** Load and validate the personal-space policy. Malformed address settings fail closed. */
export function loadPersonalSpacePolicy(path: string | URL = DEFAULT_POLICY_URL): PersonalSpacePolicy {
  const raw = parseYaml(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
  const fail = (what: string): never => { throw new Error(`member-personal-space policy: ${what}`); };
  if (!raw || typeof raw !== 'object' || raw.version !== 1) fail('version must be 1');
  const space = raw!.space as Record<string, unknown> | undefined;
  if (!space || typeof space !== 'object') fail('space missing');
  const domain = space!.public_domain;
  if (typeof domain !== 'string' || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(domain)) fail('space.public_domain invalid');
  const sep = space!.app_separator;
  if (sep !== '--') fail('space.app_separator must match the relay separator (--)');
  const min = space!.handle_min, max = space!.handle_max;
  if (!Number.isInteger(min) || !Number.isInteger(max) || (min as number) < 1 || (max as number) < (min as number) || (max as number) > 63) fail('space.handle_min/handle_max invalid');
  return Object.freeze({
    publicDomain: domain as string, appSeparator: sep as string, handleMin: min as number, handleMax: max as number,
  });
}

let cachedDefault: PersonalSpacePolicy | undefined;
/** The repository policy, loaded once. */
export function personalSpacePolicy(): PersonalSpacePolicy {
  return (cachedDefault ??= loadPersonalSpacePolicy());
}

export interface PersonalSpace {
  readonly handle: string;
  /** `<handle>.<domain>` */
  readonly host: string;
  /** `https://<handle>.<domain>` — the member's webchat origin. */
  readonly webChatOrigin: string;
  /** `<app><sep><handle>.<domain>`; throws for a name no public app host could carry. */
  appHost(appSlug: string): string;
  /** `https://<app><sep><handle>.<domain>/` */
  appOrigin(appSlug: string): string;
}

/** `<handle>.<domain>` — formatting only, for stored handles (live member pages); same string main built inline. */
export function personalSpaceHost(handle: string, policy: PersonalSpacePolicy = personalSpacePolicy()): string {
  return `${handle}.${policy.publicDomain}`;
}

/** `https://<app><sep><user>.<domain>/` — formatting only, for stored slots (legacy slugs included); same string main built inline. */
export function personalSpaceAppOrigin(userSlug: string, appSlug: string, policy: PersonalSpacePolicy = personalSpacePolicy()): string {
  return `https://${appSlug}${policy.appSeparator}${personalSpaceHost(userSlug, policy)}/`;
}

/** The personal space of one handle. Throws for a handle that cannot be a public address label. */
export function personalSpaceFor(handle: unknown, policy: PersonalSpacePolicy = personalSpacePolicy()): PersonalSpace {
  if (typeof handle !== 'string' || handle.length < policy.handleMin || handle.length > policy.handleMax
    || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(handle) || handle.includes(policy.appSeparator)) {
    throw new Error('personal space: invalid handle');
  }
  const host = personalSpaceHost(handle, policy);
  const appHost = (appSlug: string): string => {
    const value = `${appSlug}${policy.appSeparator}${host}`;
    // The relay's host parser has the last word on whether an app address can be routed at all.
    const parsed = parsePublicAppHost(value, policy.publicDomain);
    if (!parsed || parsed.app !== appSlug || parsed.user !== handle) throw new Error('personal space: app host not routable');
    return value;
  };
  return Object.freeze({ handle, host, webChatOrigin: `https://${host}`, appHost, appOrigin: (appSlug: string) => `https://${appHost(appSlug)}/` });
}
