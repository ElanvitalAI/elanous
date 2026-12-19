import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { preProcessFile } from 'typescript';

test('runner delegates each body to a separate binder with no back edges', () => {
  const binders = ['bind-train-manager', 'bind-dsp', 'bind-rights-turn', 'bind-organ-observe', 'bind-homeostasis', 'run-doctor-binder'];
  const modules = ['run', ...binders, 'binder'];
  for (const name of modules) {
    const source = readFileSync(new URL(`./${name}.ts`, import.meta.url), 'utf8');
    const refs = preProcessFile(source, true, true).importedFiles.map(f => f.fileName);
    const edges = modules.filter(m => refs.includes(`./${m}.js`));
    expect(edges).toEqual(name === 'run' ? [...binders, 'binder'] : name === 'binder' ? [] : ['binder']);
  }
});
