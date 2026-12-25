import {
  auxiliaryTeFormVerbs,
  contractedTeFormVerbs,
  contractedTeRuForms,
  JapaneseMorphologicalToken,
} from './dictionary';
import { isKiSuffix, isPrefixOfNoun, joinPrefix } from './tokenFixes';

const WORD_CHARACTER = /[\p{L}\p{N}]/u;

export interface LocatedToken {
  token: JapaneseMorphologicalToken;
  start: number;
  end: number;
}

export interface MergedToken {
  token: JapaneseMorphologicalToken & {
    joinedSuffix?: boolean;
    joinedConjugation?: boolean;
    joinedTeForm?: boolean;
  };
  start: number;
  end: number;
}

const EXPRESSION_PARTICLES = new Set(['に', 'を', 'が', 'で', 'と']);

/**
 * The dictionary form of the set phrase that may start at a word: a noun, a particle and a verb or
 * adjective (身に着けている → 身に着ける, 気に入った → 気に入る, 目を覚まし → 目を覚ます). Whether it
 * is one is for the dictionary to say.
 */
const expressionAt = (tokens: MergedToken[], index: number): string | null => {
  const [noun, particle, predicate] = tokens.slice(index, index + 3);
  if (!noun || !particle || !predicate) return null;
  if (noun.end !== particle.start || particle.end !== predicate.start) return null;
  if (noun.token.pos !== '名詞' || noun.token.pos_detail_1 === '数') return null;
  if (particle.token.pos !== '助詞' || !EXPRESSION_PARTICLES.has(particle.token.surface_form)) return null;
  if (!['動詞', '形容詞'].includes(predicate.token.pos)) return null;
  const base = predicate.token.basic_form;
  if (!base || base === '*') return null;
  return noun.token.surface_form + particle.token.surface_form + base;
};

/**
 * The adverb a noun and に may make: 無性に, 一緒に. kuromoji reads 無性に as one word in some sentences
 * and as 無性 + に in others (無性に殴りたい). Not when the noun is qualified (彼の先に is "ahead of
 * him", not 先に, "first"), nor with nouns of time or place, whose に keeps its own meaning (前に).
 */
const ADVERB_NOUNS = new Set(['一般', 'サ変接続']);
const QUALIFYING_PARTICLES = new Set(['の', 'が']);

const adverbAt = (tokens: MergedToken[], index: number): string | null => {
  const [noun, particle] = tokens.slice(index, index + 2);
  if (!noun || !particle || noun.end !== particle.start) return null;
  if (noun.token.pos !== '名詞' || !ADVERB_NOUNS.has(noun.token.pos_detail_1 ?? "")) return null;
  if (particle.token.pos !== '助詞' || particle.token.surface_form !== 'に') return null;
  const before = tokens[index - 1];
  if (before?.end === noun.start && before.token.pos === '助詞' && QUALIFYING_PARTICLES.has(before.token.surface_form)) return null;
  return noun.token.surface_form + particle.token.surface_form;
};

/**
 * A word made of a repeated part (畳語): ぽりぽり, ケラケラ, どきどき. kuromoji does not know many of these
 * mimetic words and cuts them into nonsense (ぽりぽり as ぽ + り + ぽ + り, the ぽ of 〜っぽい). The
 * repeated kana from a word on, ending where a word ends, and how many words it takes.
 */
const KANA_RUN = /^[\u3041-\u3096\u30a1-\u30faー]+$/;

const repeatAt = (tokens: MergedToken[], index: number): { form: string; count: number } | null => {
  for (const unit of [2, 3]) {
    let text = '';
    let count = 0;
    for (let at = index; at < tokens.length && text.length < unit * 2; at += 1) {
      if (at > index && tokens[at].start !== tokens[at - 1].end) break;
      text += tokens[at].token.surface_form;
      count += 1;
    }
    const half = text.slice(0, unit);
    if (text.length === unit * 2 && KANA_RUN.test(text) && half[0] !== 'ー' && text === half + half) {
      return { form: text, count };
    }
  }
  return null;
};

/**
 * Words kuromoji does not know, cut into kana that mean nothing (ろくでもない as ろ + く + で + も + ない):
 * the runs of kana words that hold such a stray kana (one kana read as a noun), from a word on, longest
 * first, for the dictionary to say which is a word.
 */
const STRAY_KANA = /^[\u3041-\u3096\u30a1-\u30fa]$/;

const strayRunsAt = (tokens: MergedToken[], index: number): Array<{ form: string; count: number }> => {
  const runs: Array<{ form: string; count: number }> = [];
  let text = '';
  let stray = false;
  for (let at = index; at < tokens.length && at < index + 6; at += 1) {
    if (at > index && tokens[at].start !== tokens[at - 1].end) break;
    const surface = tokens[at].token.surface_form;
    if (!KANA_RUN.test(surface)) break;
    text += surface;
    // A kana read as a common noun (ろ) is a stray piece; ん (の) and other dependent nouns are words.
    stray ||= STRAY_KANA.test(surface) &&
      tokens[at].token.pos === '名詞' &&
      ['一般', '特殊'].includes(tokens[at].token.pos_detail_1 ?? '');
    if (at > index && stray && text.length >= 3) runs.push({ form: text, count: at - index + 1 });
  }
  return runs.reverse();
};

