import { AiProvider } from '../types/epub';
import { TranslationLanguage, UiLanguage, tr } from './i18n';

export const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  gemini: 'Gemini',
  openai: 'ChatGPT',
  deepseek: 'DeepSeek',
  openrouter: 'OpenRouter',
};

export const DEFAULT_OPENROUTER_MODEL = 'openrouter/free';
export const OPENROUTER_MODEL_PRESETS = [
  { id: 'openrouter/free', label: 'Gratis · selección automática' },
  { id: 'openrouter/auto', label: 'Automático · mejor modelo para la tarea' },
  { id: 'latest/openai', label: 'Último disponible de OpenAI' },
  { id: 'latest/anthropic', label: 'Último disponible de Claude (Anthropic)' },
  { id: 'latest/google', label: 'Último disponible de Gemini (Google)' },
  { id: 'latest/deepseek', label: 'Último disponible de DeepSeek' },
  { id: 'latest/x-ai', label: 'Último disponible de xAI (Grok)' },
  { id: 'latest/meta-llama', label: 'Último disponible de Meta (Llama)' },
  { id: 'latest/mistralai', label: 'Último disponible de Mistral' },
  { id: 'latest/qwen', label: 'Último disponible de Qwen' },
] as const;

interface OpenRouterCatalogModel {
  id?: string;
  name?: string;
  created?: number;
  expiration_date?: string | null;
}

let openRouterCatalogPromise: Promise<OpenRouterCatalogModel[]> | null = null;
let openRouterCatalogLoadedAt = 0;
const OPENROUTER_CATALOG_CACHE_MS = 15 * 60 * 1000;

async function getOpenRouterCatalog(): Promise<OpenRouterCatalogModel[]> {
  if (
    openRouterCatalogPromise &&
    Date.now() - openRouterCatalogLoadedAt < OPENROUTER_CATALOG_CACHE_MS
  ) {
    return openRouterCatalogPromise;
  }

  openRouterCatalogLoadedAt = Date.now();
  const request = (async () => {
    const response = await fetch('https://openrouter.ai/api/v1/models');
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const message = payload?.error?.message || `HTTP ${response.status}`;
      throw new Error(tr('err.aiCatalogFetch', { message }));
    }
    if (!Array.isArray(payload?.data)) {
      throw new Error(tr('err.aiCatalogFormat'));
    }
    return payload.data as OpenRouterCatalogModel[];
  })();
  openRouterCatalogPromise = request;
  request.catch(() => {
    if (openRouterCatalogPromise === request) {
      openRouterCatalogPromise = null;
      openRouterCatalogLoadedAt = 0;
    }
  });
  return request;
}

export async function resolveOpenRouterModel(selection: string): Promise<string> {
  if (!selection.startsWith('latest/')) return selection;

  const provider = selection.slice('latest/'.length);
  const models = (await getOpenRouterCatalog())
    .filter((model) =>
      model.id?.startsWith(`${provider}/`) &&
      (provider !== 'google' || /gemini/i.test(`${model.id} ${model.name || ''}`)) &&
      !model.id.includes(':') &&
      model.created &&
      (!model.expiration_date || Date.parse(model.expiration_date) > Date.now())
    )
    .sort((left, right) => (right.created || 0) - (left.created || 0));
  const latestModel = models[0]?.id;
  if (!latestModel) {
    throw new Error(tr('err.aiNoActiveModels', { provider }));
  }
  return latestModel;
}

const languageNames: Record<TranslationLanguage, string> = {
  es: 'español',
  en: 'English',
  fr: 'French',
  it: 'Italian',
  de: 'German',
  zh: 'Simplified Chinese',
  ko: 'Korean',
  vi: 'Vietnamese',
};

/**
 * Where a text comes from: the book (its title and author, which may tell the AI the work, its characters
 * and its tone) and the sentence it is in (which tells what a word alone means there).
 */
export interface BookContext {
  title?: string;
  creator?: string;
  sentence?: string;
}

