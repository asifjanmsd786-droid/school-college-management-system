export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';

/**
 * Resolve the server-side Gemini model without exposing provider configuration to the client.
 * The default preserves the project's explicitly selected model.
 */
export function getGeminiModel(): string {
  const configuredModel = process.env.GEMINI_MODEL;
  return typeof configuredModel === 'string' && configuredModel.trim().length > 0
    ? configuredModel.trim()
    : DEFAULT_GEMINI_MODEL;
}
