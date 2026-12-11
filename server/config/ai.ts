export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';

/** Resolve the configured Gemini model at request time, preserving the approved default. */
export function getGeminiModel(): string {
  const configuredModel = process.env.GEMINI_MODEL;
  return typeof configuredModel === 'string' && configuredModel.trim().length > 0
    ? configuredModel.trim()
    : DEFAULT_GEMINI_MODEL;
}
