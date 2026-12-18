import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/cdk.out/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['frontend/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: { globals: globals.browser },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    files: [
      'backend/**/*.ts',
      'infra/**/*.{ts,mjs}',
      'frontend/e2e/**/*.mjs',
      '*.mjs',
      'scripts/**/*.mjs',
      '**/*.config.{js,mjs,cjs,ts}',
    ],
    languageOptions: { globals: globals.node },
  },
  prettier,
);
