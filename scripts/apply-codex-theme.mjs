#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyRendererPatch,
  buildLoaderJs,
  DESKTOP_HTML_FILES,
  detectOrcaInstallDir,
  detectOrcaInstallDirFromExecPath,
  getRendererPatchStatus,
  injectExactByteLengthTag,
  isPatchedHtml,
  LOADER_JS_FILENAME,
  LOADER_JS_SOURCE,
  OVERRIDE_CSS_FILENAME,
  OVERRIDE_CSS_SOURCE,
  PLUGIN_FULL_ID,
  readAsarRendererSizes,
  removeCodexTagPreserveBytes,
  RENDERER_HTML_FILES,
  resolveOrcaCliBin,
  resolveRendererDir,
  resolveResourcesDir,
  restoreRendererPatch,
  stripCodexTags,
  THEME_REPO_ROOT,
  WEB_HTML_FILES
} from '../lib/renderer-patcher.mjs';

export {
  applyRendererPatch,
  buildLoaderJs,
  DESKTOP_HTML_FILES,
  detectOrcaInstallDir,
  detectOrcaInstallDirFromExecPath,
  getRendererPatchStatus,
  injectExactByteLengthTag,
  isPatchedHtml,
  LOADER_JS_FILENAME,
  LOADER_JS_SOURCE,
  OVERRIDE_CSS_FILENAME,
  OVERRIDE_CSS_SOURCE,
  PLUGIN_FULL_ID,
  readAsarRendererSizes,
  removeCodexTagPreserveBytes,
  RENDERER_HTML_FILES,
  resolveOrcaCliBin,
  resolveRendererDir,
  resolveResourcesDir,
  restoreRendererPatch,
  stripCodexTags,
  THEME_REPO_ROOT,
  WEB_HTML_FILES
};

export function applyRendererCssPatch(rendererDir, cssSourcePath = OVERRIDE_CSS_SOURCE, resourcesDir = null) {
  return applyRendererPatch(rendererDir, { cssSourcePath, resourcesDir });
}

export function restoreRendererCssPatch(rendererDir, resourcesDir = null) {
  return restoreRendererPatch(rendererDir, resourcesDir);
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
    console.error(`Could not locate Orca renderer directory under: ${installDir}`);
    process.exit(1);
  }

  const orcaBin = resolveOrcaCliBin(installDir);
  const isStandaloneServer = !resourcesDir || !fs.existsSync(path.join(resourcesDir, 'app.asar'));

  if (action === 'status') {
    const status = getRendererPatchStatus(rendererDir, resourcesDir);
    console.log(`Orca path    : ${installDir}`);
    console.log(`Renderer dir : ${rendererDir}`);
    console.log(`Layout       : ${status.hasAsar ? 'desktop (app.asar.unpacked)' : 'standalone server'}`);
    console.log(`Override CSS : ${status.cssExists ? 'present' : 'absent'}`);
    console.log(`Theme loader : ${status.loaderExists ? 'present' : 'absent'}`);
    for (const f of status.files) {
      const szNote =
        f.asarSize !== null
          ? `bytes=${f.actualBytes}/${f.asarSize} aligned=${f.sizeAligned}`
          : `bytes=${f.actualBytes}`;
      console.log(`  - ${f.name.padEnd(15)} patched=${f.patched} (${szNote})`);
    }
    if (orcaBin && !skipPlugin && !isStandaloneServer) {
      try {
        const listOut = runOrcaPluginCli(orcaBin, ['list']);
        const line = listOut.split(/\r?\n/).find((l) => l.includes(PLUGIN_FULL_ID)) || '(not installed)';
        console.log(`Theme plugin : ${line}`);
      } catch (err) {
        console.log(`Theme plugin : (orca plugin list unavailable: ${err.message})`);
      }
    }
    return;
  }

  if (action === 'restore') {
    const res = restoreRendererPatch(rendererDir, resourcesDir);
    console.log(
      res.restoredFiles.length > 0
        ? `Removed Codex theme tags cleanly (${res.restoredFiles.join(', ')}).`
        : 'No Codex theme tags found in renderer HTML.'
    );
    if (res.isStandaloneServer && res.manifestChanged) {
      console.log('Note: Restart your Orca server (e.g. `systemctl restart orca-ide`) so updated web manifest takes effect.');
    }
    if (uninstallPlugin && orcaBin && !isStandaloneServer) {
      try {
        runOrcaPluginCli(orcaBin, ['uninstall', PLUGIN_FULL_ID]);
        console.log(`Uninstalled theme plugin: ${PLUGIN_FULL_ID}`);
      } catch (err) {
        console.warn(`Note: plugin uninstall skipped (${err.message})`);
      }
    }
    return;
  }

  if (orcaBin && !skipPlugin && !isStandaloneServer) {
    const validateOut = runOrcaPluginCli(orcaBin, ['validate', THEME_REPO_ROOT]);
    if (validateOut) console.log(validateOut);
    const installOut = runOrcaPluginCli(orcaBin, ['install', THEME_REPO_ROOT]);
    if (installOut) console.log(installOut);
    try {
      runOrcaPluginCli(orcaBin, ['enable', PLUGIN_FULL_ID, '--approve']);
    } catch {
      try {
        runOrcaPluginCli(orcaBin, ['enable', PLUGIN_FULL_ID]);
      } catch {
        // User can approve/enable directly inside Orca Settings -> Plugins
      }
    }
  }

  const patchRes = applyRendererPatch(rendererDir, { resourcesDir });
  console.log(`Deployed Codex theme assets -> ${patchRes.destPaths.join(', ')}`);
  console.log(`Patched HTML entrypoints    -> ${patchRes.patchedFiles.join(', ')}`);
  if (patchRes.isStandaloneServer && patchRes.manifestChanged) {
    console.log('Note: Restart your Orca server (e.g. `systemctl restart orca-ide`) to serve the newly hashed web assets.');
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main();
}
