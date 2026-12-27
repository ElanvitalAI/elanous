import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';

export interface AsideAbilitySpec {
  readonly id: string;
  readonly aside: string;
  readonly ours: string;
  readonly command: string | null;
  readonly scene: string | null;
  readonly partial?: boolean;
  readonly lacks?: string | null;
  readonly goal?: string | null;
}

export interface AsideAbilityPolicy {
  readonly version: number;
  readonly abilities: readonly AsideAbilitySpec[];
}

export interface AsideAbilityRow {
  readonly id: string;
  readonly aside: string;
  readonly ours: string;
  readonly command: string | null;
  readonly scene: string | null;
  readonly demonstrated: 'yes' | 'no';
  readonly status: 'yes' | 'partly' | 'no';
  readonly lacks: string | null;
  readonly goal: string | null;
  readonly reason: string;
}

export const KNOWN_BROWSER_COMMANDS: ReadonlySet<string> = new Set([
  'browser abilities',
  'browser private',
  'browser task',
  'browser open',
  'browser close_tab',
  'browser back',
  'browser forward',
  'browser reload',
  'browser snapshot',
  'browser screenshot',
  'browser click',
  'browser type',
  'browser handoff',
  'browser takeover',
  'browser import_session',
  'browser capture_secret',
  'browser fill_credential',
  'browser fill_otp',
  'browser oauth',
  'browser recall',
  'browser run',
  'browser steps',
  'browser tabs',
  'browser upload',
  'work browser run',
  'work browser fleet',
  'work browser providers',
  'work browser friction',
  'work browser companion',
  'work browser world',
]);

function repoRoot(): string {
  return process.env.ELANOUS_REPO_ROOT?.trim() || resolve(import.meta.dir, '../..');
}

export function loadAsideAbilityPolicy(
  policyPath: string = join(repoRoot(), 'graphs/policies/aside-ability-parity.yaml'),
): AsideAbilityPolicy {
  const raw = parse(readFileSync(policyPath, 'utf8')) as Partial<AsideAbilityPolicy> | null;
  if (!raw || raw.version !== 1 || !Array.isArray(raw.abilities) || raw.abilities.length === 0) {
    throw new Error('Invalid aside-ability policy');
  }
  const seen = new Set<string>();
  const abilities: AsideAbilitySpec[] = raw.abilities.map((entry, idx) => {
    if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) {
      throw new Error(`Invalid aside ability row at index ${idx}: missing id`);
    }
    if (seen.has(entry.id)) {
      throw new Error(`Duplicate aside ability row: ${entry.id}`);
    }
    seen.add(entry.id);
    if (typeof entry.aside !== 'string' || !entry.aside.trim()) {
      throw new Error(`Invalid aside ability row ${entry.id}: missing aside description`);
    }
    if (typeof entry.ours !== 'string' || !entry.ours.trim()) {
      throw new Error(`Invalid aside ability row ${entry.id}: missing ours equivalent`);
    }
    const command = entry.command === null || entry.command === undefined ? null : String(entry.command).trim() || null;
    const scene = entry.scene === null || entry.scene === undefined ? null : String(entry.scene).trim() || null;
    const lacks = entry.lacks === null || entry.lacks === undefined ? null : String(entry.lacks).trim() || null;
    const goal = entry.goal === null || entry.goal === undefined ? null : String(entry.goal).trim() || null;
    return {
      id: entry.id.trim(),
      aside: entry.aside.trim(),
      ours: entry.ours.trim(),
      command,
      scene,
      partial: entry.partial === true,
      lacks,
      goal,
    };
  });
  return { version: 1, abilities };
}

