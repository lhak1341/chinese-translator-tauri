import unusedImports from 'eslint-plugin-unused-imports';
import prettierConfig from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      // Build artifacts
      'dist/',
      'dist-profile/',
      'build/',
      'src-tauri/target/',
      'coverage/',

      // Gitignored prototypes and reports
      'temp/',

      // Node modules
      'node_modules/',
    ],
  },
  {
    plugins: {
      'unused-imports': unusedImports,
      'react-hooks': reactHooks,
    },
    rules: {
      // Classic pair only — NOT the full v7 "recommended" preset, which pulls in 17 React
      // Compiler-era rules (purity, set-state-in-render, immutability, etc.) unrelated to
      // this codebase's existing eslint-disable-next-line react-hooks/exhaustive-deps usage.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',

      // Base rule is not TS-aware and misfires on unused-looking parameter names in
      // interface/type function signatures (e.g. `onChange: (e: Event) => void`) — no
      // options can fix that (no argsIgnorePattern support). unused-imports/no-unused-vars
      // below is TS-aware, correctly skips type-only signatures, and covers real unused
      // vars/args with its own ignore patterns — so it's the sole rule for this.
      'no-unused-vars': 'off',

      // Detect and warn on unused imports
      'unused-imports/no-unused-imports': 'warn',
      'unused-imports/no-unused-vars': [
        'warn',
        {
          vars: 'all',
          varsIgnorePattern: '^_',
          args: 'after-used',
          argsIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    // Enforce logger usage instead of console.*, and extractErrorMessage over a cast to Error.
    // Both selectors live in this one block: a second block setting no-restricted-syntax for
    // the same files would replace this one, not add to it. Scoped to application code only: the rule
    // points at src/utils/logger, a browser-side module, so it cannot apply to Node build
    // scripts under scripts/ (console is their real output channel) or to logger.ts itself,
    // which is where the console calls it wraps have to live.
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    // Test files are excluded: console is a fine way for a test to report, and the logger's
    // environment switch means nothing under vitest.
    ignores: [
      'src/utils/logger.ts',
      '**/*.test.{ts,tsx,js,jsx}',
      '**/*.spec.{ts,tsx,js,jsx}',
      '**/*.d.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'warn',
        {
          selector:
            "CallExpression[callee.object.name='console'][callee.property.name=/^(log|info|debug|warn|error)$/]",
          message:
            'Use logger from src/utils/logger instead of console.* for environment-aware logging. See CLAUDE.md for migration guide.',
        },
        {
          // `(err as Error).message` is undefined for a string or `{ message }` rejection; nine
          // sites had drifted from the rule in src/components/CLAUDE.md (2026-12-12).
          selector:
            "MemberExpression[property.name='message'] > TSAsExpression.object[typeAnnotation.typeName.name='Error']",
          message:
            'Use extractErrorMessage(error) from src/utils/errorHelpers, not (error as Error).message.',
        },
        {
          selector:
            'CallExpression[callee.property.name=/^(includes|startsWith|endsWith|indexOf)$/][callee.object.callee.property.name=/^to(Locale)?LowerCase$/]',
          message:
            'Fold both sides with foldForSearch from src/utils/text/foldForSearch: an accented letter has two encodings, and lowercasing alone leaves them unequal.',
        },
      ],
    },
  },
  {
    // One toast signature: `toast.error(msg, { duration, id })` from src/utils/toast. The
    // positional singleton in ToastContext is that module's implementation, and a second
    // import path made vi.mock('utils/toast') miss the callers that took it (architecture
    // review 2026-10-06, candidate #5). Provider, hook and wiring exports stay importable.
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    ignores: [
      'src/utils/toast.ts',
      '**/*.test.{ts,tsx,js,jsx}',
      '**/*.spec.{ts,tsx,js,jsx}',
      '**/*.d.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/ToastContext'],
              importNames: ['toast'],
              message: "Import toast from 'utils/toast' (options object), not ToastContext.",
            },
          ],
        },
      ],
    },
  },
  {
    // Type-aware rules — needs the TS project service, so scoped to files the
    // root tsconfig.json actually includes (excludes *.test.* — see tsconfig.json).
    files: ['src/**/*.{ts,tsx,js,jsx}'],
    ignores: ['**/*.test.{ts,tsx,js,jsx}', '**/*.spec.{ts,tsx,js,jsx}', '**/*.d.ts'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
    },
    rules: {
      // A failure in a promise nobody awaits reaches no error handler. Write `void f()` where `f`
      // reports its own failures.
      '@typescript-eslint/no-floating-promises': 'error',
      // Catches `x || default` silently treating an explicit falsy value (0, false)
      // as absent — use `x ?? default` when only null/undefined should fall back.
      // Strings are exempt: '' meaning "unset" is the norm here (RuleRow's `rule.label || rule.key`
      // must fall back on an empty label). A boolean "either is true" test is not a fallback:
      // write `a === true || b === true`, not `??`.
      '@typescript-eslint/prefer-nullish-coalescing': [
        'warn',
        { ignorePrimitives: { string: true }, ignoreIfStatements: true },
      ],
    },
  },
  {
    // `type-check` skips JavaScript (`checkJs: false`), so a name a refactor removed stays
    // referenced until it throws at render — Translator.jsx's `handleQuickAddProperNoun`,
    // 2026-09-30. The type ratchet reports it too, as a count above its baseline; this rule
    // names it directly. Test files are left out: they use Vitest's globals.
    files: ['src/**/*.{js,jsx}'],
    ignores: ['**/*.test.{js,jsx}', '**/*.spec.{js,jsx}', '**/__tests__/**'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      'no-undef': 'error',
    },
  },
  {
    // TypeScript build scripts. Without a config object whose `files` matches them, `eslint .`
    // skips scripts/*.ts silently (it lints only .js/.mjs/.cjs by default). The parser is what
    // lets the shared rules above reach them; `tsc -p tsconfig.scripts.json` type-checks them.
    files: ['scripts/**/*.ts'],
    languageOptions: {
      parser: tseslint.parser,
      globals: globals.node,
    },
  },
  {
    // TypeScript test files. Every block above ignores *.test.*, and ESLint has no parser for
    // .ts/.tsx without one, so these were never linted; this block brings the shared rules
    // (rules-of-hooks, unused-imports) to them. No type-aware rules: tsconfig.json excludes
    // tests, so the project service cannot type them (tsconfig.test.json does, for the type
    // ratchet). JavaScript test files need no block: ESLint lints .js by default.
    files: ['src/**/*.{test,spec}.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
    },
  },
  // Prettier config (disables conflicting ESLint rules)
  prettierConfig
);
