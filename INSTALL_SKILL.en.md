# Install agx-monitor

[简体中文](./INSTALL_SKILL.md) · [DezeZhao/agx-monitor](https://github.com/DezeZhao/agx-monitor)

Use Python 3.10 or later. The package includes Appearance, Glance and paged history. The source directory `ui-patch/` is for development. No separate patch step is needed.

## 1. Prepare the environment

```sh
git clone https://github.com/DezeZhao/agx-monitor.git
cd agx-monitor
```

For a [release ZIP](https://github.com/DezeZhao/agx-monitor/releases/latest), extract it and enter the directory containing `install.py`. On macOS or Linux, use a persistent virtual environment. If one already exists, just activate it.

```sh
python3 -m venv ~/.local/share/antigravity-monitor/venv
. ~/.local/share/antigravity-monitor/venv/bin/activate
```

On Windows, `py -3` can replace `python`. Use the same interpreter throughout.

```sh
python -m pip install -r requirements.txt
python install.py doctor --json
```

Check `python` and `executors.codex.available`. On Windows, look for a detected desktop CLI before installing a separate copy. Run `login status` using the reported `codex` path. Ask the user to sign in if required. If detection fails, check PATH and `ANTIGRAVITY_MONITOR_CODEX_PATH`. Preserve personal rules and standalone skills.

## 2. Install and verify

```sh
python install.py install --lang en
python install.py verify --lang en
```

The default target is `~/.gemini/config/plugins/agx-monitor/`. Runtime data remains in `~/.local/share/antigravity-monitor`. Disable the upstream plugin before switching to avoid duplicate hooks. Leave its files intact.

Refresh MCP Servers in Antigravity and check for `agx-monitor_monitor`. In a new chat, call `open_codex_monitor` and inspect the current project, history and More → Appearance. The command `python install.py verify --panel-only` checks the panel without testing Codex startup. If tools are missing, inspect loading with `python install.py doctor --host`.

## 3. Maintenance

Run `python install.py install --force` from the new package and repeat verification. Run `python install.py uninstall` only when removal is requested. For a custom target, keep `--target-dir <directory>` and `--python <interpreter>` consistent. Report the installed path, Codex detection and panel verification results.

Based on [Lyl101010/antigravity-codex-monitor](https://github.com/Lyl101010/antigravity-codex-monitor) under the [MIT license](./LICENSE).
