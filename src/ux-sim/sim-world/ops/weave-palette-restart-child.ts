import { join } from 'node:path';
import { readPalette } from './weave-palette-no-hq-kits-1213.js';

const root = process.argv[2];
if (!root) throw new Error('isolated universe root required');
const fresh = await readPalette(join(root, 'fresh'), false);
const hq = await readPalette(join(root, 'hq'), true);
console.log(JSON.stringify({ fresh, hq }));
