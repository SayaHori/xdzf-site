/* ============================================================
   心动之番 · 播放器
   照搬原站 bdrip.link 的降级链路与流畅度做法：

     原生 <video> → h265web.js（WebCodecs / WASM）→ libmedia 全解码
     → 同集备用线路 → 错误页 / App 接手

   流畅度相关的关键点（全部来自原站）：
     · 直连模式 direct=1：服务端 302 到云盘短签，Range 请求不再绕一层
     · 短签 15 分钟过期，靠 keepPlayToken 每 30 秒续一次
     · 直连失败自动换代理地址再试一次（triedProxyNative / triedProxyWasm）
     · libmedia 的 CustomIOLoader 用 Range 随机读，切集时 io.stop() 掐掉在飞的请求
     · 看门狗：原生 20s 拿不到元数据、WASM 15s 不出帧、全解码 25s 不出帧，一律降级
     · 15s 内「显示在播但时间不走」判为 10-bit 空帧，直接降级
     · 字幕画布按显示尺寸超采样，手机封顶低一档控制发热

   与原站的一处差异：原站把 src / box / player / readyTimer 等状态声明在 openVideo
   内部，而模块级的 startLibmedia 读写它们，走到第 4 级会抛 ReferenceError。
   这里统一提到模块级，openVideo 打开时重置。

   现状：后端 server.py 已接上，原生 H.264/AAC 直接出画面；三个 SDK（/bn/p/h265/、
   /assets/libmedia/、/bn/p/sub/）还没放，所以第 2~4 级只是链路与降级顺序可验证。
   字幕优先用原生 WebVTT <track>，服务端没有 .vtt 时才退回 JASSUB。
   播放凭据走 HttpOnly Cookie，不依赖 Service Worker（原站已弃用 SW 方案）。
   ============================================================ */
