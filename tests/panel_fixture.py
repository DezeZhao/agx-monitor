"""Keep upstream two-executor and original-layout tests runnable alongside agx UI tests."""
from pathlib import Path
import runpy

_strip = runpy.run_path(str(Path(__file__).resolve().parents[1] / "ui-patch/apply_patch.py"))["strip_all_blocks"]


def base_panel(panel):
    """Remove only the two reversible overlays from a temporary test copy."""
    text = panel.read_text(encoding="utf-8")
    if any(text.count("AGY_MONITOR_UI_" + block + "_START") != 1 for block in ("PATCH", "EXT")):
        raise AssertionError("Expected the bundled agx-monitor panel")
    return _strip(text).encode("utf-8")
