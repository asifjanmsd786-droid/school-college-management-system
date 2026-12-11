import test from 'node:test';
import assert from 'node:assert/strict';
import { getGeminiModel } from './ai.ts';

function withGeminiModel(value: string | undefined, run: () => void): void {
  const previous = process.env.GEMINI_MODEL;
  try {
    if (value === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = value;
    run();
  } finally {
    if (previous === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = previous;
  }
}

test('keeps gemini-3.8-flash as the default model when no setting is supplied', () => {
  withGeminiModel(undefined, () => assert.equal(getGeminiModel(), 'gemini-3.8-flash'));
});

test('uses the configured Gemini model after trimming whitespace', () => {
  withGeminiModel('  gemini-3.8-flash  ', () => assert.equal(getGeminiModel(), 'gemini-3.8-flash'));
});

test('falls back to the supported project default for an empty model setting', () => {
  withGeminiModel('   ', () => assert.equal(getGeminiModel(), 'gemini-3.8-flash'));
});
