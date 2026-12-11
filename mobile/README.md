# KPMN Tracer Mobile

Handy-Version von KPMN Tracer: **Tracer** und **Scorecard Studio** mit einer eigenen, fürs Hochformat
gebauten Oberfläche. Die Tracer-Mathematik (Flugkurve, Tempo, „Ball hier“, Stil, Text) ist eine
1:1-Portierung des Desktop-Kerns – ein Test (`tests/test_mobile_parity.py`) prüft, dass beide dieselbe
Kurve rechnen. Projektdateien (`.kpmntrace.json`) lassen sich zwischen Handy und Desktop austauschen.

## Installieren (Android 8 oder neuer)
1. GitHub › *Actions* › Workflow **android** › letzter erfolgreicher Lauf › Artefakt
   **KPMN-Tracer-Mobile-APK** herunterladen und entpacken. (Bei einem Tag `mobile-v*` hängt die APK
   zusätzlich an einem Release-Entwurf.)
2. APK aufs Handy kopieren und öffnen; „Installation aus unbekannten Quellen“ für die Dateien-App erlauben.
3. Die App ist mit einem Test-Schlüssel signiert. Updates einfach drüber installieren.

## Bedienung Tracer
1. **Video auswählen** (am besten vom Stativ). In der App wird daraus zuerst eine Vorschau-Kopie
   (1080p, H.264, HDR → SDR, Ton und Bildrate bleiben) – so laufen auch 4K/60-HEVC-Videos flüssig.
   Bild- und Video-Export haben deshalb höchstens 1080p; volle Auflösung über die Desktop-App.
2. Mit Zeitleiste bzw. ‹ › zum letzten Bild vor dem Treffmoment, **+ Neuer Schlag**.
3. Die Schritt-Anleitung führt durch Ball → höchster Punkt → Landepunkt → Landezeitpunkt.
   Beim Antippen zeigt eine **Lupe** die genaue Stelle; erst beim Loslassen wird gesetzt.
4. ▶ abspielen. Nachbessern: Punkte ziehen, Reiter **Kurve** (Abflug/Landung steil, Tempo),
   Werkzeug **Ball hier** (in einzelnen Flugbildern auf den Ball tippen), **+ Punkt** (Draw/Fade),
   **Korrektur** (bei wackliger Kamera).
5. **Stil** (Presets wie am Desktop, Farbe, Dicke, Glow, Schweif …) und **Text** („7-Eisen · 145 m“).
6. **Export**: Video mit eingebranntem Tracer (MP4, Echtzeit-Aufnahme mit Ton), Einzelbild (JPEG/PNG in
   Originalauflösung) oder Projektdatei für die Desktop-App.

Zwei Finger zoomen, ein Finger verschiebt, Doppeltipp passt ein. ↶/↷ macht Schritte rückgängig.
Schläge werden pro Clip automatisch auf dem Gerät gespeichert.

## Was (noch) nur die Desktop-App kann
Automatische Ball- und Impact-Erkennung, Kamera-Tracking, Personen-Maske und Overlay mit Alpha
(ProRes/PNG). Weg dorthin: am Handy **Export › Projektdatei speichern**, Datei als
`<clip>.kpmntrace.json` neben den Clip legen und am Desktop öffnen.

## Aufbau
| Pfad | Inhalt |
|---|---|
| `web/` | Oberfläche (HTML/CSS/JS, keine Abhängigkeiten): `js/core.js` Kurve + Modell, `js/render.js` Zeichnung, `js/tracer.js` Editor, `js/bridge.js` Speichern |
| `android/` | Android-Hülle (Kotlin, WebView): Video-Vorbereitung mit Media3 Transformer, Dateiauswahl, Speichern in Galerie/Downloads, Teilen |
| `build_web.py` | baut die Web-Version nach `mobile/build/web` (inkl. Scorecard Studio aus `kpmn_tracer/scorecard`) |

Das Scorecard Studio wird nicht kopiert gepflegt: Gradle bzw. `build_web.py` übernehmen
`kpmn_tracer/scorecard/studio.html` beim Bauen und binden nur `bridge.js` ein.

### Web-Version / iPhone
`python mobile/build_web.py` erzeugt eine statische Web-App (PWA). Über HTTPS ausgeliefert (z. B.
GitHub Pages) lässt sie sich auf dem iPhone mit *Teilen › Zum Home-Bildschirm* wie eine App nutzen.
Lokal testen: `python -m http.server -d mobile/build/web` und `http://localhost:8000` öffnen.

### APK lokal bauen
Android Studio › *Open* › `mobile/android`, oder mit installiertem Android-SDK:
`cd mobile/android && gradle assembleRelease` → `app/build/outputs/apk/release/app-release.apk`.
