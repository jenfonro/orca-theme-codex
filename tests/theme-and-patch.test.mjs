import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {
  applyRendererPatch,
  buildLoaderJs,
  detectOrcaInstallDir,
  getRendererPatchStatus,
  LOADER_JS_FILENAME,
  OVERRIDE_CSS_FILENAME,
  OVERRIDE_CSS_SOURCE,
  RENDERER_HTML_FILES,
  resolveOrcaCliBin,
  resolveRendererDir,
  restoreRendererPatch,
  THEME_REPO_ROOT
} from '../lib/renderer-patcher.mjs';
import activateWorker, { deactivate as deactivateWorker } from '../plugin/worker.mjs';

function withNoAsar(fn) {
  const prev = process.noAsar;
  process.noAsar = true;
  try {
    return fn();
  } finally {
    process.noAsar = prev;
  }
}

function writeMockAsar(asarPath, rendererFileSizes) {
  const rendererFiles = {};
  for (const [name, size] of Object.entries(rendererFileSizes)) {
    rendererFiles[name] = { size, unpacked: true };
  }
  const headerObj = {
    files: {
      out: {
        files: {
          renderer: {
            files: rendererFiles
          }
        }
      }
    }
  };
  const jsonBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
  const pad = (4 - (jsonBuf.length % 4)) % 4;
  const alignedJson = Buffer.concat([jsonBuf, Buffer.alloc(pad)]);
  const hdrPayloadLen = 4 + alignedJson.length;
  const headerPickleSize = 4 + hdrPayloadLen;
  const preamble = Buffer.alloc(16);
  preamble.writeUInt32LE(4, 0);
  preamble.writeUInt32LE(headerPickleSize, 4);
  preamble.writeUInt32LE(hdrPayloadLen, 8);
  preamble.writeUInt32LE(jsonBuf.length, 12);
  withNoAsar(() => fs.writeFileSync(asarPath, Buffer.concat([preamble, alignedJson])));
}

function buildSampleHtml(name, extraHeadLines = []) {
  const lines = [
    '<!doctype html>',
    '<html class="native-shell">',
    '  <head>',
    '    <meta charset="UTF-8" />',
    `    <title>${name}</title>`
  ];
  if (name === 'index.html' || name === 'popout.html') {
    lines.push(
      '    <!-- CSP is relaxed during development; electron-vite injects a stricter policy for production builds -->'
    );
  }
  for (let i = 0; i < 24; i++) {
    lines.push(`    <link rel="modulepreload" crossorigin href="./assets/chunk-${i}.js">`);
  }
  lines.push('    <link rel="stylesheet" crossorigin href="./assets/client-hash1.css">');
  for (const line of extraHeadLines) {
    lines.push(line);
  }
  lines.push('  </head>', '', '  <body>', '    <div id="root"></div>', '  </body>', '</html>', '');
  return lines.join('\r\n');
}

function createMockBrowserEnv(initialStorage = {}) {
  const store = new Map(Object.entries(initialStorage));
  const headChildren = [];
  const listeners = new Map();
  const observerCallbacks = [];

  const documentElement = {
    style: {},
    appendChild(node) {
      headChildren.push(node);
      return node;
    }
  };

  const head = {
    appendChild(node) {
      headChildren.push(node);
      return node;
    }
  };

  const document = {
    head,
    documentElement,
    createElement(tag) {
      const attrs = new Map();
      const node = {
        tagName: tag.toUpperCase(),
        id: '',
        rel: '',
        href: '',
        disabled: false,
        setAttribute(k, v) {
          attrs.set(k, String(v));
          if (k === 'href') this.href = String(v);
        },
        getAttribute(k) {
          if (k === 'href') return this.href || attrs.get(k) || null;
          return attrs.get(k) ?? null;
        },
        remove() {
          const idx = headChildren.indexOf(node);
          if (idx !== -1) headChildren.splice(idx, 1);
        }
      };
      return node;
    },
    getElementById(id) {
      return headChildren.find((el) => el.id === id) || null;
    }
  };

  class MockMutationObserver {
    constructor(cb) {
      this._cb = cb;
      this._active = false;
    }
    observe() {
      this._active = true;
      observerCallbacks.push(this);
    }
    disconnect() {
      this._active = false;
    }
  }

  const localStorage = {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
    removeItem(k) {
      store.delete(k);
    }
  };

  const windowObj = {
    localStorage,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    }
  };

  return {
    window: windowObj,
    document,
    headChildren,
    localStorage,
    MutationObserver: MockMutationObserver,
    triggerHtmlStyleMutation() {
      for (const obs of observerCallbacks) {
        if (obs._active) obs._cb([]);
      }
    },
    dispatchStorage(key) {
      for (const fn of listeners.get('storage') || []) {
        fn({ key });
      }
    }
  };
}