/** Whether a repeated word needs joining or mending: cut into several words, or one read as something else. */
const repeatToMend = (tokens: MergedToken[], index: number) => {
  const repeat = repeatAt(tokens, index);
  if (!repeat) return null;
  return repeat.count > 1 || tokens[index].token.basic_form !== repeat.form ? repeat : null;
};

/** The set phrases the words could make, to ask the dictionary which of them it lists. */
export const expressionCandidates = (tokens: MergedToken[]): string[] =>
  tokens.flatMap((_, index) => [
    expressionAt(tokens, index),
    adverbAt(tokens, index),
    repeatToMend(tokens, index)?.form,
    ...strayRunsAt(tokens, index).map((run) => run.form),
  ].filter((form): form is string => Boolean(form)));

/** Joins into one word each set phrase that the dictionary lists (`known`). */
export const joinExpressions = (tokens: MergedToken[], known: ReadonlySet<string>): MergedToken[] => {
  const joined: MergedToken[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    // ぽりぽり, ケラケラ: one word, an adverb, when the dictionary lists it.
    const repeat = repeatToMend(tokens, index);
    if (repeat && known.has(repeat.form)) {
      const parts = tokens.slice(index, index + repeat.count);
      joined.push({
        start: parts[0].start,
        end: parts[parts.length - 1].end,
        token: {
          ...parts[0].token,
          pos: '副詞',
          pos_detail_1: '一般',
          surface_form: repeat.form,
          reading: parts.every((part) => part.token.reading)
            ? parts.map((part) => part.token.reading).join('')
            : parts[0].token.reading,
          basic_form: repeat.form,
          joinedSuffix: false,
          joinedConjugation: false,
          joinedTeForm: false,
        },
      });
      index += repeat.count - 1;
      continue;
    }
    // ろくでもない: kana pieces that are one word the dictionary lists, the longest.
    const stray = strayRunsAt(tokens, index).find((run) => known.has(run.form));
    if (stray) {
      const parts = tokens.slice(index, index + stray.count);
      const last = parts[parts.length - 1];
      joined.push({
        start: parts[0].start,
        end: last.end,
        token: {
          ...last.token,
          surface_form: stray.form,
          reading: parts.every((part) => part.token.reading)
            ? parts.map((part) => part.token.reading).join('')
            : last.token.reading,
          basic_form: stray.form,
        },
      });
      index += stray.count - 1;
      continue;
    }
    const form = expressionAt(tokens, index);
    if (!form || !known.has(form)) {
      const adverb = adverbAt(tokens, index);
      if (adverb && known.has(adverb)) {
        const [noun, particle] = tokens.slice(index, index + 2);
        joined.push({
          start: noun.start,
          end: particle.end,
          token: {
            ...noun.token,
            pos: '副詞',
            pos_detail_1: '一般',
            surface_form: adverb,
            reading: noun.token.reading && particle.token.reading ? noun.token.reading + particle.token.reading : noun.token.reading,
            basic_form: adverb,
          },
        });
        index += 1;
        continue;
      }
      joined.push(tokens[index]);
      continue;
    }
    const parts = tokens.slice(index, index + 3);
    const predicate = parts[2];
    joined.push({
      start: parts[0].start,
      end: predicate.end,
      token: {
        ...predicate.token,
        surface_form: parts.map((part) => part.token.surface_form).join(''),
        reading: parts.every((part) => part.token.reading)
          ? parts.map((part) => part.token.reading).join('')
          : predicate.token.reading,
        basic_form: form,
      },
    });
    index += 2;
  }
  return joined;
};

/**
 * kuromoji cuts words finer than a reader would: a verb from its endings, a noun from its
 * suffix, 察 from する. This joins the pieces that belong together, so that one tap selects the
 * word the dictionary lists.
 */
