/** The files a person just picked, copied before the input is emptied: `input.files` is live, so emptying the input empties it too. */
export function takePickedFiles<T>(input: { files: ArrayLike<T> | null; value: string }): T[] {
  const files = Array.from(input.files ?? []);
  input.value = '';
  return files;
}
