const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';

/** Resolve the server-side Gemini model without changing the existing default. */
export function getGeminiModel(): string {
  const configuredModel = String(process.env.GEMINI_MODEL || '').trim();
  return configuredModel || DEFAULT_GEMINI_MODEL;
}