export const mergeJapaneseTokens = (locatedTokens: LocatedToken[]): MergedToken[] => {
  const mergedTokens: MergedToken[] = [];
  locatedTokens.forEach(({ token, start, end }) => {
    if (
      !token.surface_form.trim() ||
      token.pos === '記号' ||
      !WORD_CHARACTER.test(token.surface_form)
    ) return;
    const previous = mergedTokens[mergedTokens.length - 1];
    const adjacent = previous?.end === start;
    const previousIsAdjectivalNoun =
      previous?.token.pos === '名詞' &&
      previous.token.pos_detail_1 === '形容動詞語幹';
    // 不安気, 自慢気: the suffix 気 (げ) is cut off as a noun of its own, unlike 不安げ. A verb suffix
    // (れる, られる, させる) is not one: it conjugates the verb, which keeps its base form.
    // A suffix belongs to a word (a noun, a verb, an adjective), never to a particle, an auxiliary or a
    // mark: 頭をぽりぽり is not をぽ (kuromoji reads the ぽ of an unknown ぽりぽり as the suffix of 〜っぽい).
    const isSuffix = (
      token.pos_detail_1 === '接尾' &&
      token.pos !== '動詞' &&
      !['助詞', '助動詞', '記号'].includes(previous?.token.pos || '')
    ) || isKiSuffix(previous?.token, token);
    // 読まれる, 摑まれていた, 食べさせる: the passive and causative endings belong to the verb before them.
    const isVerbSuffix = token.pos === '動詞' &&
      token.pos_detail_1 === '接尾' &&
      previous?.token.pos === '動詞';
    // 大人びた, 汗ばむ: a verb suffix after a noun makes a verb of it (大人びる), like する does.
    const isNounVerb = token.pos === '動詞' &&
      token.pos_detail_1 === '接尾' &&
      previous?.token.pos === '名詞';
    const isAuxiliary = token.pos === '助動詞' &&
      (
        ['動詞', '形容詞', '形容動詞', '助動詞'].includes(previous?.token.pos || '') ||
        previousIsAdjectivalNoun
      );
    const isTeFormConnector = token.pos === '助詞' &&
      token.pos_detail_1 === '接続助詞' &&
      ['て', 'で'].includes(token.surface_form) &&
      previous?.token.pos === '動詞';
    const isTeFormAuxiliary = token.pos === '動詞' &&
      previous?.token.joinedTeForm === true &&
      auxiliaryTeFormVerbs.has(token.basic_form || token.surface_form);
    // 察する, 勉強して: IPADIC reads a する verb as a noun plus する, so 察すれば comes out as
    // 察 + すれ + ば. Joined, it is the one verb the dictionary lists.
    const isSuruVerb = token.pos === '動詞' &&
      token.basic_form === 'する' &&
      previous?.token.pos === '名詞' &&
      previous.token.pos_detail_1 === 'サ変接続' &&
      !previous.token.joinedSuffix;
    // 食べちゃう, 読んどく, 書いてる: the contracted ている, てしまう, ておく.
    const isContractedTeRu = token.pos === '動詞' &&
      token.pos_detail_1 === '非自立' &&
      (contractedTeRuForms.has(token.surface_form) || contractedTeFormVerbs.has(token.basic_form || '')) &&
      previous?.token.pos === '動詞';
    // 終われば, 浸かっていれば, 高ければ: the conditional ば belongs to the form before it.
    const isConditionalBa = token.pos === '助詞' &&
      token.pos_detail_1 === '接続助詞' &&
      token.surface_form === 'ば' &&
      previous?.token.conjugated_form === '仮定形';
    // 鳴っちゃ, 読んじゃ: the contracted ては and では.
    const isContractedTeWa = token.pos === '助詞' &&
      token.pos_detail_1 === '接続助詞' &&
      ['ちゃ', 'じゃ'].includes(token.surface_form) &&
      ['動詞', '形容詞'].includes(previous?.token.pos || '');

    // お金, 不安気: a prefix and the noun it starts are one word (kuromoji cuts 不安気な as 不 + 安気).
    if (adjacent && previous && isPrefixOfNoun(previous.token, token)) {
      previous.token = joinPrefix(previous.token, token);
      previous.end = end;
      return;
    }

    if (adjacent && previous && (
      isSuffix ||
      isVerbSuffix ||
      isNounVerb ||
      isSuruVerb ||
      isAuxiliary ||
      isTeFormConnector ||
      isTeFormAuxiliary ||
      isContractedTeRu ||
      isConditionalBa ||
      isContractedTeWa
    )) {
      const mergedSurface = previous.token.surface_form + token.surface_form;
      previous.token = {
        ...previous.token,
        surface_form: mergedSurface,
        reading: previous.token.reading && token.reading
          ? previous.token.reading + token.reading
          : previous.token.reading || token.reading,
        pos: isSuruVerb || isNounVerb ? '動詞' : previous.token.pos,
        pos_detail_1: isSuruVerb || isNounVerb ? '自立' : previous.token.pos_detail_1,
        basic_form: isSuffix
          ? mergedSurface
          : isSuruVerb
            ? previous.token.surface_form + (token.basic_form || 'する')
            : isNounVerb
              ? previous.token.surface_form + (token.basic_form || '')
              : previous.token.basic_form,
        joinedSuffix: Boolean(previous.token.joinedSuffix || isSuffix),
        joinedConjugation: Boolean(
          previous.token.joinedConjugation ||
          isVerbSuffix ||
          isNounVerb ||
          isSuruVerb ||
          isTeFormAuxiliary ||
          isContractedTeRu ||
          isConditionalBa ||
          isContractedTeWa
        ),
        joinedTeForm: Boolean(
          isTeFormConnector ||
          (previous.token.joinedTeForm && !isTeFormAuxiliary)
        ),
        conjugated_type: token.conjugated_type || previous.token.conjugated_type,
        conjugated_form: token.conjugated_form || previous.token.conjugated_form,
      };
      previous.end = end;
      return;
    }

    mergedTokens.push({
      token: { ...token },
      start,
      end,
    });
  });

  return mergedTokens;
};
