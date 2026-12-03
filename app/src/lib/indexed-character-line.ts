/**
 * RAG offsets count Unicode scalar values in the file on disk. The editor
 * normalizes line endings to LF, so count both characters of a disk CRLF.
 */
export function indexedCharacterLine(text: string, offset: number, ending: 'lf' | 'crlf' = 'lf'): number {
  let consumed = 0;
  let line = 1;
  for (const character of text) {
    if (consumed >= offset) break;
    consumed += character === '\n' && ending === 'crlf' ? 2 : 1;
    if (character === '\n' && consumed <= offset) line++;
  }
  return line;
}