/** The lines that tell the AI where the text comes from, to use only when they help. */
function contextLines(text: string, context: BookContext | undefined, language: 'es' | 'ja' | 'en'): string[] {
  if (!context) return [];
  const title = context.title?.trim();
  const creator = context.creator?.trim();
  const sentence = context.sentence?.trim();
  const lines: string[] = [];
  if (language === 'es') {
    if (title) lines.push(`Contexto: el texto es del libro «${title}»${creator ? ` (${creator})` : ''}. Tenlo en cuenta solo si ayuda (personajes, nombres, tono); si no conoces la obra, no inventes nada sobre ella.`);
    if (sentence && sentence !== text.trim()) lines.push(`Frase del libro en la que aparece: ${sentence}`);
  } else if (language === 'ja') {
    if (title) lines.push(`参考：この文は『${title}』${creator ? `（${creator}）` : ''}の一節です。登場人物・名前・文体の理解に役立つときだけ考慮し、作品を知らない場合は推測で情報を作らないでください。`);
    if (sentence && sentence !== text.trim()) lines.push(`この語句が出てくる文：${sentence}`);
  } else {
    if (title) lines.push(`Context: the text is from the book "${title}"${creator ? ` (${creator})` : ''}. Use this only when it helps (characters, names, tone); if you do not know the work, do not invent anything about it.`);
    if (sentence && sentence !== text.trim()) lines.push(`The sentence of the book it appears in: ${sentence}`);
  }
  return lines.length ? [...lines, ''] : [];
}

function translationPrompt(text: string, targetLanguage: TranslationLanguage, context?: BookContext): string {
  const target = languageNames[targetLanguage] || 'English';
  if (targetLanguage === 'es') {
    return [
      'Traduce del japonés al español el texto siguiente.',
      'Devuelve únicamente la traducción, sin explicaciones, notas ni markdown.',
      '',
      ...contextLines(text, context, 'es'),
      'Texto:',
      text,
    ].join('\n');
  }
  return [
    `Translate the following Japanese text to ${target}.`,
    'Return only the translation, without explanations, notes, or markdown.',
    '',
    ...contextLines(text, context, 'en'),
    'Text:',
    text,
  ].join('\n');
}

function explanationPrompt(text: string, targetLanguage: UiLanguage, context?: BookContext): string {
  // With a Japanese interface there is nothing to translate into: the text is
  // paraphrased and explained in plain Japanese, as a monolingual dictionary would.
  if (targetLanguage === 'ja') {
    return [
      '次の日本語の文を、日本語学習者にもわかるやさしい日本語で言い換えてから、解説してください。',
      '最初に言い換えた文を示し、そのあとで全体の意味、文法の構造、大事な活用、重要な語彙を説明してください。',
      'ニュアンス、文体、文化的な背景は、役に立つときだけ補足してください。',
      '難しい漢字を使うときは、読みをひらがなで（ ）に入れてください。ローマ字は使わないでください。',
      '「言い換え」と「解説」の見出しを付け、短い箇条書きでまとめてください。あいまいな点について情報を作り上げないでください。',
      '',
      ...contextLines(text, context, 'ja'),
      '日本語の文:',
      text,
    ].join('\n');
  }
  const target = languageNames[targetLanguage] || 'English';
  if (targetLanguage === 'es') {
    return [
      'Traduce primero el texto japonés al español y, a continuación, explica esa traducción que tú mismo has generado.',
      'Incluye la traducción al principio de la respuesta y después explica el sentido general, las construcciones gramaticales, las conjugaciones importantes y el vocabulario relevante.',
      'Aclara matices, registro o contexto cultural solo cuando sean útiles.',
      'No uses romaji ni transliteres japonés al alfabeto latino en las explicaciones de gramática o vocabulario.',
      'Cuando indiques la lectura o pronunciación de una palabra japonesa, escríbela en hiragana o katakana, según corresponda.',
      'Estructura la respuesta con los apartados «Traducción» y «Explicación», además de viñetas breves. No inventes información si algo es ambiguo.',
      '',
      ...contextLines(text, context, 'es'),
      'Texto japonés:',
      text,
    ].join('\n');
  }
  return [
    `Translate the Japanese text to ${target} first, and then explain the translation you generated in ${target}.`,
    'Include the translation at the beginning of the response and then explain the general meaning, grammatical structures, important conjugations, and relevant vocabulary.',
    'Clarify nuances, register, or cultural context only when useful.',
    'Do not use romaji or transliterate Japanese into the Latin alphabet in grammar or vocabulary explanations.',
    'When indicating the reading or pronunciation of a Japanese word, write it in hiragana or katakana as appropriate.',
    'Structure the response with "Translation" and "Explanation" headings, plus brief bullet points. Do not invent information if something is ambiguous.',
    '',
    ...contextLines(text, context, 'en'),
    'Japanese text:',
    text,
  ].join('\n');
}

interface GeminiModel {
  name?: string;
  supportedGenerationMethods?: string[];
}

const geminiModelCache = new Map<string, string[]>();

