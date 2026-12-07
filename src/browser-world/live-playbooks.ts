import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BrowserPlaybooks, type PlaybookEvent } from './playbook-coevolve.js';
import { parseWorldPolicy } from './policy.js';

export function liveBrowserPlaybooks(configDir: string) {
  const policy = parseWorldPolicy();
  const playbooks = policy.playbooks;
  if (!playbooks) throw new Error('Browser playbook policy is unavailable.');
  const directory = join(configDir, playbooks.dir);
  return {
    policy,
    service: new BrowserPlaybooks(configDir, policy),
    publish(event: PlaybookEvent) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      appendFileSync(join(directory, 'actor-events.jsonl'), JSON.stringify({ ...event, at: new Date().toISOString() }) + '\n', { mode: 0o600 });
    },
  };
}

export function playbookSite(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.host : null;
  } catch {
    return null;
  }
}
