#!/usr/bin/env node
/**
 * Packages built extensions into store-ready zip files (no dependencies).
 *
 *   npm run package            -> release/vcon-chrome-vX.Y.Z.zip, release/vcon-firefox-vX.Y.Z.zip
 *                                 release/vcon-source-vX.Y.Z.zip (for Firefox AMO source review)
 *
 * Run `npm run build:all` first (the `package` npm script does this for you).
 */
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, existsSync } from 'fs';
import { join, relative, resolve, dirname, sep } from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';
import zlib from 'zlib';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf-8'));
const releaseDir = join(rootDir, 'release');

// ---------------------------------------------------------------------------
// Minimal ZIP writer (store + deflate), enough for browser extension stores.
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function dosDateTime(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

function createZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const { time, day } = dosDateTime(new Date());

  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf-8');
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuf, end]);
}

function collectFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectFiles(full, base));
    else out.push({ name: relative(base, full).split(sep).join('/'), data: readFileSync(full) });
  }
  return out;
}

function zipDirectory(dir, outFile) {
  const files = collectFiles(dir);
  writeFileSync(outFile, createZip(files));
  console.log(`  ✔ ${relative(rootDir, outFile)} (${files.length} files)`);
}

mkdirSync(releaseDir, { recursive: true });
console.log(`Packaging Codeforces Vcon v${pkg.version}`);

for (const browser of ['chrome', 'firefox']) {
  const dir = join(rootDir, 'dist', browser);
  if (!existsSync(join(dir, 'manifest.json'))) {
    console.error(`  ✖ dist/${browser} not built. Run "npm run build:all" first.`);
    process.exit(1);
  }
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf-8'));
  if (manifest.version !== pkg.version) {
    console.error(`  ✖ dist/${browser} is version ${manifest.version}, package.json is ${pkg.version}. Rebuild first.`);
    process.exit(1);
  }
  zipDirectory(dir, join(releaseDir, `vcon-${browser}-v${pkg.version}.zip`));
}

// Source archive of tracked files (required by Firefox AMO for bundled code).
try {
  const tracked = execSync('git ls-files', { cwd: rootDir, encoding: 'utf-8' })
    .split('\n')
    .filter(Boolean)
    .filter(f => existsSync(join(rootDir, f)));
  const files = tracked.map(name => ({ name, data: readFileSync(join(rootDir, name)) }));
  const out = join(releaseDir, `vcon-source-v${pkg.version}.zip`);
  writeFileSync(out, createZip(files));
  console.log(`  ✔ ${relative(rootDir, out)} (${files.length} files)`);
} catch (e) {
  console.warn('  ⚠ Skipped source archive (git not available).');
}
