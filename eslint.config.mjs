// @ts-check
import eslint from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
    { ignores: ['dist/**', 'out/**', '.amp/**', 'specs/**', '.specify/**'] },
    eslint.configs.recommended,
    tseslint.configs.recommendedTypeChecked,
    {
        languageOptions: {
            parserOptions: {
                // The tests are not in tsconfig.json; tsconfig.test.json covers them.
                project: ['./tsconfig.json', './tsconfig.test.json'],
                tsconfigRootDir: import.meta.dirname,
            },
        },
        rules: {
            // node:test reports a test's failure itself, so its test() calls need no await.
            '@typescript-eslint/no-floating-promises': ['error', {
                allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['test', 'describe', 'it', 'suite'] }],
            }],
            // Dispatch tables such as CONCURRENT_METHODS give every entry a generator signature,
            // including entries that never block; TypeScript checks those signatures.
            'require-yield': 'off',
            // The interpreter turns arbitrary Java values into text on purpose, as Java's
            // string concatenation does; changing how it does would change program output.
            '@typescript-eslint/no-base-to-string': 'off',
            '@typescript-eslint/restrict-plus-operands': 'off',
            '@typescript-eslint/restrict-template-expressions': 'off',
            // Implementations of VS Code interfaces and test fakes return promises without awaiting.
            '@typescript-eslint/require-await': 'off',
            // AST node types such as `interface BreakStatement extends NodeBase<...> {}` name a node kind.
            '@typescript-eslint/no-empty-object-type': ['error', { allowInterfaces: 'with-single-extends' }],
            // A leading underscore marks a parameter an interface requires but the code does not use.
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
        },
    },
    {
        // The remaining JavaScript (build config and corpus scripts) has no type information.
        files: ['**/*.js', '**/*.cjs', '**/*.mjs'],
        extends: [tseslint.configs.disableTypeChecked],
        languageOptions: { globals: globals.node },
    },
    {
        files: ['**/*.cjs', 'webpack.config.js'],
        languageOptions: { sourceType: 'commonjs' },
        rules: { '@typescript-eslint/no-require-imports': 'off' },
    },
);