test('plugin manifest, app themes, and terminal themes strictly conform to schema rules', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(THEME_REPO_ROOT, 'orca-plugin.json'), 'utf8'));
  assert.equal(manifest.manifestVersion, 2);
  assert.equal(manifest.id, 'theme-codex');
  assert.equal(manifest.execution, 'trusted-worker');
  assert.equal(manifest.main, 'plugin/worker.mjs');
  assert.equal(manifest.pluginApi, 1);
  assert.deepEqual(manifest.capabilities, [{ kind: 'notifications:show' }]);
  assert.equal(manifest.contributes.themes.length, 2);
  assert.equal(manifest.contributes.terminalThemes.length, 2);
  assert.equal(manifest.contributes.commands.length, 2);
  assert.equal(manifest.contributes.statusBarItems.length, 1);
  assert.equal(fs.existsSync(path.join(THEME_REPO_ROOT, manifest.main)), true);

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

test('CSS override file has valid braces, verified selectors, and isolates third-party extension UI', () => {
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

  // Never pollute non-popup [role="listbox"] or third-party extension controls/portals
  assert.equal(/\[role="listbox"\]/.test(css), false, 'Must not target bare [role="listbox"]');
  assert.equal(css.includes('.lucide-undo2'), false, 'Must not include nonexistent .lucide-undo2');
  assert.equal(
    /\[data-composer-control="model"\]\s+button\s*\{/.test(css),
    false,
    'Must not target arbitrary third-party buttons mounted inside [data-composer-control="model"]'
  );
  assert.equal(
    /(^|\n)textarea:not\(\[data-composer-field\] \*\)/.test(css),
    false,
    'Must scope bare textarea rule inside #root to avoid breaking third-party body portals'
  );
  assert.equal(
    /(^|\n)\[role="menu"\],/.test(css),
    false,
    'Must scope bare [role="menu"] rule inside #root or Radix popper wrapper'
  );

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
  assert.ok(
    svgDataUris.length >= 36,
    `Expected official monochrome + light/dark subagent SVGs, found ${svgDataUris.length}`
  );
  for (const [idx, [, payload]] of svgDataUris.entries()) {
    assert.equal(payload.includes('#'), false, `SVG data URI #${idx + 1} contains unencoded '#' which truncates SVG`);
    const svg = decodeURIComponent(payload).trim();
    assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'), `SVG data URI #${idx + 1} is not a complete <svg>`);
  }
});

test('desktop app.asar patcher preserves exact byte length, upgrades legacy tags, and never overwrites other extensions', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-theme-codex-desktop-'));
  try {
    const resourcesDir = path.join(tmpRoot, 'resources');
    const rendererDir = path.join(resourcesDir, 'app.asar.unpacked', 'out', 'renderer');
    fs.mkdirSync(path.join(rendererDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(rendererDir, '.orca-web-client-files.json'), '["web-index.html"]\n', 'utf8');

    const extATag = '<script defer src="../../../orca-agy-multi-ui.js" data-orca-agy-multi="1"></script>';
    const extBTag = '<script defer src="../../../custom-ext-b.js" data-third-party-ext="1"></script>';
    const asarSizes = {};

    for (const name of RENDERER_HTML_FILES) {
      const sample = buildSampleHtml(name, [`    ${extATag}`]);
      fs.writeFileSync(path.join(rendererDir, name), sample, 'utf8');
      asarSizes[name] = Buffer.byteLength(sample, 'utf8');
    }
    writeMockAsar(path.join(resourcesDir, 'app.asar'), asarSizes);

    // Also plant a stale legacy `.codex-backup` (without extA) to prove we never blindly restore it
    fs.writeFileSync(
      path.join(rendererDir, 'index.html.codex-backup'),
      buildSampleHtml('index.html'),
      'utf8'
    );

    // 1. First apply — exact byte length aligned, extA preserved, legacy backup cleaned up
    const res1 = applyRendererPatch(rendererDir, { resourcesDir });
    assert.equal(res1.patchedFiles.length, 4);
    assert.equal(res1.needsReload, true);
    assert.equal(fs.existsSync(path.join(resourcesDir, OVERRIDE_CSS_FILENAME)), true);
    assert.equal(fs.existsSync(path.join(resourcesDir, LOADER_JS_FILENAME)), true);
    assert.equal(fs.existsSync(path.join(rendererDir, 'index.html.codex-backup')), false);

    for (const desktopName of ['index.html', 'popout.html', 'space.html']) {
      const patched = fs.readFileSync(path.join(rendererDir, desktopName), 'utf8');
      assert.equal(Buffer.byteLength(patched, 'utf8'), asarSizes[desktopName]);
      assert.ok(patched.includes(extATag), `${desktopName} must preserve pre-existing extension A`);
      assert.ok(patched.includes('src="../../../codex-loader.js" data-orca-theme-codex="1"'));
      assert.equal((patched.match(/data-orca-theme-codex=/g) || []).length, 1);
    }

    // 2. Second apply is idempotent (needsReload === false)
    const afterFirst = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
    const res2 = applyRendererPatch(rendererDir, { resourcesDir });
    assert.equal(res2.needsReload, false);
    assert.equal(fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8'), afterFirst);

    // 3. Simulate a SECOND unknown extension B installing AFTER Codex (reclaiming 79 bytes of head spaces)
    {
      const idxPath = path.join(rendererDir, 'index.html');
      const cur = fs.readFileSync(idxPath, 'utf8');
      const eol = '\r\n';
      const insert = `${extBTag}${eol}`;
      let head = cur.slice(0, cur.indexOf('</head>'));
      const tail = cur.slice(cur.indexOf('</head>'));
      let left = Buffer.byteLength(insert, 'utf8');
      const lines = head.split(eol);
      for (let i = 0; i < lines.length && left > 0; i++) {
        const m = lines[i].match(/^( +)(?=<)/);
        if (!m) continue;
        const take = Math.min(m[1].length, left);
        lines[i] = lines[i].slice(take);
        left -= take;
      }
      head = lines.join(eol);
      const withExtB = `${head}${insert}${tail}`;
      assert.equal(Buffer.byteLength(withExtB, 'utf8'), asarSizes['index.html']);
      fs.writeFileSync(idxPath, withExtB, 'utf8');
    }

    // 4. Re-applying Codex MUST preserve BOTH extension A AND extension B
    applyRendererPatch(rendererDir, { resourcesDir });
    const afterReapply = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
    assert.equal(Buffer.byteLength(afterReapply, 'utf8'), asarSizes['index.html']);
    assert.ok(afterReapply.includes(extATag), 'Must preserve extension A on re-apply');
    assert.ok(afterReapply.includes(extBTag), 'Must preserve post-installed extension B on re-apply');
    assert.equal((afterReapply.match(/data-orca-theme-codex=/g) || []).length, 1);

    // 5. Restoring Codex MUST preserve BOTH extension A AND extension B while keeping exact byte length
    restoreRendererPatch(rendererDir, resourcesDir);
    const afterRestore = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
    assert.equal(Buffer.byteLength(afterRestore, 'utf8'), asarSizes['index.html']);
    assert.ok(afterRestore.includes(extATag), 'Must preserve extension A on restore');
    assert.ok(afterRestore.includes(extBTag), 'Must preserve extension B on restore');
    assert.equal(afterRestore.includes('data-orca-theme-codex='), false);
    assert.equal(fs.existsSync(path.join(resourcesDir, OVERRIDE_CSS_FILENAME)), false);
    assert.equal(fs.existsSync(path.join(resourcesDir, LOADER_JS_FILENAME)), false);

    // 6. Repeated apply -> restore cycles reuse padding spaces without exhausting head whitespace
    for (let round = 0; round < 5; round++) {
      applyRendererPatch(rendererDir, { resourcesDir });
      assert.equal(Buffer.byteLength(fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8'), 'utf8'), asarSizes['index.html']);
      restoreRendererPatch(rendererDir, resourcesDir);
      assert.equal(Buffer.byteLength(fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8'), 'utf8'), asarSizes['index.html']);
    }

    // 7. Upgrading from a legacy v1.0 `<link ... data-orca-theme-codex="1">` replaces it cleanly
    const legacyTag = '<link rel="stylesheet" href="../../../codex-override.css" data-orca-theme-codex="1">';
    const baseClean = buildSampleHtml('popout.html', [`    ${extATag}`]);
    const legacyHtml = baseClean.replace('</head>', `    ${legacyTag}\r\n</head>`);
    // Trim extra bytes to match asarSize
    const excess = Buffer.byteLength(legacyHtml, 'utf8') - asarSizes['popout.html'];
    const alignedLegacy = legacyHtml.replace(
      '    <!-- CSP is relaxed during development; electron-vite injects a stricter policy for production builds -->\r\n',
      ' '.repeat(
        Buffer.byteLength(
          '    <!-- CSP is relaxed during development; electron-vite injects a stricter policy for production builds -->\r\n',
          'utf8'
        ) - excess
      )
    );
    fs.writeFileSync(path.join(rendererDir, 'popout.html'), alignedLegacy, 'utf8');
    applyRendererPatch(rendererDir, { resourcesDir });
    const upgraded = fs.readFileSync(path.join(rendererDir, 'popout.html'), 'utf8');
    assert.equal(Buffer.byteLength(upgraded, 'utf8'), asarSizes['popout.html']);
    assert.equal(upgraded.includes('<link rel="stylesheet" href="../../../codex-override.css"'), false);
    assert.ok(upgraded.includes('src="../../../codex-loader.js" data-orca-theme-codex="1"'));
    assert.ok(upgraded.includes(extATag));

    const status = getRendererPatchStatus(rendererDir, resourcesDir);
    assert.equal(status.cssExists, true);
    assert.equal(status.loaderExists, true);
    assert.equal(status.files.every((f) => f.patched && f.sizeAligned), true);
  } finally {
    withNoAsar(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  }
});

test('standalone Linux server layout uses content-hashed web assets, updates manifest, and preserves other extensions', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-theme-codex-server-'));
  try {
    const rendererDir = path.join(tmpRoot, 'out', 'renderer');
    fs.mkdirSync(path.join(rendererDir, 'assets'), { recursive: true });

    const agyWebTag = '<script defer src="/__multi/ui.js" data-orca-agy-multi="1"></script>';
    fs.writeFileSync(path.join(rendererDir, 'web-index.html'), buildSampleHtml('web-index.html', [`    ${agyWebTag}`]), 'utf8');
    fs.writeFileSync(path.join(rendererDir, 'index.html'), buildSampleHtml('index.html', [`    ${agyWebTag}`]), 'utf8');
    fs.writeFileSync(path.join(rendererDir, '.orca-web-client-files.json'), '["web-index.html","assets/client.css"]\n', 'utf8');
    assert.equal(resolveRendererDir(tmpRoot), rendererDir);

    const res1 = applyRendererPatch(rendererDir);
    assert.equal(res1.isStandaloneServer, true);
    assert.equal(res1.manifestChanged, true);
    assert.match(res1.webCssName, /^codex-override\.[a-f0-9]{8}\.css$/);
    assert.match(res1.webLoaderName, /^codex-loader\.[a-f0-9]{8}\.js$/);

    const manifest1 = JSON.parse(fs.readFileSync(path.join(rendererDir, '.orca-web-client-files.json'), 'utf8'));
    assert.ok(manifest1.includes(`assets/${res1.webCssName}`));
    assert.ok(manifest1.includes(`assets/${res1.webLoaderName}`));

    const webHtml1 = fs.readFileSync(path.join(rendererDir, 'web-index.html'), 'utf8');
    assert.ok(webHtml1.includes(agyWebTag));
    assert.ok(webHtml1.includes(`src="./assets/${res1.webLoaderName}" data-orca-theme-codex="1"`));

    // Simulate CSS update: old hashed assets & manifest entries must be replaced cleanly
    const altCssPath = path.join(tmpRoot, 'alt.css');
    fs.writeFileSync(altCssPath, '/* updated */ :root { --x: 1; }\n', 'utf8');
    const res2 = applyRendererPatch(rendererDir, { cssSourcePath: altCssPath });
    assert.notEqual(res2.webCssName, res1.webCssName);
    assert.equal(fs.existsSync(path.join(rendererDir, 'assets', res1.webCssName)), false);
    assert.equal(fs.existsSync(path.join(rendererDir, 'assets', res1.webLoaderName)), false);
    assert.equal(fs.existsSync(path.join(rendererDir, 'assets', res2.webCssName)), true);

    const manifest2 = JSON.parse(fs.readFileSync(path.join(rendererDir, '.orca-web-client-files.json'), 'utf8'));
    assert.equal(manifest2.includes(`assets/${res1.webCssName}`), false);
    assert.ok(manifest2.includes(`assets/${res2.webCssName}`));

    // Restore removes only Codex tags & assets while preserving agyWebTag
    const restoreRes = restoreRendererPatch(rendererDir);
    assert.equal(restoreRes.manifestChanged, true);
    const webAfterRestore = fs.readFileSync(path.join(rendererDir, 'web-index.html'), 'utf8');
    assert.ok(webAfterRestore.includes(agyWebTag));
    assert.equal(webAfterRestore.includes('data-orca-theme-codex='), false);
    const manifestAfterRestore = JSON.parse(fs.readFileSync(path.join(rendererDir, '.orca-web-client-files.json'), 'utf8'));
    assert.deepEqual(manifestAfterRestore, ['web-index.html', 'assets/client.css']);
  } finally {
    withNoAsar(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  }
});

test('codex-loader.js dynamically toggles stylesheet on theme switch in desktop and web modes', async () => {
  // Desktop mode: inactive unless a Codex plugin theme is selected
  {
    const env = createMockBrowserEnv();
    const code = buildLoaderJs({ cssHref: '../../../codex-override.css?v=12345678', mode: 'desktop' });
    vm.runInNewContext(code, {
      window: env.window,
      document: env.document,
      localStorage: env.localStorage,
      MutationObserver: env.MutationObserver,
      queueMicrotask
    });

    assert.equal(env.headChildren.length, 0, 'Desktop loader must stay disabled on built-in Orca theme');

    // Select Codex Light -> MutationObserver + microtask activates CSS immediately
    env.localStorage.setItem(
      'orca.pluginAppTheme.lastApplied',
      JSON.stringify({ id: 'plugin:jenfonro.theme-codex/codex-light', base: 'light' })
    );
    env.triggerHtmlStyleMutation();
    await Promise.resolve();
    assert.equal(env.headChildren.length, 1);
    assert.equal(env.headChildren[0].href, '../../../codex-override.css?v=12345678');

    // Switch to another theme -> deactivates CSS immediately
    env.localStorage.setItem(
      'orca.pluginAppTheme.lastApplied',
      JSON.stringify({ id: 'plugin:stablyai.orca-github-vscode-theme/github-light', base: 'light' })
    );
    env.triggerHtmlStyleMutation();
    await Promise.resolve();
    assert.equal(env.headChildren.length, 0);

    // Select Codex Dark via cross-window storage event (local publisher) -> activates CSS
    env.localStorage.setItem(
      'orca.pluginAppTheme.lastApplied',
      JSON.stringify({ id: 'plugin:local.theme-codex/codex-dark', base: 'dark' })
    );
    env.dispatchStorage('orca.pluginAppTheme.lastApplied');
    assert.equal(env.headChildren.length, 1);

    // Disable/uninstall plugin clears lastApplied -> deactivates CSS
    env.localStorage.removeItem('orca.pluginAppTheme.lastApplied');
    env.triggerHtmlStyleMutation();
    await Promise.resolve();
    assert.equal(env.headChildren.length, 0);
  }

  // Web mode: active by default on headless server without plugin service, supports web toggle
  {
    const env = createMockBrowserEnv();
    const code = buildLoaderJs({ cssHref: './assets/codex-override.abcd1234.css', mode: 'web' });
    vm.runInNewContext(code, {
      window: env.window,
      document: env.document,
      localStorage: env.localStorage,
      MutationObserver: env.MutationObserver,
      queueMicrotask
    });

    assert.equal(env.headChildren.length, 1);
    assert.equal(env.headChildren[0].href, './assets/codex-override.abcd1234.css');

    env.window.__orcaThemeCodex.setWebEnabled(false);
    assert.equal(env.headChildren.length, 0);

    env.window.__orcaThemeCodex.setWebEnabled(true);
    assert.equal(env.headChildren.length, 1);
  }
});

test('plugin worker auto-patches on first activation, hides status item once synced, and supports restore command', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-theme-codex-worker-'));
  const prevEnv = process.env.ORCA_INSTALL_DIR;
  try {
    const resourcesDir = path.join(tmpRoot, 'resources');
    const rendererDir = path.join(resourcesDir, 'app.asar.unpacked', 'out', 'renderer');
    fs.mkdirSync(path.join(rendererDir, 'assets'), { recursive: true });
    const otherTag = '<script defer src="../../../other-plugin.js" data-other="1"></script>';
    const sample = buildSampleHtml('index.html', [`    ${otherTag}`]);
    fs.writeFileSync(path.join(rendererDir, 'index.html'), sample, 'utf8');
    writeMockAsar(path.join(resourcesDir, 'app.asar'), { 'index.html': Buffer.byteLength(sample, 'utf8') });

    process.env.ORCA_INSTALL_DIR = tmpRoot;
    const calls = [];
    const commands = new Map();
    const mockOrca = {
      grantedCapabilities: ['notifications:show'],
      log() {},
      commands: {
        register(id, fn) {
          commands.set(id, fn);
          return { dispose() {} };
        }
      },
      host: {
        async call(method, params) {
          calls.push({ method, params });
          return { ok: true };
        }
      }
    };

    // First activation: patches HTML, shows reload status bar item & desktop notification
    await activateWorker(mockOrca);
    assert.ok(commands.has('codex.apply'));
    assert.ok(commands.has('codex.restore'));
    assert.equal(calls.some((c) => c.method === 'statusBar.update' && c.params.visible === true), true);
    assert.equal(calls.some((c) => c.method === 'notifications.show'), true);

    const patchedHtml = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
    assert.ok(patchedHtml.includes('data-orca-theme-codex="1"'));
    assert.ok(patchedHtml.includes(otherTag));

    // Second activation (subsequent Orca launch): hides status bar item, does not spam notifications
    calls.length = 0;
    await activateWorker(mockOrca);
    assert.equal(calls.some((c) => c.method === 'statusBar.update' && c.params.visible === false), true);
    assert.equal(calls.some((c) => c.method === 'notifications.show'), false);

    // deactivate() must NOT strip HTML on normal app shutdown
    deactivateWorker();
    assert.ok(fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8').includes('data-orca-theme-codex="1"'));

    // Explicit `codex.restore` command removes our tag while keeping otherTag intact
    await commands.get('codex.restore')();
    const restoredHtml = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
    assert.equal(restoredHtml.includes('data-orca-theme-codex='), false);
    assert.ok(restoredHtml.includes(otherTag));
  } finally {
    if (prevEnv === undefined) delete process.env.ORCA_INSTALL_DIR;
    else process.env.ORCA_INSTALL_DIR = prevEnv;
    withNoAsar(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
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

test('readAsarRendererSizes and applyRendererPatch work inside Electron ELECTRON_RUN_AS_NODE runtime (no EISDIR on app.asar)', (t) => {
  const installDir = detectOrcaInstallDir();
  if (!installDir) {
    t.skip('Orca not installed on this machine');
    return;
  }
  const electronExe =
    process.platform === 'win32'
      ? path.join(installDir, 'Orca.exe')
      : process.platform === 'darwin'
        ? path.join(installDir, 'MacOS', 'Orca')
        : path.join(installDir, 'orca');
  if (!fs.existsSync(electronExe)) {
    t.skip('Electron desktop executable not found');
    return;
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-theme-codex-electron-'));
  try {
    const resourcesDir = path.join(tmpRoot, 'resources');
    const rendererDir = path.join(resourcesDir, 'app.asar.unpacked', 'out', 'renderer');
    fs.mkdirSync(path.join(rendererDir, 'assets'), { recursive: true });
    const sample = buildSampleHtml('index.html', [
      '    <script defer src="../../../orca-agy-multi-ui.js" data-orca-agy-multi="1"></script>'
    ]);
    fs.writeFileSync(path.join(rendererDir, 'index.html'), sample, 'utf8');
    const expectedSize = Buffer.byteLength(sample, 'utf8');
    writeMockAsar(path.join(resourcesDir, 'app.asar'), { 'index.html': expectedSize });

    const probeScript = path.join(tmpRoot, 'probe.mjs');
    const patcherUrl = new URL('../lib/renderer-patcher.mjs', import.meta.url).href;
    fs.writeFileSync(
      probeScript,
      `import { applyRendererPatch, readAsarRendererSizes } from ${JSON.stringify(patcherUrl)};\n` +
        `const sizes = readAsarRendererSizes(${JSON.stringify(resourcesDir)});\n` +
        `const res = applyRendererPatch(${JSON.stringify(rendererDir)}, { resourcesDir: ${JSON.stringify(resourcesDir)} });\n` +
        `console.log(JSON.stringify({ asarIndexSize: sizes.get('index.html'), patched: res.patchedFiles, needsReload: res.needsReload }));\n`,
      'utf8'
    );

    const out = execFileSync(electronExe, [probeScript], {
      encoding: 'utf8',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    }).trim();
    const parsed = JSON.parse(out.split(/\r?\n/).pop());
    assert.equal(parsed.asarIndexSize, expectedSize);
    assert.deepEqual(parsed.patched, ['index.html']);
    assert.equal(parsed.needsReload, true);

    const patched = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
    assert.equal(Buffer.byteLength(patched, 'utf8'), expectedSize);
    assert.ok(patched.includes('data-orca-agy-multi="1"'));
    assert.ok(patched.includes('data-orca-theme-codex="1"'));
  } finally {
    withNoAsar(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  }
});