async function getGeminiTranslationModels(apiKey: string, refresh = false): Promise<string[]> {
  const cachedModel = geminiModelCache.get(apiKey);
  if (cachedModel && !refresh) return cachedModel;

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
  );
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload?.error?.message || `HTTP ${response.status}`;
    throw new Error(tr('err.aiGeminiModels', { message }));
  }

  const models = (payload?.models || []) as GeminiModel[];
  const usableModels = models
    .filter((model) =>
      model.name &&
      model.supportedGenerationMethods?.includes('generateContent') &&
      !model.name.includes('image') &&
      !model.name.includes('audio') &&
      !model.name.includes('tts') &&
      !model.name.includes('embedding') &&
      !model.name.includes('robotics')
    )
    .map((model) => model.name as string);

  const sortedModels = usableModels
    .sort((a, b) => {
      const score = (name: string) => {
        if (name.includes('3.5') && name.includes('flash-lite')) return 0;
        if (name.includes('flash-lite')) return 1;
        if (name.includes('flash')) return 2;
        if (name.includes('pro')) return 3;
        return 4;
      };
      return score(a) - score(b) || a.localeCompare(b);
    });

  if (sortedModels.length === 0) {
    throw new Error(tr('err.aiGeminiNoModel'));
  }

  geminiModelCache.set(apiKey, sortedModels);
  return sortedModels;
}

async function parseResponse(response: Response): Promise<string> {
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload?.error?.message || payload?.error?.code || `HTTP ${response.status}`;
    throw new Error(tr('err.aiRejected', { message }));
  }
  return String(
    payload?.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || '').join('') ||
    payload?.choices?.[0]?.message?.content ||
    ''
  ).trim();
}

/** A picture sent along with the prompt, for the providers that can see. */
export interface AiImage {
  mimeType: string;
  base64: string;
}

/** The providers whose models read pictures. DeepSeek's chat model does not. */
export const AI_VISION_PROVIDERS: AiProvider[] = ['gemini', 'openai', 'openrouter'];

/** A turn of a conversation with the AI, before the message being sent. */
interface AiTurn {
  role: 'user' | 'assistant';
  text: string;
}

async function generateWithAi(
  provider: AiProvider,
  apiKey: string,
  prompt: string,
  systemMessage: string,
  maxOutputTokens: number,
  openRouterModel = DEFAULT_OPENROUTER_MODEL,
  image?: AiImage,
  earlier: AiTurn[] = [],
): Promise<string> {
  let response: Response | undefined;
  const geminiBody = JSON.stringify({
    contents: [
      ...earlier.map((turn) => ({ role: turn.role === 'assistant' ? 'model' : 'user', parts: [{ text: turn.text }] })),
      {
        role: 'user',
        parts: [
          { text: prompt },
          ...(image ? [{ inline_data: { mime_type: image.mimeType, data: image.base64 } }] : []),
        ],
      },
    ],
    generationConfig: { temperature: 0.2, maxOutputTokens },
  });

  if (provider === 'gemini') {
    let models = await getGeminiTranslationModels(apiKey);
    let lastModelError = '';

    for (const model of models) {
      response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: geminiBody,
        },
      );

      if (response.ok) {
        geminiModelCache.set(apiKey, [model, ...models.filter((candidate) => candidate !== model)]);
        break;
      }

      const errorPayload = await response.json().catch(() => null);
      const errorMessage = String(errorPayload?.error?.message || '');
      lastModelError = errorMessage || `HTTP ${response.status}`;
      const modelUnavailable =
        response.status === 404 ||
        /not available|no longer available|not found|unsupported/i.test(errorMessage);

      if (!modelUnavailable) {
        throw new Error(tr('err.aiRejected', { message: lastModelError }));
      }
    }

    if (!response || !response.ok) {
      // Refresh once because the account's available models can differ from
      // the first list returned by the API.
      models = await getGeminiTranslationModels(apiKey, true);
      for (const model of models) {
        response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: geminiBody,
          },
        );
        if (response.ok) {
          geminiModelCache.set(apiKey, [model, ...models.filter((candidate) => candidate !== model)]);
          break;
        }
        const errorPayload = await response.json().catch(() => null);
        lastModelError = String(errorPayload?.error?.message || `HTTP ${response.status}`);
      }
    }

    if (!response || !response.ok) {
      throw new Error(tr('err.aiRejected', { message: lastModelError }));
    }
  } else {
    const isDeepSeek = provider === 'deepseek';
    const isOpenRouter = provider === 'openrouter';
    response = await fetch(
      isOpenRouter
        ? 'https://openrouter.ai/api/v1/chat/completions'
        : isDeepSeek
          ? 'https://api.deepseek.com/chat/completions'
          : 'https://api.openai.com/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: isOpenRouter
            ? openRouterModel.trim() || DEFAULT_OPENROUTER_MODEL
            : isDeepSeek
              ? 'deepseek-chat'
              : 'gpt-4o-mini',
          messages: [
            { role: 'system', content: systemMessage },
            ...earlier.map((turn) => ({ role: turn.role, content: turn.text })),
            {
              role: 'user',
              content: image
                ? [
                  { type: 'text', text: prompt },
                  { type: 'image_url', image_url: { url: `data:${image.mimeType};base64,${image.base64}` } },
                ]
                : prompt,
            },
          ],
          temperature: 0.2,
          max_tokens: maxOutputTokens,
        }),
      },
    );
  }

  if (!response) throw new Error(tr('err.aiNoResponse'));
  const result = await parseResponse(response);
  if (!result) throw new Error(tr('err.aiNoResponse'));
  return result;
}

