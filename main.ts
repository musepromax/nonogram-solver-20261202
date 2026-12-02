// Entry point: node main.ts
//
// Reads every puzzle under the input directory (/input, or
// $MAKEFUN_INPUT_DIR), solves each one, and writes the answer as
// solution.txt under the output directory (/output, or $MAKEFUN_OUTPUT_DIR),
// one file per instance id.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gridText, parsePuzzle, solvePuzzle } from './solver.ts';

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function main(): void {
  const ids = readdirSync(inputDir).sort();
  for (const id of ids) {
    const text = readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8');
    const puzzle = parsePuzzle(text);
    const grid = solvePuzzle(puzzle);
    const dir = join(outputDir, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'solution.txt'), gridText(puzzle, grid));
  }
}

main();
