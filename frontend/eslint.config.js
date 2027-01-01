import ts from 'typescript-eslint'
import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{js,jsx}'],
    extends: [
      js.configs.recommended,
      reactHooks.configs['recommended-latest'],
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    rules: {
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]' }],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { parser: ts.parser, globals: globals.browser },
    plugins: { '@typescript-eslint': ts.plugin, 'react-hooks': reactHooks },
    rules: {
      'no-debugger': 'error',
      'no-unreachable': 'error',
      'no-constant-condition': 'error',
      'no-duplicate-case': 'error',
      'no-unsafe-finally': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none', varsIgnorePattern: '^_' }],
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  {
    // Controls come from src/components/ui (Button, IconButton, Tag, ListRow/PlainButton,
    // Menu, Tabs, SegmentedControl, Swatch) and fields from ui/Field (Input, SearchField, Textarea,
    // Select) so sizes and states stay consistent.
    files: ['src/**/*.{jsx,tsx}'],
    ignores: ['src/components/ui/**', 'src/**/*.test.{jsx,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXOpeningElement[name.name='button']",
          message:
            'Use a shared control from src/components/ui (Button, IconButton, ListRow, PlainButton, Tag, …) instead of a raw <button>.'
        },
        {
          selector:
            "JSXOpeningElement[name.name='input']:not(:has(JSXAttribute[name.name='type'][value.value=/^(file|hidden|checkbox|radio|range)$/]))",
          message: 'Use Input or SearchField from src/components/ui/Field instead of a raw <input>.'
        },
        {
          selector: "JSXOpeningElement[name.name=/^(textarea|select)$/]",
          message: 'Use Textarea or Select from src/components/ui/Field instead of a raw <textarea>/<select>.'
        }
      ]
    }
  },
])
