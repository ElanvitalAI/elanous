import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { home } from './depth.js';
import { rosterNode } from './roster.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { simCellContract } from '../../ux-sim/sim-world/fleet/cell-contract.js';

const version = '9.9.23';
const line = { working: version, scheduled: [] as string[] };
const kpi = 'SUPPLY placeable_roster_depth=0/40';

test('zero progress reports collected and authoring errors with KPI context', async () => {
  const root = mkdtempSync(join(tmpdir(), 'roster-why-'));
  try {
    mkdirSync(home(root), {recursive:true});
    writeFileSync(join(home(root), 'tick.json'), JSON.stringify({at:new Date().toISOString(),version,run:'test',placeable:0,main:0,kpi}));
    const outputs:any = {measure:{version,run:'test',need:40},collect:{rows:[],errors:['backlog read failed']},author:{rows:[],error:'author timed out'},lint:{rows:[],unfilled:[]}};
    const result = await rosterNode({input:{vars:{stateRoot:root}},nodeInput:{operation:'add'},outputs},line);
    expect(result.outcome).toBe('fail');
    expect(result.why).toContain('backlog read failed');
    expect(result.why).toContain('author timed out');
    expect(result.why).toContain(kpi);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('invalid contract is rejected with validation reason in failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'roster-lint-'));
  try {
    mkdirSync(home(root), {recursive:true});
    writeFileSync(join(home(root), 'tick.json'), JSON.stringify({at:new Date().toISOString(),version,run:'test',placeable:0,main:0,kpi}));
    const rows = [{cell:{id:'BAD',title:'Bad',contract:{contract:'wrong'}},source:'test'}];
    const outputs:any = {measure:{version,run:'test',need:40},collect:{rows,errors:[]},author:{rows},lint:{rows:[],unfilled:[]}};
    outputs.lint = await rosterNode({input:{vars:{stateRoot:root}},nodeInput:{operation:'lint'},outputs},line);
    const result = await rosterNode({input:{vars:{stateRoot:root}},nodeInput:{operation:'add'},outputs},line);
    expect(result.outcome).toBe('fail');
    expect(result.why).toContain('1 candidate(s) rejected by lint');
    expect(result.why).toContain('BAD');
    expect(result.why).toContain('Expected contract: goal-contract@1');
    expect(result.why).toContain(kpi);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('zero eligible candidates is distinct from rejected candidates', async () => {
  const root = mkdtempSync(join(tmpdir(), 'roster-empty-'));
  try {
    mkdirSync(home(root), {recursive:true});
    writeFileSync(join(home(root), 'tick.json'), JSON.stringify({at:new Date().toISOString(),version,run:'test',placeable:0,main:0,kpi}));
    const outputs:any = {measure:{version,run:'test',need:40},collect:{rows:[],errors:[]},author:{rows:[]},lint:{rows:[],unfilled:[]}};
    const result = await rosterNode({input:{vars:{stateRoot:root}},nodeInput:{operation:'add'},outputs},line);
    expect(result.outcome).toBe('fail');
    expect(result.why).toContain('No eligible candidates');
    expect(result.why).toContain(kpi);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('incomplete and mismatched contracts name the specific rejection', async () => {
  const root = mkdtempSync(join(tmpdir(), 'roster-contract-'));
  try {
    mkdirSync(home(root), {recursive:true});
    writeFileSync(join(home(root), 'tick.json'), JSON.stringify({at:new Date().toISOString(),version,run:'test',placeable:0,main:0,kpi}));
    const incomplete = {...simCellContract('INCOMPLETE'), sim:undefined, universe:undefined};
    const mismatch = {...simCellContract('WRONG'), goal:'OTHER'};
    const rows = [{cell:{id:'INCOMPLETE',title:'Missing',contract:incomplete},source:'fixture'}, {cell:{id:'WRONG',title:'Wrong goal',contract:mismatch},source:'fixture'}];
    const outputs:any = {measure:{version,run:'test',need:40},collect:{rows,errors:[]},author:{rows},lint:{rows:[],unfilled:[]}};
    outputs.lint = await rosterNode({input:{vars:{stateRoot:root}},nodeInput:{operation:'lint'},outputs},line);
    const result = await rosterNode({input:{vars:{stateRoot:root}},nodeInput:{operation:'add'},outputs},line);
    expect(result.outcome).toBe('fail');
    expect(result.why).toContain('INCOMPLETE: contract missing sim, universe');
    expect(result.why).toContain('WRONG: contract goal OTHER does not match cell id');
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('add validation and move failures are included in why', async () => {
  const root = mkdtempSync(join(tmpdir(), 'roster-add-move-'));
  const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  try {
    mkdirSync(home(root), {recursive:true});
    writeFileSync(join(home(root), 'tick.json'), JSON.stringify({at:new Date().toISOString(),version,run:'test',placeable:0,main:0,kpi}));
    const rows:any[] = [
      {cell:{id:'ADD-BAD',title:'Bad priority',priority:'P9',contract:simCellContract('ADD-BAD')},source:'fixture'},
      {cell:{id:'MISSING-MOVE',title:'Missing source',contract:simCellContract('MISSING-MOVE')},source:'fixture',from:'9.9.24'},
    ];
    const outputs:any = {measure:{version,run:'test',need:40},collect:{rows,errors:[]},author:{rows},lint:{rows,unfilled:[]}};
    const result = await rosterNode({input:{vars:{stateRoot:root}},nodeInput:{operation:'add'},outputs},line);
    expect(result.outcome).toBe('fail');
    expect(result.why).toContain('P9');
    expect(result.why).toContain('MISSING-MOVE');
    expect(result.why).toContain(kpi);
  } finally {
    if (previous) setElanousConfigDir(previous,source); else resetElanousConfigDir();
    rmSync(root,{recursive:true,force:true});
  }
});
