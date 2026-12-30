# agx-monitor

[简体中文](./README.md) · [Installation guide](./INSTALL_SKILL.en.md) · [Releases](https://github.com/DezeZhao/agx-monitor/releases) · [Security](./SECURITY.md)

**Dispatch Codex tasks from Antigravity and follow live commands, diffs, test results and token usage.** Keep the current chat in the side pane or open the global panel to browse other projects.

## Install

Use Antigravity, Python 3.10 or later and a signed-in Codex CLI. Check your login with `codex login status`. On Windows, the installer can also detect the CLI bundled with the Codex desktop app.

```sh
git clone https://github.com/DezeZhao/agx-monitor.git
cd agx-monitor
python -m pip install -r requirements.txt
python install.py doctor
python install.py install
python install.py verify
```

Alternatively, extract `agx-monitor-v<version>.zip` from a [release](https://github.com/DezeZhao/agx-monitor/releases/latest) and run the Python commands from the folder containing `install.py`. The panel is prebuilt. On macOS and Linux you can use `python3`. See the [installation guide](./INSTALL_SKILL.en.md) for virtual environments.

The plugin lives in `~/.gemini/config/plugins/agx-monitor/`. Refresh MCP Servers in Antigravity, check that `agx-monitor_monitor` is loaded and ask a new chat to open agx-monitor. When switching from upstream, disable its plugin first to avoid duplicate tools and hooks. **Runtime data stays in `~/.local/share/antigravity-monitor`**, so existing history remains available.

## Use the panel

- **Start a task.** Try “Use Codex to investigate the failing tests in this project. Keep the checkout read-only and report the cause and reproduction steps.” Check the working directory and permissions before allowing edits. Use separate Git worktrees for concurrent changes.
- **Follow progress.** Expand commands and diffs, check context usage, steer or stop a running task and answer questions in its card. Continue the same session after a task finishes.
- **Browse history.** See project counts and active tasks. Search results and chat cards show ten items per page. The wide header stays in place when switching sessions. Follow-ups keep the original task order.
- **Adjust the display.** Below 520 pixels, Glance opens automatically. Use the upper-right toggle to return to the full panel. Open More → Appearance for theme, font and language. New chat defaults include the Codex model, reasoning effort and Fast settings.

## Update or uninstall

Run `python install.py install --force` from the new package, then `python install.py verify`. Use `python install.py uninstall` to remove the plugin. Keep the shared data directory. Review exported logs for code, paths and private messages before sharing.

## Development

[ui-patch/](https://github.com/DezeZhao/agx-monitor/tree/main/ui-patch) holds CSS, interaction scripts, the matte 1A icon and Python patches for model attribution and history paging. In `ui-src/`, run `npm ci --no-audit --no-fund` and `npm run build`. The release includes the generated `plugin/ui/app.html`. Run `python -m unittest discover -s tests -q` at the repository root.

## Credits

[DezeZhao/agx-monitor](https://github.com/DezeZhao/agx-monitor) is based on [Lyl101010/antigravity-codex-monitor](https://github.com/Lyl101010/antigravity-codex-monitor). Thanks to the original author and contributors. The original copyright and [MIT license](./LICENSE) are preserved.
