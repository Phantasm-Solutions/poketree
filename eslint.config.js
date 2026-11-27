import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'node_modules', '**/.wrangler'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // plain Node scripts
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: Object.fromEntries(['console', 'process', 'WebSocket', 'setTimeout', 'setInterval', 'clearInterval', 'Promise', 'fetch'].map((g) => [g, 'readonly'])),
    },
  },
);
