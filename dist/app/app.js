(function () {
  'use strict';

  var toastTimer = 0;
  function toast(msg) {
    var t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('on'); }, 2200);
  }

  function copyText(text) {
    function ok() { toast('已复制'); }
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '0';
      ta.style.left = '0';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var done = false;
      try { done = document.execCommand('copy'); } catch (e) { done = false; }
      document.body.removeChild(ta);
      if (done) ok(); else toast('复制失败，请手动选择');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(ok, fallback);
    } else {
      fallback();
    }
  }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-copy]');
    if (!btn) return;
    var row = btn.closest('tr');
    var cell = row && row.querySelector('[data-hash]');
    if (cell) copyText(cell.textContent.trim());
  });

  // 高亮当前设备对应的平台卡
  var ua = navigator.userAgent;
  var isWin = /Windows/i.test(ua);
  var isAndroid = /Android/i.test(ua);
  document.querySelectorAll('.card[data-platform]').forEach(function (card) {
    var p = card.getAttribute('data-platform');
    var current = (p === 'windows' && isWin) || (p === 'android' && isAndroid);
    card.classList.toggle('is-current', current);
    card.querySelectorAll('[data-current]').forEach(function (b) { b.hidden = !current; });
  });
})();
