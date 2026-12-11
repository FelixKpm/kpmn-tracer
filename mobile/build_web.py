"""Baut die Web-Version (PWA und Inhalt der Android-App) nach ``mobile/build/web``.

Kopiert ``mobile/web`` und das Scorecard Studio aus ``kpmn_tracer/scorecard``
(einzige Quelle) und bindet dort ``bridge.js`` ein, damit Speichern in der App
in der Galerie bzw. in Downloads landet.

    python mobile/build_web.py [ziel]
"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent
HOOK = '<script src="themes.js"></script>'
INJECT = '<script src="../js/bridge.js"></script>\n<script src="../js/studio-home.js"></script>\n'


def build(out: Path) -> Path:
    if out.exists():
        shutil.rmtree(out)
    shutil.copytree(ROOT / "web", out)
    sc_src = REPO / "kpmn_tracer" / "scorecard"
    sc_out = out / "scorecard"
    sc_out.mkdir(parents=True, exist_ok=True)
    shutil.copy2(sc_src / "themes.js", sc_out / "themes.js")
    html = (sc_src / "studio.html").read_text(encoding="utf-8")
    if HOOK not in html:
        raise SystemExit("studio.html: Einbindungsstelle für bridge.js nicht gefunden")
    html = html.replace(HOOK, INJECT + HOOK, 1)
    (sc_out / "studio.html").write_text(html, encoding="utf-8")
    return out


if __name__ == "__main__":
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "build" / "web"
    print(build(target.resolve()))
