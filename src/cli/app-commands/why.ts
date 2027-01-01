import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { formatDecisionFile, readDecisionFile } from '../../app-rules/decision-file.js';
import { nexusRootDir } from '../../nexus/paths.js';

export function registerWhy(app: Command, appsRoot?: string): void {
  app.command('why <app>').description('Explain the saved app decisions').action((slug: string) => {
    try {
      if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug) || slug.includes('--') || slug.length > 63) throw new Error('Invalid app slug');
      const project = join(appsRoot ?? join(nexusRootDir(), 'apps'), slug);
      if (!statSync(project).isDirectory()) throw new Error('App not found');
      const file = readDecisionFile(project);
      console.log(file ? formatDecisionFile(file) : 'Decided before reasons were kept.');
    } catch (error) {
      console.error((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'App not found' : error instanceof Error ? error.message : 'Could not read app decisions');
      process.exitCode = 1;
    }
  });
}
