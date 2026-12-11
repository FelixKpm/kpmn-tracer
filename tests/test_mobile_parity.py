"""Mobil-App (mobile/web/js/core.js) und Desktop rechnen dieselbe Flugkurve.

Läuft nur, wenn Node.js installiert ist.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

from kpmn_tracer.trace.model import Anchor, AnchorKind, Shot

CORE = Path(__file__).resolve().parents[1] / "mobile" / "web" / "js" / "core.js"
FPS = 30.0

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="Node.js fehlt")


def _shots() -> list[Shot]:
    a = Shot(impact_frame=12, anchors=[Anchor(100, 900, AnchorKind.START), Anchor(520, 180, AnchorKind.APEX),
                                       Anchor(760, 520, AnchorKind.LAND)], land_frame=12 + 95)
    b = Shot(impact_frame=40, anchors=[Anchor(300, 1000, AnchorKind.START), Anchor(420, 300, AnchorKind.APEX),
                                       Anchor(600, 360, AnchorKind.POINT), Anchor(640, 640, AnchorKind.LAND)])
    b.shape.launch_steepness, b.shape.descent_steepness = 0.7, 0.2
    c = Shot(impact_frame=5, anchors=[Anchor(200, 1100, AnchorKind.START), Anchor(260, 400, AnchorKind.APEX),
                                      Anchor(330, 700, AnchorKind.LAND)], land_frame=5 + 120)
    c.pin_ball(215, 900, 5 + 3, FPS)
    c.pin_ball(240, 600, 5 + 15, FPS)
    return [a, b, c]


JS = """
import { Shot } from %s;
const shots = JSON.parse(process.argv[2]).map(Shot.fromDict);
const fps = %s;
const out = shots.map((s) => {
  const path = s.path(), dur = s.flightFrames(fps), fn = s.timingFn(path, dur);
  const res = [];
  for (let i = 0; i <= 40; i++) { const tau = i / 40; const u = fn(tau); res.push([tau, u, ...path.evaluate1(u)]); }
  return res;
});
console.log(JSON.stringify(out));
"""


def test_js_core_matches_python(tmp_path: Path) -> None:
    shots = _shots()
    script = tmp_path / "parity.mjs"
    script.write_text(JS % (json.dumps(CORE.as_uri()), FPS), encoding="utf-8")
    res = subprocess.run(["node", str(script), json.dumps([s.to_dict() for s in shots])],
                         capture_output=True, text=True, check=True)
    js = json.loads(res.stdout)
    for shot, rows in zip(shots, js):
        path = shot.path()
        dur = shot.flight_frames(FPS)
        for tau, u_js, x_js, y_js in rows:
            u = float(shot.u_at_tau(tau, path, dur)[0])
            assert u_js == pytest.approx(u, abs=1e-6)
            assert np.allclose([x_js, y_js], path.evaluate(u)[0], atol=1e-6)
