import { expect, test } from 'bun:test';
import { takePickedFiles } from './picked-files.js';

/** A file input as the browser has it: one live list that is emptied together with the value. */
function browserInput(names: string[]) {
  const files = [...names];
  return { files, get value() { return files[0] ?? ''; }, set value(next: string) { if (next === '') files.length = 0; } };
}

test('PAVILION-REPLACE-PICTURE · the picked picture survives emptying the input', () => {
  const input = browserInput(['wall.png']);
  expect(takePickedFiles(input)).toEqual(['wall.png']);
  expect(input.files).toHaveLength(0);
});

test('PAVILION-REPLACE-PICTURE · closing the file window without a choice gives nothing', () => {
  expect(takePickedFiles(browserInput([]))).toEqual([]);
  expect(takePickedFiles({ files: null, value: '' })).toEqual([]);
});
