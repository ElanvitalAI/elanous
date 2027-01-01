// SSH-TERMINAL-ONE-PRESS (CEO 12-28) — a terminal on another computer in one press: the computers of the person's own ssh
// config and tailnet stand in the picker, each with «els» (the sessions that stay there) and «shell».
// Pure: no React, no Node. The daemon reads the two sources (src/nexus/api/ssh-hosts.ts); the page draws and types the line.
import type { DesktopTerminalLauncherStatus } from './desktop-terminal-launchers.js';

export interface SshHost {
  /** The name ssh is called with: an alias of the ssh config, or a tailnet computer's name. */
  readonly name: string;
  readonly source: 'config' | 'tailnet';
  /** The tailnet's word on it · null = not known. */
  readonly online: boolean | null;
}
export type SshKind = 'els' | 'ssh';

/** A name that can never be read as an option or as a piece of shell. */
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/;
export const isSshHostName = (name: string): boolean => HOST_RE.test(name);
/** The same, or with the person's name there in front (`name@server`): what a person may write by hand. */
export const isSshTarget = (target: string): boolean => { const at = target.lastIndexOf('@'); return at < 0 ? isSshHostName(target) : /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/.test(target.slice(0, at)) && isSshHostName(target.slice(at + 1)); };

/** The public half of a key and the name it gets at the server: letters that mean nothing to any shell. */
export interface SshPublicKey { readonly blob: string; readonly label: string }
const LET_IN = /^([^#]+)#(AAAA[A-Za-z0-9+/]{60,80}={0,2})\.([A-Za-z0-9][A-Za-z0-9.-]{0,79})$/;
/** `els:<host>` = els on that computer · `ssh:<host>` = its shell · `ssh:<host>#<public key>.<name>` = let that key in there. Anything else = not an ssh launcher. */
export function sshLauncher(id: string | null | undefined): { readonly kind: SshKind; readonly host: string; readonly letIn?: SshPublicKey } | null {
  const at = /^(els|ssh):(.+)$/.exec(id ?? '');
  if (!at) return null;
  const key = at[1] === 'ssh' ? LET_IN.exec(at[2]!) : null, host = key ? key[1]! : at[2]!;
  return isSshTarget(host) ? { kind: at[1] as SshKind, host, ...(key ? { letIn: { blob: key[2]!, label: key[3]! } } : {}) } : null;
}
export const sshLetInLauncher = (host: string, key: SshPublicKey): string => `ssh:${host}#${key.blob}.${key.label}`;
/** What a kept pane may name: a launcher of the policy or an ssh launcher. */
export const isLauncherId = (id: unknown): id is string => typeof id === 'string' && (/^[a-z][a-z0-9-]*$/.test(id) || isKeptSsh(id));
/** Letting a key in is done once: it is never kept and started again. */
export const isKeptSsh = (id: string): boolean => { const at = sshLauncher(id); return at !== null && !at.letIn; };

/** What els is started with on the other computer. */
export const ELS_THERE = 'exec $SHELL -lc PATH=\\$HOME/.local/share/elanous/bin:\\$PATH\\;els';
/** The command as the person would type it. els starts through the login shell there, not an interactive one:
 *  its start-up files can ask a question («update oh-my-zsh?») and els would never come. No quotes inside: PowerShell 5.1 drops them. */
export function sshCommand(kind: SshKind, host: string): string {
  return kind === 'els' ? `ssh -t ${host} '${ELS_THERE}'` : `ssh ${host}`;
}
/** ssh asks for the password itself; then one line is added to the person's own list of keys there, and nothing else in it changes. The key may open
 *  a way and run a program, no more. Works in any login shell; no quotes inside, and a last line without an end gets one first. */
export function sshLetInCommand(host: string, key: SshPublicKey): string {
  const list = '.ssh/authorized_keys';
  return `ssh -o RemoteCommand=none -o ClearAllForwardings=yes ${host} 'umask 77; mkdir -p .ssh; touch ${list}; tail -c1 ${list} | grep -q . && echo >> ${list}; grep -qF ${key.blob} ${list} || echo restrict,port-forwarding ssh-ed25519 ${key.blob} ${key.label} >> ${list}; echo Elanous goes on by itself now.'`;
}
export const sshLauncherLabel = (kind: SshKind, host: string): string => (kind === 'els' ? `${host} · els` : host);

/** Two launchers a computer, in the shape every other launcher has (no key, nothing to install). */
export function sshLauncherStatuses(hosts: readonly SshHost[]): DesktopTerminalLauncherStatus[] {
  return hosts.filter((host) => isSshHostName(host.name)).flatMap((host) => (['els', 'ssh'] as const).map((kind) => ({
    id: `${kind}:${host.name}`, label: sshLauncherLabel(kind, host.name), command: sshCommand(kind, host.name), key: '', install: '', icon: 'terminal' as const, installed: true,
  })));
}

/** The computers a person can name in their ssh config: exact names only, and not the ones that only serve git. */
export function sshConfigHosts(text: string): { hosts: string[]; includes: string[] } {
  const hosts: string[] = [], includes: string[] = [];
  let block: string[] = [], git = false;
  const close = (): void => { if (!git) hosts.push(...block); block = []; git = false; };
  for (const raw of text.split(/\r?\n/)) {
    const line = /^\s*([A-Za-z]+)(?:\s*=\s*|\s+)(.+?)\s*$/.exec(raw);
    if (!line) continue;
    const key = line[1]!.toLowerCase(), words = (line[2]!.match(/"[^"]*"|\S+/g) ?? []).map((word) => word.replace(/^"|"$/g, ''));
    if (key === 'host' || key === 'match') { close(); if (key === 'host') block = words.filter(isSshHostName); }
    else if (key === 'user' && words[0] === 'git') git = true;
    else if (key === 'include') includes.push(...words);
  }
  close();
  return { hosts: [...new Set(hosts)], includes };
}

/** The tailnet's computers from `tailscale status --json`: no phones, no exit nodes of a VPN seller, not this computer. */
export function tailnetHosts(raw: unknown): { name: string; online: boolean; desk: boolean }[] {
  const peers = raw && typeof raw === 'object' ? (raw as { Peer?: unknown }).Peer : null;
  if (!peers || typeof peers !== 'object') return [];
  return Object.values(peers as Record<string, unknown>).flatMap((value) => {
    const peer = value && typeof value === 'object' ? value as { DNSName?: unknown; OS?: unknown; Online?: unknown } : {};
    const dns = typeof peer.DNSName === 'string' ? peer.DNSName : '';
    const name = dns.split('.')[0] ?? '';
    if (!isSshHostName(name) || /\.mullvad\.ts\.net\.?$/i.test(dns) || /^(ios|android|tvos)$/i.test(String(peer.OS ?? ''))) return [];
    return [{ name, online: peer.Online === true, desk: /^(macos|windows)$/i.test(String(peer.OS ?? '')) }];
  });
}

/** A name with a long number in it was given by a program (servers that come and go), not by a person. */
const MADE_BY_PROGRAM = /\d{6}/;

/** The config's computers in their own order (with the tailnet's word on each), then the tailnet's others that are on. In front of all stand the
 *  computers people sit at (Mac, Windows), at the end the servers a program named: a person looks for a Mac mini, not for one of forty of those. */
export function mergeSshHosts(config: readonly string[], tailnet: readonly { name: string; online: boolean; desk?: boolean }[]): SshHost[] {
  const known = new Map(tailnet.map((peer) => [peer.name.toLowerCase(), peer.online]));
  const named = new Set(config.map((name) => name.toLowerCase()));
  const desks = new Set(tailnet.filter((peer) => peer.desk).map((peer) => peer.name.toLowerCase()));
  const place = (name: string): number => (desks.has(name.toLowerCase()) ? 0 : MADE_BY_PROGRAM.test(name) ? 2 : 1);
  const all: SshHost[] = [
    ...config.map((name) => ({ name, source: 'config' as const, online: known.get(name.toLowerCase()) ?? null })),
    ...tailnet.filter((peer) => peer.online && !named.has(peer.name.toLowerCase())).map((peer) => ({ name: peer.name, source: 'tailnet' as const, online: true })),
  ];
  return all.map((host, i) => ({ host, i })).sort((a, b) => place(a.host.name) - place(b.host.name) || a.i - b.i).map((row) => row.host);
}

/** The picker's rows: computers opened lately first, then the given order; `query` narrows by name. */
export function sshPickerHosts(hosts: readonly SshHost[], recent: readonly string[], query = ''): SshHost[] {
  const lately = [...new Set(recent.flatMap((id) => sshLauncher(id)?.host ?? []))];
  const rank = (host: SshHost): number => { const at = lately.indexOf(host.name); return at < 0 ? lately.length : at; };
  const words = query.trim().toLowerCase();
  return hosts.filter((host) => host.name.toLowerCase().includes(words)).map((host, i) => ({ host, i }))
    .sort((a, b) => rank(a.host) - rank(b.host) || a.i - b.i).map((row) => row.host);
}
