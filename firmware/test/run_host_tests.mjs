#!/usr/bin/env node
/**
 * Compiles and executes native host-side C++ firmware tests:
 *  1. test_firmware_core — config, button gestures/debounce, playback FSM,
 *     media index quotas/reconciliation, upload validation, settings, API security,
 *     and GifCompositor unit checks.
 *  2. test_gif_compositor — real bitbank2/AnimatedGIF + GifCompositor decoded
 *     pixel-for-pixel in RGB565 against studio/scripts/gifReference.mjs across
 *     all M2.1 synthetic fixtures (and optionally local art/Emerald-Doom.gif when
 *     present, never committed).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');
const firmwareDir = path.join(rootDir, 'firmware');
const buildDir = path.join(__dirname, 'build');
const fixturesDir = path.join(rootDir, 'studio', 'tests', 'fixtures');
const ownerGifPath = path.join(rootDir, 'art', 'Emerald-Doom.gif');

fs.mkdirSync(buildDir, { recursive: true });

function findVcvars64() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Professional\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\VC\\Auxiliary\\Build\\vcvars64.bat',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function compileAndRun(name, sources, includeDirs, args = [], extraDefines = [], forceInclude = null) {
  const isWin = process.platform === 'win32';
  const exePath = path.join(buildDir, isWin ? `${name}.exe` : name);

  if (isWin) {
    const vcvars = findVcvars64();
    if (!vcvars) {
      throw new Error('Visual Studio Build Tools (vcvars64.bat) not found on Windows host.');
    }
    const incFlags = includeDirs.map((d) => `/I"${d}"`).join(' ');
    const defFlags = extraDefines.map((d) => `/D${d}`).join(' ');
    const fiFlag = forceInclude ? `/FI"${forceInclude}"` : '';
    const srcList = sources.map((s) => `"${s}"`).join(' ');
    const batPath = path.join(buildDir, `compile_${name}.bat`);
    const batBody = [
      '@echo off',
      `call "${vcvars}" >nul`,
      'if errorlevel 1 exit /b 1',
      `cl /nologo /std:c++17 /EHsc /W3 /O2 /D_CRT_SECURE_NO_WARNINGS ${fiFlag} ${defFlags} ${incFlags} ${srcList} /Fe"${exePath}"`,
      '',
    ].join('\r\n');
    fs.writeFileSync(batPath, batBody, 'utf8');
    const comp = spawnSync('cmd.exe', ['/d', '/c', batPath], {
      cwd: buildDir,
      stdio: 'inherit',
    });
    if (comp.status !== 0) {
      throw new Error(`Compilation failed for ${name} (exit ${comp.status})`);
    }
  } else {
    const compArgs = [
      '-std=c++17',
      '-O2',
      '-Wall',
      '-Wextra',
      ...extraDefines.map((d) => `-D${d}`),
      ...includeDirs.flatMap((d) => ['-I', d]),
      ...sources,
      '-o',
      exePath,
    ];
    execFileSync('g++', compArgs, { cwd: buildDir, stdio: 'inherit' });
  }

  return execFileSync(exePath, args, {
    cwd: buildDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function rgb888ToRgb565(r, g, b) {
  return ((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b >> 3);
}

async function runCoreTests() {
  const coreSources = [
    path.join(firmwareDir, 'src', 'core', 'validation.cpp'),
    path.join(firmwareDir, 'src', 'core', 'button_fsm.cpp'),
    path.join(firmwareDir, 'src', 'core', 'playback_fsm.cpp'),
    path.join(firmwareDir, 'src', 'core', 'gif_compositor.cpp'),
    path.join(firmwareDir, 'src', 'core', 'media_index.cpp'),
    path.join(firmwareDir, 'src', 'core', 'api_security.cpp'),
    path.join(__dirname, 'test_firmware_core.cpp'),
  ];
  const output = compileAndRun('test_firmware_core', coreSources, [path.join(firmwareDir, 'include')], [
    fixturesDir,
  ]);
  process.stdout.write(output);
}

async function runGifCompositorVerification() {
  const animatedGifDir = path.join(firmwareDir, '.pio', 'libdeps', 'vluu-s3', 'AnimatedGIF', 'src');
  const testCpp = path.join(__dirname, 'test_gif_compositor.cpp');
  if (!fs.existsSync(path.join(animatedGifDir, 'AnimatedGIF.cpp')) || !fs.existsSync(testCpp)) {
    console.log('[vluu-host-test] Skipping AnimatedGIF compositor cross-check (AnimatedGIF libdeps not installed yet).');
    return;
  }

  const { referenceDecodeGif } = await import(
    new URL('../../studio/scripts/gifReference.mjs', import.meta.url).href
  );

  const sources = [
    path.join(firmwareDir, 'src', 'core', 'gif_compositor.cpp'),
    path.join(animatedGifDir, 'AnimatedGIF.cpp'),
    testCpp,
  ];

  // Build once, then invoke per fixture so we compare every frame pixel-by-pixel against gifReference.mjs.
  const isWin = process.platform === 'win32';
  const exePath = path.join(buildDir, isWin ? 'test_gif_compositor.exe' : 'test_gif_compositor');

  // Compile only by running with --self-check first.
  compileAndRun(
    'test_gif_compositor',
    sources,
    [path.join(firmwareDir, 'include'), animatedGifDir],
    ['--self-check'],
    ['VLUU_HOST_TEST=1'],
    path.join(__dirname, 'msvc_shim.h'),
  );

  const fixtureList = [
    'delta-transparency-240.gif',
    'delta-disposal-mixed.gif',
    'delta-local-palettes.gif',
    'delta-transparent-base.gif',
    'partial-disposal-finite.gif',
    'transparent-240.gif',
    'variable-delays.gif',
    'zero-delay.gif',
    'pixel-art-96.gif',
    'emerald-doom-synthetic.gif',
  ].map((name) => ({ label: name, filePath: path.join(fixturesDir, name), ownerMedia: false }));

  if (fs.existsSync(ownerGifPath)) {
    fixtureList.push({
      label: 'art/Emerald-Doom.gif (local owner media, never committed)',
      filePath: ownerGifPath,
      ownerMedia: true,
    });
  }

  console.log('\n[vluu-host-test] Running real AnimatedGIF + GifCompositor RGB565 verification:');

  let totalFramesChecked = 0;
  for (const fx of fixtureList) {
    const rawBytes = fs.readFileSync(fx.filePath);
    const ref = referenceDecodeGif(new Uint8Array(rawBytes));
    const dumpPath = path.join(buildDir, 'frames.bin');

    const stdout = execFileSync(exePath, [fx.filePath, dumpPath], {
      cwd: buildDir,
      encoding: 'utf8',
    });
    const meta = JSON.parse(stdout.trim());

    if (meta.frames.length !== ref.frames.length) {
      throw new Error(
        `${fx.label}: frame count mismatch (AnimatedGIF+GifCompositor=${meta.frames.length} vs ref=${ref.frames.length})`,
      );
    }

    const dumpBuf = fs.readFileSync(dumpPath);
    const frameBytes = 240 * 240 * 2;
    const alphaBytes = (240 * 240) / 8;
    const stride = frameBytes + alphaBytes;
    const offsetX = ref.width < 240 ? Math.floor((240 - ref.width) / 2) : 0;
    const offsetY = ref.height < 240 ? Math.floor((240 - ref.height) / 2) : 0;

    let totalPixelMismatches = 0;
    let totalAlphaMismatches = 0;
    let totalDelayMismatches = 0;

    for (let f = 0; f < ref.frames.length; f += 1) {
      const refFrame = ref.frames[f];
      const devMeta = meta.frames[f];
      if (devMeta.delayMs !== refFrame.delayMs) {
        totalDelayMismatches += 1;
      }

      const base = f * stride;
      const rgbOffset = base;
      const alphaOffset = base + frameBytes;

      for (let y = 0; y < ref.height; y += 1) {
        for (let x = 0; x < ref.width; x += 1) {
          const refOff = (y * ref.width + x) * 4;
          const refOpaque = refFrame.data[refOff + 3] >= 128;
          const expectedRgb565 = refOpaque
            ? rgb888ToRgb565(refFrame.data[refOff], refFrame.data[refOff + 1], refFrame.data[refOff + 2])
            : 0x0000;

          const dstX = offsetX + x;
          const dstY = offsetY + y;
          const pIdx = dstY * 240 + dstX;
          const actualRgb565 = dumpBuf.readUInt16LE(rgbOffset + pIdx * 2);
          const actualOpaque = ((dumpBuf[alphaOffset + (pIdx >> 3)] >> (pIdx & 7)) & 1) !== 0;

          if (actualOpaque !== refOpaque) totalAlphaMismatches += 1;
          if (actualRgb565 !== expectedRgb565) totalPixelMismatches += 1;
        }
      }
      totalFramesChecked += 1;
    }

    if (totalPixelMismatches > 0 || totalAlphaMismatches > 0 || totalDelayMismatches > 0) {
      throw new Error(
        `${fx.label}: FAILED (pixelMismatches=${totalPixelMismatches}, alphaMismatches=${totalAlphaMismatches}, delayMismatches=${totalDelayMismatches})`,
      );
    }

    console.log(
      `  PASS  ${fx.label} — ${ref.frames.length}/${ref.frames.length} frames 100% exact RGB565 + alpha + timing` +
        ` (disposal3Degraded=${meta.disposal3Degraded})`,
    );
  }

  console.log(
    `\n[vluu-host-test] AnimatedGIF + GifCompositor verified across ${fixtureList.length} GIFs (${totalFramesChecked} frames, 0 mismatches).`,
  );
}

await runCoreTests();
await runGifCompositorVerification();
