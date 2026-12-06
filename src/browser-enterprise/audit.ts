import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import defaults from '../../graphs/policies/browser-enterprise.yaml';
import type { BrowserAuditEvent } from './contract.js';

/** The workspace service supplies a private directory per space. */
export class BrowserAuditLog {
  constructor(private readonly directory: string) {}

  async append(event: BrowserAuditEvent): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await appendFile(join(this.directory, defaults.audit_file), JSON.stringify(event) + '\n', { mode: 0o600 });
  }

  async list(): Promise<BrowserAuditEvent[]> {
    try {
      const content = await readFile(join(this.directory, defaults.audit_file), 'utf8');
      return content.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as BrowserAuditEvent);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
}
