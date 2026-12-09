import { findDictionaryForms, JapaneseMorphologicalToken, tokenizeJapanese } from './dictionary';
import { expressionCandidates, joinExpressions, mergeJapaneseTokens } from './tokenMerging';

export interface TextPiece {
  text: string;
  /** The word's analysis; absent for what lies between words (punctuation, spaces, line breaks). */
  token?: JapaneseMorphologicalToken;
}

/**
 * A text cut into its words as the reader's page analysis cuts a page (set phrases the dictionary lists
 * stay one word), with what lies between them kept, so that the pieces put back together give the text.
 */
export async function splitIntoWords(text: string): Promise<TextPiece[]> {
  if (!text.trim()) return [];
  const morphology = await tokenizeJapanese(text);
  const located: Array<{ token: JapaneseMorphologicalToken; start: number; end: number }> = [];
  let searchFrom = 0;
  for (const token of morphology) {
    const start = text.indexOf(token.surface_form, searchFrom);
    if (start < 0) continue;
    const end = start + token.surface_form.length;
    searchFrom = end;
    located.push({ token, start, end });
  }
  const pieces = mergeJapaneseTokens(located);
  const candidates = expressionCandidates(pieces);
  const expressions = candidates.length
    ? await findDictionaryForms(candidates).catch(() => new Set<string>())
    : new Set<string>();
  const words = joinExpressions(pieces, expressions);

  const result: TextPiece[] = [];
  let at = 0;
  for (const { token, start, end } of words) {
    if (start > at) result.push({ text: text.slice(at, start) });
    const surface = text.slice(start, end);
    result.push(token.pos === '記号' ? { text: surface } : { text: surface, token });
    at = end;
  }
  if (at < text.length) result.push({ text: text.slice(at) });
  return result;
}
