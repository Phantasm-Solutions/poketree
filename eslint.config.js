import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'dist-server', 'node_modules'] },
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
