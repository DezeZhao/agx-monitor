#!/usr/bin/env python3
"""Upgrade-safe external Monitor patcher (CSS + EXT + Logo + dispatcher labels + pagination)
for agx-monitor.

Manages clean versioned backups outside the plugin directory, injects or
updates:
  1. Pure CSS override block right before </style> in ui/app.html
  2. Optional isolated micro-script block right before </body> in ui/app.html
  3. Optional plugin logo assets/logo.svg
  4. Version-checked run_models.py and history_page.py, each with its own clean backup

Verifies zero modifications to any original HTML, original CSS, or original
embedded <script> blocks (stripping our marked blocks recovers original
ui/app.html byte-for-byte), and supports one-command restore.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import NamedTuple

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_PLUGIN_DIR = Path.home() / ".gemini" / "config" / "plugins" / "agx-monitor"
DEFAULT_PATCH_FILE = BASE_DIR / "patches" / "monitor-ui-agy.css"
DEFAULT_EXT_FILE = BASE_DIR / "patches" / "monitor-ui-ext.js"
DEFAULT_LOGO_FILE = BASE_DIR / "patches" / "logo.svg"
DISPLAY_NAME = "agx-monitor"
# A Python module is a whole-file replacement. Never downgrade changed
# upstream code on plugin upgrade, even if the UI markers still match.
MODULE_PATCHES = {
    "run_models.py": (b"# AGY_MONITOR_RUN_MODELS_PATCH",
                      "cb6cebd59a66675d44e7d67c972facf32071c8d16103bffe9f1474f5c3eef89a"),
    "history_page.py": (b"# AGY_MONITOR_HISTORY_PAGE_PATCH",
                        "9526b9f3d47139bf92742eeb48c0cb06db61e1a3c7a419176b77d53e91dd6359"),
}
BACKUPS_DIR = BASE_DIR / "backups"

END_MARKER = "/* === AGY_MONITOR_UI_PATCH_END === */"
PATCH_BLOCK_RE = re.compile(
    r"\n?/\* === AGY_MONITOR_UI_PATCH_START[^\n]*=== \*/.*?/\* === AGY_MONITOR_UI_PATCH_END === \*/\n?",
    re.S,
)
EXT_END_MARKER = "<!-- === AGY_MONITOR_UI_EXT_END === -->"
EXT_BLOCK_RE = re.compile(
    r"\n?<!-- === AGY_MONITOR_UI_EXT_START[^\n]*=== -->.*?<!-- === AGY_MONITOR_UI_EXT_END === -->\n?",
    re.S,
)
STYLE_RE = re.compile(rb"<style>.*?</style>", re.S)
SCRIPT_RE = re.compile(rb"<script>(.*?)</script>", re.S)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_plugin_version(plugin_dir: Path) -> str:
    pj = plugin_dir / "plugin.json"
    if not pj.is_file():
        raise FileNotFoundError(f"plugin.json not found in {plugin_dir}")
    meta = json.loads(pj.read_text(encoding="utf-8"))
    if meta.get("name") != DISPLAY_NAME or meta.get("displayName") != DISPLAY_NAME:
        raise ValueError("Expected a native agx-monitor manifest.")
    server = (plugin_dir / "server.py").read_text(encoding="utf-8")
    for anchor in ('APP_URI = "ui://agx-monitor/app.html"', 'MonitorServer(\n    "agx-monitor",\n    title="agx-monitor"',
                   '"type": "aux_pane", "title": "agx-monitor"', '"type": "global", "title": "agx-monitor"',
                   'name="open_codex_monitor",\n    title="agx-monitor"'):
        if anchor not in server:
            raise ValueError(f"Missing agx-monitor branding in server.py: {anchor}")
    version = str(meta.get("version") or "unknown").strip()
    return version or "unknown"


def has_patch_block(text: str) -> bool:
    return bool(PATCH_BLOCK_RE.search(text))


def has_ext_block(text: str) -> bool:
    return bool(EXT_BLOCK_RE.search(text))


def strip_all_blocks(text: str) -> str:
    stripped = PATCH_BLOCK_RE.sub("\n", text)
    stripped = EXT_BLOCK_RE.sub("\n", stripped)
    return stripped


def validate_css_braces(css_text: str) -> None:
    in_comment = False
    in_str: str | None = None
    depth = 0
    i = 0
    n = len(css_text)
    while i < n:
        ch = css_text[i]
        nxt = css_text[i + 1] if i + 1 < n else ""
        if in_comment:
            if ch == "*" and nxt == "/":
                in_comment = False
                i += 2
                continue
            i += 1
            continue
        if in_str:
            if ch == "\\":
                i += 2
                continue
            if ch == in_str:
                in_str = None
            i += 1
            continue
        if ch == "/" and nxt == "*":
            in_comment = True
            i += 2
            continue
        if ch in ('"', "'"):
            in_str = ch
            i += 1
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth < 0:
                raise ValueError(f"Unbalanced closing brace '}}' at offset {i}")
        i += 1
    if in_comment:
        raise ValueError("Unclosed CSS comment")
    if in_str:
        raise ValueError(f"Unclosed CSS string ({in_str})")
    if depth != 0:
        raise ValueError(f"Unbalanced CSS braces: remaining depth {depth}")


class DOMInventory(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.items: list[tuple[str, tuple[tuple[str, str | None], ...]]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.items.append((tag, tuple(attrs)))


def verify_invariance(original_bytes: bytes, patched_bytes: bytes) -> dict[str, object]:
    patched_text = patched_bytes.decode("utf-8")
    css_match = PATCH_BLOCK_RE.search(patched_text)
    if not css_match:
        raise AssertionError("CSS patch markers not found in patched ui/app.html")
    validate_css_braces(css_match.group(0))

    ext_match = EXT_BLOCK_RE.search(patched_text)
    ext_present = bool(ext_match)

    # Strip EXT block first to compare original scripts & DOM cleanly
    without_ext_text = EXT_BLOCK_RE.sub("\n", patched_text)
    without_ext_bytes = without_ext_text.encode("utf-8")

    orig_styles = STYLE_RE.findall(original_bytes)
    curr_styles = STYLE_RE.findall(without_ext_bytes)
    if len(orig_styles) != 1 or len(curr_styles) != 1:
        raise AssertionError(
            f"Expected exactly 1 <style> block (orig={len(orig_styles)}, curr={len(curr_styles)})"
        )

    orig_no_css = STYLE_RE.sub(b"<style></style>", original_bytes)
    curr_no_css = STYLE_RE.sub(b"<style></style>", without_ext_bytes)
    if orig_no_css != curr_no_css:
        raise AssertionError("Bytes outside <style> and EXT block changed!")

    orig_js = [sha256_bytes(b) for b in SCRIPT_RE.findall(original_bytes)]
    curr_js = [sha256_bytes(b) for b in SCRIPT_RE.findall(without_ext_bytes)]
    if orig_js != curr_js:
        raise AssertionError("Original embedded <script> blocks changed!")

    orig_dom = DOMInventory()
    orig_dom.feed(original_bytes.decode("utf-8"))
    curr_dom = DOMInventory()
    curr_dom.feed(without_ext_text)
    if orig_dom.items != curr_dom.items:
        raise AssertionError("Original static HTML DOM tag/attribute inventory changed!")

    # Verify stripping BOTH marker blocks recovers original bytes exactly
    recovered = strip_all_blocks(patched_text)
    exact_roundtrip = recovered.encode("utf-8") == original_bytes
    if not exact_roundtrip:
        # Try normalizing boundary newline for marker blocks
        alt = re.sub(
            r"\n?/\* === AGY_MONITOR_UI_PATCH_START[^\n]*=== \*/.*?/\* === AGY_MONITOR_UI_PATCH_END === \*/\n",
            "",
            patched_text,
            flags=re.S,
        )
        alt = re.sub(
            r"\n<!-- === AGY_MONITOR_UI_EXT_START[^\n]*=== -->.*?<!-- === AGY_MONITOR_UI_EXT_END === -->",
            "",
            alt,
            flags=re.S,
        )
        exact_roundtrip = alt.encode("utf-8") == original_bytes
        if not exact_roundtrip:
            # Also try with single trailing newline stripped on CSS block
            alt2 = PATCH_BLOCK_RE.sub("\n", patched_text)
            alt2 = re.sub(
                r"\n<!-- === AGY_MONITOR_UI_EXT_START[^\n]*=== -->.*?<!-- === AGY_MONITOR_UI_EXT_END === -->\n?",
                "\n",
                alt2,
                flags=re.S,
            )
            exact_roundtrip = alt2.encode("utf-8") == original_bytes

    return {
        "outside_marked_blocks_identical": True,
        "original_script_count": len(curr_js),
        "original_script_hashes_identical": True,
        "original_dom_tag_count": len(curr_dom.items),
        "original_dom_identical": True,
        "css_braces_balanced": True,
        "ext_script_present": ext_present,
        "strip_matches_backup_exact": exact_roundtrip,
        "original_sha256": sha256_bytes(original_bytes),
        "patched_sha256": sha256_bytes(patched_bytes),
    }


def backup_dir_for(version: str) -> Path:
    return BACKUPS_DIR / f"v{version}"


class ModulePatch(NamedTuple):
    source: Path
    target: Path
    backup: Path
    marker: bytes
    base_sha256: str

    def check(self) -> None:
        original = self.backup.read_bytes()
        if sha256_bytes(original) != self.base_sha256:
            raise RuntimeError(f"Unsupported {self.target.name} base. Rebase the Python patch before applying.")
        current = self.target.read_bytes()
        if current != original and self.marker not in current:
            raise RuntimeError(f"Unrecognized local changes in {self.target}. Refusing to overwrite them.")
        patch = self.source.read_bytes()
        if self.marker not in patch:
            raise ValueError(f"Missing patch marker in {self.source}")
        compile(patch, str(self.source), "exec")


def modules_for(plugin_dir: Path, version: str) -> list[ModulePatch]:
    directory = backup_dir_for(version)
    return [
        ModulePatch(BASE_DIR / "patches" / name, plugin_dir / name, directory / name, marker, digest)
        for name, (marker, digest) in MODULE_PATCHES.items()
        if (plugin_dir / name).is_file() or (directory / name).is_file()
    ]


def replace_module(source: Path, target: Path) -> None:
    if target.is_file() and target.read_bytes() == source.read_bytes():
        return
    with NamedTemporaryFile(dir=target.parent, prefix=f".{target.stem}-", delete=False) as staged:
        tmp = Path(staged.name)
    try:
        shutil.copy2(source, tmp)
        tmp.replace(target)
    finally:
        tmp.unlink(missing_ok=True)


def ensure_clean_backup(plugin_dir: Path, version: str) -> Path:
    app_html = plugin_dir / "ui" / "app.html"
    if not app_html.is_file():
        raise FileNotFoundError(f"ui/app.html not found in {plugin_dir}")

    bdir = backup_dir_for(version)
    backup_html = bdir / "ui" / "app.html"
    manifest_path = bdir / "manifest.json"
    src_logo = plugin_dir / "assets" / "logo.svg"
    backup_logo = bdir / "assets" / "logo.svg"
    for module in modules_for(plugin_dir, version):
        if module.backup.exists():
            continue
        if module.marker in module.target.read_bytes():
            raise RuntimeError(f"Refusing to back up a patched {module.target} as the v{version} original.")
        bdir.mkdir(parents=True, exist_ok=True)
        replace_module(module.target, module.backup)

    if src_logo.is_file() and not backup_logo.is_file():
        backup_logo.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_logo, backup_logo)

    if backup_html.is_file():
        if not manifest_path.is_file():
            raw = backup_html.read_bytes()
            manifest_path.write_text(
                json.dumps(
                    {
                        "plugin_version": version,
                        "source_file": str(app_html),
                        "sha256": sha256_bytes(raw),
                        "size_bytes": len(raw),
                        "backed_up_at": datetime.now(timezone.utc).isoformat(),
                    },
                    indent=2,
                    ensure_ascii=False,
                )
                + "\n",
                encoding="utf-8",
            )
        return backup_html

    current_text = app_html.read_text(encoding="utf-8")
    if has_patch_block(current_text) or has_ext_block(current_text):
        raise RuntimeError(
            f"v{version} has no clean backup yet, and current ui/app.html is already patched. "
            "Run backup on an unpatched file or restore first."
        )

    backup_html.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(app_html, backup_html)
    raw = backup_html.read_bytes()
    manifest_path.write_text(
        json.dumps(
            {
                "plugin_version": version,
                "source_file": str(app_html),
                "sha256": sha256_bytes(raw),
                "size_bytes": len(raw),
                "backed_up_at": datetime.now(timezone.utc).isoformat(),
            },
            indent=2,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    return backup_html


def normalize_patch_css(patch_file: Path) -> str:
    raw = patch_file.read_text(encoding="utf-8").strip()
    if not raw:
        raise ValueError(f"Patch file is empty: {patch_file}")
    if "AGY_MONITOR_UI_PATCH_START" not in raw:
        raw = f"/* === AGY_MONITOR_UI_PATCH_START v4 === */\n{raw}\n{END_MARKER}"
    elif END_MARKER not in raw:
        raise ValueError(f"Patch file has start marker but missing end marker: {patch_file}")
    validate_css_braces(raw)
    return raw


def normalize_ext_block(ext_file: Path) -> str:
    raw = ext_file.read_text(encoding="utf-8").strip()
    if not raw:
        return ""
    if "AGY_MONITOR_UI_EXT_START" not in raw:
        if not raw.startswith("<script>"):
            raw = f"<script>\n{raw}\n</script>"
        raw = f"<!-- === AGY_MONITOR_UI_EXT_START v4 === -->\n{raw}\n{EXT_END_MARKER}"
    elif EXT_END_MARKER not in raw:
        raise ValueError(f"EXT file has start marker but missing end marker: {ext_file}")
    return raw


def cmd_backup(plugin_dir: Path) -> int:
    version = read_plugin_version(plugin_dir)
    backup_html = ensure_clean_backup(plugin_dir, version)
    print(f"OK: Clean backup ready for v{version}: {backup_html}")
    print(f"SHA-256: {sha256_bytes(backup_html.read_bytes())}")
    for module in modules_for(plugin_dir, version):
        print(f"Module: {module.backup} ({sha256_bytes(module.backup.read_bytes())})")
    return 0


def verify_bundled(plugin_dir: Path, version: str) -> int:
    """Check an already integrated build without manufacturing an upstream backup."""
    current = (plugin_dir / "ui/app.html").read_bytes()
    text = current.decode("utf-8")
    for pattern, expected in ((PATCH_BLOCK_RE, normalize_patch_css(DEFAULT_PATCH_FILE)),
                              (EXT_BLOCK_RE, normalize_ext_block(DEFAULT_EXT_FILE))):
        if [block.strip() for block in pattern.findall(text)] != [expected]:
            raise ValueError("Bundled UI differs from patch sources. Run npm run build in ui-src.")
    for name in (*MODULE_PATCHES, "logo.svg"):
        target = plugin_dir / ("assets" if name == "logo.svg" else "") / name
        if target.read_bytes() != (BASE_DIR / "patches" / name).read_bytes():
            raise ValueError(f"Bundled {name} differs from patch sources.")
    report = verify_invariance(strip_all_blocks(text).encode("utf-8"), current)
    print(json.dumps({"version": version, "status": "bundled_sources_verified", **report}, indent=2))
    return 0


def cmd_apply(plugin_dir: Path, patch_file: Path, ext_file: Path | None) -> int:
    version = read_plugin_version(plugin_dir)
    app_html = plugin_dir / "ui" / "app.html"
    if (not (backup_dir_for(version) / "ui/app.html").exists()
            and has_patch_block(app_html.read_text(encoding="utf-8"))
            and patch_file == DEFAULT_PATCH_FILE and ext_file == DEFAULT_EXT_FILE):
        return verify_bundled(plugin_dir, version)
    backup_html = ensure_clean_backup(plugin_dir, version)
    original_bytes = backup_html.read_bytes()
    original_text = original_bytes.decode("utf-8")

    if has_patch_block(original_text) or has_ext_block(original_text):
        raise RuntimeError(f"Backup {backup_html} unexpectedly contains patch markers!")
    current = app_html.read_bytes()
    if current != original_bytes and strip_all_blocks(current.decode("utf-8")).encode("utf-8") != original_bytes:
        raise RuntimeError("Installed ui/app.html differs outside the managed blocks. Refusing to overwrite it.")

    modules = modules_for(plugin_dir, version) if ext_file is not None else []
    for module in modules:
        module.check()

    patch_css = normalize_patch_css(patch_file)

    style_close = "</style>"
    idx = original_text.find(style_close)
    if idx == -1 or original_text.find(style_close, idx + len(style_close)) != -1:
        raise RuntimeError("Expected exactly one </style> tag in ui/app.html")

    prefix = original_text[:idx]
    suffix = original_text[idx:]
    sep = "\n" if not prefix.endswith("\n\n") else ""
    if not prefix.endswith("\n"):
        sep = "\n\n"
    patched_text = f"{prefix}{sep}{patch_css}\n{suffix}"

    ext_applied = False
    if ext_file and ext_file.is_file():
        ext_block = normalize_ext_block(ext_file)
        if ext_block:
            body_close = "</body>"
            bidx = patched_text.rfind(body_close)
            if bidx == -1:
                raise RuntimeError("Expected </body> tag in ui/app.html")
            bpre = patched_text[:bidx]
            bsuf = patched_text[bidx:]
            bsep = "" if bpre.endswith("\n") else "\n"
            patched_text = f"{bpre}{bsep}{ext_block}\n{bsuf}"
            ext_applied = True

    patched_bytes = patched_text.encode("utf-8")

    # Verify in memory BEFORE writing to disk
    report = verify_invariance(original_bytes, patched_bytes)
    if not report["strip_matches_backup_exact"]:
        raise RuntimeError("Patched UI does not round-trip to the clean backup.")

    tmp_path = app_html.with_suffix(".html.tmp")
    tmp_path.write_bytes(patched_bytes)
    tmp_path.replace(app_html)

    logo_applied = False
    if DEFAULT_LOGO_FILE.is_file() and (plugin_dir / "assets" / "logo.svg").is_file():
        shutil.copy2(DEFAULT_LOGO_FILE, plugin_dir / "assets" / "logo.svg")
        logo_applied = True
    for module in modules:
        replace_module(module.source, module.target)

    print(f"OK: Applied UI patch to agx-monitor v{version}")
    print(f"  Target:  {app_html}")
    print(f"  CSS:     {patch_file}")
    if ext_applied:
        print(f"  EXT:     {ext_file}")
    if logo_applied:
        print(f"  Logo:    {DEFAULT_LOGO_FILE} -> {plugin_dir / 'assets' / 'logo.svg'}")
    for module in modules:
        print(f"  Module:  {module.source} -> {module.target} (backup: {module.backup})")
    print(f"  Backup:  {backup_html}")
    print(
        f"  Checks:  Original HTML/JS/DOM byte-identical "
        f"({report['original_dom_tag_count']} tags, {report['original_script_count']} scripts, "
        f"roundtrip={report['strip_matches_backup_exact']})"
    )
    print(f"  SHA-256: {report['original_sha256'][:12]} -> {report['patched_sha256'][:12]}")
    print("Note: Reload the Monitor MCP server and side pane to load the new code.")
    return 0


def cmd_verify(plugin_dir: Path) -> int:
    version = read_plugin_version(plugin_dir)
    app_html = plugin_dir / "ui" / "app.html"
    backup_html = backup_dir_for(version) / "ui" / "app.html"
    if not backup_html.is_file():
        return verify_bundled(plugin_dir, version)

    original_bytes = backup_html.read_bytes()
    current_bytes = app_html.read_bytes()
    modules_report = {}
    ext_present = has_ext_block(current_bytes.decode("utf-8"))
    for module in modules_for(plugin_dir, version):
        key = module.target.stem
        installed = module.target.read_bytes()
        original = module.backup.read_bytes()
        if current_bytes == original_bytes:
            if installed != original:
                raise AssertionError(f"Restored {module.target.name} does not match the clean backup.")
        elif ext_present or installed != original:
            module.check()
            if installed != module.source.read_bytes():
                raise AssertionError(f"Installed {module.target.name} does not match the external patch.")
        modules_report.update({
            f"{key}_patched": installed != original,
            f"{key}_verified": True,
            f"{key}_original_sha256": sha256_bytes(original),
            f"{key}_sha256": sha256_bytes(installed),
        })

    if current_bytes == original_bytes:
        print(f"INFO: v{version} ui/app.html is currently UNPATCHED (matches clean backup byte-for-byte).")
        return 0

    report = verify_invariance(original_bytes, current_bytes)
    branding_report = {"display_name": DISPLAY_NAME, "branding_verified": True,
                       "logo_verified": (plugin_dir / "assets/logo.svg").read_bytes() == DEFAULT_LOGO_FILE.read_bytes()}
    if not branding_report["logo_verified"]:
        raise AssertionError("Logo differs from the 1A patch.")
    print(json.dumps({"version": version, "status": "patched_and_verified", **report, **modules_report, **branding_report}, indent=2))
    return 0


def cmd_restore(plugin_dir: Path) -> int:
    version = read_plugin_version(plugin_dir)
    app_html = plugin_dir / "ui" / "app.html"
    backup_html = backup_dir_for(version) / "ui" / "app.html"
    backup_logo = backup_dir_for(version) / "assets" / "logo.svg"
    modules = modules_for(plugin_dir, version)
    # Preflight every backup before replacing the first installed file.
    for module in modules:
        current = module.target.read_bytes() if module.target.is_file() else None
        if not module.backup.is_file():
            if current is not None and module.marker in current:
                raise RuntimeError(f"Missing original {module.target.name} for v{version}")
            continue
        original = module.backup.read_bytes()
        if current != original and sha256_bytes(original) != module.base_sha256:
            raise RuntimeError(f"Cannot verify original module backup: {module.backup}")
        if current is not None and current != original and module.marker not in current:
            raise RuntimeError(f"Unrecognized local changes in {module.target}. Refusing to overwrite them.")
    for module in modules:
        if module.backup.is_file():
            replace_module(module.backup, module.target)
            print(f"OK: Restored v{version} {module.target.name} from {module.backup}")
    if backup_logo.is_file() and (plugin_dir / "assets" / "logo.svg").is_file():
        shutil.copy2(backup_logo, plugin_dir / "assets" / "logo.svg")
    if backup_html.is_file():
        shutil.copy2(backup_html, app_html)
        print(f"OK: Restored v{version} ui/app.html from {backup_html}")
        print(f"SHA-256: {sha256_bytes(app_html.read_bytes())}")
        return 0

    text = app_html.read_text(encoding="utf-8")
    if not has_patch_block(text) and not has_ext_block(text):
        print(f"INFO: v{version} ui/app.html has no patch markers; nothing to restore.")
        return 0
    restored = strip_all_blocks(text)
    app_html.write_text(restored, encoding="utf-8")
    print(f"OK: Stripped patch blocks from v{version} ui/app.html (no backup file present).")
    return 0


def cmd_status(plugin_dir: Path) -> int:
    version = read_plugin_version(plugin_dir)
    app_html = plugin_dir / "ui" / "app.html"
    backup_html = backup_dir_for(version) / "ui" / "app.html"
    curr_bytes = app_html.read_bytes()
    curr_text = curr_bytes.decode("utf-8")
    print(f"Plugin dir:      {plugin_dir}")
    print(f"Plugin version:  v{version}")
    print(f"CSS patched:     {'yes' if has_patch_block(curr_text) else 'no'}")
    print(f"EXT patched:     {'yes' if has_ext_block(curr_text) else 'no'}")
    for module in modules_for(plugin_dir, version):
        patched = module.target.is_file() and module.marker in module.target.read_bytes()
        print(f"{module.target.stem} patched: {'yes' if patched else 'no'}")
    print(f"Current SHA-256: {sha256_bytes(curr_bytes)}")
    if backup_html.is_file():
        b_bytes = backup_html.read_bytes()
        print(f"Clean backup:    {backup_html}")
        print(f"Backup SHA-256:  {sha256_bytes(b_bytes)}")
    else:
        print(f"Clean backup:    MISSING (run `python3 {Path(__file__).name} backup` before patching)")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Upgrade-safe UI patcher for agx-monitor")
    parser.add_argument("action", choices=["status", "backup", "apply", "verify", "restore"])
    parser.add_argument("--plugin-dir", type=Path, default=DEFAULT_PLUGIN_DIR)
    parser.add_argument("--patch-file", type=Path, default=DEFAULT_PATCH_FILE)
    parser.add_argument("--ext-file", type=Path, default=DEFAULT_EXT_FILE)
    parser.add_argument("--css-only", action="store_true", help="Apply CSS patch only without EXT micro-script")
    args = parser.parse_args()

    try:
        if args.action == "status":
            return cmd_status(args.plugin_dir)
        if args.action == "backup":
            return cmd_backup(args.plugin_dir)
        if args.action == "apply":
            return cmd_apply(args.plugin_dir, args.patch_file, None if args.css_only else args.ext_file)
        if args.action == "verify":
            return cmd_verify(args.plugin_dir)
        if args.action == "restore":
            return cmd_restore(args.plugin_dir)
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
