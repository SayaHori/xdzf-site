/* ============================================================
   心动之番 · 路由与视图
   无依赖、hash 路由。条目来自后端 /api/posts（assets/data.js 里的占位条目兜底）。
   ============================================================ */
(function () {
  'use strict';

  var D = window.FC_DATA;
  var main = document.getElementById('main');
  var PER_PAGE = 8;
  var HERO_COUNT = 4;

  /* ---------- helpers ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** 属性值专用：esc() 之上再把换行转成实体，否则带换行的数据会截断属性。 */
  function attr(s) { return esc(s).replace(/\n/g, '&#10;'); }

  function currentRoute() {
    var raw = location.hash.replace(/^#/, '');
    if (!raw || raw.charAt(0) !== '/') raw = '/' + raw;
    var qi = raw.indexOf('?');
    var path = qi < 0 ? raw : raw.slice(0, qi);
    path = path.replace(/\/+$/, '') || '/';
    return { path: path, query: qi < 0 ? '' : raw.slice(qi + 1) };
  }

  function qs(name, def) {
    var q = currentRoute().query;
    var out = '';
    if (q) {
      q.split('&').forEach(function (kv) {
        var i = kv.indexOf('=');
        var k = decodeURIComponent(i < 0 ? kv : kv.slice(0, i));
        if (k === name) out = i < 0 ? '' : decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' '));
      });
    }
    return out || def || '';
  }

  function nav(path) {
    if (location.hash === '#' + path) route();
    else location.hash = path;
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

  function copyText(text, okMsg) {
    function ok() { toast(okMsg || '已复制'); }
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

  function btih(uri) {
    var m = /urn:btih:([0-9a-fA-Z]+)/.exec(uri || '');
    return m ? m[1] : '';
  }

  function store(key, val) {
    try {
      if (val === undefined) return localStorage.getItem(key);
      if (val === null) localStorage.removeItem(key); else localStorage.setItem(key, val);
    } catch (e) { /* 隐私模式下忽略 */ }
    return null;
  }

  function byId(id) {
    for (var i = 0; i < D.entries.length; i++) {
      if (String(D.entries[i].id) === String(id)) return D.entries[i];
    }
    return null;
  }

  function indexOfEntry(id) {
    for (var i = 0; i < D.entries.length; i++) {
      if (String(D.entries[i].id) === String(id)) return i;
    }
    return 0;
  }

  function sortEntries(list) {
    return list.slice().sort(function (a, b) {
      return a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : b.id - a.id;
    });
  }

  function versionChips(e, limit) {
    var list = limit ? e.version.slice(0, limit) : e.version;
    return list.map(function (v) {
      return '<span class="chip chip-spec">' + esc(v) + '</span>';
    }).join('');
  }

  function linkChips(e) {
    var out = '';
    if (e.magnets.length) out += '<span class="chip chip-magnet">磁力 ' + e.magnets.length + '</span>';
    if (e.nets.length) out += '<span class="chip chip-pan">网盘 ' + e.nets.length + '</span>';
    if (e.episodes.length) out += '<span class="chip">分话 ' + e.episodes.length + '</span>';
    return out;
  }

  function listHref(over) {
    var p = { q: qs('q'), category: qs('category'), page: qs('page', '1') };
    Object.keys(over).forEach(function (k) { p[k] = over[k]; });
    var parts = [];
    if (p.q) parts.push('q=' + encodeURIComponent(p.q));
    if (p.category) parts.push('category=' + encodeURIComponent(p.category));
    if (p.page && p.page !== '1') parts.push('page=' + encodeURIComponent(p.page));
    return '#/posts' + (parts.length ? '?' + parts.join('&') : '');
  }

  /* ---------- 轮播 ---------- */
  var heroTimer = 0;
  var heroIdx = 0;

  function heroStop() { clearInterval(heroTimer); heroTimer = 0; }

  function heroShow(i) {
    var slides = document.querySelectorAll('.hero-slide');
    var dots = document.querySelectorAll('.hero-dot');
    if (!slides.length) return;
    heroIdx = (i + slides.length) % slides.length;
    for (var k = 0; k < slides.length; k++) {
      slides[k].classList.toggle('on', k === heroIdx);
      slides[k].setAttribute('aria-hidden', k === heroIdx ? 'false' : 'true');
    }
    for (var j = 0; j < dots.length; j++) {
      dots[j].setAttribute('aria-current', j === heroIdx ? 'true' : 'false');
    }
  }

  function heroStart() {
    heroStop();
    heroTimer = setInterval(function () { heroShow(heroIdx + 1); }, 6000);
  }

  /* ============================================================
     视图：档案库 / 首页
     ============================================================ */
  function listView() {
    heroStop();
    var q = qs('q').trim();
    var cat = qs('category');
    var page = Math.max(1, parseInt(qs('page', '1'), 10) || 1);
    var isHome = !q && !cat && page <= 1;

    var list = sortEntries(D.entries).filter(function (e) {
      if (cat && e.category !== cat) return false;
      if (!q) return true;
      var hay = [e.title, e.listName, e.original, e.romaji, e.aliases, e.zh, e.category].concat(e.tags).join(' ').toLowerCase();
      return hay.indexOf(q.toLowerCase()) >= 0;
    });

    var pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
    if (page > pages) page = pages;
    var slice = list.slice((page - 1) * PER_PAGE, page * PER_PAGE);

    var html = '';
    if (isHome) html += heroHtml(list.slice(0, HERO_COUNT));

    html += '<div class="toolbar">' +
      '<h1>档案库</h1>' +
      '<form class="search" id="listSearch" role="search">' +
      '<label for="listQ" class="skip">搜索</label>' +
      '<input id="listQ" name="q" type="search" placeholder="搜索番剧…" autocomplete="off" value="' + attr(q) + '">' +
      '<button type="submit">检索</button>' +
      '</form></div>';

    html += '<nav class="cats" aria-label="分类"><a href="' + listHref({ category: '', page: '1' }) + '"' +
      (cat ? '' : ' aria-current="true"') + '>全部</a>' +
      D.categories.map(function (c) {
        return '<a href="' + listHref({ category: c, page: '1' }) + '"' +
          (cat === c ? ' aria-current="true"' : '') + '>' + esc(c) + '</a>';
      }).join('') + '</nav>';

    var meta = '共 ' + list.length + ' 条';
    if (pages > 1) meta += ' · 第 ' + page + ' / ' + pages + ' 页';
    if (q) meta += ' · 检索「' + esc(q) + '」';
    if (cat) meta += ' · 分类「' + esc(cat) + '」';
    html += '<p class="meta-line">' + meta + '</p>';

    if (!slice.length) {
      html += '<div class="empty"><h3>这里还是空的</h3><p>' +
        (q || cat ? '没有匹配条件的条目。' : '还没有登记任何资源。') +
        '</p><a class="btn" href="#/posts">回到全部</a></div>';
    } else {
      html += '<ul class="ledger">' + slice.map(entryRowHtml).join('') + '</ul>';
      if (pages > 1) html += pagerHtml(page, pages);
    }

    main.innerHTML = html;

    var form = document.getElementById('listSearch');
    if (form) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var v = document.getElementById('listQ').value.trim();
        nav(listHref({ q: v, page: '1' }).replace(/^#/, ''));
      });
    }

    if (isHome) {
      heroShow(0);
      heroStart();
      var hero = main.querySelector('.hero');
      if (hero) {
        hero.addEventListener('mouseenter', heroStop);
        hero.addEventListener('mouseleave', heroStart);
        hero.addEventListener('focusin', heroStop);
        hero.addEventListener('focusout', heroStart);
      }
    }
  }

  function heroHtml(featured) {
    if (!featured.length) return '';
    var slides = featured.map(function (e, i) {
      var idx = indexOfEntry(e.id);
      return '<article class="hero-slide' + (i ? '' : ' on') + '" aria-hidden="' + (i ? 'true' : 'false') + '">' +
        '<img src="' + attr(e.backdrop || D.still(idx, e.id, 9)) + '" alt="">' +
        '<div class="hero-scrim"></div>' +
        '<div class="hero-body">' +
        '<p class="eyebrow"><span>NO.' + e.id + '</span><span>' + esc(e.category) + '</span><span>' + e.year + '</span></p>' +
        '<h2><a href="#/posts/' + e.id + '">' + esc(e.listName) + '</a></h2>' +
        '<p>' + esc(e.summary) + '</p>' +
        '<div class="chips">' + versionChips(e, 3) + '</div>' +
        '</div></article>';
    }).join('');
    var dots = featured.map(function (e, i) {
      return '<button type="button" class="hero-dot" data-hero="' + i + '" aria-current="' + (i ? 'false' : 'true') + '" aria-label="第 ' + (i + 1) + ' 张"></button>';
    }).join('');
    return '<section class="hero" aria-label="本页条目轮播">' +
      '<div class="hero-stage">' + slides + '</div>' +
      '<div class="hero-ctl">' +
      '<div class="hero-dots">' + dots + '</div>' +
      '<div class="hero-nav">' +
      '<button type="button" class="btn" data-hero-rel="-1">上一张</button>' +
      '<button type="button" class="btn" data-hero-rel="1">下一张</button>' +
      '</div></div></section>';
  }

  function entryRowHtml(e) {
    var idx = indexOfEntry(e.id);
    var epsText = e.eps ? '全 ' + e.eps + ' 话' : (e.platform || '—');
    return '<li class="entry">' +
      '<div class="entry-no">NO.<br>' + e.id + '</div>' +
      '<a class="entry-cover" href="#/posts/' + e.id + '" tabindex="-1" aria-hidden="true">' +
      '<img src="' + attr(e.cover || D.cover(idx, e.id)) + '" alt=""></a>' +
      '<div class="entry-body">' +
      '<h2 class="entry-title"><a href="#/posts/' + e.id + '">' + esc(e.listName) + '</a></h2>' +
      '<p class="entry-alt">' + esc(e.original) + ' · ' + e.year + ' · ' + esc(e.platform) + ' · ' + esc(epsText) + '</p>' +
      (e.pin ? '<p class="entry-pin">' + esc(e.pin) + '</p>' : '') +
      '<p class="entry-lead">' + esc(e.summary) + '</p>' +
      '<div class="chips">' +
      '<span class="chip chip-cat">' + esc(e.category) + '</span>' +
      versionChips(e) + linkChips(e) +
      '</div></div></li>';
  }

  function pagerHtml(page, pages) {
    var out = '<nav class="pager" aria-label="分页">';
    out += page > 1
      ? '<a href="' + listHref({ page: String(page - 1) }) + '">‹ 上一页</a>'
      : '<span class="off">‹ 上一页</span>';
    for (var i = 1; i <= pages; i++) {
      out += i === page
        ? '<span aria-current="page">' + i + '</span>'
        : '<a href="' + listHref({ page: String(i) }) + '">' + i + '</a>';
    }
    out += page < pages
      ? '<a href="' + listHref({ page: String(page + 1) }) + '">下一页 ›</a>'
      : '<span class="off">下一页 ›</span>';
    return out + '</nav>';
  }

  /* ============================================================
     视图：档案详情
     ============================================================ */
  function postView(id) {
    heroStop();
    var e = byId(id);
    if (!e) {
      main.innerHTML = '<div class="panel"><div class="empty"><h3>没有找到这条记录</h3>' +
        '<p>档案 NO.' + esc(id) + ' 不存在。</p><a class="btn" href="#/posts">回到档案库</a></div></div>';
      return;
    }
    var idx = indexOfEntry(e.id);
    var epsText = e.eps ? '全 ' + e.eps + ' 话' : '—';

    var facts = [
      ['原名', e.original], ['罗马音', e.romaji], ['别名', e.aliases], ['译名', e.zh],
      ['年份', e.year], ['放送/平台', e.platform], ['话数', epsText],
      ['版本', e.version.join(' / ')], ['分类', e.category],
      ['评分', e.score], ['排名', e.rank ? '#' + e.rank : '—'],
      ['条目 ID', e.sourceId], ['更新', e.updated]
    ].filter(function (f) { return f[1] !== '' && f[1] != null; });

    var realStills = e.stills && e.stills.length ? e.stills : (e.cover ? [e.cover] : null);
    var stills = (realStills || [1, 2, 3, 4].map(function (k) { return D.still(idx, e.id, k); }))
      .map(function (src, k) {
        var alt = realStills
          ? (e.stills && e.stills.length ? '剧照 ' + (k + 1) : '封面')
          : '剧照占位 ' + (k + 1);
        return '<a href="' + attr(src) + '" target="_blank" rel="noopener noreferrer">' +
          '<img src="' + attr(src) + '" alt="' + alt + '"></a>';
      }).join('');

    main.innerHTML =
      '<nav class="crumb"><a href="#/posts">档案库</a><span>/</span>' +
      '<a href="' + listHref({ category: e.category, page: '1' }) + '">' + esc(e.category) + '</a><span>/</span>' +
      '<span>NO.' + e.id + '</span></nav>' +

      '<article class="post">' +
      '<header class="post-hero">' +
      '<div class="hero-backdrop"><img src="' + attr(e.backdrop || D.still(idx, e.id, 0)) + '" alt=""></div>' +
      '<div class="hero-inner">' +
      '<div class="hero-poster"><div class="poster"><img src="' + attr(e.cover || D.cover(idx, e.id)) +
      '" alt="' + (e.cover ? '封面' : '封面占位') + '"></div>' +
      (e.sourceUrl ? '<a class="src-link" href="' + attr(e.sourceUrl) + '" target="_blank" rel="noopener noreferrer">查看原条目 ↗</a>' : '') +
      '</div>' +
      '<div class="hero-info">' +
      '<p class="eyebrow"><span>档案 NO.' + e.id + '</span><span>' + esc(e.category) + '</span></p>' +
      '<h1>' + esc(e.listName) + '</h1>' +
      '<p class="hero-alt">' + esc(e.original) + ' · ' + esc(e.romaji) + '</p>' +
      '<div class="hero-meta"><span>' + e.year + '</span><span>' + esc(e.platform) + '</span><span>' + esc(epsText) + '</span>' +
      '<span class="hero-score">评分 <b>' + esc(e.score) + '</b>' + (e.rank ? ' · 排名 #' + e.rank : '') + '</span></div>' +
      '<div class="chips">' + versionChips(e) + '</div>' +
      (e.pin ? '<p class="hero-lead">' + esc(e.pin) + '</p>' : '') +
      '</div></div></header>' +

      '<div class="post-split">' +
      '<div class="post-main">' +

      '<h2 class="sec">简介<small>SYNOPSIS</small>' +
      '<span class="sec-r"><button type="button" class="sec-fold" data-fold="prose" aria-expanded="false">展开</button></span></h2>' +
      '<div class="prose is-clamped" id="prose">' +
      '<p>' + esc(e.summary) + '</p>' +
      (e.synopsis ? '<p>' + esc(e.synopsis) + '</p>' : '') +
      '</div>' +

      '<h2 class="sec">下载资源<small>DOWNLOAD</small>' +
      '<span class="sec-r"><button type="button" class="sec-fold" data-dl aria-expanded="false">我要看链接</button></span></h2>' +
      '<div id="dlBox">' + dlFoldedHtml(e) + '</div>' +

      (e.episodes.length
        ? '<h2 class="sec">分话资源<small>EPISODE SPLIT</small><span class="sec-r"><span class="mono">共 ' + e.episodes.length + ' 条</span></span></h2>' +
          '<ul class="ep-grid" id="epGrid">' + e.episodes.map(function (ep, i) {
            return '<li><button type="button" class="ep-tile" data-ep="' + i + '" aria-pressed="' + (i ? 'false' : 'true') + '">' + esc(ep.no) + '</button></li>';
          }).join('') + '</ul>' +
          '<div id="epPanel">' + epPanelHtml(e, 0) + '</div>'
        : '') +

      (e.cast.length
        ? '<h2 class="sec">人物<small>CAST</small>' +
          '<span class="sec-r"><button type="button" class="sec-fold" data-fold="people" aria-expanded="false">展开</button></span></h2>' +
          '<div class="people is-partial" id="people">' + e.cast.map(function (c, i) {
            return '<div class="cast-row">' +
              '<span class="av"><img src="/api/cast-avatar?n=' + attr(e.id) + '&amp;k=' + i + '&amp;who=char" data-ph="' + attr(D.avatar(idx, i)) + '" alt="' + attr(c.char) + '" loading="lazy" decoding="async"></span>' +
              '<span><span class="role">' + esc(c.kind) + '</span>' + esc(c.char) + '</span>' +
              '<span><span class="role">声优</span>' + esc(c.cv) + '</span>' +
              '<span class="av"><img src="/api/cast-avatar?n=' + attr(e.id) + '&amp;k=' + i + '&amp;who=cv" data-ph="' + attr(D.avatar(idx, i + 3)) + '" alt="' + attr(c.cv) + '" loading="lazy" decoding="async"></span>' +
              '</div>';
          }).join('') + '</div>'
        : '') +

      (e.staff.length
        ? '<h2 class="sec">STAFF<small>角色：名字</small>' +
          '<span class="sec-r"><button type="button" class="sec-fold" data-fold="staff" aria-expanded="false">展开</button></span></h2>' +
          '<ul class="staff is-partial" id="staff">' + e.staff.map(function (s) {
            return '<li><span class="role">' + esc(s.role) + '</span><span class="who">' + esc(s.who) + '</span></li>';
          }).join('') + '</ul>'
        : '') +

      '<p class="fine mono">★ 版权为原作者及其所在公司所有，本档案仅作学习交流，不作任何商业用途，不负任何法律责任。链接失效请在录入页更新。</p>' +
      '</div>' +

      '<aside class="post-side">' +
      '<section><h2 class="side-h">档案资料<small>DETAILS</small></h2>' +
      '<dl class="facts">' + facts.map(function (f) {
        return '<dt>' + esc(f[0]) + '</dt><dd>' + esc(f[1]) + '</dd>';
      }).join('') + '</dl></section>' +
      '<section><h2 class="side-h">图片<small>IMAGES</small></h2><div class="gallery">' + stills + '</div></section>' +
      '<section><h2 class="side-h">操作<small>ACTIONS</small></h2>' +
      '<div class="side-acts">' +
      '<button type="button" class="btn" data-copy="' + attr(location.href) + '" data-copy-msg="已复制本页地址">复制本页地址</button>' +
      '<a class="btn" href="#/studio?id=' + e.id + '">编辑这条档案</a>' +
      '</div></section>' +
      '</aside></div></article>';
    loadLinks(e.id);
  }

  function dlFoldedHtml(e) {
    if (!e.magnets.length && !e.nets.length) {
      return '<div class="dl-hide"><h3>这条档案还没有挂上下载链接</h3>' +
        '<p>本条目只有文字说明，磁力与网盘一栏是空的。</p>' +
        '<a class="btn" href="#/studio?id=' + e.id + '">去补录磁力与网盘</a></div>';
    }
    return '<div class="dl-hide"><h3>下载链接已折叠</h3>' +
      '<p>磁力与网盘地址不写在页面里，需要时点一下单独取一次。</p>' +
      '<button type="button" class="btn btn-lg" data-dl>我要看链接</button></div>';
  }

  function dlOpenHtml(e) {
    var out = '';
    if (e.magnets.length) {
      out += '<h3 class="grp-title">磁力 MAGNET</h3><ul class="dl">' + e.magnets.map(function (m) {
        var hash = btih(m.uri);
        return '<li><div class="dl-link"><a href="' + attr(m.uri) + '">' + esc(m.uri) + '</a>' +
          '<em>' + esc([m.label, m.tag, m.note].filter(Boolean).join(' · ')) + '</em></div>' +
          '<div class="dl-act">' +
          '<button type="button" class="btn" data-copy="' + attr(m.uri) + '">复制链接</button>' +
          '<button type="button" class="btn" data-copy="' + attr(hash) + '" data-copy-msg="已复制 BTIH">复制 BTIH</button>' +
          '</div></li>';
      }).join('') + '</ul>';
    }
    if (e.nets.length) {
      out += '<h3 class="grp-title">网盘 NETDISK</h3><ul class="dl">' + e.nets.map(function (n) {
        return '<li><div class="dl-link"><a href="' + attr(n.url) + '" target="_blank" rel="noopener noreferrer">' + esc(n.url) + '</a>' +
          '<em>' + esc(n.name) + '</em></div>' +
          '<div class="dl-act">' +
          '<span class="mono">提取码 ' + esc(n.code) + '</span>' +
          '<button type="button" class="btn" data-copy="' + attr(n.code) + '" data-copy-msg="已复制提取码">复制</button>' +
          '<a class="btn" href="' + attr(n.url) + '" target="_blank" rel="noopener noreferrer">打开</a>' +
          '</div></li>';
      }).join('') + '</ul>';
    }
    out += '<p><button type="button" class="btn btn-ghost" data-dl>收起</button></p>';
    return out;
  }

  /* 分话线路以服务端扫描媒体目录的结果为准：/api/posts/<id>/links
     返回 {episodes:[{i, playable1, ext1, ...}]}，i 与 episodes[] 下标一致 */
  var LINKS = {};

  function loadLinks(id) {
    if (id in LINKS) return;
    LINKS[id] = null;
    fetch('/api/posts/' + id + '/links', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var map = {};
        (j && j.episodes ? j.episodes : []).forEach(function (ep) { map[ep.i] = ep; });
        LINKS[id] = map;
      })
      .catch(function () { delete LINKS[id]; })
      .then(function () {
        var m = /^\/posts\/(\d+)$/.exec(currentRoute().path);
        var panel = document.getElementById('epPanel');
        if (!m || Number(m[1]) !== Number(id) || !panel) return;
        var tile = main.querySelector('.ep-tile[aria-pressed="true"]');
        panel.innerHTML = epPanelHtml(byId(id), tile ? Number(tile.getAttribute('data-ep')) : 0);
      });
  }

  function epPanelHtml(e, i) {
    var ep = e.episodes[i];
    if (!ep) return '';
    var known = LINKS[e.id] && typeof LINKS[e.id] === 'object';
    var info = known ? (LINKS[e.id][i] || {}) : {};
    var lines = ['线路一', '线路二', '线路三'].map(function (name, k) {
      var n = k + 1;
      var ext = known ? (info['ext' + n] || '') : ((ep.exts && ep.exts[k]) || '');
      if (known && !info['playable' + n]) return '';
      return '<button type="button" class="btn" data-ep-line="' + k + '"' +
        ' data-play="' + attr(e.id + ':' + i) + '"' +
        ' data-ext="' + attr(ext) + '"' +
        ' data-line="' + n + '"' +
        ' aria-pressed="' + (k ? 'false' : 'true') + '">' + name + (ext ? ' · ' + esc(ext) : '') + '</button>';
    }).join('');
    var tip = !known
      ? '<p>线路按钮会打开播放器；当前没有后端，媒体目录探测失败。</p>'
      : (lines
        ? '<p>点线路按钮在线播放，播放器按原生 → H.265 WASM → libmedia → 备用线路的顺序兜底。</p>'
        : '<p>这一话在媒体目录里还没有可播的文件。</p>');
    var copy = ep.magnet
      ? '<button type="button" class="btn" data-copy="' + attr(ep.magnet) + '">复制分话磁力</button>' : '';
    return '<div class="quote"><p class="mono">' + esc(ep.label) + '</p>' + tip +
      '<div class="dl-act dl-act-start">' + copy + lines + '</div>' +
      (ep.magnet ? '<p class="mono">' + esc(ep.magnet) + '</p>' : '') + '</div>';
  }

  /* ============================================================
     视图：留言板
     ============================================================ */
  var GB_KEY = 'fc-shell-guestbook';
  var GB_OWN_KEY = 'fc-shell-guestbook-own';

  function gbLoad() {
    var raw = store(GB_KEY);
    if (raw) {
      try { return JSON.parse(raw); } catch (e) { /* 落回默认 */ }
    }
    return D.guestbook.map(function (m) { return JSON.parse(JSON.stringify(m)); });
  }

  function gbSave(list) { store(GB_KEY, JSON.stringify(list)); }

  function gbOwn() {
    var raw = store(GB_OWN_KEY);
    if (!raw) return [];
    try { return JSON.parse(raw); } catch (e) { return []; }
  }

  function gbMarkOwn(id) {
    var own = gbOwn();
    if (own.indexOf(id) < 0) { own.push(id); store(GB_OWN_KEY, JSON.stringify(own)); }
  }

  function gbNow() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function guestbookView() {
    heroStop();
    main.innerHTML = '<ul class="gb-list" id="gbList"><li class="gb-empty">正在读取留言…</li></ul>';
    fetch('/api/guestbook', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { renderGuestbook(j && j.items && j.items.length ? j.items : gbLoad()); })
      .catch(function () { renderGuestbook(gbLoad()); });
  }

  function renderGuestbook(list) {
    var own = gbOwn();
    var isOwner = !!store('fc-shell-studio');

    var items = list.map(function (m) {
      var mine = own.indexOf(m.id) >= 0;
      var acts = '';
      if (mine) acts += '<button type="button" class="gb-act" data-gb="edit" data-id="' + m.id + '">编辑</button>';
      if (isOwner) {
        acts += '<button type="button" class="gb-act" data-gb="reply" data-id="' + m.id + '">回复</button>';
        acts += '<button type="button" class="gb-act" data-gb="delete" data-id="' + m.id + '">删除</button>';
      }
      return '<li class="gb-item" data-gb-item="' + m.id + '">' +
        '<div class="gb-head"><b>' + esc(m.name || '访客') + '</b><time>' + esc(m.at) + '</time></div>' +
        '<p>' + esc(m.text) + '</p>' +
        (m.reply ? '<div class="gb-reply"><em>站长回复 · ' + esc(m.reply.at) + '</em><p>' + esc(m.reply.text) + '</p></div>' : '') +
        (acts ? '<div class="gb-acts">' + acts + '</div>' : '') +
        '<div data-gb-slot="' + m.id + '"></div>' +
        '</li>';
    }).join('');

    main.innerHTML =
      '<header class="gb-top"><p class="eyebrow"><span>GUESTBOOK</span></p><h1>留言板</h1>' +
      '<p class="gb-lead">想看什么番、缺哪份资源，写在这里；不必登录，站长会照着补档。</p></header>' +
      '<section class="gb-card"><form class="gb-form" id="gbForm">' +
      '<label class="skip" for="gbText">留言内容</label>' +
      '<textarea id="gbText" placeholder="比如：想要《××》的 BDRip"></textarea>' +
      '<input class="gb-honey" id="gbHoney" name="website" type="text" tabindex="-1" autocomplete="off" aria-hidden="true">' +
      '<div class="gb-row">' +
      '<label class="skip" for="gbName">称呼</label>' +
      '<input id="gbName" type="text" placeholder="称呼（可不填）" maxlength="24">' +
      '<button type="submit" class="btn btn-lg">发表</button>' +
      '</div>' +
      '<p class="gb-msg" id="gbMsg">' + (isOwner ? '当前是站长身份：可以回复与删除留言。' : '') + '</p>' +
      '</form></section>' +
      '<ul class="gb-list" id="gbList">' + (items || '<li class="gb-empty">还没有留言，来写下第一条。</li>') + '</ul>';

    var form = document.getElementById('gbForm');
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var ta = document.getElementById('gbText');
      var msg = document.getElementById('gbMsg');
      var honey = document.getElementById('gbHoney');
      if (honey && honey.value) { msg.textContent = '提交被拦下了。'; msg.classList.add('is-bad'); return; }
      var text = ta.value.trim();
      if (!text) { msg.textContent = '写点想看的内容再发表。'; msg.classList.add('is-bad'); return; }
      msg.textContent = '正在发表…'; msg.classList.remove('is-bad');
      fetch('/api/guestbook', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text, name: document.getElementById('gbName').value.trim(), website: honey ? honey.value : '' }) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          if (res.ok && res.j && res.j.item) {
            gbMarkOwn(res.j.item.id);
            toast('已发表');
            guestbookView();
          } else if (res.j && res.j.error && res.j.error.code === 'rate_limited') {
            msg.textContent = '发得太快，歇一分钟再发。'; msg.classList.add('is-bad');
          } else if (res.j && res.j.error && res.j.error.code === 'bad_text') {
            msg.textContent = '留言内容为空或太长（上限 1000 字）。'; msg.classList.add('is-bad');
          } else {
            msg.textContent = '发表失败，稍后再试。'; msg.classList.add('is-bad');
          }
        })
        .catch(function () {
          var id = Date.now();
          list.unshift({ id: id, name: document.getElementById('gbName').value.trim(), text: text, at: gbNow(), reply: null });
          gbSave(list);
          gbMarkOwn(id);
          toast('已发表（本机保存，服务暂不可达）');
          guestbookView();
        });
    });
  }

  function gbSlot(id) {
    var el = main.querySelector('[data-gb-slot="' + id + '"]');
    return el;
  }

  function gbOpenEditor(id, mode) {
    var slot = gbSlot(id);
    if (!slot) return;
    var list = gbLoad();
    var m = list.filter(function (x) { return x.id === id; })[0];
    if (!m) return;
    var isReply = mode === 'reply';
    slot.innerHTML =
      '<div class="' + (isReply ? 'gb-reply-form' : 'gb-edit') + '">' +
      '<label class="skip" for="gbEditTa">' + (isReply ? '回复内容' : '编辑留言') + '</label>' +
      '<textarea id="gbEditTa" placeholder="' + (isReply ? '写点回复内容。' : '') + '">' + esc(isReply ? '' : m.text) + '</textarea>' +
      '<div class="gb-edit-acts">' +
      '<button type="button" class="btn" data-gb="cancel">取消</button>' +
      '<button type="button" class="btn btn-red" data-gb="save" data-mode="' + mode + '" data-id="' + id + '">' +
      (isReply ? '发表回复' : '保存') + '</button>' +
      '</div></div>';
    var ta = document.getElementById('gbEditTa');
    if (ta) ta.focus();
  }

  /* ============================================================
     视图：公告 / 关于
     ============================================================ */
  function noticeView() {
    heroStop();
    var n = D.notice;
    main.innerHTML =
      '<header class="page-head"><p class="eyebrow"><span>NOTICE</span></p><h1>' + esc(n.title) + '</h1></header>' +
      '<div class="page-body">' +
      '<p>' + esc(n.body[0]) + '</p>' +
      '<p>' + esc(n.body[1]) + '</p>' +
      '<p class="fine">★ 站点只做链接登记，不提供任何存储与传输；所有版权归原作者所有，请勿用于商业用途。</p>' +
      '</div>';
  }

  function aboutView() {
    heroStop();
    main.innerHTML =
      '<header class="page-head"><p class="eyebrow"><span>ABOUT</span></p><h1>心动之番 · 动画资源档案馆</h1></header>' +
      '<div class="page-body">' +
      '<p>这是一个<strong>个人动画资源存档</strong>：条目、STAFF、磁力与网盘链接由站长逐条登记，写入后端数据文件；在线播放直接读取本地媒体文件。</p>' +
      '<h2>怎么用<small>USAGE</small></h2>' +
      '<ul>' +
      '<li><strong>档案库</strong>：按分类浏览，标题、年份、版本标签与链接数量都在列表行上。</li>' +
      '<li><strong>内页</strong>：磁力可一键复制整条 URI 或 BTIH；网盘显示提取码并支持单独复制；分话线路按钮直接在线播放。</li>' +
      '<li><strong>留言板</strong>：不必登录就能写；站长身份下可以回复与删除。</li>' +
      '<li><strong>录入后台</strong>：从 <span class="code">#/studio</span> 进入，保存后写入后端数据文件，列表与详情页即时生效。</li>' +
      '</ul>' +
      '<h2>数据从哪来<small>SOURCES</small></h2>' +
      '<p>条目资料、下载链接与分话线路都来自后端数据文件与媒体目录，不接外部资料库；站内检索只查本地档案。</p>' +
      '<p>封面、剧照与头像优先用实际收录的图片，没登记时退回浏览器现场生成的占位图；<span class="code">assets/data.js</span> 里仍留着 12 条占位条目（磁力与网盘是全零占位）撑列表版式，录入真实档案后可以删掉。</p>' +
      '<h2>换成自己的内容<small>CUSTOMIZE</small></h2>' +
      '<ul>' +
      '<li>条目：走 <span class="code">#/studio</span> 录入后台；留言直接写在留言板，两者都存在后端数据文件里。</li>' +
      '<li>配色与字体：改 <span class="code">assets/app.css</span> 顶部的变量，深浅两套主题都在那里。</li>' +
      '<li>路由与页面：改 <span class="code">assets/app.js</span> 里的 <span class="code">route()</span> 与各 <span class="code">*View()</span>。</li>' +
      '</ul>' +
      '<p class="fine">★ 本站只做链接登记，不提供任何存储与传输服务；所有版权归原作者所有，请勿用于商业用途。</p>' +
      '</div>';
  }

  /* ============================================================
     视图：录入后台（壳子）
     ============================================================ */
  var IMPORT_RESULTS = [
    { title: '占位作品 · 观测者', sub: '2024 · TV · 12 话', coverNo: 'A01' },
    { title: '占位作品 · 纸飞机', sub: '2023 · TV · 24 话', coverNo: 'A02' },
    { title: '占位作品 · 机巧都市', sub: '2022 · TV · 12 话', coverNo: 'A03' }
  ];

  function adminView() {
    heroStop();
    if (!store('fc-shell-studio')) { signinView(); return; }
    var id = qs('id');
    var e = id ? byId(id) : null;
    var v = function (k) { return e ? (e[k] == null ? '' : e[k]) : ''; };

    main.innerHTML =
      '<div class="panel">' +
      '<h1>' + (e ? '编辑档案 NO.' + e.id : '新建档案') + '</h1>' +
      '<p>录入一条资源档案。保存后写入后端数据文件，列表与详情页即时生效。</p>' +

      '<section class="import"><h3>拉取条目资料</h3>' +
      '<div class="row">' +
      '<label class="skip" for="impSource">资料源</label>' +
      '<select id="impSource">' +
      '<option>自动（TMDB 优先 + 离线译名表）</option>' +
      '<option>只要 AniList</option>' +
      '<option>只要 TMDB（中文译名 / 简介 / 封面）</option>' +
      '</select>' +
      '<label class="skip" for="impQuery">作品名</label>' +
      '<input id="impQuery" type="text" placeholder="作品名：中文、日文原名或罗马音都行">' +
      '<button type="button" class="btn" data-imp>搜索</button>' +
      '</div>' +
      '<ul class="results" id="impResults" hidden></ul>' +
      '</section>' +

      '<form id="studioForm">' +
      '<div class="form-grid">' +
      field('title', '档案标题（含版本信息）', v('title'), 'wide') +
      field('listName', '海报下方名称（列表卡片）', v('listName'), '', '留空则依次用中文译名、档案标题') +
      field('original', '原名（原文 / 英文）', v('original')) +
      field('romaji', '罗马音', v('romaji')) +
      field('aliases', 'bgm 别名（逗号分隔，参与检索）', v('aliases'), '', '绝对双刃, Absolute Duo') +
      field('zh', '中文译名', v('zh')) +
      field('platform', '平台', v('platform')) +
      field('season', '季号（TMDB 第几季）', v('season'), '', '留空 = 整部；0 = 特别篇') +
      field('year', '年份', v('year')) +
      field('eps', '话数', v('eps')) +
      '<div class="field"><label for="f-category">分类</label><select id="f-category" name="category">' +
      D.categories.map(function (c) {
        return '<option' + (e && e.category === c ? ' selected' : '') + '>' + esc(c) + '</option>';
      }).join('') + '</select></div>' +
      field('version', '版本标签（用空格或逗号分隔）', e ? e.version.join(' ') : '', 'wide') +
      field('pin', '置顶提示（可含链接）', v('pin'), 'wide') +
      '<div class="field wide"><label for="f-summary">简介（Bangumi summary）</label>' +
      '<textarea id="f-summary" name="summary">' + esc(v('summary')) + '</textarea></div>' +
      '<div class="field wide"><label for="f-synopsis">剧情简介（自写）</label>' +
      '<textarea id="f-synopsis" name="synopsis">' + esc(v('synopsis')) + '</textarea></div>' +
      field('sourceId', '条目 ID', v('sourceId')) +
      field('sourceUrl', '条目页地址', v('sourceUrl')) +
      field('cover', '封面图地址', v('cover'), '', '留空则由 data.js 现场生成占位图') +
      field('backdrop', '背景剧照地址（详情页大图，16:9）', v('backdrop')) +
      '</div>' +

      '<h2 class="sec">STAFF<small>职务：姓名</small></h2>' +
      rowsHtml('staff', ['职务', '姓名'], (e ? e.staff : []).map(function (s) { return [s.role, s.who]; })) +

      '<h2 class="sec">磁力链接<small>MAGNET</small></h2>' +
      rowsHtml('magnet', ['标签（可选）', 'magnet 链接', '备注（可选）'], (e ? e.magnets : []).map(function (m) { return [m.label, m.uri, m.note]; })) +

      '<h2 class="sec">网盘链接<small>NETDISK</small></h2>' +
      rowsHtml('net', ['网盘名（百度盘/阿里云盘）', '链接', '提取码'], (e ? e.nets : []).map(function (n) { return [n.name, n.url, n.code]; })) +

      '<h2 class="sec">分话磁力 / 在线播放<small>可选</small></h2>' +
      '<div class="bulk-paste">' +
      '<label class="skip" for="bulkTa">整段粘贴</label>' +
      '<textarea id="bulkTa" placeholder="整段粘贴：一行一条「标签&amp;线路一」，例如&#10;01&amp;magnet:?xt=urn:btih:0000…"></textarea>' +
      '<div class="bulk-act"><button type="button" class="btn" data-bulk>解析并填入</button><span id="bulkMsg"></span></div>' +
      '</div>' +
      rowsHtml('episode', ['第几话 / 标签', 'magnet 链接', '线路一', '线路二', '线路三'], (e ? e.episodes : []).map(function (ep) {
        return [ep.label, ep.magnet, ep.lines[0], ep.lines[1], ep.lines[2]];
      })) +

      '<h2 class="sec">标签<small>可选，逗号分隔</small></h2>' +
      '<div class="field wide"><label class="skip" for="f-tags">标签</label>' +
      '<input id="f-tags" name="tags" type="text" value="' + attr(e ? e.tags.join(', ') : '') + '"></div>' +

      '<div class="actions">' +
      '<button type="submit" class="btn btn-lg">' + (e ? '更新档案' : '保存档案') + '</button>' +
      (e ? '<a class="btn btn-lg" href="#/posts/' + e.id + '">查看效果</a>' +
        '<button type="button" class="btn btn-lg btn-red danger" data-del="' + e.id + '">删除这条档案</button>' : '') +
      '<button type="button" class="btn btn-ghost" data-signout>退出登录</button>' +
      '</div>' +
      '</form></div>';

    bindStudio(e);
  }

  function field(name, label, value, cls, hint) {
    return '<div class="field' + (cls ? ' ' + cls : '') + '">' +
      '<label for="f-' + name + '">' + esc(label) + '</label>' +
      '<input id="f-' + name + '" name="' + name + '" type="text" value="' + attr(value) + '">' +
      (hint ? '<span class="hint">' + esc(hint) + '</span>' : '') +
      '</div>';
  }

  function rowsHtml(kind, cols, rows) {
    var head = cols.map(function (c) {
      return '<input type="text" placeholder="' + esc(c) + '" aria-label="' + esc(c) + '">';
    }).join('');
    var body = rows.length ? rows.map(function (r) { return rowHtml(head, r); }).join('') : rowHtml(head, []);
    return '<div class="rows" data-rows="' + kind + '">' + body + '</div>' +
      '<p><button type="button" class="btn" data-row-add="' + kind + '">＋ 加一行</button></p>';
  }

  function rowHtml(head, values) {
    var inputs = head.replace(/<input /g, '<input data-v="1" ');
    if (values && values.length) {
      var i = 0;
      inputs = inputs.replace(/data-v="1"/g, function () {
        var val = values[i++] == null ? '' : values[i - 1];
        return 'value="' + attr(val) + '"';
      });
    }
    return '<div class="row-item">' + inputs +
      '<button type="button" class="rm" data-row-rm aria-label="删除此行">×</button></div>';
  }

  function bindStudio(e) {
    var form = document.getElementById('studioForm');
    if (!form) return;

    function rowsVal(kind) {
      var box = main.querySelector('[data-rows="' + kind + '"]');
      if (!box) return [];
      return Array.prototype.map.call(box.querySelectorAll('.row-item'), function (row) {
        return Array.prototype.map.call(row.querySelectorAll('input[data-v]'), function (i) {
          return i.value.trim();
        });
      }).filter(function (vals) { return vals.some(function (v) { return v; }); });
    }

    function collectForm() {
      function fv(name) { var el = document.getElementById('f-' + name); return el ? el.value.trim() : ''; }
      function num(name) { var v = fv(name).replace(/[^0-9]/g, ''); return v ? Number(v) : 0; }
      var catEl = document.getElementById('f-category');
      var sumEl = document.getElementById('f-summary');
      var synEl = document.getElementById('f-synopsis');
      var entry = {
        title: fv('title'), listName: fv('listName'), original: fv('original'), romaji: fv('romaji'),
        aliases: fv('aliases'), zh: fv('zh'), platform: fv('platform'), season: num('season'),
        year: num('year'), eps: num('eps'),
        category: catEl ? catEl.value : '',
        cover: fv('cover'), backdrop: fv('backdrop'),
        version: fv('version').split(/[\s,，]+/).filter(Boolean),
        pin: fv('pin'), summary: sumEl ? sumEl.value : '', synopsis: synEl ? synEl.value : '',
        sourceId: fv('sourceId'), sourceUrl: fv('sourceUrl'),
        tags: fv('tags').split(/[\s,，]+/).filter(Boolean),
        staff: rowsVal('staff').map(function (v) { return { role: v[0] || '', who: v[1] || '' }; }),
        magnets: rowsVal('magnet').map(function (v) { return { label: v[0] || '', uri: v[1] || '', note: v[2] || '' }; }),
        nets: rowsVal('net').map(function (v) { return { name: v[0] || '', url: v[1] || '', code: v[2] || '' }; }),
        episodes: rowsVal('episode').map(function (v) {
          return { no: v[0] || '', label: v[0] || '', magnet: v[1] || '', lines: [v[2] || '', v[3] || '', v[4] || ''] };
        })
      };
      if (!entry.title) { toast('标题不能为空'); return null; }
      if (e) entry.id = e.id;
      return entry;
    }

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var data = collectForm();
      if (!data) return;
      fetch(e ? '/api/posts/' + e.id : '/api/posts', { method: e ? 'PATCH' : 'POST',
        credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          if (res.ok) {
            toast(e ? '已更新档案 NO.' + e.id : '已创建档案 NO.' + (res.j && res.j.id));
            if (D.reload) D.reload();
          } else if (res.j && res.j.error && res.j.error.code === 'login_required') {
            toast('登录已过期，请重新进入录入后台');
          } else {
            toast('保存失败：字段超限或格式不对');
          }
        })
        .catch(function () { toast('网络错误，未保存'); });
    });

    var bulk = document.getElementById('bulkTa');
    var bulkBtn = main.querySelector('[data-bulk]');
    if (bulkBtn) {
      bulkBtn.addEventListener('click', function () {
        var msg = document.getElementById('bulkMsg');
        var lines = bulk.value.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
        if (!lines.length) { msg.textContent = '没识别到地址'; return; }
        var box = main.querySelector('[data-rows="episode"]');
        var tpl = box.querySelector('.row-item').cloneNode(true);
        var added = 0;
        lines.forEach(function (line) {
          var parts = line.split('&').map(function (s) { return s.trim(); });
          var row = tpl.cloneNode(true);
          var ins = row.querySelectorAll('input');
          for (var i = 0; i < ins.length; i++) ins[i].value = parts[i] || '';
          box.appendChild(row);
          added++;
        });
        bulk.value = '';
        msg.textContent = '新增 ' + added + ' 行';
      });
    }
  }

  function signinView() {
    main.innerHTML =
      '<div class="panel"><div class="signin">' +
      '<h1>录入后台</h1>' +
      '<p>口令由后端校验，登录后签发 12 小时凭据。</p>' +
      '<div class="pwbox">' +
      '<label class="skip" for="pw">口令</label>' +
      '<input id="pw" type="password" placeholder="站长口令" autocomplete="off">' +
      '<button type="button" class="btn btn-lg" data-signin>登录</button>' +
      '</div>' +
      '<p class="pwmsg" id="pwMsg"></p>' +
      '<p><a class="btn btn-ghost" href="#/posts">回到档案库</a></p>' +
      '</div></div>';
    var pw = document.getElementById('pw');
    if (pw) pw.focus();
  }

  /* ============================================================
     路由
     ============================================================ */
  function notFound() {
    heroStop();
    main.innerHTML = '<div class="panel"><div class="empty"><h3>404 · 没有这个页面</h3>' +
      '<p>地址不在档案库、留言板、公告、关于或录入后台之内。</p>' +
      '<a class="btn" href="#/posts">回到档案库</a></div></div>';
  }

  var TITLES = {
    '/': '心动之番 · 动画资源存档',
    '/posts': '档案库 · 心动之番',
    '/guestbook': '留言板 · 心动之番',
    '/notice': '公告 · 心动之番',
    '/about': '关于 · 心动之番',
    '/studio': '录入后台 · 心动之番'
  };

  function paintNav(path) {
    var links = document.querySelectorAll('.nav a');
    for (var i = 0; i < links.length; i++) {
      var href = links[i].getAttribute('href').replace(/^#/, '');
      var on = href === '/posts'
        ? (path === '/' || path.indexOf('/posts') === 0)
        : path.indexOf(href) === 0;
      if (on) links[i].setAttribute('aria-current', 'page');
      else links[i].removeAttribute('aria-current');
    }
  }

  function route() {
    var path = currentRoute().path;
    var m;
    if (path === '/' || path === '/posts') listView();
    else if ((m = /^\/posts\/(\d{1,10})$/.exec(path))) postView(m[1]);
    else if (path === '/guestbook') guestbookView();
    else if (path === '/notice') noticeView();
    else if (path === '/about') aboutView();
    else if (path === '/studio') adminView();
    else notFound();

    document.title = TITLES[path] || (/^\/posts\/\d+$/.test(path) ? '档案 · 心动之番' : '404 · 心动之番');
    paintNav(path);
    closeNavMenu();
    main.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  /* ============================================================
     全局交互（事件委托）
     ============================================================ */
  function closeNavMenu() {
    var nav = document.getElementById('mainNav');
    var btn = document.getElementById('navToggle');
    if (nav) nav.classList.remove('is-on');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  document.addEventListener('click', function (e) {
    var t = e.target;

    var skip = t.closest && t.closest('a.skip');
    if (skip) { e.preventDefault(); main.focus(); return; }

    var copyBtn = t.closest && t.closest('[data-copy]');
    if (copyBtn) { copyText(copyBtn.getAttribute('data-copy'), copyBtn.getAttribute('data-copy-msg')); return; }

    var heroRel = t.closest && t.closest('[data-hero-rel]');
    if (heroRel) { heroShow(heroIdx + Number(heroRel.getAttribute('data-hero-rel'))); heroStart(); return; }

    var heroDot = t.closest && t.closest('[data-hero]');
    if (heroDot) { heroShow(Number(heroDot.getAttribute('data-hero'))); heroStart(); return; }

    var fold = t.closest && t.closest('[data-fold]');
    if (fold) {
      var box = document.getElementById(fold.getAttribute('data-fold'));
      if (box) {
        var open = box.classList.toggle(fold.getAttribute('data-fold') === 'prose' ? 'is-clamped' : 'is-partial');
        var expanded = !open;
        fold.textContent = expanded ? '收起' : '展开';
        fold.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      }
      return;
    }

    var dl = t.closest && t.closest('[data-dl]');
    if (dl) {
      var box = document.getElementById('dlBox');
      var entry = byId((/^\/posts\/(\d+)$/.exec(currentRoute().path) || [])[1]);
      if (box && entry) {
        if (!entry.magnets.length && !entry.nets.length) { toast('这条档案还没有挂上下载链接'); return; }
        var opening = !!box.querySelector('.dl-hide');
        box.innerHTML = opening ? dlOpenHtml(entry) : dlFoldedHtml(entry);
        var heads = main.querySelectorAll('h2.sec .sec-fold[data-dl]');
        for (var i = 0; i < heads.length; i++) {
          heads[i].textContent = opening ? '收起' : '我要看链接';
          heads[i].setAttribute('aria-expanded', opening ? 'true' : 'false');
        }
      }
      return;
    }

    var ep = t.closest && t.closest('[data-ep]');
    if (ep) {
      var entry2 = byId((/^\/posts\/(\d+)$/.exec(currentRoute().path) || [])[1]);
      if (entry2) {
        var tiles = main.querySelectorAll('.ep-tile');
        for (var k = 0; k < tiles.length; k++) tiles[k].setAttribute('aria-pressed', tiles[k] === ep ? 'true' : 'false');
        var panel = document.getElementById('epPanel');
        if (panel) panel.innerHTML = epPanelHtml(entry2, Number(ep.getAttribute('data-ep')));
      }
      return;
    }

    var line = t.closest && t.closest('[data-ep-line]');
    if (line) {
      var group = line.parentNode.querySelectorAll('[data-ep-line]');
      for (var g = 0; g < group.length; g++) group[g].setAttribute('aria-pressed', group[g] === line ? 'true' : 'false');
      return;
    }

    var gb = t.closest && t.closest('[data-gb]');
    if (gb) { handleGuestbook(gb); return; }

    var add = t.closest && t.closest('[data-row-add]');
    if (add) {
      var kind = add.getAttribute('data-row-add');
      var box2 = main.querySelector('[data-rows="' + kind + '"]');
      if (box2 && box2.firstElementChild) {
        var clone = box2.firstElementChild.cloneNode(true);
        var ins = clone.querySelectorAll('input');
        for (var c = 0; c < ins.length; c++) ins[c].value = '';
        box2.appendChild(clone);
      }
      return;
    }

    var rm = t.closest && t.closest('[data-row-rm]');
    if (rm) {
      var row = rm.closest('.row-item');
      var rows = rm.closest('.rows');
      if (row && rows && rows.children.length > 1) row.remove();
      return;
    }

    var imp = t.closest && t.closest('[data-imp]');
    if (imp) { runImport(); return; }

    var impPick = t.closest && t.closest('[data-imp-pick]');
    if (impPick) { applyImport(Number(impPick.getAttribute('data-imp-pick'))); return; }

    var del = t.closest && t.closest('[data-del]');
    if (del) {
      var delId = del.getAttribute('data-del');
      if (!window.confirm('删除这条档案？')) return;
      fetch('/api/posts/' + delId, { method: 'DELETE', credentials: 'same-origin' })
        .then(function (r) {
          toast(r.ok ? '已删除档案 NO.' + delId : '删除失败（' + r.status + '）');
          if (r.ok && D.reload) D.reload();
          adminView();
        })
        .catch(function () { toast('网络错误，未删除'); });
      return;
    }

    var signin = t.closest && t.closest('[data-signin]');
    if (signin) {
      var pw = document.getElementById('pw');
      var msg = document.getElementById('pwMsg');
      if (!pw || !pw.value.trim()) { if (msg) msg.textContent = '先填一个口令'; return; }
      if (msg) { msg.textContent = '正在验证…'; msg.classList.remove('is-bad'); }
      fetch('/studio/login', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: pw.value }) })
        .then(function (r) {
          if (r.ok) { store('fc-shell-studio', '1'); adminView(); return; }
          if (msg) msg.textContent = r.status === 429 ? '尝试太频繁，十分钟后再来' : '口令不对';
        })
        .catch(function () { if (msg) msg.textContent = '网络错误，稍后再试'; });
      return;
    }

    var signout = t.closest && t.closest('[data-signout]');
    if (signout) {
      fetch('/studio/logout', { method: 'POST', credentials: 'same-origin' }).catch(function () {});
      store('fc-shell-studio', null);
      adminView();
      return;
    }

    if (t.closest && t.closest('#navToggle')) {
      var nav = document.getElementById('mainNav');
      var on = nav.classList.toggle('is-on');
      document.getElementById('navToggle').setAttribute('aria-expanded', on ? 'true' : 'false');
      return;
    }

    if (t.closest && t.closest('#hdrSearchBtn')) {
      var open2 = document.body.classList.toggle('hdr-search-open');
      document.getElementById('hdrSearchBtn').setAttribute('aria-expanded', open2 ? 'true' : 'false');
      if (open2) { var hq = document.getElementById('hdrQ'); if (hq) hq.focus(); }
      return;
    }

    if (t.closest && t.closest('#themeToggle')) {
      var next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      store('fc-theme', next);
      return;
    }

    if (!t.closest || !t.closest('.nav')) closeNavMenu();
  });

  function handleGuestbook(btn) {
    var act = btn.getAttribute('data-gb');
    var id = Number(btn.getAttribute('data-id'));
    var list = gbLoad();

    if (act === 'edit' || act === 'reply') { gbOpenEditor(id, act); return; }
    if (act === 'cancel') { var slot = gbSlot(id); if (slot) slot.innerHTML = ''; return; }
    if (act === 'delete') {
      if (!window.confirm('删除这条留言？')) return;
      fetch('/api/guestbook/' + id, { method: 'DELETE', credentials: 'same-origin' }).catch(function () {});
      gbSave(list.filter(function (x) { return x.id !== id; }));
      guestbookView();
      return;
    }
    if (act === 'save') {
      var ta = document.getElementById('gbEditTa');
      var text = ta ? ta.value.trim() : '';
      if (!text) { toast('内容不能为空'); return; }
      var mode = btn.getAttribute('data-mode');
      fetch('/api/guestbook/' + id, { method: 'PATCH', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mode === 'reply' ? { reply: text } : { text: text }) }).catch(function () {});
      list.forEach(function (m) {
        if (m.id !== id) return;
        if (mode === 'reply') m.reply = { text: text, at: gbNow() };
        else m.text = text;
      });
      gbSave(list);
      toast('已保存');
      guestbookView();
    }
  }

  function runImport() {
    var box = document.getElementById('impResults');
    var q = (document.getElementById('impQuery') || {}).value || '';
    if (!box) return;
    if (!q.trim()) { toast('先输入作品名'); return; }
    box.hidden = false;
    box.innerHTML = IMPORT_RESULTS.map(function (r, i) {
      return '<li><img src="' + D.cover(i, r.coverNo) + '" alt="">' +
        '<span><span class="t">' + esc(r.title) + '</span><span class="s">' + esc(r.sub) + '</span></span>' +
        '<button type="button" class="btn" data-imp-pick="' + i + '">导入</button></li>';
    }).join('');
  }

  function applyImport(i) {
    var r = IMPORT_RESULTS[i];
    if (!r) return;
    var set = function (name, val) {
      var el = document.getElementById('f-' + name);
      if (el) el.value = val;
    };
    set('title', r.title + ' BDRIP 1920x1080 10bit');
    set('listName', r.title);
    set('zh', r.title);
    set('original', r.title);
    var parts = r.sub.split(' · ');
    set('year', parts[0] || '');
    set('platform', parts[1] || '');
    set('eps', (parts[2] || '').replace(/[^0-9]/g, ''));
    toast('已按「' + r.title + '」填入占位字段');
  }

  /* ---------- 顶栏搜索 / 公告弹窗 ---------- */
  var hdrSearch = document.getElementById('hdrSearch');
  if (hdrSearch) {
    hdrSearch.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = document.getElementById('hdrQ').value.trim();
      document.body.classList.remove('hdr-search-open');
      nav('/posts' + (v ? '?q=' + encodeURIComponent(v) : ''));
    });
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      closeNavMenu();
      document.body.classList.remove('hdr-search-open');
    }
  });

  function setupNotice() {
    var host = document.getElementById('noticeModal');
    if (!host) return;
    var KEY = 'fc-shell-notice-day';
    var mem = false;
    function today() {
      var d = new Date();
      return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    }
    function seen() {
      var v = store(KEY);
      return v === today() || mem;
    }
    function close() {
      mem = true;
      store(KEY, today());
      host.hidden = true;
      document.removeEventListener('keydown', onKey);
    }
    function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); close(); } }
    if (seen()) { host.hidden = true; return; }
    host.hidden = false;
    document.addEventListener('keydown', onKey);
    host.addEventListener('click', function (e) {
      if (e.target === host || e.target.closest('[data-notice-close]')) close();
    });
  }

  /* ---------- 启动 ---------- */
  // 头像抓不到时退回占位图；error 不冒泡，只能在捕获阶段拦
  document.addEventListener('error', function (e) {
    var t = e.target;
    if (!t || t.tagName !== 'IMG') return;
    var ph = t.getAttribute('data-ph');
    if (ph && t.getAttribute('src') !== ph) t.setAttribute('src', ph);
  }, true);
  window.addEventListener('hashchange', route);
  setupNotice();
  document.addEventListener('fc-data-ready', function () { route(); });
  route();
})();
