// Speichern & Teilen – in der Android-App über die native Schnittstelle `KPMNAndroid`
// (Galerie/Downloads), im Browser als normaler Download.
// Klassisches Skript (kein Modul), damit es auch das Scorecard Studio einbinden kann:
// dort fängt es Downloads über <a download href="blob:..."> ab.
(function () {
  const native = window.KPMNAndroid;
  const CHUNK = 512 * 1024; // Bytes pro Übergabe an Kotlin (Base64)

  function b64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  async function saveBlob(blob, filename, mime) {
    mime = mime || blob.type || 'application/octet-stream';
    if (native) {
      const id = native.begin(filename, mime);
      if (!id) throw new Error('Speichern nicht möglich');
      for (let off = 0; off < blob.size; off += CHUNK) {
        const buf = new Uint8Array(await blob.slice(off, off + CHUNK).arrayBuffer());
        if (!native.append(id, b64(buf))) { native.abort(id); throw new Error('Speichern fehlgeschlagen'); }
      }
      const where = native.finish(id);
      if (!where) throw new Error('Speichern fehlgeschlagen');
      return { where, id, share: () => native.share(id) };
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.dataset.kpmnDirect = '1';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    const file = new File([blob], filename, { type: mime });
    const canShare = navigator.canShare && navigator.canShare({ files: [file] });
    return { where: 'Downloads', share: canShare ? () => navigator.share({ files: [file] }).catch(() => {}) : null };
  }

  window.KPMNSave = { saveBlob, isApp: !!native };

  // Downloads anderer Seiten (Scorecard Studio) in der App umleiten
  if (native) {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && !this.dataset.kpmnDirect && /^(blob:|data:)/.test(this.href)) {
        const name = this.download;
        fetch(this.href).then((r) => r.blob()).then((b) => saveBlob(b, name))
          .then((r) => native.toast('Gespeichert: ' + r.where))
          .catch((e) => native.toast(String(e.message || e)));
        return;
      }
      return click.call(this);
    };
  }
})();
