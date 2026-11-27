# orca-theme-codex

在不修改 Orca 任何按钮逻辑或 IPC 代码的前提下，通过 **「官方声明式主题插件 + 明文渲染层纯 CSS 覆盖」** 将 Orca 亮/暗界面与流式对话视觉体验对齐官方 Codex 桌面客户端，同时完整保留 Orca 原生字体家族、字号、代码字号与对话宽度设置。

## 目录结构

- `orca-plugin.json`：Orca 格式 2 纯数据主题插件清单（`jenfonro.theme-codex`，`execution: "data"`，零权限请求）
- `themes/codex-light.json` / `themes/codex-dark.json`：应用全局、侧边栏、对话区、Diff 与代码高亮色值
- `terminal/codex-light.json` / `terminal/codex-dark.json`：配套亮/暗 16 色终端调色板
- `styles/codex-override.css`：对齐官方 Codex 桌面端的全界面纯 CSS 样式覆盖层（窗口壳层、集成顶栏与无框侧边栏、流式输出、消息气泡、活动摘要与官方 `app.asar` 原版工具图标、官方全彩几何子代理徽标与内联摘要/弹出会话面板、编辑文件卡片、审批/计划卡片、弹窗/菜单/表单原语、无框模型菜单与推理强度刻度滑块等）
- `scripts/apply-codex-theme.mjs`、`apply.ps1`、`restore.ps1`：自动安装主题插件并幂等挂载/无损还原渲染层样式的脚本

## 纯样式覆盖边界说明

本仓库严格坚持**纯样式覆盖（零 JS 注入、零 DOM 结构篡改）**，以下两项交互受限于底层 DOM 结构客观不在纯 CSS 能力范围内：
- 模型选择器保持 Orca 原生单层列表顺序与键盘导航，不注入 JS 二级折叠/悬浮分类子菜单。
- `推理强度` 滑块基于原生单选按钮组渲染连续进度轨道与圆形滑块头，支持点击任意档位、悬停提示与键盘方向键切换，不支持按住滑块头连续指针拖拽。

## 使用方式

### 1. 一键安装并挂载（客户端更新后重跑此命令即可）

```powershell
.\apply.ps1
# 或
npm run apply
```

安装完成后，在 Orca 的 `Settings -> Appearance` 中选择 **`Codex Light`** 或 **`Codex Dark`**（已开启窗口重按 `Ctrl+R` 或重启窗口即可加载外挂 CSS）。

### 2. 查看当前挂载状态

```powershell
npm run status
```

### 3. 一秒无损还原官方原貌

```powershell
.\restore.ps1
# 如需连同主题插件一起卸载：
.\restore.ps1 -UninstallPlugin
```
