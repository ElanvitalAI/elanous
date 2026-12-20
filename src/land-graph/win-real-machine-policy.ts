import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';

const source = resolve(import.meta.dir, '../../graphs/policies/land-win-real-machine.yaml');
type Policy = {
  enabled: boolean; carry: 'receipt-carry'; receipt_dir: string; actor: string; public_hosts: string[];
  reason_max: number; windows_paths: string[]; exclude: string[];
};
function stamp(file: string) {
  const stat = statSync(file);
  return [stat.ino, stat.mtimeMs, stat.size].join('/');
}

let cached: { source: string; stamps: Map<string, string>; policy: Policy };
export function winPolicy(file = source): Policy {
  if (cached?.source === file && Array.from(cached.stamps).every(([path, prior]) => stamp(path) === prior)) {
    return cached.policy;
  }
  const stamps = new Map<string, string>();
  function read(path: string) {
    stamps.set(path, stamp(path));
    return parse(readFileSync(path, 'utf8'));
  }
  const { runner_file, scenario_file, ...gate } = read(file);
  function section(key: 'runner' | 'scenario', name: unknown) {
    if (key in gate || typeof name !== 'string' || !/^[\w-]+\.yaml$/.test(name)) {
      throw new Error(`Invalid Windows policy reference: ${key}`);
    }
    const part = read(join(dirname(file), name));
    const value = part?.[key];
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(part).length !== 1) {
      throw new Error(`Expected only ${key} in ${name}`);
    }
    return value;
  }
  const policy = { ...gate, runner: section('runner', runner_file), scenario: section('scenario', scenario_file) };
  if (typeof policy.enabled !== 'boolean' || policy.carry !== 'receipt-carry' ||
      typeof policy.receipt_dir !== 'string' || !/^[\w-]+(?:\/[\w-]+)*$/.test(policy.receipt_dir) || !policy.actor ||
      !Number.isSafeInteger(policy.reason_max) || policy.reason_max <= 0 ||
      ![policy.windows_paths, policy.exclude, policy.public_hosts].every(a =>
        Array.isArray(a) && a.length && a.every(s => typeof s === 'string' && s.length))) {
    throw new Error('land-win-real-machine.yaml');
  }
  cached = { source: file, stamps, policy };
  return policy;
}
