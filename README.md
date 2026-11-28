# orca-theme-codex

在不修改 Orca 任何按钮逻辑或 IPC 代码的前提下，通过 **「自引导主题插件 + 极薄主题联动加载器 + 纯 CSS 视觉覆盖」** 将 Orca 亮/暗界面与流式对话体验对齐官方 Codex 桌面客户端，同时完整保留 Orca 原生字体家族、字号、代码字号与对话宽度设置，并与 `orca-agy-multi` 及任意其他页面注入扩展和平共存。

## 目录结构

- `orca-plugin.json`：Orca 格式 2 `trusted-worker` 插件清单（`jenfonro.theme-codex`，仅请求 `notifications:show` 权限）
- `plugin/worker.mjs`：运行在 Orca 内置 Node 运行时的自引导 worker（启用插件及每次启动自动完成无损 HTML 挂载，不依赖 Python / Go / 外部脚本）
- `lib/renderer-patcher.mjs`：无损手术式 HTML 补丁与资产同步核心模块（绝不使用 `.codex-backup` 整文件回写，支持 Electron 桌面端精确字节对齐及独立 Linux Orca Server 内容哈希防缓存）
- `styles/codex-loader.js`：极薄只读主题联动加载器（仅管理 `<link id="orca-theme-codex-stylesheet">` 的启停，桌面端跟随 `Settings -> Appearance` 实时切换）
- `styles/codex-override.css`：对齐官方 Codex 桌面端的全界面 CSS 样式覆盖层（并隔离第三方扩展按钮、Portal 文本框与菜单）
- `themes/codex-light.json` / `themes/codex-dark.json`：应用全局、侧边栏、对话区、Diff 与代码高亮色值
- `terminal/codex-light.json` / `terminal/codex-dark.json`：配套亮/暗 16 色终端调色板
- `scripts/apply-codex-theme.mjs`、`apply.ps1`、`restore.ps1`、`apply.sh`：桌面端与独立 Linux 服务端（`orca-ide`）命令行工具

## 边界说明

- **不篡改 Orca 业务/组件 DOM**：`styles/codex-loader.js` 仅监听主题切换状态并挂载/移除样式表 `<link>`；模型选择器保持 Orca 原生单层列表顺序与键盘导航；`推理强度` 滑块基于原生单选按钮组渲染（支持点击与键盘方向键，不支持连续指针拖拽）。
- **多扩展无损共存**：所有 `apply` / `restore` 均直接在当前磁盘 HTML 上精准增删带 `data-orca-theme-codex="1"` 标记的单行标签，并按需最小回收字节或补齐空格，不覆盖也不依赖 `.codex-backup`，不会影响 `orca-agy-multi` 或其他扩展注入的任何标签。

## 使用方式

### 1. Orca 桌面端（Windows / macOS，软件内开关生效，零外部依赖）

1. 在 Orca 的 `Settings -> Plugins` 中安装本插件目录（或通过 `orca plugin install`）并点击启用/授权。
2. 插件启用后会自动完成无损 HTML 挂载并在状态栏提示；**仅首次挂载（或 Orca 自动更新后）按一次 `Ctrl+R` 刷新或重启 Orca**。
3. 之后直接在 `Settings -> Appearance` 中切换 **`Codex Light`** / **`Codex Dark`** / 其他主题，或在 `Settings -> Plugins` 禁用插件，Codex 样式都会**实时生效/停用，无需再重启**。
4. 如需彻底清理 HTML 中的单行 `<script>` 挂载标签，可在命令面板运行 `Codex Theme: Remove HTML Override Patch`（或执行 `.\restore.ps1`）。

> 命令行快捷方式（可选）：`.\apply.ps1` / `npm run apply`、`npm run status`、`.\restore.ps1`。

### 2. 独立 Linux Orca Server（如 `/opt/server/orca-ide`，零 Python/Go 依赖）

Headless 服务端无桌面插件服务，直接使用 `./apply.sh`（自动优先调用 Orca 自带 Node）：

```sh
# 挂载（默认自动探测 /opt/server/orca-ide）
./apply.sh --orca-dir /opt/server/orca-ide
# 修改 .orca-web-client-files.json 后重启 orca-ide 服务使新哈希资源生效
systemctl restart orca-ide

# 查看状态
./apply.sh status --orca-dir /opt/server/orca-ide

# 无损移除（保留其他扩展）
./apply.sh restore --orca-dir /opt/server/orca-ide
```

Web 端默认启用 Codex 样式，也可在浏览器控制台随时通过 `window.__orcaThemeCodex.setWebEnabled(false / true)` 开关。
