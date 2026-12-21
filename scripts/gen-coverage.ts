// Writes docs/coverage.md, the coverage map of the commands (test/coverage-map.ts); test/coverage-map.test.ts checks it.
// Usage: npm run gen:coverage
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { coverageMarkdown } from '../test/coverage-map.js';

const path = join(import.meta.dirname, '..', 'docs', 'coverage.md');
writeFileSync(path, coverageMarkdown());
process.stdout.write(`Wrote ${path}\n`);
