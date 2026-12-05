import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'dotenv';
import { parseEnv } from './env';

const base = { DATABASE_URL: 'postgresql://x', LLM_PROVIDER: 'fake', EMBEDDING_PROVIDER: 'fake' };

describe('parseEnv', () => {
  it('applies defaults when only the required values are present', () => {
    const env = parseEnv(base);
    expect(env.PORT).toBe(4000);
    expect(env.ANSWER_MODEL).toBe('claude-opus-5-5');
    expect(env.FINAL_TOP_K).toBe(8);
    expect(env.RERANK_ENABLED).toBe(false);
  });

  it('accepts the shipped .env.example once the keys are filled in or demo mode is chosen', () => {
    // The first thing a new user does is copy this file; it must always start the API.
    const example = parse(readFileSync(join(__dirname, '../../../../.env.example')));
    expect(() =>
      parseEnv({ ...example, ANTHROPIC_API_KEY: 'k', VOYAGE_API_KEY: 'k' }),
    ).not.toThrow();
    expect(() =>
      parseEnv({ ...example, LLM_PROVIDER: 'fake', EMBEDDING_PROVIDER: 'fake' }),
    ).not.toThrow();
  });

  it('coerces numeric and boolean strings', () => {
    const env = parseEnv({ ...base, PORT: '5001', RERANK_ENABLED: 'true' });
    expect(env.PORT).toBe(5001);
    expect(env.RERANK_ENABLED).toBe(true);
  });

  it('treats empty strings as unset', () => {
    expect(parseEnv({ ...base, PORT: '' }).PORT).toBe(4000);
  });

  it('requires API keys only for real providers', () => {
    expect(() => parseEnv({ DATABASE_URL: 'postgresql://x' })).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => parseEnv({ DATABASE_URL: 'postgresql://x' })).toThrow(/VOYAGE_API_KEY/);
    expect(() => parseEnv(base)).not.toThrow();
  });

  it('reports every problem in one message', () => {
    expect(() => parseEnv({ ...base, DATABASE_URL: undefined, PORT: 'abc' })).toThrow(
      /DATABASE_URL[\s\S]*PORT|PORT[\s\S]*DATABASE_URL/,
    );
  });
});
