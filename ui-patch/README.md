# agx-monitor 面板补丁

仓库已经集成补丁。普通安装使用预编译面板，无需运行此目录中的脚本。

- `patches/monitor-ui-agy.css` 和 `patches/monitor-ui-ext.js` 控制外观、窄栏速览、历史导航和会话切换。样式中的 `--agy-codex-only` 启用 Codex 视图。扩展脚本也会过滤宿主恢复的历史快照。
- `patches/logo.svg` 是插件使用的彩色哑光 1A 图标，`logo-color-1a.svg` 保留原始设计版本。
- `patches/run_models.py` 和 `patches/history_page.py` 与 `plugin/` 下同名文件逐字节同步。更新上游时先合并上游逻辑，再刷新 `apply_patch.py` 的基线 SHA-256。当前基线为 `d8a8ff3`。

在仓库根目录执行以下命令。构建只生成 HTML，Python 模块与图标需要同步到插件源目录。

```sh
node --check ui-patch/patches/monitor-ui-ext.js
(cd ui-src && npm ci --no-audit --no-fund && npm run build)
python3 ui-patch/apply_patch.py verify --plugin-dir plugin
```

脚本默认目标是 `~/.gemini/config/plugins/agx-monitor`。对于已集成版本，首次运行 `apply` 或 `verify` 核对两个标记块、Logo、原生品牌和 Python 模块，不创建伪造的旧版备份。对于已完成更名、尚未应用补丁的兼容副本，`apply` 会在 `backups/v<版本>/` 建立备份并核对模块基线。只有存在该副本的干净备份时才使用 `restore`。脚本不改写 `plugin.json` 和 `server.py`。
