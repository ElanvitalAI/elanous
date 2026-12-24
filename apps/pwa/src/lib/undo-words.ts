/** Is the whole sentence one of the words that take the last change back? */
export const isUndo = (text: string) => /^(undo( (it|that))?|back|no|되돌려(\s?(줘|줘요|주세요))?|되돌리기)$/.test(text.trim().toLowerCase().replace(/[.!?。]+$/, ''));
