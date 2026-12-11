import dotenv from 'dotenv';

dotenv.config();

export function getGeminiConfig() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const model = process.env.GEMINI_MODEL?.trim();
  return {
    enabled: Boolean(apiKey && model),
    apiKey,
    model,
  };
}
