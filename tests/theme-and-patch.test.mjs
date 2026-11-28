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

  // Never silently overwrite user font-family settings on :root or chat containers
  assert.equal(/--app-font-family\s*:/.test(css), false, 'Must not overwrite --app-font-family');
  assert.equal(/--chat-font-family\s*:/.test(css), false, 'Must not overwrite --chat-font-family');
  assert.equal(/--chat-code-font-family\s*:/.test(css), false, 'Must not overwrite --chat-code-font-family');
  assert.equal(/--font-sans\s*:/.test(css), false, 'Must not overwrite --font-sans');
  assert.equal(/--font-mono\s*:/.test(css), false, 'Must not overwrite --font-mono');

  // Never pollute non-popup [role="listbox"] (e.g. [data-worktree-sidebar] & [data-slot="command-list"])
  assert.equal(/\[role="listbox"\]/.test(css), false, 'Must not target bare [role="listbox"]');
  assert.equal(css.includes('.lucide-undo2'), false, 'Must not include nonexistent .lucide-undo2');

  // Every embedded SVG data URI must be well-formed, free of unescaped '#' fragment truncation, and free of non-official icons
  assert.equal(css.includes('M2.22 4.22a.53.53'), false, 'Must not contain non-official hand-authored plan SVG');
  for (const token of [
    '--codex-icon-plan',
    '--codex-icon-read',
    '--codex-icon-pencil',
    '--codex-icon-robot',
    '--codex-icon-brain',
    '--codex-icon-wrench',
    '--codex-subagent-avatar-0',
    '--codex-subagent-avatar-7'
  ]) {
    assert.ok(css.includes(`${token}:`), `Expected official icon token ${token}`);
  }

  // Regression assertions for turn-diff partial badge placement, full-row sweep shimmer, reasoning & tool icons
  assert.ok(
    css.includes('.group\\/chat-card:has(> div.space-y-1) > div:first-child > span:nth-child(3)'),
    'Expected turn-diff 3rd header span (e.g. partial diff) to be explicitly placed in right-side grid column'
  );
  assert.equal(
    css.includes('span:last-child:not(:nth-child(2))'),
    false,
    'Must not leave 3rd header span unmatched when 4th hide button span is present'
  );
  assert.ok(
    css.includes('button.group\\/tool-run[data-native-chat-tool-run-state="live"]') &&
      css.includes('codex-row-mask-shimmer'),
    'Expected full-row sweep shimmer on live tool-run summary'
  );
  assert.ok(
    css.includes('button.group\\/reasoning:not(:has(> span.sr-only)) > span.truncate::before'),
    'Expected reasoning fallback label rule for CLIs without duration'
  );
  assert.equal(
    css.includes('.lucide-file, .lucide-file-text, .lucide-wrench'),
    false,
    'Must not conflate .lucide-wrench with document icons'
  );
  assert.ok(
    css.includes('.group\\/chat-card > div.space-y-1 div[data-slot="collapsible-content"] > div.pl-2'),
    'Expected turn-diff expanded edit drawer selector to match 4-level CollapsibleContent DOM'
  );
  assert.equal(
    css.includes('.group\\/chat-card > div.space-y-1 > div > div > div.pl-2'),
    false,
    'Must not retain broken 3-level div.pl-2 selector'
  );

  const svgDataUris = [...css.matchAll(/url\("data:image\/svg\+xml,([^"]+)"\)/g)];
  assert.ok(svgDataUris.length >= 36, `Expected official monochrome + light/dark subagent SVGs, found ${svgDataUris.length}`);
  const decodedSvgs = svgDataUris.map(([, payload], idx) => {
    assert.equal(payload.includes('#'), false, `SVG data URI #${idx + 1} contains unencoded '#' which truncates SVG`);
    const svg = decodeURIComponent(payload).trim();
    assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'), `SVG data URI #${idx + 1} is not a complete <svg>`);
    return svg;
  });

  // Optional byte-for-byte verification against Official Codex app.asar when CODEX_ASAR_PATH is provided
  const codexAsarPath = process.env.CODEX_ASAR_PATH;
  if (codexAsarPath && fs.existsSync(codexAsarPath)) {
    const fd = fs.openSync(codexAsarPath, 'r');
    try {
      const hdr = Buffer.alloc(16);
      fs.readSync(fd, hdr, 0, 16, 0);
      const jsonLen = hdr.readUInt32LE(12);
      const jsonBuf = Buffer.alloc(jsonLen);
      fs.readSync(fd, jsonBuf, 0, jsonLen, 16);
      const tree = JSON.parse(jsonBuf.toString('utf8').replace(/\0+$/, ''));
      const baseOffset = 8 + hdr.readUInt32LE(4);

      const standaloneSvgs = new Set();
      const corpusParts = [];
      const walk = (node, rel = '') => {
        if (!node?.files) return;
        for (const [name, child] of Object.entries(node.files)) {
          const next = rel ? `${rel}/${name}` : name;
          if (child.files) {
            walk(child, next);
          } else if (
            child.offset !== undefined &&
            next.startsWith('webview/assets/') &&
            (next.endsWith('.svg') || (next.endsWith('.js') && child.size < 2_000_000))
          ) {
            const buf = Buffer.alloc(child.size);
            fs.readSync(fd, buf, 0, child.size, baseOffset + Number(child.offset));
            const text = buf.toString('utf8');
            if (next.endsWith('.svg')) standaloneSvgs.add(text.trim());
            corpusParts.push(text);
          }
        }
      };
      walk(tree);
      const corpus = corpusParts.join('\n');

      for (const [idx, svg] of decodedSvgs.entries()) {
        if (standaloneSvgs.has(svg)) continue;
        const paths = [...svg.matchAll(/\bd=['"]([^'"]+)['"]/g)].map((m) => m[1]);
        assert.ok(paths.length > 0, `SVG #${idx + 1} has no path d attribute and is not a standalone official SVG`);
        for (const d of paths) {
          assert.ok(corpus.includes(d), `SVG #${idx + 1} path d not found verbatim in Official Codex app.asar: ${d.slice(0, 60)}`);
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  }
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
