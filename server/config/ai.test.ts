import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_GEMINI_MODEL, getGeminiModel } from './ai.ts';

function withGeminiModel(value: string | undefined, run: () => void): void {
  const previous = process.env.GEMINI_MODEL;
  if (value === undefined) delete process.env.GEMINI_MODEL;
  else process.env.GEMINI_MODEL = value;
  try {
    run();
  } finally {
    if (previous === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = previous;
  }
}

test('Gemini model defaults to the project-approved model', () => {
  withGeminiModel(undefined, () => {
    assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-3.8-flash');
    assert.equal(getGeminiModel(), 'gemini-3.8-flash');
  });
});

test('Gemini model honors a trimmed server-side override', () => {
  withGeminiModel('  gemini-3.8-flash  ', () => {
    assert.equal(getGeminiModel(), 'gemini-3.8-flash');
  });
});

test('Gemini model falls back when its environment value is blank', () => {
  withGeminiModel('   ', () => {
    assert.equal(getGeminiModel(), DEFAULT_GEMINI_MODEL);
  });
});
