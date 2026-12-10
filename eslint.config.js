import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { dependencyRules } from './scripts/dependency-rules.ts';

// 型情報つきの規則（待たない Promise など）を使うため、tsconfig を指定する。
// 型情報を使わない規則だけで済ませる案もあったが、非同期の保存処理（M2）で
// 待ち忘れを見逃さないよう、型情報つきの strict を採った。
const tsconfigRootDir = import.meta.dirname;

export default tseslint.config(
  {
    ignores: [
      'out/',
      'out-e2e/',
      'dist/',
      'node_modules/',
      'vendor/',
      'test-results/',
      'playwright-report/',
      'coverage/',
      'tests/fixtures/generated/',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    extends: [...tseslint.configs.strictTypeChecked, ...tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.web.json'],
        tsconfigRootDir,
      },
    },
  },
  {
    // node:test の test() は、結果を待たなくてよい（実行器が集める）。この呼び出しだけ例外にする。
    files: ['**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-floating-promises': [
        'error',
        {
          allowForKnownSafeCalls: [
            { from: 'package', package: 'node:test', name: ['test', 'describe', 'it'] },
          ],
        },
      ],
    },
  },
  {
    // 設定ファイル自体（JavaScript）は型情報を使わない。
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['src/main/**/*.ts', 'src/preload/**/*.ts', 'scripts/**/*.ts', 'tests/**/*.ts'],
    languageOptions: { globals: globals.node },
  },
  // 依存の向きの規則 D-01〜D-06（詳細設計§3.1）。
  ...dependencyRules,
  // Prettier と衝突する整形の規則を切る。最後に置く。
  prettier,
);
