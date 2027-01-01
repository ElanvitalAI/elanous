import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

// Fake only Bookforge's external engine and dependency probe; render() and its staging are shipped code.
const driver = String.raw`
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import render_manuscript as m
root = Path(sys.argv[2])
existing = sys.argv[3] == 'existing'
source = root / ('existing' if existing else 'manuscript.md')
if existing:
    source.mkdir(parents=True)
    (source / 'book.json').write_text('{"title":"Existing"}')
    (source / 'outline.json').write_text('{"chapters":[]}')
else:
    source.write_text('# Chapter\n\nSome text.\n')
calls = []
def run_script(name, project, *args, **kwargs):
    calls.append(name)
    if name == 'scaffold.py':
        (project / 'chapters').mkdir()
        (project / 'book.json').write_text('{"title":"Chapter"}')
    elif name == 'build.py':
        (project / 'draft').mkdir(exist_ok=True)
        (project / 'draft' / 'book.pdf').write_bytes(b'%PDF-draft')
    elif name == 'qc_gate.py':
        report = {'pass': False, 'gates': {'G7-TAIL': {'ok': False, 'tails': [{'page': 7, 'lines': 3}]}, 'G14-A': {'ok': False}}, 'fails': ['G7-TAIL: p7 short tail', 'G14-A: other failure']}
        (project / 'gate-report.json').write_text(json.dumps(report))
        return (1, '')
    return (0, '')
m.check_dependencies = lambda: None
m.run_script = run_script
result = m.render({'manuscript': str(source), 'outDir': str(root / 'output'), 'style': 'business'})
print(json.dumps({'result': result, 'calls': calls}))
`;

export function runTailFixture(root: string, existing: boolean) {
  mkdirSync(root, { recursive: true });
  const renderer = resolve(import.meta.dir, '../../../skills/bookforge');
  const script = join(root, 'driver.py');
  writeFileSync(script, driver);
  const run = spawnSync('python3', [script, renderer, root, existing ? 'existing' : 'new'], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`renderer fixture failed: ${run.stderr}`);
  return JSON.parse(run.stdout) as { result: { ok: boolean; pdf: string | null; pages: number; qc_pass: boolean; gate_report: string | null; why: string }; calls: string[] };
}
