import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
   applyRendererCssPatch,
  detectOrcaInstallDir,
  getRendererPatchStatus,
  OVERRIDE_CSS_FILENAME,
  OVERRIDE_CSS_SOURCE,
  RENDERER_HTML_FILES,
  resolveOrcaCliBin,
  restoreRendererCssPatch,
  THEME_REPO_ROOT
} from '../scripts/apply-codex-theme.mjs';

test('plugin manifest, app themes, and terminal themes strictly conform to schema rules', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(THEME_REPO_ROOT, 'orca-plugin.json'), 'utf8')
  );
  assert.equal(manifest.manifestVersion, 2);
  assert.equal(manifest.id, 'theme-codex');
  assert.equal(manifest.execution, 'data');
  assert.deepEqual(manifest.capabilities, []);
  assert.equal(manifest.contributes.themes.length, 2);
  assert.equal(manifest.contributes.terminalThemes.length, 2);

  for (const t of manifest.contributes.themes) {
    const raw = fs.readFileSync(path.join(THEME_REPO_ROOT, t.path), 'utf8');
    assert.ok(Buffer.byteLength(raw, 'utf8') <= 16384, `${t.path} must be <= 16 KiB`);
    const parsed = JSON.parse(raw);
    assert.ok(parsed.tokens['--background']);
    assert.ok(parsed.tokens['--foreground']);
    for (const [k, v] of Object.entries(parsed.tokens)) {
      assert.equal(typeof v, 'string', `${k} must be string`);
      assert.equal(/url\(|var\(|[;{}\\]/i.test(v), false, `${k} contains disallowed syntax: ${v}`);
    }
  }

  for (const tt of manifest.contributes.terminalThemes) {
    const parsed = JSON.parse(fs.readFileSync(path.join(THEME_REPO_ROOT, tt.path), 'utf8'));
    assert.equal(parsed.schemaVersion, 1);
    assert.ok(parsed.terminal.background);
    assert.ok(parsed.terminal.foreground);
    assert.ok(parsed.terminal.blue);
  }
});

test('CSS override file contains valid balanced braces and targets verified Orca selectors', () => {
  const css = fs.readFileSync(OVERRIDE_CSS_SOURCE, 'utf8');
  let depth = 0;
  for (const ch of css) {
    if (ch === '{') depth++;
    if (ch === '}') depth--;
    assert.ok(depth >= 0, 'Unmatched closing brace in CSS');
  }
  assert.equal(depth, 0, 'Unbalanced braces in CSS');
  assert.ok(css.includes('[data-word-fade] [data-word]'));
  assert.ok(css.includes('.bg-chat-user-surface'));
  assert.ok(css.includes('.native-chat-composer-card'));
});

test('applyRendererCssPatch preserves exact byte length for desktop entries, is idempotent, survives updates, and restores byte-for-byte', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-theme-codex-test-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'assets'), { recursive: true });
    const originals = new Map();
    for (const name of RENDERER_HTML_FILES) {
      const lines = [
        '<!doctype html>',
        '<html class="native-shell">',
        '  <head>',
        '    <meta charset="UTF-8" />',
        `    <title>${name}</title>`
      ];
      if (name === 'index.html' || name === 'popout.html') {
        lines.push('    <!-- CSP is relaxed during development; electron-vite injects a stricter policy for production builds -->');
      }
      for (let i = 0; i < 24; i++) {
        lines.push(`    <link rel="modulepreload" crossorigin href="./assets/chunk-${i}.js">`);
      }
      lines.push(
        '    <link rel="stylesheet" crossorigin href="./assets/client-hash1.css">',
        '  </head>',
        '',
        '  <body>',
        '    <div id="root"></div>',
        '  </body>',
        '</html>',
        ''
      );
      const sample = lines.join('\r\n');
      originals.set(name, sample);
      fs.writeFileSync(path.join(tmpDir, name), sample, 'utf8');
    }

    // 1. First apply — desktop HTML files MUST keep exact byte length so Electron asar reader never truncates <div id="root">
    const res1 = applyRendererCssPatch(tmpDir);
    assert.equal(res1.patchedFiles.length, 4);
    assert.equal(fs.existsSync(path.join(tmpDir, 'assets', OVERRIDE_CSS_FILENAME)), true);

    for (const desktopName of ['index.html', 'popout.html', 'space.html']) {
      const patched = fs.readFileSync(path.join(tmpDir, desktopName), 'utf8');
      assert.equal(
        Buffer.byteLength(patched, 'utf8'),
        Buffer.byteLength(originals.get(desktopName), 'utf8'),
        `${desktopName} byte length must remain identical`
      );
      assert.ok(patched.includes('<div id="root"></div>'));
      assert.equal((patched.match(/data-orca-theme-codex=/g) || []).length, 1);
    }

    const afterFirst = fs.readFileSync(path.join(tmpDir, 'index.html'), 'utf8');

    // 2. Second apply (idempotent)
    applyRendererCssPatch(tmpDir);
    const afterSecond = fs.readFileSync(path.join(tmpDir, 'index.html'), 'utf8');
    assert.equal(afterSecond, afterFirst);

    // 3. Simulate Orca client auto-update overwriting index.html with a new bundle hash
    const updatedCleanHtml = originals
      .get('index.html')
      .replace('client-hash1.css', 'client-hash222.css');
    fs.writeFileSync(path.join(tmpDir, 'index.html'), updatedCleanHtml, 'utf8');

    applyRendererCssPatch(tmpDir);
    const afterUpdateApply = fs.readFileSync(path.join(tmpDir, 'index.html'), 'utf8');
    assert.ok(afterUpdateApply.includes('client-hash222.css'));
    assert.equal(
      Buffer.byteLength(afterUpdateApply, 'utf8'),
      Buffer.byteLength(updatedCleanHtml, 'utf8')
    );

    const status = getRendererPatchStatus(tmpDir);
    assert.equal(status.cssExists, true);
    assert.equal(status.files.every(f => f.patched && f.hasBackup && f.sizeAligned), true);

    // 4. Restore must yield exact byte-for-byte clean HTML and delete CSS + backups
    restoreRendererCssPatch(tmpDir);
    assert.equal(fs.readFileSync(path.join(tmpDir, 'index.html'), 'utf8'), updatedCleanHtml);
    assert.equal(fs.readFileSync(path.join(tmpDir, 'space.html'), 'utf8'), originals.get('space.html'));
    assert.equal(fs.existsSync(path.join(tmpDir, 'assets', OVERRIDE_CSS_FILENAME)), false);
    assert.equal(fs.existsSync(path.join(tmpDir, 'index.html.codex-backup')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('passes official Orca CLI plugin validate & inspect when Orca is installed locally', (t) => {
  const installDir = detectOrcaInstallDir();
  if (!installDir) {
    t.skip('Orca not installed on this machine');
    return;
  }
  const orcaBin = resolveOrcaCliBin(installDir);
  if (!orcaBin) {
    t.skip('Orca CLI binary not found');
    return;
  }

  const validateOut = execFileSync(orcaBin, ['plugin', 'validate', THEME_REPO_ROOT], {
    encoding: 'utf8'
  });
  assert.ok(!/error/i.test(validateOut), `Unexpected validation error: ${validateOut}`);

  const inspectOut = execFileSync(orcaBin, ['plugin', 'inspect', THEME_REPO_ROOT], {
    encoding: 'utf8'
  });
  assert.ok(inspectOut.includes('Codex Light'));
  assert.ok(inspectOut.includes('Codex Dark'));
});
