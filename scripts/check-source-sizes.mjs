import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const limit = 600;
const roots = [
  'backend/app', 'backend/evals', 'backend/sandbox', 'backend/scripts',
  'frontend/src', 'frontend/public', 'frontend/scripts',
];

function checkDirectory(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      checkDirectory(path);
    } else if (entry.isFile() && /\.(py|[cm]?[jt]sx?|css|html)$/.test(entry.name)) {
      const source = readFileSync(path, 'utf8');
      const lines = source.split('\n').length - Number(source.endsWith('\n'));
      if (lines > limit) {
        console.error(`${path} has ${lines} lines (limit ${limit})`);
        process.exitCode = 1;
      }
    }
  }
}

roots.forEach(checkDirectory);
if (!process.exitCode) console.log(`All checked source files are within ${limit} lines.`);
