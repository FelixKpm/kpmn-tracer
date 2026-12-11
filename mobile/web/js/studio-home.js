// Scorecard Studio als installierte Web-App (ohne Browser-Zurück): Knopf zurück zur Startseite.
if (matchMedia('(display-mode: standalone)').matches && !window.KPMNAndroid) {
  addEventListener('DOMContentLoaded', () => {
    const a = document.createElement('a');
    a.href = '../index.html'; a.textContent = '‹'; a.setAttribute('aria-label', 'Zur Startseite');
    a.style.cssText = 'position:fixed;left:12px;bottom:calc(env(safe-area-inset-bottom,0px) + 12px);z-index:99;'
      + 'width:48px;height:48px;border-radius:50%;background:#C6F432;color:#0B1528;font:700 30px/46px system-ui;'
      + 'text-align:center;text-decoration:none;box-shadow:0 4px 14px rgba(0,0,0,.5)';
    document.body.appendChild(a);
  });
}
