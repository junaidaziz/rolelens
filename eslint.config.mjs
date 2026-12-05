import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// Covers the API and the shared package. The web app has its own
// Next.js-aware config in apps/web.
export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'apps/web/**', '**/*.mjs', '**/*.mts'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['apps/api/**/*.ts', 'packages/shared/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      // consistent-type-imports is deliberately off: Nest DI needs constructor
      // parameter classes imported as values (emitDecoratorMetadata).
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-console': ['error', { allow: ['error'] }],
    },
  },
);
