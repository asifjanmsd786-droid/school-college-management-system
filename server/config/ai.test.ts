import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_GEMINI_MODEL, getGeminiModel } from './ai.ts';

function withGeminiModel<T>(value: string | undefined, run: () => T): T {
  const previous = process.env.GEMINI_MODEL;
  if (value === undefined) delete process.env.GEMINI_MODEL;
  else process.env.GEMINI_MODEL = value;
  try {
    return run();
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

test('Gemini model uses a configured server-side override after trimming', () => {
  withGeminiModel('  gemini-3.8-flash  ', () => {
    assert.equal(getGeminiModel(), 'gemini-3.8-flash');
  });
});

test('Gemini model falls back when the configured value is blank', () => {
  withGeminiModel('   ', () => {
    assert.equal(getGeminiModel(), DEFAULT_GEMINI_MODEL);
  });
});
