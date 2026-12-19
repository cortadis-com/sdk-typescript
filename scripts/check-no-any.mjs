// Fails if the built public declarations (dist/index.d.ts) mention `any` anywhere.
// ESLint keeps `any` out of the source; this catches it leaking in through inference or
// a dependency's types. Run after `pnpm build`.

import { readFileSync } from 'node:fs';
import ts from 'typescript';

const file = new URL('../dist/index.d.ts', import.meta.url);
const text = readFileSync(file, 'utf8');
const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text);
const hits = [];
for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
  if (kind === ts.SyntaxKind.AnyKeyword) {
    const line = text.slice(0, scanner.getTokenStart()).split('\n').length;
    hits.push(line);
  }
}
if (hits.length > 0) {
  console.error(`\`any\` in the public API (dist/index.d.ts lines ${hits.join(', ')})`);
  process.exit(1);
}
console.log('no `any` in the public API');
