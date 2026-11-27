#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const THEME_REPO_ROOT = path.resolve(__dirname, '..');
export const OVERRIDE_CSS_SOURCE = path.join(THEME_REPO_ROOT, 'styles', 'codex-override.css');
export const OVERRIDE_CSS_FILENAME = 'codex-override.css';
export const DESKTOP_HTML_FILES = ['index.html', 'popout.html', 'space.html'];
export const WEB_HTML_FILES = ['web-index.html'];
export const RENDERER_HTML_FILES = [...DESKTOP_HTML_FILES, ...WEB_HTML_FILES];
export const PLUGIN_FULL_ID = 'jenfonro.theme-codex';

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function detectOrcaInstallDir(explicitDir) {
  if (explicitDir) {
    const resolved = path.resolve(explicitDir);
    if (fs.existsSync(resolved)) return resolved;
    throw new Error(`Specified Orca path does not exist: ${resolved}`);
  }

  const envPath = process.env.ORCA_INSTALL_DIR?.trim();
  if (envPath && fs.existsSync(envPath)) {
    return path.resolve(envPath);
  }

  const candidates = [];
  if (process.platform === 'win32') {
    const realHome = os.homedir();
    const localAppData = process.env.LOCALAPPDATA || path.join(realHome, 'AppData', 'Local');
    candidates.push(
      path.join(localAppData, 'Programs', 'Orca'),
      path.join(localAppData, 'Programs', 'orca'),
      path.join(realHome, 'AppData', 'Local', 'Programs', 'Orca'),
      'C:\\Program Files\\Orca'
    );
    const sysDrive = process.env.SystemDrive || 'C:';
    const usersRoot = path.join(`${sysDrive}\\`, 'Users');
    if (fs.existsSync(usersRoot)) {
      for (const entry of fs.readdirSync(usersRoot, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          candidates.push(path.join(usersRoot, entry.name, 'AppData', 'Local', 'Programs', 'Orca'));
        }
      }
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Orca.app/Contents',
      path.join(os.homedir(), 'Applications', 'Orca.app', 'Contents')
    );
  } else {
    candidates.push('/opt/Orca', '/usr/lib/orca', path.join(os.homedir(), '.local', 'share', 'orca'));
  }

  for (const candidate of candidates) {
    const rendererDir = resolveRendererDir(candidate);
    if (rendererDir && fs.existsSync(path.join(rendererDir, 'index.html'))) {
      return candidate;
    }
  }
  return null;
}

export function resolveResourcesDir(orcaInstallDir) {
  for (const sub of ['resources', 'Resources', '.']) {
    const p = path.join(orcaInstallDir, sub);
    if (fs.existsSync(path.join(p, 'app.asar.unpacked', 'out', 'renderer'))) {
      return p;
    }
  }
  if (fs.existsSync(path.join(orcaInstallDir, 'index.html'))) {
    return orcaInstallDir;
  }
  return null;
}

export function resolveRendererDir(orcaInstallDir) {
  if (fs.existsSync(path.join(orcaInstallDir, 'index.html'))) {
    return orcaInstallDir;
  }
  const resDir = resolveResourcesDir(orcaInstallDir);
  if (!resDir) return null;
  return path.join(resDir, 'app.asar.unpacked', 'out', 'renderer');
}

export function resolveOrcaCliBin(orcaInstallDir) {
  const resDir = resolveResourcesDir(orcaInstallDir);
  if (!resDir) return null;
  const binNames = process.platform === 'win32' ? ['orca.exe', 'orca.cmd'] : ['orca'];
  for (const name of binNames) {
    const binPath = path.join(resDir, 'bin', name);
    if (fs.existsSync(binPath)) return binPath;
  }
  return null;
}

/**
 * Reads expected renderer file sizes from `app.asar`'s JSON header when present.
 * Why this matters: Electron's `file://.../app.asar/out/renderer/index.html` reader slices
 * `unpacked: true` files strictly up to `header.size` bytes! If a patched HTML grows by even 1 byte,
 * Electron truncates `</head><body><div id="root"></div>` at `header.size`, causing a white screen.
 */
