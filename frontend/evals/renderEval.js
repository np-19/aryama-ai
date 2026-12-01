// Render eval, step 2: check replies collected by backend/evals/render_eval/run.py
// with the frontend's own block parser. Calls no APIs.
//
//   node evals/renderEval.js ../backend/evals/render_eval/results/replies.jsonl [more.jsonl …]
//
// Writes <input>.report.md next to each input and prints it.
// The parser uses extensionless imports, so it is loaded through Vite's module runner.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { runnerImport } from 'vite';

const inputs = process.argv.slice(2);
if (!inputs.length) {
  console.error('usage: node evals/renderEval.js <replies.jsonl> [more.jsonl …]');
  process.exit(2);
}

const checker = fileURLToPath(new URL('./checkReplies.js', import.meta.url));
const { module: check } = await runnerImport(checker, { configFile: false, logLevel: 'silent' });

for (const input of inputs) {
  const replies = readFileSync(input, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  const text = check.report(check.summarize(replies), input);
  writeFileSync(`${input}.report.md`, text);
  console.log(text);
}
