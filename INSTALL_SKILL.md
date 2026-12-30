---
name: install-agx-monitor
description: 安装、检查、升级或卸载 Antigravity 的 Codex 实时监控面板 agx-monitor。
---

# 安装 agx-monitor

[English](./INSTALL_SKILL.en.md) · [DezeZhao/agx-monitor](https://github.com/DezeZhao/agx-monitor)

使用 Python 3.10+。安装包已经包含外观设置、速览和历史分页。源码中的 `ui-patch/` 供开发维护使用，无需对安装目录另打补丁。

## 1. 准备环境

```sh
git clone https://github.com/DezeZhao/agx-monitor.git
cd agx-monitor
```

使用 [Release ZIP](https://github.com/DezeZhao/agx-monitor/releases/latest) 时，解压并进入包含 `install.py` 的目录即可。macOS 或 Linux 建议使用长期保留的虚拟环境。已有专用环境时只需激活。

```sh
python3 -m venv ~/.local/share/antigravity-monitor/venv
. ~/.local/share/antigravity-monitor/venv/bin/activate
```

Windows 可以使用 `py -3` 代替 `python`。在同一个 Python 环境中执行以下命令。

```sh
python -m pip install -r requirements.txt
python install.py doctor --json
```

检查 `python` 和 `executors.codex.available`。Windows 上先检查是否已检测到桌面应用自带的 CLI。使用报告中的 `codex` 路径运行 `login status`。未登录时请用户完成登录。找不到 CLI 时，检查 PATH 或 `ANTIGRAVITY_MONITOR_CODEX_PATH`。保留已有个人规则和独立技能。

## 2. 安装与验收

```sh
python install.py install
python install.py verify
```

默认路径是 `~/.gemini/config/plugins/agx-monitor/`，运行数据沿用 `~/.local/share/antigravity-monitor`。从上游迁移时请先停用旧插件，避免钩子重复触发。不要覆盖旧插件目录。

刷新 Antigravity 的 MCP Servers，确认 `agx-monitor_monitor` 可用。新对话中调用 `open_codex_monitor` 打开面板，检查当前项目、历史和「更多 → 外观」。仅检查面板可运行 `python install.py verify --panel-only`，此项不验证 Codex 启动。工具缺失时执行 `python install.py doctor --host`，检查加载配置。

## 3. 维护

在新版目录执行 `python install.py install --force` 后重新验证。仅在用户要求移除时执行 `python install.py uninstall`。自定义安装路径时，所有命令使用同一组 `--target-dir <目录>` 和 `--python <解释器>`。向用户报告实际安装路径、Codex 检测结果和面板验收状态。

基于 [Lyl101010/antigravity-codex-monitor](https://github.com/Lyl101010/antigravity-codex-monitor)，遵循 [MIT 许可证](./LICENSE)。
