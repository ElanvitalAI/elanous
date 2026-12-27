import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { evaluatePregateReceipts } from '../../../commitment/pregate-receipt-dir.js';
import { triageInputs } from '../../../cli/land-graph-cli.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48047',
  title: 'An unrecorded customer-name refusal prevents stale and late GREEN',
  async run(ctx) {
    const head = 'a'.repeat(40), base = 'b'.repeat(40);
    const issues: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) issues.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    for (const mode of ['enumerate', 'retire', 'late'] as const) {
      const home = join(ctx.universeRoot, mode), bin = join(home, 'bin');
      const stateRoot = join(home, 'state'), seatRoot = join(home, 'elanous-hq/seat-state');
      const evidence = join(seatRoot, 'RES/evidence'), greenRoot = join(evidence, 'PREGATE-GREEN');
      const green = join(greenRoot, '7-aaaaaaaaaaaa-minim5');
      mkdirSync(bin, { recursive: true }); mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
      writeFileSync(join(stateRoot, 'land-graph/customer-names.txt'), 'FictionalZorpli\n');
      const fixture = { pr: 7, head, base, host: 'minim5', status: 'GATES_PASS_REVIEW_REQUIRED', security: { status: 'REVIEW_REQUIRED', candidates: [] } };
      writePregateReceipt(green, fixture, fixture);
      const proof = join(home, 'proof.json'), summary = join(home, 'summary.json');
      writeFileSync(proof, readFileSync(join(green, 'receipt.json')));
      writeFileSync(summary, readFileSync(join(green, 'SUMMARY.json')));
      writeFileSync(join(bin, 'gh'), `#!/usr/bin/env python3\nimport json, os\nprint(json.dumps(dict(headRefOid=os.environ['HEAD_SHA'], state='OPEN', title=os.environ['TITLE'])))\n`, { mode: 0o755 });
      writeFileSync(join(bin, 'git'), `#!/usr/bin/env python3\nimport os, sys\na=sys.argv[1:]\nif len(a)>=3 and a[0]=='-C': a=a[2:]\nif a and a[0]=='ls-remote': print(os.environ['HEAD_SHA']+'\\trefs/pull/7/head')\nelif a and a[0] in ('cat-file','diff'): pass\nelse: sys.exit(1)\n`, { mode: 0o755 });
      writeFileSync(join(bin, 'eln'), `#!/bin/sh\nif [ "$4" = "hosts.pregate-placement" ]; then echo '["'"$RES_ADMITTED_HOSTS"'"]'; exit 0; fi\nif [ "$1 $2 $3" = "work cell core-proof" ]; then exit 0; fi\nexit 1\n`, { mode: 0o755 });
      writeFileSync(join(bin, 'sitecustomize.py'), `import os\nfrom pathlib import Path\nm, i, r = Path.mkdir, Path.iterdir, Path.rename\ndef mkdir(self, *a, **kw):\n if os.environ.get('FAIL_MODE') and self.name.startswith('7-aaaaaaaaaaaa-customer-name.'): raise PermissionError(13, 'RED write')\n return m(self,*a,**kw)\ndef iterdir(self):\n if os.environ.get('FAIL_MODE') == 'enumerate' and self.name == 'PREGATE-GREEN': raise PermissionError(13,'GREEN enumeration')\n return i(self)\ndef rename(self, target):\n if os.environ.get('FAIL_MODE') == 'retire' and self.parent.name == 'PREGATE-GREEN': raise PermissionError(13,'GREEN retirement')\n return r(self,target)\nPath.mkdir, Path.iterdir, Path.rename = mkdir, iterdir, rename\n`);
      const env = { ...process.env, HOME: home, ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', RES_ADMITTED_HOSTS: 'minim5', PATH: bin + ':' + process.env.PATH, HEAD_SHA: head, TITLE: 'Fix FictionalZorpli', PYTHONPATH: bin, FAIL_MODE: mode };
      const program = resolve(import.meta.dir, '../../../../seat-state/RES/tools/pregate.py');
      const launch = Bun.spawnSync(['python3', '-B', program, head, '--base', base, '--pr', '7', '--host', 'minim5', '--focused', 'test/fixture.test.ts'], { env });
      const output = launch.stdout.toString().trim();
      let summaryOut: Record<string, unknown> = {};
      try { summaryOut = JSON.parse(output.split('\n').at(-1) ?? ''); } catch { /* no summary */ }
      check(`U1-${mode}-launcher`, [1, 'RED', false], [launch.exitCode, summaryOut.status ?? null, summaryOut.redRecorded ?? null]);
      if (mode === 'late') {
        const source = `import importlib.util,json,sys\np=sys.argv[1]; spec=importlib.util.spec_from_file_location('pregate',p); mod=importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)\nf=json.load(open(sys.argv[2])); print(json.dumps(mod.sync_lane_receipt(f,7,${JSON.stringify(head)},'minim5',proof=__import__('pathlib').Path(sys.argv[3]),attempts=1),default=str))\n`;
        const worker = Bun.spawnSync(['python3', '-B', '-c', source, program, summary, proof], { env: { ...env, FAIL_MODE: '' } });
        let result: unknown[] = [];
        try { result = JSON.parse(worker.stdout.toString().trim().split('\n').at(-1) ?? ''); } catch { /* report below */ }
        check('C1-late-worker', false, result[0] ?? `exit ${worker.exitCode}`);
      }
      const pr: PrInfo = { number: 7, head, base: 'main', draft: false, state: 'OPEN', title: 'Fix FictionalZorpli', author: 'OP', files: [], labels: [] };
      const watch = await evaluatePregateReceipts({ dir: greenRoot, pr: 7, head });
      const { inputs } = await triageInputs({ stateRoot, listPrs: async () => [pr] }, { seatRoot, cellOf: () => null });
      const queue = fileQueueStore(join(home, 'train.queue'));
      const current = { state: 'OPEN', head, draft: false, roundCap: false };
      await createGreenIntake({ dir: greenRoot, queue, ledgerFile: join(home, 'train.jsonl'), ledger: () => {}, facts: async () => new Map([[7, current]]), readCurrent: () => current }, { cap: 2, tickMs: 1000, windowMs: 86400000 }).sweep();
      check(`C1-${mode}-waiter`, false, watch.met);
      check(`E1-${mode}-triage`, null, inputs[0]?.green ?? null);
      check(`U1-${mode}-intake`, '', queue.snapshot());
    }
    return issues.length ? { ok: false, reason: issues.join('\u2028'), diff: issues.join('\u2028') } : { ok: true };
  },
}];
