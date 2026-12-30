import { defineConfig } from 'eslint/config'
import tseslint from '@electron-toolkit/eslint-config-ts'
import eslintConfigPrettier from '@electron-toolkit/eslint-config-prettier'
import eslintPluginReact from 'eslint-plugin-react'
import eslintPluginReactHooks from 'eslint-plugin-react-hooks'
import eslintPluginReactRefresh from 'eslint-plugin-react-refresh'

export default defineConfig(
  { ignores: ['**/node_modules', '**/dist', '**/out'] },
  tseslint.configs.recommended,
  eslintPluginReact.configs.flat.recommended,
  eslintPluginReact.configs.flat['jsx-runtime'],
  {
    settings: {
      react: {
        version: 'detect'
      }
    }
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': eslintPluginReactHooks,
      'react-refresh': eslintPluginReactRefresh
    },
    rules: {
      ...eslintPluginReactHooks.configs.recommended.rules,
      ...eslintPluginReactRefresh.configs.vite.rules
    }
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/core',
                '**/core/**',
                '**/database',
                '**/database/**',
                '**/main',
                '**/main/**'
              ],
              message:
                'Renderer code must not import from src/core, src/database, or src/main. Use src/shared/browserSafe.ts or IPC instead.'
            }
          ],
          paths: [
            'fs',
            'fs/promises',
            'path',
            'crypto',
            'os',
            'child_process',
            'node:fs',
            'node:fs/promises',
            'node:path',
            'node:crypto',
            'node:os',
            'node:child_process'
          ]
        }
      ]
    }
  },
  eslintConfigPrettier
)
