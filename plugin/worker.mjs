import {
  applyRendererPatch,
  detectOrcaInstallDir,
  resolveRendererDir,
  resolveResourcesDir,
  restoreRendererPatch
} from '../lib/renderer-patcher.mjs';

const STATUS_ITEM_ID = 'codex-status';

async function safeUpdateStatusBar(orca, patch) {
  try {
    await orca.host.call('statusBar.update', { id: STATUS_ITEM_ID, ...patch });
  } catch (err) {
    orca.log(`statusBar.update skipped: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function safeNotify(orca, title, body) {
  if (!orca.grantedCapabilities.includes('notifications:show')) return;
  try {
    await orca.host.call('notifications.show', { title, body });
  } catch (err) {
    orca.log(`notifications.show skipped: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function locateCurrentOrcaDirs() {
  const installDir = detectOrcaInstallDir(null, { execPath: process.execPath });
  if (!installDir) return null;
  const resourcesDir = resolveResourcesDir(installDir);
  const rendererDir = resolveRendererDir(installDir);
  if (!rendererDir) return null;
  return { installDir, resourcesDir, rendererDir };
}

async function syncOverride(orca, { notifyOnChange = false, notifyAlways = false } = {}) {
  const dirs = locateCurrentOrcaDirs();
  if (!dirs) {
    orca.log('Could not locate Orca renderer directory for Codex UI override.');
    await safeUpdateStatusBar(orca, {
      visible: true,
      text: 'Codex: 未找到渲染目录',
      tone: 'warning',
      tooltip: '无法自动定位 Orca 渲染目录，请通过脚本手动指定 --orca-dir。'
    });
    return { ok: false, reason: 'renderer_not_found' };
  }

  const res = applyRendererPatch(dirs.rendererDir, { resourcesDir: dirs.resourcesDir });
  orca.log(
    `Synced Codex UI override (${dirs.rendererDir}): changed=[${res.changedHtmlFiles.join(', ')}], patched=[${res.patchedFiles.join(', ')}]`
  );

  if (res.needsReload) {
    await safeUpdateStatusBar(orca, {
      visible: true,
      text: 'Codex: 重启/Ctrl+R生效',
      tone: 'accent',
      tooltip:
        'Codex 主题渲染层已自动挂载，按 Ctrl+R 刷新或重启 Orca 生效；之后可在 Settings → Appearance 自由切换。'
    });
    if (notifyOnChange || notifyAlways) {
      await safeNotify(
        orca,
        'Codex Theme for Orca',
        '已自动挂载 Codex 视觉层，请按 Ctrl+R 刷新或重启 Orca 生效；之后可在外观设置中随时切换。'
      );
    }
  } else {
    await safeUpdateStatusBar(orca, { visible: false });
    if (notifyAlways) {
      await safeNotify(
        orca,
        'Codex Theme for Orca',
        'Codex 主题样式已是最新，可在 Settings → Appearance 中直接切换 Codex Light / Codex Dark。'
      );
    }
  }

  return { ok: true, needsReload: res.needsReload, patchedFiles: res.patchedFiles };
}

async function removeOverride(orca) {
  const dirs = locateCurrentOrcaDirs();
  if (!dirs) {
    return { ok: false, reason: 'renderer_not_found' };
  }
  const res = restoreRendererPatch(dirs.rendererDir, dirs.resourcesDir);
  await safeUpdateStatusBar(orca, { visible: false });
  orca.log(`Removed Codex HTML override from: [${res.restoredFiles.join(', ')}]`);
  await safeNotify(
    orca,
    'Codex Theme for Orca',
    res.restoredFiles.length > 0
      ? '已无损移除 Codex HTML 挂载标签（已保留其他扩展），刷新或重启 Orca 生效。'
      : '未检测到 Codex HTML 挂载标签，无需清理。'
  );
  return { ok: true, restoredFiles: res.restoredFiles };
}

export default async function activate(orca) {
  orca.commands.register('codex.apply', async () =>
    syncOverride(orca, { notifyOnChange: true, notifyAlways: true })
  );
  orca.commands.register('codex.restore', async () => removeOverride(orca));

  try {
    await syncOverride(orca, { notifyOnChange: true, notifyAlways: false });
  } catch (err) {
    orca.log(`Codex auto-sync failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
    await safeUpdateStatusBar(orca, {
      visible: true,
      text: 'Codex: 挂载失败',
      tone: 'danger',
      tooltip: err instanceof Error ? err.message : String(err)
    });
  }
}

export function deactivate() {
  // Intentionally do not strip HTML on worker shutdown because Orca also runs deactivate() on normal app exit.
  // When the user disables/uninstalls this plugin or switches themes in Settings -> Appearance, Orca clears
  // `orca.pluginAppTheme.lastApplied` and `codex-loader.js` immediately disables `codex-override.css`.
}
