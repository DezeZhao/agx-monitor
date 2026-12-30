# agx-monitor

[English](./README.en.md) · [安装指南](./INSTALL_SKILL.md) · [发布版本](https://github.com/DezeZhao/agx-monitor/releases) · [安全反馈](./SECURITY.md)

**在 Antigravity 里派发 Codex 任务，实时查看命令、文件差异、测试结果和用量。** 可以在侧栏跟进当前对话，也可以打开全局面板查找其他项目的任务。

## 安装

需要 Antigravity、Python 3.10 或更高版本，以及已登录的 Codex CLI。先运行 `codex login status` 核对登录状态。Windows 用户也可以让安装器检测 Codex 桌面应用自带的 CLI。

```sh
git clone https://github.com/DezeZhao/agx-monitor.git
cd agx-monitor
python -m pip install -r requirements.txt
python install.py doctor
python install.py install
python install.py verify
```

也可以下载 [Release](https://github.com/DezeZhao/agx-monitor/releases/latest) 中的 `agx-monitor-v<版本号>.zip`，解压后在包含 `install.py` 的目录执行上面的 Python 命令。面板已预编译，安装时无需 Node.js。macOS 和 Linux 可用 `python3`，虚拟环境的设置见[安装指南](./INSTALL_SKILL.md)。

插件安装到 `~/.gemini/config/plugins/agx-monitor/`。刷新 Antigravity 的 MCP Servers，确认已加载 `agx-monitor_monitor`，再打开新对话，输入「打开 agx-monitor 面板」。如果从上游迁移，建议先停用旧插件，避免重复加载工具和钩子。**运行数据沿用 `~/.local/share/antigravity-monitor`**，无需搬移历史记录。

## 使用面板

- **发起任务**　例如「请用 Codex 只读检查当前项目的测试失败，列出原因和复现命令」。首次使用时检查项目目录和写入权限。写任务可选 Git 工作副本，避免并行任务互相覆盖。
- **跟进任务**　在卡片中展开命令和差异，查看上下文用量和运行状态。运行中可补充指令或中止，遇到问题可直接在卡片里回答。任务结束后可续接同一会话。
- **查找历史**　按项目查看任务数量和运行状态，搜索结果与对话卡片每页 10 条。切换会话时宽屏顶栏保持固定，续接不会改变原任务的创建顺序。
- **调整外观**　窄于 520 像素时默认进入速览，点击右上角切换到完整视图。在「更多 → 外观」切换主题、字体和语言。默认设置中可配置 Codex 模型、思考强度和 Fast。

## 更新与卸载

从新版本目录运行 `python install.py install --force`，再运行 `python install.py verify`。卸载使用 `python install.py uninstall`。不要手动删除共享数据目录。导出日志可能包含代码、路径和对话内容，分享前请检查。

## 开发

[ui-patch/](https://github.com/DezeZhao/agx-monitor/tree/main/ui-patch) 保存 CSS、交互脚本、彩色哑光 1A 图标及模型识别和历史分页补丁。修改界面后在 `ui-src/` 运行 `npm ci --no-audit --no-fund` 和 `npm run build`。生成的 `plugin/ui/app.html` 随插件发布，用户无需重复应用补丁。在仓库根目录运行 `python -m unittest discover -s tests -q`。

## 致谢

[DezeZhao/agx-monitor](https://github.com/DezeZhao/agx-monitor) 基于 [Lyl101010/antigravity-codex-monitor](https://github.com/Lyl101010/antigravity-codex-monitor) 开发，保留上游版权声明和 [MIT 许可证](./LICENSE)。感谢原作者及所有贡献者。