export function readSceneExpectStatus(
  sceneRef: string | null,
  expectRoot: string = join(repoRoot(), 'src/ux-sim/worlds/expect'),
): { readonly green: boolean; readonly reason: string } {
  if (!sceneRef) return { green: false, reason: 'no scene registered' };
  const slash = sceneRef.indexOf('/');
  if (slash <= 0 || slash === sceneRef.length - 1) {
    return { green: false, reason: `invalid scene ref ${sceneRef}` };
  }
  const world = sceneRef.slice(0, slash);
  const id = sceneRef.slice(slash + 1);
  const exactPath = join(expectRoot, world, `${id}.json`);
  const lowerPath = join(expectRoot, world, `${id.toLowerCase()}.json`);
  const filePath = existsSync(exactPath) ? exactPath : existsSync(lowerPath) ? lowerPath : null;
  if (!filePath) {
    return { green: false, reason: `expect file missing for ${sceneRef}` };
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as {
      entries?: Record<string, { expect?: string; reason?: string }>;
    };
    const entries = parsed?.entries;
    if (!entries || typeof entries !== 'object') {
      return { green: false, reason: `expect entry missing for ${sceneRef}` };
    }
    const direct = entries[sceneRef];
    if (direct) {
      if (direct.expect === 'green') return { green: true, reason: direct.reason ?? 'green scene' };
      return { green: false, reason: `scene is ${direct.expect ?? 'unknown'}` };
    }
    const values = Object.values(entries);
    if (values.length === 0) return { green: false, reason: `expect entry missing for ${sceneRef}` };
    const failing = values.find((e) => e?.expect !== 'green');
    if (failing) return { green: false, reason: `scene is ${failing?.expect ?? 'unknown'}` };
    return { green: true, reason: values[0]?.reason ?? 'green scene' };
  } catch (err) {
    return { green: false, reason: `could not read expect file for ${sceneRef}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export function evaluateAsideAbilityTable(opts?: {
  readonly policy?: AsideAbilityPolicy;
  readonly policyPath?: string;
  readonly expectRoot?: string;
  readonly knownCommands?: ReadonlySet<string>;
}): readonly AsideAbilityRow[] {
  const policy = opts?.policy ?? loadAsideAbilityPolicy(opts?.policyPath);
  const known = opts?.knownCommands ?? KNOWN_BROWSER_COMMANDS;
  const rows: AsideAbilityRow[] = [];
  for (const ability of policy.abilities) {
    if (ability.command !== null && !known.has(ability.command)) {
      throw new Error(`Row "${ability.id}" (${ability.aside}) names unknown command "${ability.command}"`);
    }
    const check = readSceneExpectStatus(ability.scene, opts?.expectRoot);
    const hasCommand = ability.command !== null && known.has(ability.command);
    const green = hasCommand && check.green && !ability.lacks;
    const status: 'yes' | 'partly' | 'no' = green
      ? 'yes'
      : ability.lacks && (hasCommand || ability.partial)
        ? 'partly'
        : 'no';
    rows.push({
      id: ability.id,
      aside: ability.aside,
      ours: ability.ours,
      command: ability.command,
      scene: ability.scene,
      demonstrated: green ? 'yes' : 'no',
      status,
      lacks: ability.lacks ?? (status === 'partly' ? check.reason : null),
      goal: ability.goal ?? null,
      reason: hasCommand ? check.reason : ability.lacks ?? 'no command implemented',
    });
  }
  return rows;
}

export function evaluateAsideAbilities(opts?: {
  readonly policyPath?: string;
  readonly expectRoot?: string;
  readonly knownCommands?: ReadonlySet<string>;
}): readonly AsideAbilityRow[] {
  return evaluateAsideAbilityTable({
    policyPath: opts?.policyPath ?? join(policiesDir(), 'aside-abilities.yaml'),
    expectRoot: opts?.expectRoot,
    knownCommands: opts?.knownCommands,
  });
}

const escapeCell = (s: string) => s.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');

export function renderAsideAbilityTable(rows: readonly AsideAbilityRow[]): string {
  const lines = [
    '| Ability | Aside | Ours | Command | Scene | Demonstrated |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const row of rows) {
    const statusText = row.status === 'partly' && row.lacks ? `partly (${row.lacks})` : row.status;
    lines.push(
      `| ${escapeCell(row.id)} | ${escapeCell(row.aside)} | ${escapeCell(row.ours)} | ${row.command ? `\`${escapeCell(row.command)}\`` : 'none'} | ${row.scene ? escapeCell(row.scene) : 'none'} | ${escapeCell(statusText)} |`,
    );
  }
  return lines.join('\n') + '\n';
}
