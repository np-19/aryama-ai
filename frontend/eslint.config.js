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
    // Controls come from src/components/ui (Button, IconButton, Tag, ListRow/PlainButton,
    // Menu, Tabs, SegmentedControl, Swatch) and fields from ui/Field (Input, SearchField, Textarea,
    // Select) so sizes and states stay consistent.
    // Block renderers (render/blocks) and the dev preview draw their own content and are exempt.
    files: ['src/**/*.jsx'],
    ignores: ['src/components/ui/**', 'src/render/blocks/**', 'src/render/__preview__/**', 'src/**/*.test.jsx'],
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
  {
    // Render eval scripts run in Node.
    files: ['evals/**/*.js'],
    languageOptions: { globals: { ...globals.node, ...globals.vitest } },
  },
])
