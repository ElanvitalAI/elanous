import { chmodSync, lstatSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { liveGateDomain, remoteHandWrapper, type RemoteHandPlatform } from './index.js';

type Result = { changed: boolean; reason: string };
const skip = (reason: string): Result => ({ changed: false, reason });
const revision = (text: string) => /^# hq-wrapper-rev: [a-f0-9]+$/m.exec(text)?.[0];

function parse(text: string) {
  if (!text.startsWith('#!/usr/bin/env bash\n') || !/^# REMOTE-HAND-TABS · HQ-FOLLOWS-LEASE — written by the hand door /m.test(text)
      || !text.includes('"$REAL" hq lease status --json')) return null;
  const seats = [...text.matchAll(/^SEAT=(.*)$/gm)];
  const gates = [...text.matchAll(/^GATE_DOMAIN=(.*)$/gm)];
  const makers = [...text.matchAll(/else printf '%s' (\S+); fi/g)];
  const roots = [...text.matchAll(/mkdir -p (\/[\w./-]+)\/\$SEAT && cd \1\/\$SEAT /g)];
  if (seats.length !== 1 || makers.length !== 1 || roots.length !== 1 || gates.length > 1
      || text.includes('gate_try()') !== !!gates.length) return null;
  return { seat: seats[0]![1]!, maker: makers[0]![1]!, root: roots[0]![1]!, gateDomain: gates[0]?.[1] };
}

function replace(path: string, text: string) {
  const tmp = path + '.' + randomUUID();
  writeFileSync(tmp, text, { flag: 'wx', mode: 0o700 });
  try { chmodSync(tmp, 0o755); renameSync(tmp, path); }
  catch (error) { unlinkSync(tmp); throw error; }
}

export function refreshHandWrapper(path: string, opts: { platform?: RemoteHandPlatform; domain?: typeof liveGateDomain } = {}): Result {
  try {
    const dir = dirname(path);
    if (!lstatSync(dir).isDirectory() || !lstatSync(path).isFile()) return skip('not a regular wrapper');
    const old = readFileSync(path, 'utf8');
    const facts = parse(old);
    if (!facts) return skip('foreign or unparseable wrapper');
    const { seat, maker, root, gateDomain } = facts;
    if (basename(dir) === '.hq-bin' && basename(dirname(dir)) !== seat) return skip('seat mismatch');
    const platform = opts.platform ?? process.platform;
    if (platform !== 'linux' && platform !== 'darwin') return skip('unsupported platform');
    const domain = gateDomain || (opts.domain ?? liveGateDomain)();
    const next = remoteHandWrapper(maker, seat, root, { platform, ...(domain ? { gateDomain: domain } : {}) });
    if (revision(old) === revision(next)) return skip('current');
    const sibling = join(dir, 'elanous');
    const copy = lstatSync(sibling, { throwIfNoEntry: false });
    if (copy && (!copy.isFile() || ![old, next].includes(readFileSync(sibling, 'utf8')))) return skip('foreign sibling');
    replace(join(dir, '.eln.prev'), old);
    if (copy) replace(sibling, next);
    replace(path, next);
    return { changed: true, reason: 'updated' };
  } catch (error) { return skip(error instanceof Error ? error.message : String(error)); }
}

export function refreshHandWrappers(root: string) {
  return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).flatMap(({ name: seat }) => {
    const file = join(root, seat, '.hq-bin', 'eln');
    try { if (!lstatSync(file, { throwIfNoEntry: false })) return []; }
    catch { return [{ seat, ...skip('cannot inspect wrapper') }]; }
    return [{ seat, ...refreshHandWrapper(file) }];
  });
}
