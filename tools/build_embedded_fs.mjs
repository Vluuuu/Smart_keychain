#!/usr/bin/env node
/**
 * Builds the embedded production VLUU Studio dashboard and stages pre-compressed
 * static assets into `firmware/data/www/` for LittleFS image generation.
 *
 * Excludes simulator-only demo media (`public/demo/*`) and dev artifacts while
 * preserving the full VLUU Studio SPA (Overview, Library, lazy Media Editor +
 * Web Worker media engine, Settings, and local fonts).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const studioDir = path.join(rootDir, 'studio');
const distEmbeddedDir = path.join(studioDir, 'dist-embedded');
const firmwareDataDir = path.join(rootDir, 'firmware', 'data');
const wwwOutDir = path.join(firmwareDataDir, 'www');
const reportOutPath = path.join(rootDir, 'docs', 'm3-embedded-footprint.json');

const GZIP_EXTENSIONS = new Set(['.html', '.js', '.mjs', '.css', '.svg', '.json']);

function walkFiles(dir, base = dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, base));
    } else if (entry.isFile()) {
      results.push({
        full,
        rel: path.relative(base, full).replace(/\\/g, '/'),
      });
    }
  }
  return results.sort((a, b) => a.rel.localeCompare(b.rel));
}

function buildEmbeddedStudio() {
  console.log('[vluu] Building embedded Studio bundle (VITE_VLUU_TRANSPORT=device, no simulator demo media)...');
  const viteCli = path.join(studioDir, 'node_modules', 'vite', 'bin', 'vite.js');
  execFileSync(process.execPath, [viteCli, 'build', '--mode', 'embedded'], {
    cwd: studioDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      VITE_VLUU_TRANSPORT: 'device',
      VITE_VLUU_EMBEDDED: '1',
    },
  });

  // Copy favicon.svg explicitly (publicDir is disabled in embedded mode to exclude demo/*).
  const faviconSrc = path.join(studioDir, 'public', 'favicon.svg');
  if (fs.existsSync(faviconSrc)) {
    fs.copyFileSync(faviconSrc, path.join(distEmbeddedDir, 'favicon.svg'));
  }
}

function stageFirmwareData() {
  fs.rmSync(wwwOutDir, { recursive: true, force: true });
  fs.mkdirSync(wwwOutDir, { recursive: true });

  const files = walkFiles(distEmbeddedDir);
  const manifest = [];
  let totalRawBytes = 0;
  let totalStoredBytes = 0;

  for (const file of files) {
    // Safety guard: never copy simulator demo assets or sourcemaps into flash.
    if (file.rel.startsWith('demo/') || file.rel.endsWith('.map')) continue;

    const raw = fs.readFileSync(file.full);
    const ext = path.extname(file.rel).toLowerCase();
    const shouldGzip = GZIP_EXTENSIONS.has(ext);
    const compressed = shouldGzip ? zlib.gzipSync(raw, { level: 9 }) : null;
    const useGzip = Boolean(compressed && compressed.length < raw.length);

    const outRel = useGzip ? `${file.rel}.gz` : file.rel;
    const storedPath = `/www/${outRel}`;
    if (storedPath.length > 31) {
      throw new Error(
        `Embedded LittleFS path exceeds 31-char mklittlefs limit (${storedPath.length}): ${storedPath}`,
      );
    }
    const outPath = path.join(wwwOutDir, outRel);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const payload = useGzip ? compressed : raw;
    fs.writeFileSync(outPath, payload);

    totalRawBytes += raw.length;
    totalStoredBytes += payload.length;

    manifest.push({
      path: `/${file.rel}`,
      storedPath,
      gzip: useGzip,
      rawBytes: raw.length,
      storedBytes: payload.length,
    });
  }

  const report = {
    generatedAt: new Date().toISOString(),
    transportDefault: 'device',
    excludedDemoMedia: true,
    fileCount: manifest.length,
    totalRawBytes,
    totalStoredBytes,
    files: manifest,
  };

  fs.writeFileSync(reportOutPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log('\n[vluu] Embedded LittleFS /www footprint:');
  for (const item of manifest) {
    const tag = item.gzip ? 'gzip' : 'raw ';
    console.log(
      `  ${tag}  ${String(item.storedBytes).padStart(7)} B (raw ${String(item.rawBytes).padStart(7)} B)  ${item.storedPath}`,
    );
  }
  console.log(
    `  TOTAL ${String(totalStoredBytes).padStart(7)} B (${(totalStoredBytes / 1024).toFixed(1)} KiB) stored / ` +
      `${totalRawBytes} B (${(totalRawBytes / 1024).toFixed(1)} KiB) raw across ${manifest.length} files.\n`,
  );
}

buildEmbeddedStudio();
stageFirmwareData();
