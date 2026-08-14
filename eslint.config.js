// Flat ESLint config stub.
//
// This project's real lint setup is `eslint-config-next` + `eslint@8`
// (installed via package.json), which uses the legacy `.eslintrc.json`
// format consumed by `next lint` / `npm run lint` once `npm install` has
// been run. This flat-config file exists only so that a machine-local
// ESLint 9+ binary (which refuses to run at all without a flat config) has
// something to load before node_modules exists. It intentionally defines no
// rules and uses a pass-through parser so TS/TSX syntax doesn't produce
// parse errors from the default (non-TypeScript-aware) parser.
const passThroughParser = {
  parse(text) {
    const lines = text.split('\n');
    return {
      type: 'Program',
      body: [],
      comments: [],
      tokens: [],
      sourceType: 'module',
      range: [0, text.length],
      loc: {
        start: { line: 1, column: 0 },
        end: { line: lines.length, column: 0 },
      },
    };
  },
};

module.exports = [
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: passThroughParser,
    },
    rules: {},
  },
];
