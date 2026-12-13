#!/usr/bin/env node
/**
 * Runs `node --test` on explicit test files.
 *
 * Passing a directory (`node --test tests/unit`) behaves differently across
 * Node versions (newer versions treat arguments as files/globs and fail with
 * "Cannot find module"), so we list the files ourselves. Works on Node >= 18
 * and on Windows, macOS and Linux.
 *
 * Usage: node scripts/run-tests.js [dir ...]   (default: tests/unit)
 */
import { readdirSync, statSync } from 'fs';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dirs = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ['tests/unit'];

function collect(dir) {
  const out = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collect(full));
    else if (entry.endsWith('.test.js')) out.push(full);
  }
  return out;
}

const files = dirs.flatMap(d => collect(resolve(rootDir, d)));
if (files.length === 0) {
  console.error(`No test files found in: ${dirs.join(', ')}`);
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', cwd: rootDir });
process.exit(result.status === null ? 1 : result.status);
