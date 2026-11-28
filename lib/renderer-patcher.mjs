import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const THEME_REPO_ROOT = path.resolve(__dirname, '..');
export const OVERRIDE_CSS_SOURCE = path.join(THEME_REPO_ROOT, 'styles', 'codex-override.css');
export const LOADER_JS_SOURCE = path.join(THEME_REPO_ROOT, 'styles', 'codex-loader.js');
export const OVERRIDE_CSS_FILENAME = 'codex-override.css';
export const LOADER_JS_FILENAME = 'codex-loader.js';
export const DESKTOP_HTML_FILES = ['index.html', 'popout.html', 'space.html'];
export const WEB_HTML_FILES = ['web-index.html'];
export const RENDERER_HTML_FILES = [...DESKTOP_HTML_FILES, ...WEB_HTML_FILES];
export const PLUGIN_FULL_ID = 'jenfonro.theme-codex';

const CODEX_TAG_RE =
  /[ \t]*(?:<link\b[^>]*\bdata-orca-(?:theme-codex|codex-override)=["']?1["']?[^>]*>|<script\b[^>]*\bdata-orca-(?:theme-codex|codex-override)=["']?1["']?[^>]*>\s*<\/script>)\r?\n?/gi;
const HASHED_ASSET_RE = /^codex-(?:override|loader)(?:\.[a-f0-9]+)?\.(?:css|js)$/i;
const MANIFEST_ASSET_RE = /^assets\/codex-(?:override|loader)(?:\.[a-f0-9]+)?\.(?:css|js)$/i;

export function shortHash(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 8);
}

export function resolveResourcesDir(orcaInstallDir) {
  if (!orcaInstallDir) return null;
  for (const sub of ['resources', 'Resources', '.']) {
    const candidate = path.join(orcaInstallDir, sub);
    if (fs.existsSync(path.join(candidate, 'app.asar.unpacked', 'out', 'renderer'))) {
      return candidate;
    }
  }
  return null;
}

export function resolveRendererDir(orcaInstallDir) {
  if (!orcaInstallDir) return null;
  if (fs.existsSync(path.join(orcaInstallDir, 'index.html'))) {
    return orcaInstallDir;
  }
  const resDir = resolveResourcesDir(orcaInstallDir);
  if (resDir) {
    return path.join(resDir, 'app.asar.unpacked', 'out', 'renderer');
  }
  const standaloneRenderer = path.join(orcaInstallDir, 'out', 'renderer');
  if (fs.existsSync(path.join(standaloneRenderer, 'index.html')) || fs.existsSync(path.join(standaloneRenderer, 'web-index.html'))) {
    return standaloneRenderer;
  }
  const appRenderer = path.join(orcaInstallDir, 'resources', 'app', 'out', 'renderer');
  if (fs.existsSync(path.join(appRenderer, 'index.html'))) {
    return appRenderer;
  }
  return null;
}

export function detectOrcaInstallDirFromExecPath(execPath = process.execPath) {
  if (!execPath) return null;
  let dir = path.dirname(path.resolve(execPath));
  for (let depth = 0; depth < 7; depth++) {
    const rendererDir = resolveRendererDir(dir);
    if (rendererDir) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function detectOrcaInstallDir(explicitDir, { execPath = null } = {}) {
  if (explicitDir) {
    const resolved = path.resolve(explicitDir);
    if (fs.existsSync(resolved)) return resolved;
    throw new Error(`Specified Orca path does not exist: ${resolved}`);
  }

  const envPath = process.env.ORCA_INSTALL_DIR?.trim();
  if (envPath && fs.existsSync(envPath)) {
    return path.resolve(envPath);
  }

  if (execPath) {
    const fromExec = detectOrcaInstallDirFromExecPath(execPath);
    if (fromExec) return fromExec;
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
    candidates.push(
      '/opt/server/orca-ide',
      '/opt/orca-ide',
      '/opt/Orca',
      '/usr/lib/orca',
      path.join(os.homedir(), '.local', 'share', 'orca')
    );
  }

  for (const candidate of candidates) {
    const rendererDir = resolveRendererDir(candidate);
    if (rendererDir) {
      return candidate;
    }
  }
  return null;
}

export function resolveOrcaCliBin(orcaInstallDir) {
  if (!orcaInstallDir) return null;
  const resDir = resolveResourcesDir(orcaInstallDir);
  const roots = resDir ? [resDir, orcaInstallDir] : [orcaInstallDir];
  const binNames = process.platform === 'win32' ? ['orca.exe', 'orca.cmd'] : ['orca', 'orca-ide'];
  for (const root of roots) {
    for (const name of binNames) {
      const binPath = path.join(root, 'bin', name);
      if (fs.existsSync(binPath)) return binPath;
    }
  }
  return null;
}

function withNoAsar(fn) {
  const prev = process.noAsar;
  process.noAsar = true;
  try {
    return fn();
  } finally {
    process.noAsar = prev;
  }
}

/**
 * Reads expected renderer file sizes from `app.asar`'s JSON header when present.
 * Electron slices `unpacked: true` files accessed via `file://.../app.asar/...` to `header.size` bytes.
 */
export function readAsarRendererSizes(resourcesDir) {
  const sizes = new Map();
  if (!resourcesDir) return sizes;
  const asarPath = path.join(resourcesDir, 'app.asar');

  return withNoAsar(() => {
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
  });
}

export function isPatchedHtml(html) {
  return html.includes('data-orca-theme-codex=') || html.includes('data-orca-codex-override=');
}

export function stripCodexTags(html) {
  let removedBytes = 0;
  const cleaned = html.replace(CODEX_TAG_RE, (match) => {
    removedBytes += Buffer.byteLength(match, 'utf8');
    return '';
  });
  return { cleaned, removedBytes };
}

/**
 * Surgically injects our single tag before `</head>` directly on the current on-disk HTML,
 * preserving all third-party extension `<script>` / `<link>` tags untouched.
 * When `targetByteLength` is provided (Electron `app.asar.unpacked`), reclaims ONLY the exact
 * minimum inert bytes needed to maintain `Buffer.byteLength(output, 'utf8') === targetByteLength`.
 */
export function injectExactByteLengthTag(diskHtml, tag, targetByteLength) {
  const { cleaned } = stripCodexTags(diskHtml);
  const eol = cleaned.includes('\r\n') ? '\r\n' : '\n';
  const headCloseMatch = cleaned.match(/<\/head>/i);
  if (!headCloseMatch || headCloseMatch.index === undefined) {
    throw new Error('Could not locate </head> tag in renderer HTML.');
  }

  const headPart = cleaned.slice(0, headCloseMatch.index);
  const tailPart = cleaned.slice(headCloseMatch.index);

  if (targetByteLength === null || targetByteLength === undefined) {
    const indentMatch = headPart.match(/([ \t]*)$/);
    const closingIndent = indentMatch ? indentMatch[1] : '';
    const headBeforeIndent = headPart.slice(0, headPart.length - closingIndent.length);
    return `${headBeforeIndent}${closingIndent}  ${tag}${eol}${closingIndent}${tailPart}`;
  }

  const injectMin = `${tag}${eol}`;
  const minInjectBytes = Buffer.byteLength(injectMin, 'utf8');
  const currentBaseBytes = Buffer.byteLength(cleaned, 'utf8');
  const needed = currentBaseBytes + minInjectBytes - targetByteLength;

  let workingHead = headPart;
  let freed = 0;

  // 1. Reclaim any trailing padding spaces left right before `</head>` (e.g., from a previous restore)
  if (needed > 0) {
    const trailMatch = workingHead.match(/ +$/);
    if (trailMatch) {
      const take = Math.min(trailMatch[0].length, needed - freed);
      workingHead = workingHead.slice(0, workingHead.length - take);
      freed += take;
    }
  }

  // 2. Minimally reclaim inert HTML comments inside `<head>` (stop as soon as `freed >= needed`)
  if (freed < needed) {
    workingHead = workingHead.replace(/[ \t]*<!--[\s\S]*?-->\r?\n?/g, (commentMatch) => {
      if (freed >= needed) return commentMatch;
      freed += Buffer.byteLength(commentMatch, 'utf8');
      return '';
    });
  }

  // 3. Minimally reclaim leading spaces on `<head>` lines (leave remaining whitespace budget for other extensions)
  if (freed < needed) {
    const lines = workingHead.split(eol);
    for (let i = 0; i < lines.length && freed < needed; i++) {
      const m = lines[i].match(/^( +)(?=<)/);
      if (!m) continue;
      const removable = Math.min(m[1].length, needed - freed);
      lines[i] = lines[i].slice(removable);
      freed += removable;
    }
    workingHead = lines.join(eol);
  }

  if (freed < needed) {
    throw new Error(
      `Insufficient inert whitespace/comments in <head> to preserve ${targetByteLength} bytes (freed=${freed}, needed=${needed}).`
    );
  }

  const padSpaces = freed - needed;
  const patched = `${workingHead}${' '.repeat(padSpaces)}${injectMin}${tailPart}`;
  const actualBytes = Buffer.byteLength(patched, 'utf8');
  if (actualBytes !== targetByteLength) {
    throw new Error(
      `Byte-length invariant violated: expected ${targetByteLength} bytes, got ${actualBytes} bytes.`
    );
  }
  return patched;
}

/**
 * Surgically strips only our Codex tags from `diskHtml` without restoring a stale backup,
 * keeping all third-party extension tags intact and preserving exact byte length when required.
 */
export function removeCodexTagPreserveBytes(diskHtml, targetByteLength) {
  const { cleaned, removedBytes } = stripCodexTags(diskHtml);
  if (removedBytes === 0 || targetByteLength === null || targetByteLength === undefined) {
    return cleaned;
  }
  const curBytes = Buffer.byteLength(cleaned, 'utf8');
  const diff = targetByteLength - curBytes;
  if (diff <= 0) return cleaned;

  const headCloseMatch = cleaned.match(/<\/head>/i);
  if (!headCloseMatch || headCloseMatch.index === undefined) {
    return cleaned;
  }
  const padded = `${cleaned.slice(0, headCloseMatch.index)}${' '.repeat(diff)}${cleaned.slice(headCloseMatch.index)}`;
  const actualBytes = Buffer.byteLength(padded, 'utf8');
  if (actualBytes !== targetByteLength) {
    throw new Error(
      `Restore byte-length invariant violated: expected ${targetByteLength} bytes, got ${actualBytes} bytes.`
    );
  }
  return padded;
}

export function buildLoaderJs({ cssHref, mode, templatePath = LOADER_JS_SOURCE }) {
  const template = fs.readFileSync(templatePath, 'utf8');
  return template
    .replaceAll('__CODEX_CSS_HREF__', JSON.stringify(cssHref))
    .replaceAll('__CODEX_MODE__', JSON.stringify(mode));
}

function hasAsarFile(resourcesDir) {
  if (!resourcesDir) return false;
  return withNoAsar(() => fs.existsSync(path.join(resourcesDir, 'app.asar')));
}

function writeFileIfChanged(filePath, content) {
  if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') === content) {
    return false;
  }
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
}

function inferResourcesDir(rendererDir, explicitResourcesDir) {
  if (explicitResourcesDir) return explicitResourcesDir;
  if (
    path.basename(rendererDir) === 'renderer' &&
    path.basename(path.dirname(rendererDir)) === 'out' &&
    path.basename(path.dirname(path.dirname(rendererDir))) === 'app.asar.unpacked'
  ) {
    return path.resolve(rendererDir, '..', '..', '..');
  }
  return null;
}

function updateWebClientManifest(rendererDir, nextEntries) {
  const manifestPath = path.join(rendererDir, '.orca-web-client-files.json');
  if (!fs.existsSync(manifestPath)) return false;
  const list = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(list)) return false;
  const filtered = list.filter((item) => typeof item !== 'string' || !MANIFEST_ASSET_RE.test(item));
  for (const entry of nextEntries) {
    if (!filtered.includes(entry)) filtered.push(entry);
  }
  const serialized = `${JSON.stringify(filtered, null, 2)}\n`;
  return writeFileIfChanged(manifestPath, serialized);
}

function cleanStaleCodexAssets(dir, keepNames = new Set()) {
  if (!dir || !fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (HASHED_ASSET_RE.test(entry.name) && !keepNames.has(entry.name)) {
      fs.unlinkSync(path.join(dir, entry.name));
    }
  }
}

export function applyRendererPatch(
  rendererDir,
  { cssSourcePath = OVERRIDE_CSS_SOURCE, loaderTemplatePath = LOADER_JS_SOURCE, resourcesDir = null } = {}
) {
  if (!fs.existsSync(rendererDir)) {
    throw new Error(`Renderer directory not found: ${rendererDir}`);
  }

  const inferredResourcesDir = inferResourcesDir(rendererDir, resourcesDir);
  const hasAsar = hasAsarFile(inferredResourcesDir);
  const asarSizes = hasAsar ? readAsarRendererSizes(inferredResourcesDir) : new Map();

  const cssContent = fs.readFileSync(cssSourcePath, 'utf8');
  const cssHash = shortHash(cssContent);

  const destPaths = [];
  const assetsDir = path.join(rendererDir, 'assets');
  const hasAssetsDir = fs.existsSync(assetsDir);

  // 1. Desktop Electron assets in `<resources>/` (outside `app.asar` virtual size cap)
  if (hasAsar) {
    const resCssPath = path.join(inferredResourcesDir, OVERRIDE_CSS_FILENAME);
    const resLoaderPath = path.join(inferredResourcesDir, LOADER_JS_FILENAME);
    const desktopLoaderJs = buildLoaderJs({
      cssHref: `../../../${OVERRIDE_CSS_FILENAME}?v=${cssHash}`,
      mode: 'desktop',
      templatePath: loaderTemplatePath
    });
    writeFileIfChanged(resCssPath, cssContent);
    writeFileIfChanged(resLoaderPath, desktopLoaderJs);
    destPaths.push(resCssPath, resLoaderPath);
  }

  // 2. Content-hashed Web assets in `out/renderer/assets/` (defeats `orcad-server.js` immutable cache)
  const webCssName = `codex-override.${cssHash}.css`;
  const webCssHref = hasAssetsDir ? `./assets/${webCssName}` : `./${webCssName}`;
  const webLoaderJs = buildLoaderJs({
    cssHref: webCssHref,
    mode: 'web',
    templatePath: loaderTemplatePath
  });
  const webLoaderHash = shortHash(webLoaderJs);
  const webLoaderName = `codex-loader.${webLoaderHash}.js`;
  const webLoaderHref = hasAssetsDir ? `./assets/${webLoaderName}` : `./${webLoaderName}`;

  const webTargetDir = hasAssetsDir ? assetsDir : rendererDir;
  const webCssPath = path.join(webTargetDir, webCssName);
  const webLoaderPath = path.join(webTargetDir, webLoaderName);
  writeFileIfChanged(webCssPath, cssContent);
  writeFileIfChanged(webLoaderPath, webLoaderJs);
  destPaths.push(webCssPath, webLoaderPath);

  cleanStaleCodexAssets(webTargetDir, new Set([webCssName, webLoaderName]));
  if (hasAssetsDir) {
    cleanStaleCodexAssets(rendererDir, new Set());
  }

  const manifestEntries = hasAssetsDir ? [`assets/${webCssName}`, `assets/${webLoaderName}`] : [];
  const manifestChanged = updateWebClientManifest(rendererDir, manifestEntries);

  // 3. Surgically patch each existing renderer HTML in place (NEVER overwrite from stale backups)
  const patchedFiles = [];
  const changedHtmlFiles = [];

  for (const name of RENDERER_HTML_FILES) {
    const htmlPath = path.join(rendererDir, name);
    if (!fs.existsSync(htmlPath)) continue;

    const diskHtml = fs.readFileSync(htmlPath, 'utf8');
    const isDesktopEntry = DESKTOP_HTML_FILES.includes(name);
    const useDesktopLoader = isDesktopEntry && hasAsar;
    const expectedBytes = useDesktopLoader ? (asarSizes.get(name) ?? Buffer.byteLength(diskHtml, 'utf8')) : null;
    const scriptHref = useDesktopLoader ? `../../../${LOADER_JS_FILENAME}` : webLoaderHref;
    const tag = `<script defer src="${scriptHref}" data-orca-theme-codex="1"></script>`;

    const nextHtml = injectExactByteLengthTag(diskHtml, tag, expectedBytes);
    if (nextHtml !== diskHtml) {
      fs.writeFileSync(htmlPath, nextHtml, 'utf8');
      changedHtmlFiles.push(name);
    }
    patchedFiles.push(name);

    // Clean up obsolete `.codex-backup` files from earlier versions (never copy them over current HTML)
    const legacyBackup = `${htmlPath}.codex-backup`;
    if (fs.existsSync(legacyBackup)) {
      fs.unlinkSync(legacyBackup);
    }
  }

  return {
    destCssPath: hasAsar ? path.join(inferredResourcesDir, OVERRIDE_CSS_FILENAME) : webCssPath,
    destPaths,
    patchedFiles,
    changedHtmlFiles,
    needsReload: changedHtmlFiles.length > 0,
    manifestChanged,
    isStandaloneServer: !hasAsar,
    webCssName,
    webLoaderName
  };
}

export function restoreRendererPatch(rendererDir, resourcesDir = null) {
  if (!fs.existsSync(rendererDir)) {
    throw new Error(`Renderer directory not found: ${rendererDir}`);
  }

  const inferredResourcesDir = inferResourcesDir(rendererDir, resourcesDir);
  const hasAsar = hasAsarFile(inferredResourcesDir);
  const asarSizes = hasAsar ? readAsarRendererSizes(inferredResourcesDir) : new Map();

  const restoredFiles = [];
  for (const name of RENDERER_HTML_FILES) {
    const htmlPath = path.join(rendererDir, name);
    if (fs.existsSync(htmlPath)) {
      const diskHtml = fs.readFileSync(htmlPath, 'utf8');
      const isDesktopEntry = DESKTOP_HTML_FILES.includes(name);
      const expectedBytes = isDesktopEntry && hasAsar ? (asarSizes.get(name) ?? null) : null;
      const nextHtml = removeCodexTagPreserveBytes(diskHtml, expectedBytes);
      if (nextHtml !== diskHtml) {
        fs.writeFileSync(htmlPath, nextHtml, 'utf8');
        restoredFiles.push(name);
      }
    }
    const legacyBackup = `${htmlPath}.codex-backup`;
    if (fs.existsSync(legacyBackup)) {
      fs.unlinkSync(legacyBackup);
    }
  }

  const manifestChanged = updateWebClientManifest(rendererDir, []);

  cleanStaleCodexAssets(path.join(rendererDir, 'assets'), new Set());
  cleanStaleCodexAssets(rendererDir, new Set());
  if (inferredResourcesDir && fs.existsSync(inferredResourcesDir)) {
    for (const fileName of [OVERRIDE_CSS_FILENAME, LOADER_JS_FILENAME]) {
      const p = path.join(inferredResourcesDir, fileName);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  }

  return { restoredFiles, manifestChanged, isStandaloneServer: !hasAsar };
}

export function getRendererPatchStatus(rendererDir, resourcesDir = null) {
  const inferredResourcesDir = inferResourcesDir(rendererDir, resourcesDir);
  const hasAsar = hasAsarFile(inferredResourcesDir);
  const asarSizes = hasAsar ? readAsarRendererSizes(inferredResourcesDir) : new Map();

  const assetsDir = path.join(rendererDir, 'assets');
  const assetList = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : [];
  const rootList = fs.existsSync(rendererDir) ? fs.readdirSync(rendererDir) : [];

  const cssExists = Boolean(
    (inferredResourcesDir && fs.existsSync(path.join(inferredResourcesDir, OVERRIDE_CSS_FILENAME))) ||
      assetList.some((f) => /^codex-override(?:\.[a-f0-9]+)?\.css$/i.test(f)) ||
      rootList.some((f) => /^codex-override(?:\.[a-f0-9]+)?\.css$/i.test(f))
  );

  const loaderExists = Boolean(
    (inferredResourcesDir && fs.existsSync(path.join(inferredResourcesDir, LOADER_JS_FILENAME))) ||
      assetList.some((f) => /^codex-loader(?:\.[a-f0-9]+)?\.js$/i.test(f)) ||
      rootList.some((f) => /^codex-loader(?:\.[a-f0-9]+)?\.js$/i.test(f))
  );

  const files = [];
  for (const name of RENDERER_HTML_FILES) {
    const htmlPath = path.join(rendererDir, name);
    if (!fs.existsSync(htmlPath)) continue;
    const html = fs.readFileSync(htmlPath, 'utf8');
    const actualBytes = Buffer.byteLength(html, 'utf8');
    const asarSize = DESKTOP_HTML_FILES.includes(name) ? (asarSizes.get(name) ?? null) : null;
    files.push({
      name,
      patched: isPatchedHtml(html),
      actualBytes,
      asarSize,
      sizeAligned: asarSize === null || actualBytes === asarSize
    });
  }
  return { cssExists, loaderExists, hasAsar, files };
}