(function () {
  'use strict';

  /* ---------- 常量 ---------- */
  var H265_BASE = '/bn/p/h265/';
  var SUB_BASE = '/bn/p/sub/';
  var LM_BASE = '/assets/libmedia/';
  var H265_SDK = null, SUB_SDK = null, LM_SDK = null;
  var FC_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
  // App 接手用的 scheme / 包名是占位值，接真客户端时改这三行
  var APP_SCHEME = 'xdzf';
  var APP_PACKAGE = 'com.xdzf.player';
  var APP_DOWNLOAD = 'app/index.html';

  /* ---------- 共享播放状态（同一时刻只有一个播放器） ---------- */
  var v = null, holder = null, loading = null, ov = null, box = null, player = null;
  var seekTip = null, subBtn = null, jas = null, vttTrack = null;
  var mode = 'native';
  var released = false, triedLibmedia = false;
  var triedNative = false, triedWasm = false, triedProxyNative = false, triedProxyWasm = false;
  var progressSeen = false, altTried = false, pseudoFs = false;
  var src = '', directSrc = '', isMkv = false, isHls = false, hasRef = false, refN = '', refI = '';
  var metaTimer = null, readyTimer = null, stallTimer = null, uiTimer = null, seekTipTimer = null;
  var seekTarget = -1, subTime = 0, subRaf = 0, lastDraw = 0;
  var subText = '', subOn = true;
  var TOKEN_KEEP = null;
  var FC_CUR = null;

  /* ---------- helpers ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function mmss(sec) {
    var s = Math.max(0, Math.floor(sec || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  var toastTimer = 0;
  function toast(msg) {
    var t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('on'); }, 2200);
  }

  /* ---------- 播放凭据：HttpOnly Cookie ---------- */
  function primePlayToken(n, i) {
    return fetch('/api/play-token?n=' + n + '&i=' + i, {
      credentials: 'same-origin',
      cache: 'no-store'
    }).then(function (r) { return r.ok; }).catch(function () { return false; });
  }
  function keepPlayToken(n, i) {
    if (TOKEN_KEEP) clearInterval(TOKEN_KEEP);
    TOKEN_KEEP = setInterval(function () { primePlayToken(n, i); }, 30000);
  }
  function dropPlayToken() {
    if (TOKEN_KEEP) { clearInterval(TOKEN_KEEP); TOKEN_KEEP = null; }
  }
  // 清掉上一版注册的 /sw.js，避免旧 Service Worker 继续干涉媒体请求
  if (window.navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
    navigator.serviceWorker.getRegistrations().then(function (rs) {
      rs.forEach(function (r) {
        try { if (r.active && /\/sw\.js$/.test(r.active.scriptURL)) r.unregister(); } catch (e) { /* 忽略 */ }
      });
    }).catch(function () { /* 忽略 */ });
  }

  /* ---------- SDK 加载 ---------- */
  function loadH265() {
    if (window.H265webjsPlayer) return Promise.resolve();
    if (H265_SDK) return H265_SDK;
    H265_SDK = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = H265_BASE + 'h265web.js';
      s.async = true;
      s.onload = function () { window.H265webjsPlayer ? resolve() : reject(new Error('sdk missing')); };
      s.onerror = function () { reject(new Error('sdk load failed')); };
      document.head.appendChild(s);
    });
    return H265_SDK;
  }
  /* 全解码兜底（libmedia AVPlayer，与浏览器扩展同款 wasm FFmpeg）：
     native / h265web 都解不了（10-bit H.264/Hi10P、部分 HEVC）时用 wasm 软解兜底。
     UMD 依据 document.currentScript 自动定位 /assets/libmedia/{decode,resample}/*.wasm。 */
  function loadLibmedia() {
    if (window.AVPlayer || window.avplayer) return Promise.resolve();
    if (LM_SDK) return LM_SDK;
    LM_SDK = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = LM_BASE + 'avplayer.umd.js?v=20261209c';
      s.async = true;
      s.onload = function () { (window.AVPlayer || window.avplayer) ? resolve() : reject(new Error('sdk missing')); };
      s.onerror = function () { reject(new Error('sdk load failed')); };
      document.head.appendChild(s);
    });
    return LM_SDK;
  }
  function loadSubtitleSdk() {
    if (window.JASSUB) return Promise.resolve();
    if (SUB_SDK) return SUB_SDK;
    SUB_SDK = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = SUB_BASE + 'jassub.js';
      s.async = true;
      s.onload = function () { window.JASSUB ? resolve() : reject(new Error('sdk missing')); };
      s.onerror = function () { reject(new Error('sdk load failed')); };
      document.head.appendChild(s);
    });
    return SUB_SDK;
  }
  // 服务端按 n:i 回查视频路径，在同目录里找 <同名>.ass/.ssa；没有就回 204，播放器静默跳过
  function subQuery(ref, line, fmt) {
    var m = /^(\d{1,10}):(\d{1,3})$/.exec(String(ref || ''));
    var q = m ? 'n=' + m[1] + '&i=' + m[2] : 'p=' + encodeURIComponent(ref);
    if (m && Number(line) > 1) q += '&line=' + Number(line);
    return q + '&fmt=' + fmt;
  }
  function fetchSubtitle(ref, line) {
    return fetch('/api/subtitle?' + subQuery(ref, line, 'ass'), {
      credentials: 'same-origin', cache: 'no-store'
    }).then(function (r) {
      if (r.status !== 200) return '';
      return r.text().then(function (t) { return t.replace(/\uFEFF/, ''); });
    }).catch(function () { return ''; });
  }
  // 首选原生 WebVTT 轨：浏览器自己渲染，不需要 JASSUB。先探一次确认服务端真有，
  // 再把同一地址交给 <track>，省得轨道静默失败
  function probeVtt(ref, line) {
    var url = '/api/subtitle?' + subQuery(ref, line, 'vtt');
    return fetch(url, { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
      if (r.status !== 200) return '';
      return r.text().then(function (t) {
        return /^WEBVTT/.test(t.replace(/^\uFEFF/, '')) ? url : '';
      });
    }).catch(function () { return ''; });
  }

  /* ---------- 字幕 ---------- */
  function dropJas() {
    if (!jas) return;
    var old = jas;
    jas = null;
    try { old.destroy(); } catch (e) { /* 已释放 */ }
  }
  // 切到 h265web / libmedia 后原生 <track> 不再渲染，按钮跟着收掉
  function dropSub() {
    dropJas();
    if (vttTrack) { vttTrack = null; if (subBtn) subBtn.hidden = true; }
  }
  function attachVtt(url, onFail) {
    if (released || !v || !url) return;
    var tr = document.createElement('track');
    tr.kind = 'subtitles';
    tr.srclang = 'zh';
    tr.label = '简体中文';
    tr.src = url;
    vttTrack = tr;
    tr.addEventListener('load', function () {
      if (released || vttTrack !== tr || !subBtn) return;
      subBtn.hidden = false;
      subBtn.textContent = subOn ? '字幕 开' : '字幕 关';
    });
    tr.addEventListener('error', function () {
      if (vttTrack !== tr) return;
      vttTrack = null;
      try { tr.remove(); } catch (e) { /* 已移除 */ }
      if (onFail) onFail();
    });
    v.appendChild(tr);
    if (tr.track) tr.track.mode = subOn ? 'showing' : 'hidden';
  }
  function loadAss(ref, line) {
    fetchSubtitle(ref, line).then(function (t) {
      if (released || !t || t.indexOf('Dialogue:') < 0) return;
      subText = t;
      attachSub();
    });
  }
  function resizeJas() { if (jas) { try { jas.resize(); } catch (e) { /* 未就绪 */ } } }
  function makeJas(opts) {
    var cfg = {
      subContent: subText,
      workerUrl: SUB_BASE + 'jassub.worker.js',
      wasmUrl: SUB_BASE + 'jassub-worker.wasm',
      wasmWorkerUrl: SUB_BASE + 'jassub-worker.js',
      modernWasmUrl: SUB_BASE + 'jassub-worker-modern.wasm',
      modernWasmWorkerUrl: SUB_BASE + 'jassub-worker-modern.js',
      availableFonts: {
        '文泉驿等宽微米黑': SUB_BASE + 'f-wqy.otf',
        'tt-jtcウインm5p': SUB_BASE + 'f-jtc.otf',
        '方正中雅宋_gbk': SUB_BASE + 'f-fzserif.otf',
        'dfphsmincho-w9': SUB_BASE + 'f-dfph.otf',
        'noto sans sc': SUB_BASE + 'fallback-cjk.otf',
        'liberation sans': SUB_BASE + 'default.woff2'
      },
      defaultFont: 'Noto Sans SC',
      // 字幕按显示尺寸超采样，缩放后边缘更锐；手机封顶低一档控制发热
      prescaleFactor: window.innerWidth <= 700 ? 1.5 : 2,
      prescaleHeightLimit: window.innerWidth <= 700 ? 1600 : 2160,
      maxRenderHeight: window.innerWidth <= 700 ? 1600 : 2160,
      queryFonts: false
    };
    if (opts.video) cfg.video = opts.video;
    if (opts.canvas) cfg.canvas = opts.canvas;
    return new window.JASSUB(cfg);
  }
  function subLoop() {
    if (released) return;
    subRaf = requestAnimationFrame(subLoop);
    if (!jas || !subOn || mode !== 'wasm') return;
    var now = performance.now();
    if (now - lastDraw < 40) return;
    lastDraw = now;
    var cap = jas._canvas;
    if (!cap || !cap.clientWidth) return;
    jas.manualRender({ expectedDisplayTime: now, width: cap.clientWidth, height: cap.clientHeight, mediaTime: subTime });
  }
  function attachSub() {
    if (released || !subText || jas) return;
    loadSubtitleSdk().then(function () {
      if (released || !subText || jas) return;
      if (mode === 'native') {
        if (v.readyState < 1 || !v.videoWidth) return;
        jas = makeJas({ video: v });
      } else {
        var host = holder.querySelector('.h265-host');
        if (!host) return;
        var cap = document.createElement('canvas');
        cap.className = 'vp-cap';
        host.appendChild(cap);
        jas = makeJas({ canvas: cap });
        subLoop();
      }
      subBtn.hidden = false;
      if (!subOn && jas._canvas) jas._canvas.style.visibility = 'hidden';
    }).catch(function () { /* 字幕组件加载失败不影响视频 */ });
  }

  /* ---------- 全屏 / UI 显隐 ---------- */
  function fsElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || document.msFullscreenElement || null;
  }
  function setPseudoFs(on) {
    pseudoFs = !!on;
    ov.classList.toggle('vp-pseudo-fs', pseudoFs);
    document.documentElement.style.overflow = pseudoFs ? 'hidden' : '';
    setTimeout(resizeJas, 60);
  }
  function enterBoxFs() {
    var req = box.requestFullscreen || box.webkitRequestFullscreen || box.msRequestFullscreen;
    if (!req) { setPseudoFs(true); return; }
    try {
      var p = req.call(box, { navigationUI: 'hide' });
      if (p && p.catch) p.catch(function () { setPseudoFs(true); });
    } catch (e) { setPseudoFs(true); }
  }
  function exitFs() {
    if (document.exitFullscreen) document.exitFullscreen().catch(function () { /* 已退出 */ });
    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    else if (document.msExitFullscreen) document.msExitFullscreen();
    else setPseudoFs(false);
  }
  function onFsChange() {
    if (released) return;
    var fe = fsElement();
    if (fe === v) {
      try {
        if (document.exitFullscreen) document.exitFullscreen().catch(function () { /* 忽略 */ });
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } catch (e) { /* 忽略 */ }
      setTimeout(enterBoxFs, 30);
      return;
    }
    if (fe === box) { setTimeout(resizeJas, 80); return; }
    if (!fe && pseudoFs) pseudoFs = false;
  }
  function showSeekTip() {
    seekTip.hidden = false;
    if (seekTipTimer) clearTimeout(seekTipTimer);
    seekTipTimer = setTimeout(hideSeekTip, 90000);
  }
  function hideSeekTip() {
    if (seekTipTimer) { clearTimeout(seekTipTimer); seekTipTimer = null; }
    seekTip.hidden = true;
  }
  function uiPaused() {
    if (mode === 'native') return v.paused;
    var t = holder.querySelector('[data-act="toggle"]');
    return !t || t.getAttribute('data-paused') === '1';
  }
  function showUi() {
    ov.classList.remove('vp-idle');
    if (uiTimer) { clearTimeout(uiTimer); uiTimer = null; }
    if (!uiPaused()) uiTimer = setTimeout(function () { if (!released) ov.classList.add('vp-idle'); }, 3500);
  }
  // 播放器显示「暂停」（正在播放）却一直没有时间推进，说明只解出了空帧（10-bit H.265 常见）
  function armStall() {
    if (released || progressSeen || stallTimer) return;
    stallTimer = setTimeout(function () {
      stallTimer = null;
      if (released || progressSeen) return;
      var t = holder.querySelector('[data-act="toggle"]');
      if (t && t.getAttribute('data-paused') === '0') {
        wasmFailed('这个文件在当前浏览器里解不出画面：10-bit 编码需要硬件解码支持。');
      }
    }, 15000);
  }

  /* ---------- 自研控制条：进度(buffered+拖拽)/音量/倍速/PiP/全屏/键盘/自动隐藏 ----------
     样式在 assets/app.css 里（本项目 CSP 为 style-src 'self'，不能注入 <style>）。 */
  function fcFmt(t) {
    if (!isFinite(t) || t < 0) t = 0;
    var s = Math.floor(t % 60), m = Math.floor(t / 60) % 60, h = Math.floor(t / 3600);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return h ? h + ':' + p(m) + ':' + p(s) : p(m) + ':' + p(s);
  }
  function fcTogglePlay(el) {
    if (el.paused) { try { var p = el.play(); if (p && p.catch) p.catch(function () {}); } catch (e) { /* 忽略 */ } }
    else el.pause();
  }
  function fcBarKey(e) {
    if (!FC_CUR || !document.body.contains(FC_CUR.ov)) return;
    var t = e.target, tag = t && t.tagName ? t.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    var el = FC_CUR.v, k = e.key;
    if (k === ' ' || k === 'Spacebar') { e.preventDefault(); fcTogglePlay(el); }
    else if (k === 'ArrowLeft') { e.preventDefault(); el.currentTime = Math.max(0, (el.currentTime || 0) - 5); }
    else if (k === 'ArrowRight') { e.preventDefault(); el.currentTime = Math.min(el.duration || 1e9, (el.currentTime || 0) + 5); }
    else if (k === 'ArrowUp') { e.preventDefault(); el.muted = false; el.volume = Math.min(1, (el.volume || 0) + 0.1); }
    else if (k === 'ArrowDown') { e.preventDefault(); el.volume = Math.max(0, (el.volume || 0) - 0.1); }
    else if (k === 'f' || k === 'F') { e.preventDefault(); FC_CUR.fs(); }
    else if (k === 'm' || k === 'M') { e.preventDefault(); el.muted = !el.muted; }
    else return;
    FC_CUR.wake();
  }
  function attachFcBar() {
    if (!v) return;
    var bar = document.createElement('div');
    bar.className = 'fc-bar';
    var items = FC_SPEEDS.map(function (s) {
      return '<button type="button" data-v="' + s + '" class="' + (s === 1 ? 'on' : '') + '">' + s + 'x</button>';
    }).join('');
    bar.innerHTML =
      '<div class="fc-seek"><div class="fc-buf"></div><div class="fc-fill"><div class="fc-knob"></div></div></div>' +
      '<div class="fc-row"><div class="fc-l">' +
        '<button type="button" data-fc="play" aria-label="播放/暂停">▶</button>' +
        '<span class="fc-time">00:00 / 00:00</span></div>' +
        '<div class="fc-r">' +
        '<button type="button" data-fc="mute" aria-label="静音">🔊</button>' +
        '<input class="fc-vol" type="range" min="0" max="1" step="0.05" value="1" aria-label="音量">' +
        '<div class="fc-menu-wrap"><button type="button" data-fc="speed" aria-label="倍速">1x</button>' +
        '<div class="fc-menu" hidden>' + items + '</div></div>' +
        '<button type="button" data-fc="pip" hidden aria-label="画中画">画中画</button>' +
        '<button type="button" data-fc="fs" aria-label="全屏">⛶ 全屏</button>' +
      '</div></div>';
    box.appendChild(bar);
    var $ = function (s) { return bar.querySelector(s); };
    var playBtn = $('[data-fc="play"]'), timeEl = $('.fc-time'), seek = $('.fc-seek'),
        fill = $('.fc-fill'), buf = $('.fc-buf'),
        muteBtn = $('[data-fc="mute"]'), volEl = $('.fc-vol'),
        speedBtn = $('[data-fc="speed"]'), menu = $('.fc-menu'),
        pipBtn = $('[data-fc="pip"]'), fsBtn2 = $('[data-fc="fs"]');
    var idleT = 0;
    function nap() {
      if (idleT) clearTimeout(idleT);
      idleT = setTimeout(function () {
        if (!v.paused && menu.hidden) ov.classList.add('fc-idle');
      }, 3000);
    }
    function wake() {
      ov.classList.remove('vp-idle');
      ov.classList.remove('fc-idle');
      nap();
    }
    function toggleFs() {
      var fe = document.fullscreenElement || document.webkitFullscreenElement;
      if (fe) {
        if (document.exitFullscreen) document.exitFullscreen().catch(function () {});
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
        return;
      }
      var req = box.requestFullscreen || box.webkitRequestFullscreen || box.msRequestFullscreen;
      if (!req) return;
      try { var p = req.call(box); if (p && p.catch) p.catch(function () {}); } catch (e) { /* 忽略 */ }
    }
    FC_CUR = { ov: ov, v: v, fs: toggleFs, wake: wake };
    try { v.disablePictureInPicture = false; } catch (e) { /* 允许画中画 */ }
    if (document.pictureInPictureEnabled) pipBtn.hidden = false;
    function dur() { return isFinite(v.duration) ? v.duration : 0; }
    function sync() {
      var d = dur(), c = v.currentTime || 0;
      var pct = d > 0 ? Math.min(1, c / d) : 0;
      fill.style.width = (pct * 100) + '%';
      timeEl.textContent = fcFmt(c) + ' / ' + fcFmt(d);
      try {
        if (v.buffered && v.buffered.length && d > 0) {
          buf.style.width = Math.min(1, v.buffered.end(v.buffered.length - 1) / d) * 100 + '%';
        }
      } catch (e) { /* buffered 读取失败不影响进度显示 */ }
      playBtn.textContent = v.paused ? '▶' : '⏸';
    }
    ['timeupdate', 'durationchange', 'progress', 'play', 'pause', 'ended'].forEach(function (n) {
      v.addEventListener(n, sync);
    });
    playBtn.addEventListener('click', function () { fcTogglePlay(v); });
    v.addEventListener('click', function () { fcTogglePlay(v); });
    v.addEventListener('dblclick', toggleFs);
    var dragging = false;
    function pctFrom(e) {
      var r = seek.getBoundingClientRect();
      return Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1)));
    }
    seek.addEventListener('pointerdown', function (e) {
      if (!dur()) return;
      dragging = true;
      if (seek.setPointerCapture) { try { seek.setPointerCapture(e.pointerId); } catch (e2) { /* 忽略 */ } }
      var p = pctFrom(e);
      fill.style.width = p * 100 + '%';
      timeEl.textContent = fcFmt(p * dur()) + ' / ' + fcFmt(dur());
      e.preventDefault();
    });
    seek.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var p = pctFrom(e);
      fill.style.width = p * 100 + '%';
      timeEl.textContent = fcFmt(p * dur()) + ' / ' + fcFmt(dur());
    });
    seek.addEventListener('pointerup', function (e) {
      if (!dragging) return;
      dragging = false;
      v.currentTime = pctFrom(e) * dur();
      sync();
    });
    function syncVol() {
      muteBtn.textContent = (v.muted || v.volume === 0) ? '🔇' : '🔊';
      volEl.value = v.muted ? 0 : v.volume;
    }
    volEl.addEventListener('input', function () {
      v.muted = Number(volEl.value) === 0;
      v.volume = Number(volEl.value);
    });
    muteBtn.addEventListener('click', function () { v.muted = !v.muted; });
    v.addEventListener('volumechange', syncVol);
    ov.addEventListener('pointermove', wake);
    ov.addEventListener('pointerdown', wake);
    ov.addEventListener('touchstart', wake, { passive: true });
    v.addEventListener('pause', function () { ov.classList.remove('fc-idle'); wake(); });
    v.addEventListener('play', wake);
    nap();
    syncVol();
    function syncRate() {
      speedBtn.textContent = (v.playbackRate || 1) + 'x';
      var btns = menu.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle('on', Math.abs(Number(btns[i].getAttribute('data-v')) - (v.playbackRate || 1)) < 0.01);
      }
    }
    speedBtn.addEventListener('click', function () { menu.hidden = !menu.hidden; });
    menu.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('button[data-v]') : null;
      if (!b) return;
      v.playbackRate = Number(b.getAttribute('data-v'));
      menu.hidden = true;
      wake();
    });
    v.addEventListener('ratechange', syncRate);
    box.addEventListener('pointerdown', function (e) {
      if (!menu.hidden && !menu.contains(e.target) && e.target !== speedBtn) menu.hidden = true;
    });
    pipBtn.addEventListener('click', function () {
      try {
        if (document.pictureInPictureElement) document.exitPictureInPicture();
        else v.requestPictureInPicture();
      } catch (e) { /* 不支持画中画 */ }
    });
    fsBtn2.addEventListener('click', toggleFs);
    // 兜底播放器（wasm / libmedia）自带一套控件，显示它时收起本控制条
    if (window.MutationObserver) {
      var mo = new MutationObserver(function () { ov.classList.toggle('fc-wasm', !holder.hidden); });
      mo.observe(holder, { attributes: true, attributeFilter: ['hidden', 'style'] });
      ov.classList.toggle('fc-wasm', !holder.hidden);
    }
    sync();
  }

  /* ---------- 第 4 级：libmedia 全解码 ---------- */
  function startLibmedia(failText) {
    if (released || triedLibmedia) return;
    // 浏览器解密扩展已接管（src 已换成 chrome-extension:// 解密流）：
    // 站点不再抢 video 元素（libmedia/wasm 对解密流也无效），等扩展流自己起播。
    var curSrc = '';
    try { curSrc = v.currentSrc || v.src || ''; } catch (e) { curSrc = ''; }
    if (/^chrome-extension:/.test(curSrc)) {
      triedLibmedia = true;
      mode = 'native';
      loading.hidden = false;
      loading.textContent = '正在通过浏览器扩展加载解密流…';
      metaTimer = setTimeout(function () {
        if (!released && (v.readyState === 0 || v.videoWidth === 0)) {
          loading.hidden = true;
          failed('解密流加载失败：请确认浏览器解密播放扩展已开启，并重试一次。');
        }
      }, 15000);
      return;
    }
    triedLibmedia = true;
    mode = 'wasm';
    dropSub();
    if (player && player.release) { try { player.release(function () {}); } catch (e) { /* 已释放 */ } }
    player = null;
    if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
    if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
    if (metaTimer) { clearTimeout(metaTimer); metaTimer = null; }
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) { /* 忽略 */ }
    v.style.display = 'none';
    loading.hidden = false;
    loading.textContent = '正在加载全解码播放器…';
    loadLibmedia().then(function () {
      if (released) return;
      var AVP = window.AVPlayer || window.avplayer;
      if (!AVP || !AVP.IOLoader || !AVP.IOLoader.CustomIOLoader) return failed('全解码播放器初始化失败。');
      var W = Math.max(320, Math.min(1280, Math.floor(box.clientWidth || 640)));
      var H = Math.round(W * 9 / 16);
      var id = 'fc-lm-' + Date.now();
      holder.hidden = false;
      holder.innerHTML =
        '<div class="h265-host" id="' + id + '"></div>' +
        '<div class="h265-ctl">' +
        '<button class="h265-btn" data-act="toggle" type="button" data-paused="1">播放</button>' +
        '<span class="h265-time"><span class="h265-cur">0:00</span> / <span class="h265-dur">--:--</span></span>' +
        '<input class="h265-seek" type="range" min="0" max="1000" value="0" step="1" aria-label="进度">' +
        '<input class="h265-vol" type="range" min="0" max="100" value="100" aria-label="音量">' +
        '<button class="h265-btn" data-act="full" type="button">全屏</button>' +
        '</div>';
      var host = document.getElementById(id);
      host.style.width = W + 'px';
      host.style.height = H + 'px';
      var lm = new AVP({ container: host });
      var lUrl = triedProxyWasm ? src : directSrc;
      var ext = isMkv ? 'mkv' : 'mp4';
      var io = new AVP.IOLoader.CustomIOLoader();
      io.url = lUrl;
      io.total = 0;
      io.pos = 0;
      io.probing = null;
      io.ctrl = null;
      io.ext = ext;
      io.name = 'stream.' + ext;
      // 先用 bytes=0-0 探总长：拿得到 Content-Range 就能随机访问，拿不到（跨域没暴露头）就按流式处理
      io.open = function (opt, range) {
        io.pos = range && range.from ? Number(range.from) : 0;
        if (!io.total && !io.probing) {
          io.probing = fetch(lUrl, { headers: { Range: 'bytes=0-0' }, cache: 'no-store' }).then(function (r) {
            try {
              var cr = r.headers.get('content-range');
              var mm = cr && /\/(\d+)\s*$/.exec(String(cr));
              if (mm) io.total = Number(mm[1]);
            } catch (e) { /* CORS 未暴露 Content-Range 时按流式处理 */ }
            return { size: io.total || 0 };
          }).catch(function () { return { size: 0 }; });
          return io.probing;
        }
        return Promise.resolve({ size: io.total || 0 });
      };
      io.read = function (buffer) {
        var want = buffer.byteLength;
        var end = io.pos + want - 1;
        io.ctrl = new AbortController();
        return fetch(lUrl, { headers: { Range: 'bytes=' + io.pos + '-' + end }, cache: 'no-store', signal: io.ctrl.signal }).then(function (r) {
          if (!r.ok && r.status !== 206) throw new Error('lm ' + r.status);
          return r.arrayBuffer();
        }).then(function (ab) {
          var data = new Uint8Array(ab);
          var n = Math.min(data.length, want);
          if (n > 0) buffer.set(data.subarray(0, n));
          io.pos += n;
          return n;
        });
      };
      io.seek = function (pos) { io.pos = Number(pos); return pos; };
      io.size = function () { return io.total || 0; };
      // 切集时掐掉在飞的 Range 请求，避免旧集的 4MB 读占着带宽
      io.stop = function () { if (io.ctrl) { try { io.ctrl.abort(); } catch (e) { /* 已中止 */ } } };
      io.write = function () { return 0; };
      player = { release: function (cb) { try { if (lm.destroy) lm.destroy(); } catch (e) { /* 已销毁 */ } if (cb) cb(); } };
      var lmDur = 0, lmSeen = false, lmFail = false;
      function lmFailOnce() {
        if (released || lmFail) return;
        lmFail = true;
        if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
        failed(failText || '当前设备解不了这个文件：10-bit 编码需要全解码支持。');
      }
      lm.on('error', function (e) { console.warn('[lm] error', e); lmFailOnce(); });
      lm.on('time', function (pts) {
        var t = Number(pts) / 1000;
        subTime = t;
        if (!lmSeen && t > 0.2) {
          lmSeen = true;
          progressSeen = true;
          if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
          loading.hidden = true;
          var cv = host.querySelector('canvas');
          if (cv) cv.className = 'vp-lm-canvas';
          var tg = holder.querySelector('[data-act="toggle"]');
          if (tg) { tg.textContent = '暂停'; tg.setAttribute('data-paused', '0'); }
          showUi();
          attachSub();
        }
        var cur = holder.querySelector('.h265-cur');
        var sk = holder.querySelector('.h265-seek');
        if (cur) cur.textContent = mmss(t);
        if (sk && lmDur > 0 && sk.getAttribute('data-drag') !== '1') sk.value = String(Math.round(t / lmDur * 1000));
      });
      lm.on('ended', function () {
        var btn = holder.querySelector('[data-act="toggle"]');
        if (btn) { btn.textContent = '播放'; btn.setAttribute('data-paused', '1'); }
      });
      var toggle = holder.querySelector('[data-act="toggle"]');
      toggle.addEventListener('click', function () {
        try {
          var paused = lm.isPaused ? lm.isPaused() : toggle.getAttribute('data-paused') === '1';
          if (paused) {
            Promise.resolve(lm.play({ audio: true, video: true, subtitle: true })).catch(function () { /* 等用户再点 */ });
            toggle.textContent = '暂停'; toggle.setAttribute('data-paused', '0'); showUi();
          } else { lm.pause(); toggle.textContent = '播放'; toggle.setAttribute('data-paused', '1'); }
        } catch (e) { /* 忽略 */ }
      });
      var skEl = holder.querySelector('.h265-seek');
      skEl.addEventListener('input', function () { skEl.setAttribute('data-drag', '1'); });
      skEl.addEventListener('change', function () {
        var dur = Number(skEl.getAttribute('data-dur')) || lmDur;
        skEl.removeAttribute('data-drag');
        if (dur > 0) {
          var ms = Number(skEl.value) / 1000 * dur * 1000;
          seekTarget = ms / 1000;
          showSeekTip();
          try { lm.seek(BigInt(Math.round(ms))); } catch (e) { /* 忽略 */ }
        }
      });
      holder.querySelector('.h265-vol').addEventListener('input', function () {
        try { lm.setVolume(Number(this.value) / 100); } catch (e) { /* 忽略 */ }
      });
      holder.querySelector('[data-act="full"]').addEventListener('click', function () {
        if (document.fullscreenElement) exitFs();
        else enterBoxFs();
      });
      lm.load(io, { isLive: false }).then(function () {
        try { lmDur = Number(lm.getDuration() || 0) / 1000 || lmDur; } catch (e) { /* 忽略 */ }
        if (lmDur > 0) {
          var durEl = holder.querySelector('.h265-dur');
          if (durEl) durEl.textContent = mmss(lmDur);
          skEl.setAttribute('data-dur', String(lmDur));
        }
        return lm.play({ audio: true, video: true, subtitle: true });
      }).catch(function (e) { console.warn('[lm] load/play', e); lmFailOnce(); });
      readyTimer = setTimeout(function () { if (released || lmSeen) return; lmFailOnce(); }, 25000);
    }).catch(function (e) { console.warn('[lm] sdk', e); failed('全解码播放器加载失败，请检查网络后重试。'); });
  }

  /* ---------- 失败收口 ---------- */
  function failed(text) {
    // HLS 在当前设备解不了（桌面 Chromium 无 HEVC 硬解、或播放器 HLS 路线失败）时，
    // 自动换同集的云盘备用线路（优先 fs / 189），别让用户停在错误页
    if (isHls && hasRef && !altTried) {
      altTried = true;
      if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
      loading.hidden = false;
      loading.textContent = '当前浏览器解不了这条 HLS，正在切换备用线路…';
      fetch('/api/posts/' + refN + '/links', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
        var list = arr(j.episodes);
        var ep = null;
        for (var k = 0; k < list.length; k++) if (Number(list[k].i) === Number(refI)) ep = list[k];
        var ln = ep && (ep.playable3 || ep.v3) ? 3 : (ep && (ep.playable2 || ep.v2) ? 2 : 0);
        if (!ln) throw new Error('no_alt');
        close();
        openVideo(refN + ':' + refI, ln === 3 ? (ep.ext3 || 'mkv') : (ep.ext2 || 'mkv'), ln);
        toast('已切换到备用线路');
      }).catch(function () { renderFailed(text); });
      return;
    }
    renderFailed(text);
  }
  function renderFailed(text) {
    if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
    loading.hidden = true;
    holder.hidden = false;
    var extra = '';
    // 10-bit H.264 / H.265 在多数手机浏览器里没有解码器：给出 App 接手入口，别让用户停在错误页
    if (hasRef && /Android/i.test(navigator.userAgent)) {
      extra = '<p class="vp-msg vp-msg-app">当前浏览器解不了这个文件（10-bit 编码需要浏览器自带解码器）。</p>' +
        '<button class="btn vp-app-open" type="button">用 App 播放</button>' +
        '<a class="vp-app-hint" href="' + APP_DOWNLOAD + '" hidden>没有自动打开？点此安装 App</a>';
    }
    holder.innerHTML = '<p class="vp-msg">' + esc(text) + '</p>' + extra;
    var appBtn = holder.querySelector('.vp-app-open');
    if (appBtn) appBtn.addEventListener('click', openInApp);
  }

  // App 内直接走桥；浏览器里依次试 intent:// 和自定义 scheme，两条都不通就提示装新版
  function openInApp() {
    var q = 'play?n=' + refN + '&i=' + refI;
    try {
      if (window.FcApp && window.FcApp.play) { window.FcApp.play(refN, refI, ext || ''); return; }
    } catch (e) { /* 桥不可用，继续走链接 */ }
    var hint = holder.querySelector('.vp-app-hint');
    // S.browser_fallback_url：Chrome 类浏览器在没装 App 时会直接转去下载页
    var intent = 'intent://' + q + '#Intent;scheme=' + APP_SCHEME + ';package=' + APP_PACKAGE +
      ';S.browser_fallback_url=' + encodeURIComponent(new URL(APP_DOWNLOAD, location.href).href) + ';end';
    try { location.href = intent; } catch (e) { /* 忽略 */ }
    setTimeout(function () {
      if (document.hidden) return;
      try { location.href = APP_SCHEME + '://' + q; } catch (e) { /* 忽略 */ }
      setTimeout(function () {
        if (!document.hidden && hint) hint.hidden = false;
      }, 1500);
    }, 1200);
  }

  // 浏览器解密扩展是否已接管 <video>（src 换成扩展的解密虚拟流）
  function extOwns() {
    var s = '';
    try { s = (v && (v.getAttribute('src') || '')) || ''; } catch (e) { s = ''; }
    return String(s).indexOf('chrome-extension://') === 0;
  }

  /* ---------- 第 2/3 级：h265web.js（WebCodecs / WASM） ---------- */
  function startWasm() {
    if (released) return;
    // 扩展已换解密流：站点兜底不再碰 video，直接切回原生画面等扩展流起播
    if (extOwns()) {
      if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
      if (metaTimer) { clearTimeout(metaTimer); metaTimer = null; }
      if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
      loading.hidden = true;
      holder.hidden = true;
      v.style.display = '';
      fitVideo();
      return;
    }
    triedWasm = true;
    mode = 'wasm';
    if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
    if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
    dropSub();
    var W = Math.max(320, Math.min(1280, Math.floor(box.clientWidth || 640)));
    var H = Math.round(W * 9 / 16);
    var id = 'fc-h265-' + Date.now();
    holder.hidden = false;
    holder.innerHTML =
      '<div class="h265-host" id="' + id + '"></div>' +
      '<div class="h265-ctl">' +
      '<button class="h265-btn" data-act="toggle" type="button" data-paused="1">播放</button>' +
      '<span class="h265-time"><span class="h265-cur">0:00</span> / <span class="h265-dur">--:--</span></span>' +
      '<input class="h265-seek" type="range" min="0" max="1000" value="0" step="1" aria-label="进度">' +
      '<input class="h265-vol" type="range" min="0" max="100" value="100" aria-label="音量">' +
      '<button class="h265-btn" data-act="full" type="button">全屏</button>' +
      '</div>';
    var host = document.getElementById(id);
    host.style.width = W + 'px';
    host.style.height = H + 'px';
    player = H265webjsPlayer();
    player.on_ready_show_done_callback = function () {
      if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
      if (released) return;
      loading.hidden = true;
      var info = player._media_info || {};
      var dur = Number(info.duration) || 0;
      var durEl = holder.querySelector('.h265-dur');
      var seek = holder.querySelector('.h265-seek');
      if (durEl) durEl.textContent = mmss(dur);
      if (seek && dur > 0) seek.setAttribute('data-dur', String(dur));
      armStall();
    };
    player.on_play_time = function (t) {
      subTime = t;
      if (seekTarget >= 0 && Math.abs(t - seekTarget) < 3) { seekTarget = -1; hideSeekTip(); }
      if (t > 0 && readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
      if (t > 0.3) {
        progressSeen = true;
        if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
      }
      if (released) return;
      var toggle = holder.querySelector('[data-act="toggle"]');
      if (t > 0 && toggle && toggle.getAttribute('data-paused') === '1') {
        toggle.textContent = '暂停';
        toggle.setAttribute('data-paused', '0');
        showUi();
      }
      var cur = holder.querySelector('.h265-cur');
      var seek = holder.querySelector('.h265-seek');
      if (cur) cur.textContent = mmss(t);
      var dur = seek ? Number(seek.getAttribute('data-dur')) || 0 : 0;
      if (seek && dur > 0 && seek.getAttribute('data-drag') !== '1') {
        seek.value = String(Math.round(t / dur * 1000));
      }
    };
    player.on_play_finished = function () {
      var btn = holder.querySelector('[data-act="toggle"]');
      if (btn) { btn.textContent = '播放'; btn.setAttribute('data-paused', '1'); }
    };
    player.on_error_callback = function () {
      if (released) return;
      if (!triedProxyWasm) {
        // 直连失败换代理地址再来一次
        triedProxyWasm = true;
        var old = player;
        player = null;
        try { if (old && old.release) old.release(function () {}); } catch (e) { /* 已释放 */ }
        startWasm();
        return;
      }
      wasmFailed('当前设备解不了这个文件：10-bit H.264/H.265 需要浏览器或硬件解码器支持。');
    };
    var cfg = {
      player_id: id,
      base_url: H265_BASE,
      wasm_js_uri: 'h265web_wasm.js',
      wasm_wasm_uri: 'h265web_wasm.wasm',
      width: W,
      height: H,
      auto_play: true,
      ignore_audio: false,
      // WebCodecs 能硬件解 10-bit HEVC；wasm 渲染器只支持 8-bit，10-bit 会输出绿屏空帧
      core: 'webcodec_hevc'
    };
    if (isHls) cfg.format_type = 'hls';
    else if (isMkv) cfg.format_type = 'mkv';
    else cfg.format_type = 'mp4';
    var ok = player.build(cfg);
    if (!ok) return failed('H.265 播放器初始化失败。');
    attachSub();
    player.load_media(triedProxyWasm ? src : directSrc);
    readyTimer = setTimeout(function () {
      if (released || loading.hidden) return;
      var old = player;
      player = null;
      wasmFailed('这个文件暂时无法在线播放（可能是 MKV 容器或当前设备不支持的编码）。');
      setTimeout(function () {
        try { if (old && old.release) old.release(function () {}); } catch (e) { /* 已释放 */ }
      }, 0);
    }, 15000);
    var toggle = holder.querySelector('[data-act="toggle"]');
    toggle.addEventListener('click', function () {
      if (toggle.getAttribute('data-paused') === '1') {
        player.play();
        toggle.textContent = '暂停';
        toggle.setAttribute('data-paused', '0');
        showUi();
        armStall();
      } else {
        player.pause();
        toggle.textContent = '播放';
        toggle.setAttribute('data-paused', '1');
      }
    });
    var seek = holder.querySelector('.h265-seek');
    seek.addEventListener('input', function () { seek.setAttribute('data-drag', '1'); });
    seek.addEventListener('change', function () {
      var dur = Number(seek.getAttribute('data-dur')) || 0;
      seek.removeAttribute('data-drag');
      if (dur > 0) {
        seekTarget = Number(seek.value) / 1000 * dur;
        showSeekTip();
        player.seek(seekTarget);
      }
    });
    holder.querySelector('.h265-vol').addEventListener('input', function () {
      player.set_voice(Number(this.value) / 100);
    });
    holder.querySelector('[data-act="full"]').addEventListener('click', function () {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (box.requestFullscreen) box.requestFullscreen();
    });
  }

  /* ---------- 第 1 级：原生 <video> ---------- */
  function startNative() {
    if (released || triedNative) return;
    triedNative = true;
    mode = 'native';
    dropJas();
    if (player && player.release) { try { player.release(function () {}); } catch (e) { /* 已释放 */ } }
    player = null;
    if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
    holder.hidden = true;
    holder.innerHTML = '';
    loading.hidden = true;
    v.style.display = '';
    fitVideo();
    v.src = triedProxyNative ? src : directSrc;
    metaTimer = setTimeout(function () {
      if (!released && v.readyState === 0) fallback();
    }, 20000);
    var p = v.play();
    if (p && p.catch) p.catch(function () { /* 自动播放被拦时由控制条接管 */ });
  }
  function wasmFailed(text) {
    if (!triedNative && !isMkv) { startNative(); return; }
    if (!isHls && hasRef && !triedLibmedia) { startLibmedia(text); return; }
    failed(text);
  }
  function fallback() {
    if (released || player) return;
    if (extOwns()) return; // 扩展已接管：不能清 src（会毁掉扩展的解密流）
    triedWasm = true;
    mode = 'wasm';
    dropSub();
    if (metaTimer) { clearTimeout(metaTimer); metaTimer = null; }
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) { /* 忽略 */ }
    v.style.display = 'none';
    loading.hidden = false;
    loadH265().then(function () {
      if (!released) setTimeout(function () {
        // 给扩展换流留 900ms 窗口，窗口后再复查一次；扩展已接管就不起 wasm
        if (!released && !extOwns()) startWasm();
      }, 900);
    }).catch(function () {
      if (!released) wasmFailed('H.265 解码器加载失败，请检查网络后重试。');
    });
  }

  // WebKit 在元数据到达前按 max-width/max-height 两个上限定尺寸，随后按 fill 拉伸，
  // 16:9 会被塞成 4:3；这里直接按真实宽高比算像素尺寸，object-fit:contain 再兜一层
  function fitVideo() {
    if (released || !v || !v.videoWidth || !v.videoHeight) return;
    if (pseudoFs || fsElement()) return;
    var maxW = Math.min(window.innerWidth * 0.96, 1400);
    var maxH = window.innerHeight * (window.innerWidth <= 700 ? 0.88 : 0.92);
    var w = maxW, h = w * v.videoHeight / v.videoWidth;
    if (h > maxH) { h = maxH; w = h * v.videoWidth / v.videoHeight; }
    v.style.width = Math.round(w) + 'px';
    v.style.height = Math.round(h) + 'px';
  }

  /* ---------- 关闭 ---------- */
  function close() {
    released = true;
    dropPlayToken();
    [metaTimer, readyTimer, stallTimer, uiTimer, seekTipTimer].forEach(function (t) {
      if (t) clearTimeout(t);
    });
    metaTimer = readyTimer = stallTimer = uiTimer = seekTipTimer = null;
    if (subRaf) { cancelAnimationFrame(subRaf); subRaf = 0; }
    dropSub();
    document.removeEventListener('fullscreenchange', onFsChange);
    document.removeEventListener('webkitfullscreenchange', onFsChange);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', fitVideo);
    if (pseudoFs) { pseudoFs = false; document.documentElement.style.overflow = ''; }
    if (fsElement()) {
      try {
        if (document.exitFullscreen) document.exitFullscreen().catch(function () { /* 已退出 */ });
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } catch (e) { /* 忽略 */ }
    }
    if (player && player.release) { try { player.release(function () {}); } catch (e) { /* 已释放 */ } }
    player = null;
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) { /* 已移除 */ }
    if (ov) ov.remove();
    FC_CUR = null;
    ov = box = v = holder = loading = seekTip = subBtn = null;
  }
  function onKey(e) { if (e.key === 'Escape') close(); }

  /* ---------- 入口 ---------- */
  var ext = '';
  function openVideo(ref, extArg, line) {
    var m = /^(\d{1,10}):(\d{1,3})$/.exec(String(ref || ''));
    var legacy = /^\/(?:139|wo|189)\//.test(String(ref || ''));
    ext = String(extArg || '');
    isHls = ext.toLowerCase() === 'm3u8' || /^\/hls\//.test(String(ref || ''));
    if (!m && !legacy && !isHls) return;
    if (ov) close();

    hasRef = !!m;
    refN = m ? m[1] : '';
    refI = m ? m[2] : '';
    // HLS 集直接拿播放列表：/api/hls 出的是带签名的 m3u8，播放器按格式自己拉切片
    src = isHls && m ? '/api/hls?n=' + m[1] + '&i=' + m[2]
      : (m ? '/api/video?n=' + m[1] + '&i=' + m[2] : '/api/video?p=' + encodeURIComponent(ref));
    if (!isHls && Number(line) > 1) src += '&line=' + Number(line);
    // 直连模式：服务端回 302 到云盘短签，浏览器/播放器直接连 EOS，Range 请求不再绕一层；
    // 签名 15 分钟失效，但每个新 Range 都会重新请求本地址拿新签名，长片播放不受影响
    directSrc = isHls ? src : src + '&direct=1';
    isMkv = ext.toLowerCase() === 'mkv' || (legacy && /\.mkv$/i.test(ref));

    released = false; triedLibmedia = false;
    triedNative = triedWasm = triedProxyNative = triedProxyWasm = false;
    progressSeen = false; altTried = false; pseudoFs = false;
    seekTarget = -1; subTime = 0; subRaf = 0; lastDraw = 0;
    subText = ''; subOn = true; jas = null; player = null; vttTrack = null;
    mode = 'native';

    ov = document.createElement('div');
    ov.className = 'vp';
    ov.innerHTML = '<div class="vp-box"><button class="vp-x" type="button" aria-label="关闭">×</button>' +
      '<button class="vp-sub" type="button" hidden>字幕 开</button>' +
      '<video disableremoteplayback x-webkit-airplay="deny" webkit-playsinline autoplay playsinline preload="metadata"></video>' +
      '<div class="vp-fallback" hidden></div>' +
      '<div class="vp-seek-tip" hidden>定位中…</div>' +
      '<div class="vp-loading" hidden>正在加载 H.265 解码器…</div></div>';
    document.body.appendChild(ov);
    box = ov.querySelector('.vp-box');
    v = ov.querySelector('video');
    try { v.disablePictureInPicture = false; } catch (e) { /* 允许画中画 */ }
    try { v.disableRemotePlayback = true; } catch (e) { /* 旧内核没有这个属性 */ }
    try {
      ['nodownload', 'nofullscreen', 'noremoteplayback'].forEach(function (k) { v.controlsList.add(k); });
    } catch (e) { /* 不支持 controlsList 的内核靠 HTML 属性 */ }
    holder = ov.querySelector('.vp-fallback');
    loading = ov.querySelector('.vp-loading');
    seekTip = ov.querySelector('.vp-seek-tip');
    subBtn = ov.querySelector('.vp-sub');
    attachFcBar();

    window.addEventListener('resize', fitVideo);
    document.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    v.addEventListener('webkitbeginfullscreen', function () {
      try { v.webkitExitFullscreen(); } catch (e) { /* 忽略 */ }
      setTimeout(enterBoxFs, 30);
    });
    // 全屏/字幕按钮播放时自动收起，指针移动或轻触画面再出现；暂停时保持可见
    box.addEventListener('pointermove', showUi);
    box.addEventListener('pointerdown', showUi);
    v.addEventListener('play', showUi);
    v.addEventListener('pause', showUi);
    showUi();

    subBtn.addEventListener('click', function () {
      subOn = !subOn;
      if (jas && jas._canvas) jas._canvas.style.visibility = subOn ? 'visible' : 'hidden';
      if (vttTrack && vttTrack.track) vttTrack.track.mode = subOn ? 'showing' : 'hidden';
      subBtn.textContent = subOn ? '字幕 开' : '字幕 关';
    });
    probeVtt(ref, line).then(function (url) {
      if (released) return;
      if (url) attachVtt(url, function () { loadAss(ref, line); });
      else loadAss(ref, line);
    });

    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    // 原站只创建了 .vp-x 却没绑事件，× 是死的；这里补上
    ov.querySelector('.vp-x').addEventListener('click', close);
    // 原站这里会在第一次原生失败时直接跳全解码，抢在下面那个「换代理地址重试」的监听器之前；
    // 全解码是纯软解，能先直连重试就别先上它。4/3 号错误交给下面那个监听器处理。
    v.addEventListener('error', function () {
      if (released || mode !== 'native') return;
      if (extOwns()) return;
      if (v.error && (v.error.code === 4 || v.error.code === 3)) return;
      renderFailed('原生播放失败');
    });

    v.addEventListener('loadedmetadata', function () {
      if (metaTimer) { clearTimeout(metaTimer); metaTimer = null; }
      if (released) return;
      if (v.videoWidth === 0 || v.videoHeight === 0) {
        if (extOwns()) return; // 扩展解密流的元数据由扩展处置，不清 src、不兜底
        try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) { /* 忽略 */ }
        v.style.display = 'none';
        // HLS 在 Chromium 系会「装载成功但没有画面」（声明支持、实际解不出 HEVC），交给 WASM 前再试一次
        if (isHls && !triedWasm) { fallback(); return; }
        failed('这个文件没有视频画面（可能只有音频/字幕轨），请检查在线播放路径。');
        return;
      }
      fitVideo();
      attachSub();
    });
    v.addEventListener('error', function () {
      if (released || mode !== 'native') return;
      if (metaTimer) { clearTimeout(metaTimer); metaTimer = null; }
      if (!(v.error && (v.error.code === 4 || v.error.code === 3))) return;
      if (extOwns()) return; // 扩展解密流自身的错误由扩展处理，站点不抢
      if (!triedProxyNative) {
        // 直连（302 到云盘短签）失败：换代理地址再试一次
        triedProxyNative = true;
        try { v.src = src; } catch (e) { fallback(); return; }
        metaTimer = setTimeout(function () {
          if (!released && v.readyState === 0) fallback();
        }, 20000);
        var p = v.play();
        if (p && p.catch) p.catch(function () { /* 自动播放被拦时由控制条接管 */ });
        return;
      }
      fallback();
    });
    v.addEventListener('seeking', function () { if (mode === 'native') showSeekTip(); });
    v.addEventListener('seeked', hideSeekTip);
    v.addEventListener('playing', hideSeekTip);

    var ready = hasRef ? primePlayToken(refN, refI) : Promise.resolve(true);
    loading.hidden = false;
    loading.textContent = '正在准备受保护的播放…';
    ready.then(function (ok) {
      if (released) return;
      loading.hidden = true;
      loading.textContent = '正在加载 H.265 解码器…';
      if (!ok) {
        v.style.display = 'none';
        failed('播放凭据准备失败，请刷新页面重试。');
        return;
      }
      if (hasRef) keepPlayToken(refN, refI);
      // HLS 只有真 Safari 交给原生 video；Chromium 系（Chrome/Edge）声明支持也会「装成功没画面」，
      // 一律直上 WASM，省得原生失败后再二次初始化抢同一个元素
      var nativeHls = String(v.canPlayType('application/vnd.apple.mpegurl')) === 'maybe' &&
        !/Chrom(e|ium)|CriOS|Edg\//i.test(navigator.userAgent);
      if (isMkv || (isHls && !nativeHls) || /[?&]wasm=1(?:&|$)/.test(location.search)) {
        fallback();
      } else {
        triedNative = true;
        v.src = triedProxyNative ? src : directSrc;
        metaTimer = setTimeout(function () {
          if (!released && v.readyState === 0) fallback();
        }, 20000);
        var p = v.play();
        if (p && p.catch) p.catch(function () { /* 自动播放被拦时由控制条接管 */ });
      }
    });
  }

  document.addEventListener('keydown', fcBarKey);
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('[data-play]');
    if (!b) return;
    e.preventDefault();
    openVideo(b.getAttribute('data-play'), b.getAttribute('data-ext'), b.getAttribute('data-line'));
  });

  window.FCPlayer = { open: openVideo, close: close };
})();
