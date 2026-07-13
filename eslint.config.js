// @ts-check
'use strict';

const js = require('@eslint/js');
const tseslint = require('typescript-eslint');

module.exports = tseslint.config(
  {
    ignores: ['out/**', 'node_modules/**', '*.js'],
  },
  {
    files: ['src/**/*.ts', 'test/**/*.ts'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    rules: {
      // typescript-eslint's "recommended" config enables no-explicit-any, but
      // this codebase deliberately uses `catch (err: any)` (and a couple of
      // `as any` casts to stub process.stdout/stderr.write in tests) to work
      // with untyped Node/VS Code error and API shapes. Those are legitimate,
      // existing patterns rather than oversights, so disable the rule instead
      // of rewriting working code to satisfy it.
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
);
