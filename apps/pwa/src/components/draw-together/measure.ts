/** The families of the package by their number: a word is measured in the letters it is drawn with. */
const LETTERS: Readonly<Record<number, string>> = { 1: 'Virgil', 2: 'Helvetica', 3: 'Cascadia', 5: 'Excalifont', 6: 'Nunito', 7: 'Lilita One', 8: 'Comic Shanns' };
let paper: CanvasRenderingContext2D | null | undefined;
export const measure = (line: string, size: number, family: number): number => {
  paper ??= document.createElement('canvas').getContext('2d');
  if (!paper) return line.length * size;
  paper.font = `${size}px ${LETTERS[family] ?? 'Excalifont'}, sans-serif`;
  return paper.measureText(line).width;
};
