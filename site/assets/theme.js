/* 主题引导：必须在样式表之前同步执行，避免首屏闪烁。
   单独成文件而不是内联 <script>，是为了让 CSP 能收到 script-src 'self'。 */
(function () {
  'use strict';
  try {
    var t = localStorage.getItem('fc-theme');
    if (t !== 'light' && t !== 'dark') {
      t = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* 隐私模式下按默认浅色走 */ }
})();
