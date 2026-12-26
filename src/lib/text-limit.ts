export const MAX_OUTPUT_CHARS = 4000;

/** At most `limit` UTF-16 units of the text, one fewer when the limit falls inside an astral character, so the cut never leaves a lone surrogate. */
export function truncate(text: string, limit = MAX_OUTPUT_CHARS): string {
  if (text.length <= limit) return text;
  const end = /[\uD800-\uDBFF]/u.test(text[limit - 1] ?? "") && /[\uDC00-\uDFFF]/u.test(text[limit] ?? "") ? limit - 1 : limit;
  return `${text.slice(0, end)}\n... ${text.length - end} more characters cut`;
}
