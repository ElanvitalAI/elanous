import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

const policy = parse(readFileSync(resolve(import.meta.dir, '../../policies/weave-old-form-carry.yaml'), 'utf8')) as {
  readerGraphFields: string[];
  nonGraphs: string[];
};
export const oldFormCarryPolicy = policy;