export async function translateWithAi(
  provider: AiProvider,
  apiKey: string,
  text: string,
  openRouterModel: string | undefined,
  targetLanguage: TranslationLanguage,
  context?: BookContext,
): Promise<string> {
  const target = languageNames[targetLanguage] || 'English';
  const systemMessage = targetLanguage === 'es'
    ? 'Eres un traductor preciso de japonés a español.'
    : `You are a precise Japanese to ${target} translator.`;
  return generateWithAi(
    provider,
    apiKey,
    translationPrompt(text, targetLanguage, context),
    systemMessage,
    1024,
    openRouterModel,
  );
}

const NO_TEXT_ANSWER = 'NONE';

/**
 * The Japanese text in a picture (a speech bubble, a caption, a sign), as it is written: no translation,
 * no readings. An empty string when the picture has none.
 */
export async function readImageTextWithAi(
  provider: AiProvider,
  apiKey: string,
  image: AiImage,
  openRouterModel: string | undefined,
): Promise<string> {
  const prompt = [
    'Transcribe the Japanese text in this image. It is cut from a page of a manga or an illustrated book: usually a speech bubble or a caption.',
    'Return only the text exactly as written, with no translation, no explanation, no quotation marks and no markdown.',
    'Vertical text is read from top to bottom, and its columns from right to left.',
    'Join the lines of one bubble into one line, without spaces. Put the text of each separate bubble on its own line.',
    'Leave out furigana, the small readings printed beside kanji.',
    `If there is no Japanese text, return exactly: ${NO_TEXT_ANSWER}`,
  ].join('\n');
  const result = await generateWithAi(
    provider,
    apiKey,
    prompt,
    'You transcribe Japanese text from images exactly, character by character.',
    1024,
    openRouterModel,
    image,
  );
  return result.trim() === NO_TEXT_ANSWER ? '' : result.trim();
}

const explanationSystemMessage = (targetLanguage: UiLanguage) => (targetLanguage === 'ja'
  ? 'あなたは、やさしい日本語で正確にわかりやすく説明する日本語の先生です。'
  : targetLanguage === 'es'
    ? 'Eres un profesor experto de japonés que explica en español de forma clara y precisa.'
    : `You are an expert Japanese teacher who explains clearly and accurately in ${languageNames[targetLanguage as TranslationLanguage] || 'English'}.`);

export async function explainWithAi(
  provider: AiProvider,
  apiKey: string,
  text: string,
  openRouterModel: string | undefined,
  targetLanguage: UiLanguage,
  context?: BookContext,
): Promise<string> {
  return generateWithAi(
    provider,
    apiKey,
    explanationPrompt(text, targetLanguage, context),
    explanationSystemMessage(targetLanguage),
    2048,
    openRouterModel,
  );
}

/** A question asked after an explanation, and its answer. */
export interface FollowUp {
  question: string;
  answer: string;
}

/**
 * A question about an explanation, asked with the conversation so far: the text, its explanation and the
 * questions answered before, so that the AI knows what it is asked about.
 */
export async function askAboutExplanationWithAi(
  provider: AiProvider,
  apiKey: string,
  text: string,
  openRouterModel: string | undefined,
  targetLanguage: UiLanguage,
  context: BookContext | undefined,
  explanation: string,
  earlier: FollowUp[],
  question: string,
): Promise<string> {
  const conversation: AiTurn[] = [
    { role: 'user', text: explanationPrompt(text, targetLanguage, context) },
    { role: 'assistant', text: explanation },
    ...earlier.flatMap((turn): AiTurn[] => [{ role: 'user', text: turn.question }, { role: 'assistant', text: turn.answer }]),
  ];
  return generateWithAi(
    provider,
    apiKey,
    question,
    explanationSystemMessage(targetLanguage),
    1536,
    openRouterModel,
    undefined,
    conversation,
  );
}
