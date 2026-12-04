import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'
import { defineConfig, globalIgnores } from 'eslint/config'

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    settings: {
      next: { rootDir: 'examples/*/' },
      // React is only installed in the examples, so it can't be detected.
      react: { version: '19.2' },
    },
  },
  {
    files: ['packages/*/src/**'],
    rules: {
      // Next's internals can change in any release, unlike its types, which
      // `tsc` checks against the installed version.
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['next/dist/*'],
              allowTypeImports: true,
              message: 'Import only types from `next/dist`.',
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    '**/.next/**',
    '**/out/**',
    '**/build/**',
    '**/next-env.d.ts',
    'packages/*/dist/**',
  ]),
])

export default eslintConfig
