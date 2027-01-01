import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { EventRuleInput } from './store.js';

export interface ReadyRuleTemplate {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly blank: 'name' | 'place' | 'sentence';
  readonly rule: EventRuleInput;
}

const READY_DIR = join(import.meta.dir, '../../graphs/event-rules/ready');
const SUPPORTED = new Set(['phone', 'place', 'server', 'inside']);

export function readyRuleTemplates(dir = READY_DIR): ReadyRuleTemplate[] {
  return readdirSync(dir).filter((file) => file.endsWith('.yaml')).sort().map((file) => {
    const value = parse(readFileSync(join(dir, file), 'utf8')) as ReadyRuleTemplate;
    return { id: value.id, title: value.title, description: value.description, blank: value.blank, rule: value.rule };
  });
}

export function availableReadyRuleTemplates(dir = READY_DIR): ReadyRuleTemplate[] {
  return readyRuleTemplates(dir).filter((template) => SUPPORTED.has(template.rule.trigger));
}
