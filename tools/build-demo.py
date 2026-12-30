#!/usr/bin/env python3
"""Rebuild faceplate_demo.html: the package's real JS, inlined into a page that
mocks LuCI and the switch. Run it after changing any of the sources."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RES = ROOT / "luci-app-switch/htdocs/luci-static/resources"
MODULES = ["switch.devices", "switch.faceplate", "view.dashboard.overview"]

sources = {m: (RES / (m.replace(".", "/") + ".js")).read_text("utf-8") for m in MODULES}
# "</" must not appear literally inside an inline <script>
blob = json.dumps(sources, indent=1).replace("</", "<\\/")
template = (ROOT / "tools/demo.template.html").read_text("utf-8")
(ROOT / "faceplate_demo.html").write_text(template.replace("/*SOURCES*/", blob), "utf-8")
print("wrote faceplate_demo.html")