export function readAsarRendererSizes(resourcesDir) {
  const sizes = new Map();
  if (!resourcesDir) return sizes;
  const asarPath = path.join(resourcesDir, 'app.asar');
  if (!fs.existsSync(asarPath)) return sizes;

  const fd = fs.openSync(asarPath, 'r');
  try {
    const preamble = Buffer.alloc(16);
    fs.readSync(fd, preamble, 0, 16, 0);
    const jsonLen = preamble.readUInt32LE(12);
    const jsonBuf = Buffer.alloc(jsonLen);
    fs.readSync(fd, jsonBuf, 0, jsonLen, 16);
    const header = JSON.parse(jsonBuf.toString('utf8'));
    const rendererFiles = header?.files?.out?.files?.renderer?.files ?? {};
    for (const [name, meta] of Object.entries(rendererFiles)) {
      if (meta && typeof meta.size === 'number') {
        sizes.set(name, meta.size);
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  return sizes;
}

export function isPatchedHtml(html) {
  return html.includes('data-orca-theme-codex=') || html.includes('data-orca-codex-override=');
}

/**
 * Injects `<link rel="stylesheet" href="..." data-orca-theme-codex="1">` before `</head>`
 * while keeping `Buffer.byteLength(output, 'utf8') === targetByteLength` to the exact byte
 * by reclaiming inert HTML comments and leading `<head>` indentation spaces.
 */
export function injectExactByteLengthLink(cleanHtml, href, targetByteLength) {
  const eol = cleanHtml.includes('\r\n') ? '\r\n' : '\n';
  const headCloseMatch = cleanHtml.match(/<\/head>/i);
  if (!headCloseMatch || headCloseMatch.index === undefined) {
    throw new Error('Could not locate </head> tag in renderer HTML.');
  }

  const headPart = cleanHtml.slice(0, headCloseMatch.index);
  const tailPart = cleanHtml.slice(headCloseMatch.index);

  const buildTag = (padSpaces) =>
    `${' '.repeat(padSpaces)}<link rel="stylesheet" href="${href}" data-orca-theme-codex="1">${eol}`;

  const minTagBytes = Buffer.byteLength(buildTag(0), 'utf8');

  if (targetByteLength === null || targetByteLength === undefined) {
    return `${headPart}    ${buildTag(0)}${tailPart}`;
  }

  let workingHead = headPart;
  let freedBytes = 0;

  // 1. Strip inert HTML comments inside <head> (e.g. electron-vite dev CSP note)
  workingHead = workingHead.replace(/[ \t]*<!--[\s\S]*?-->\r?\n?/g, (commentMatch) => {
    freedBytes += Buffer.byteLength(commentMatch, 'utf8');
    return '';
  });

  // 2. If still short on byte budget (e.g. space.html has no comments), reclaim leading spaces on <head> lines
  if (freedBytes < minTagBytes) {
    const lines = workingHead.split(eol);
    for (let i = 0; i < lines.length && freedBytes < minTagBytes; i++) {
      const m = lines[i].match(/^( +)(?=<)/);
      if (!m) continue;
      const removable = Math.min(m[1].length, minTagBytes - freedBytes);
      lines[i] = lines[i].slice(removable);
      freedBytes += removable;
    }
    workingHead = lines.join(eol);
  }

  if (freedBytes < minTagBytes) {
    throw new Error(
      `Insufficient inert whitespace/comments in <head> to preserve byte size (${freedBytes} < ${minTagBytes}).`
    );
  }

  const padSpaces = freedBytes - minTagBytes;
  const patched = `${workingHead}${buildTag(padSpaces)}${tailPart}`;
  const actualBytes = Buffer.byteLength(patched, 'utf8');
  if (actualBytes !== targetByteLength) {
    throw new Error(
      `Byte-length invariant violated: expected ${targetByteLength} bytes, got ${actualBytes} bytes.`
    );
  }
  return patched;
}

function updateWebClientManifest(rendererDir, addAsset) {
  const manifestPath = path.join(rendererDir, '.orca-web-client-files.json');
  if (!fs.existsSync(manifestPath)) return;
  const entry = `assets/${OVERRIDE_CSS_FILENAME}`;
  const list = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(list)) return;
  const has = list.includes(entry);
  if (addAsset && !has) {
    list.push(entry);
    fs.writeFileSync(manifestPath, `${JSON.stringify(list, null, 2)}\n`, 'utf8');
  } else if (!addAsset && has) {
    const next = list.filter((item) => item !== entry);
    fs.writeFileSync(manifestPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  }
}

export function applyRendererCssPatch(rendererDir, cssSourcePath = OVERRIDE_CSS_SOURCE, resourcesDir = null) {
  if (!fs.existsSync(rendererDir)) {
    throw new Error(`Renderer directory not found: ${rendererDir}`);
  }
  const inferredResourcesDir =
    resourcesDir ??
    (path.basename(rendererDir) === 'renderer'
      ? path.resolve(rendererDir, '..', '..', '..')
      : null);

  const cssContent = fs.readFileSync(cssSourcePath, 'utf8');

  // 1. Place CSS at `<resources>/codex-override.css` (outside `app.asar` virtual URL space so
  //    `../../../codex-override.css` loads directly from OS filesystem with no asar size cap)
  const destPaths = [];
  if (inferredResourcesDir && fs.existsSync(inferredResourcesDir)) {
    const resCss = path.join(inferredResourcesDir, OVERRIDE_CSS_FILENAME);
    fs.writeFileSync(resCss, cssContent, 'utf8');
    destPaths.push(resCss);
  }
  // 2. Also place under `out/renderer/assets/codex-override.css` for `orca serve` (`web-index.html`)
  const assetsDir = path.join(rendererDir, 'assets');
  if (fs.existsSync(assetsDir)) {
    const assetCss = path.join(assetsDir, OVERRIDE_CSS_FILENAME);
    fs.writeFileSync(assetCss, cssContent, 'utf8');
    destPaths.push(assetCss);
  } else {
    const localCss = path.join(rendererDir, OVERRIDE_CSS_FILENAME);
    fs.writeFileSync(localCss, cssContent, 'utf8');
    destPaths.push(localCss);
  }
  // Clean up legacy root `out/renderer/codex-override.css` if assetsDir exists
  if (fs.existsSync(assetsDir) && fs.existsSync(path.join(rendererDir, OVERRIDE_CSS_FILENAME))) {
    fs.unlinkSync(path.join(rendererDir, OVERRIDE_CSS_FILENAME));
  }

  updateWebClientManifest(rendererDir, true);

  const asarSizes = readAsarRendererSizes(inferredResourcesDir);
  const patchedFiles = [];

  for (const name of RENDERER_HTML_FILES) {
    const htmlPath = path.join(rendererDir, name);
    if (!fs.existsSync(htmlPath)) continue;

    const backupPath = `${htmlPath}.codex-backup`;
    const diskHtml = fs.readFileSync(htmlPath, 'utf8');

    let cleanHtml;
    if (!isPatchedHtml(diskHtml)) {
      // Fresh unpatched file (either first install or overwritten by an Orca client update)
      cleanHtml = diskHtml;
      if (!fs.existsSync(backupPath) || sha256(fs.readFileSync(backupPath, 'utf8')) !== sha256(cleanHtml)) {
        fs.writeFileSync(backupPath, cleanHtml, 'utf8');
      }
    } else if (fs.existsSync(backupPath)) {
      cleanHtml = fs.readFileSync(backupPath, 'utf8');
    } else {
      throw new Error(`Missing clean backup for already-patched file: ${htmlPath}`);
    }

    const isDesktopEntry = DESKTOP_HTML_FILES.includes(name);
    const expectedBytes = isDesktopEntry
      ? (asarSizes.get(name) ?? Buffer.byteLength(cleanHtml, 'utf8'))
      : null;
    const cssHref = isDesktopEntry
      ? (inferredResourcesDir && fs.existsSync(path.join(inferredResourcesDir, 'app.asar'))
          ? `../../../${OVERRIDE_CSS_FILENAME}`
          : fs.existsSync(assetsDir)
            ? `./assets/${OVERRIDE_CSS_FILENAME}`
            : `./${OVERRIDE_CSS_FILENAME}`)
      : `./assets/${OVERRIDE_CSS_FILENAME}`;

    const nextHtml = injectExactByteLengthLink(cleanHtml, cssHref, expectedBytes);
    if (nextHtml !== diskHtml) {
      fs.writeFileSync(htmlPath, nextHtml, 'utf8');
    }
    patchedFiles.push(name);
  }

  return { destCssPath: destPaths[0], destPaths, patchedFiles };
}

export function restoreRendererCssPatch(rendererDir, resourcesDir = null) {
  if (!fs.existsSync(rendererDir)) {
    throw new Error(`Renderer directory not found: ${rendererDir}`);
  }
  const inferredResourcesDir =
    resourcesDir ??
    (path.basename(rendererDir) === 'renderer'
      ? path.resolve(rendererDir, '..', '..', '..')
      : null);

  const restoredFiles = [];
  for (const name of RENDERER_HTML_FILES) {
    const htmlPath = path.join(rendererDir, name);
    const backupPath = `${htmlPath}.codex-backup`;
    if (fs.existsSync(backupPath)) {
      const backupHtml = fs.readFileSync(backupPath, 'utf8');
      fs.writeFileSync(htmlPath, backupHtml, 'utf8');
      fs.unlinkSync(backupPath);
      restoredFiles.push(name);
    }
  }

  updateWebClientManifest(rendererDir, false);

  for (const candidate of [
    inferredResourcesDir ? path.join(inferredResourcesDir, OVERRIDE_CSS_FILENAME) : null,
    path.join(rendererDir, 'assets', OVERRIDE_CSS_FILENAME),
    path.join(rendererDir, OVERRIDE_CSS_FILENAME)
  ]) {
    if (candidate && fs.existsSync(candidate)) {
      fs.unlinkSync(candidate);
    }
  }

  return { restoredFiles };
}

export function getRendererPatchStatus(rendererDir, resourcesDir = null) {
  const inferredResourcesDir =
    resourcesDir ??
    (path.basename(rendererDir) === 'renderer'
      ? path.resolve(rendererDir, '..', '..', '..')
      : null);
  const asarSizes = readAsarRendererSizes(inferredResourcesDir);

  const cssExists = Boolean(
    (inferredResourcesDir && fs.existsSync(path.join(inferredResourcesDir, OVERRIDE_CSS_FILENAME))) ||
      fs.existsSync(path.join(rendererDir, 'assets', OVERRIDE_CSS_FILENAME)) ||
      fs.existsSync(path.join(rendererDir, OVERRIDE_CSS_FILENAME))
  );

  const files = [];
  for (const name of RENDERER_HTML_FILES) {
    const htmlPath = path.join(rendererDir, name);
    if (!fs.existsSync(htmlPath)) continue;
    const html = fs.readFileSync(htmlPath, 'utf8');
    const actualBytes = Buffer.byteLength(html, 'utf8');
    const asarSize = asarSizes.get(name) ?? null;
    files.push({
      name,
      patched: isPatchedHtml(html),
      hasBackup: fs.existsSync(`${htmlPath}.codex-backup`),
      actualBytes,
      asarSize,
      sizeAligned: asarSize === null || actualBytes === asarSize
    });
  }
  return { cssExists, files };
}

function resolveRealUserEnv() {
  const env = { ...process.env };
  if (process.platform === 'win32' && env.USERPROFILE) {
    const m = env.USERPROFILE.match(/^([A-Za-z]:\\Users\\[^\\]+)\\.+/);
    if (m && fs.existsSync(path.join(m[1], 'AppData', 'Roaming', 'Orca'))) {
      const realProfile = m[1];
      env.USERPROFILE = realProfile;
      env.HOME = realProfile;
      env.APPDATA = path.join(realProfile, 'AppData', 'Roaming');
      env.LOCALAPPDATA = path.join(realProfile, 'AppData', 'Local');
    }
  }
  return env;
}

function runOrcaPluginCli(orcaBin, args) {
  return execFileSync(orcaBin, ['plugin', ...args], {
    encoding: 'utf8',
    env: resolveRealUserEnv(),
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

function parseCliArgs(argv) {
  let action = 'apply';
  let orcaDir = null;
  let skipPlugin = false;
  let uninstallPlugin = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === 'apply' || arg === 'install' || arg === 'restore' || arg === 'uninstall' || arg === 'status') {
      action = arg === 'install' ? 'apply' : arg === 'uninstall' ? 'restore' : arg;
    } else if (arg === '--orca-dir' && argv[i + 1]) {
      orcaDir = argv[++i];
    } else if (arg === '--skip-plugin') {
      skipPlugin = true;
    } else if (arg === '--uninstall-plugin') {
      uninstallPlugin = true;
    }
  }
  return { action, orcaDir, skipPlugin, uninstallPlugin };
}

function main() {
  const { action, orcaDir, skipPlugin, uninstallPlugin } = parseCliArgs(process.argv.slice(2));
  const installDir = detectOrcaInstallDir(orcaDir);
  if (!installDir) {
    console.error('Could not auto-detect Orca installation. Pass --orca-dir <path>.');
    process.exit(1);
  }

  const resourcesDir = resolveResourcesDir(installDir);
  const rendererDir = resolveRendererDir(installDir);
  if (!rendererDir) {
    console.error(`Could not locate unpacked renderer directory under: ${installDir}`);
    process.exit(1);
  }

  const orcaBin = resolveOrcaCliBin(installDir);

  if (action === 'status') {
    const status = getRendererPatchStatus(rendererDir, resourcesDir);
    console.log(`Orca path    : ${installDir}`);
    console.log(`Renderer dir : ${rendererDir}`);
    console.log(`Override CSS : ${status.cssExists ? 'present' : 'absent'}`);
    for (const f of status.files) {
      const szNote = f.asarSize !== null ? `bytes=${f.actualBytes}/${f.asarSize} aligned=${f.sizeAligned}` : `bytes=${f.actualBytes}`;
      console.log(`  - ${f.name.padEnd(15)} patched=${f.patched} backup=${f.hasBackup} (${szNote})`);
    }
    if (orcaBin && !skipPlugin) {
      try {
        const listOut = runOrcaPluginCli(orcaBin, ['list']);
        const line = listOut.split(/\r?\n/).find(l => l.includes(PLUGIN_FULL_ID)) || '(not installed)';
        console.log(`Theme plugin : ${line}`);
      } catch (err) {
        console.log(`Theme plugin : (orca plugin list unavailable: ${err.message})`);
      }
    }
    return;
  }

  if (action === 'restore') {
    const res = restoreRendererCssPatch(rendererDir, resourcesDir);
    console.log(`Restored clean Orca renderer HTML (${res.restoredFiles.join(', ')}).`);
    if (uninstallPlugin && orcaBin) {
      try {
        runOrcaPluginCli(orcaBin, ['uninstall', PLUGIN_FULL_ID]);
        console.log(`Uninstalled theme plugin: ${PLUGIN_FULL_ID}`);
      } catch (err) {
        console.warn(`Note: plugin uninstall skipped (${err.message})`);
      }
    }
    return;
  }

  if (orcaBin && !skipPlugin) {
    const validateOut = runOrcaPluginCli(orcaBin, ['validate', THEME_REPO_ROOT]);
    if (validateOut) console.log(validateOut);
    const installOut = runOrcaPluginCli(orcaBin, ['install', THEME_REPO_ROOT]);
    if (installOut) console.log(installOut);
    try {
      runOrcaPluginCli(orcaBin, ['enable', PLUGIN_FULL_ID]);
    } catch {
      // Data-only plugins are enabled automatically on install in Orca
    }
  }

  const patchRes = applyRendererCssPatch(rendererDir, OVERRIDE_CSS_SOURCE, resourcesDir);
  console.log(`Applied Codex CSS override -> ${patchRes.destPaths.join(', ')}`);
  console.log(`Patched HTML entrypoints   -> ${patchRes.patchedFiles.join(', ')}`);
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main();
}
