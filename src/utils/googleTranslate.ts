/**
 * Translation by Google's public endpoints, without a key. They are not an API Google offers for this,
 * and each limits how often it answers (HTTP 429, "Sorry…"): when one refuses, the other is asked.
 */

/** clients5 (Google Translate's own browser extension): [["translation","ja"]], or older shapes. */
export const parseDictChromeResponse = (data: unknown): string | null => {
  if (!Array.isArray(data) || !data.length) return null;
  const parts = data.map((item) => (typeof item === 'string' ? item : Array.isArray(item) && typeof item[0] === 'string' ? item[0] : ''));
  const text = parts.join('').trim();
  return text || null;
};

/** translate.googleapis.com (gtx): [[["translation","source",…],…],…]. */
export const parseGtxResponse = (data: unknown): string | null => {
  if (!Array.isArray(data) || !Array.isArray(data[0])) return null;
  const text = (data[0] as unknown[])
    .map((segment) => (Array.isArray(segment) && typeof segment[0] === 'string' ? segment[0] : ''))
    .join('')
    .trim();
  return text || null;
};

const ENDPOINTS: Array<{ url: (text: string, target: string) => string; parse: (data: unknown) => string | null }> = [
  {
    url: (text, target) => `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${target}&q=${encodeURIComponent(text)}`,
    parse: parseDictChromeResponse,
  },
  {
    url: (text, target) => `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${target}&dt=t&q=${encodeURIComponent(text)}`,
    parse: parseGtxResponse,
  },
];

/** The text translated into the target language. Throws, saying why, when no endpoint answers. */
export async function translateWithGoogle(text: string, target: string): Promise<string> {
  const failures: string[] = [];
  for (const endpoint of ENDPOINTS) {
    try {
      const response = await fetch(endpoint.url(text, target));
      if (!response.ok) {
        failures.push(`HTTP ${response.status}`);
        continue;
      }
      const translation = endpoint.parse(await response.json());
      if (translation) return translation;
      failures.push('empty');
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  throw new Error(failures.join(', '));
}
