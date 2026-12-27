import { mock } from 'bun:test';
import * as liaison from '../../../kit/liaison/index.js';

const original = liaison.loadLiaisonMap();
if (!original) throw new Error('liaison map unavailable');
const root = process.argv[2];
if (!root) throw new Error('fixture root required');
const actors = new Map(original.actors);
const events = [...original.events];
const fixture: liaison.LiaisonMap = { ...original, actors, events };
mock.module('../../../kit/liaison/index.js', () => ({ ...liaison, loadLiaisonMap: () => fixture }));
const { checkFaultsWithFixture } = await import('./COREFIX-49682.js');
console.log(JSON.stringify(checkFaultsWithFixture(root, actors, events)));
