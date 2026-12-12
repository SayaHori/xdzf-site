/* ============================================================
   心动之番 · 兜底数据
   12 条占位条目只在后端没数据时撑版式，磁力与网盘地址一律是全零占位；
   封面与剧照由下方 ph() 现场生成 SVG。后端条目由 reload() 合并覆盖。
   ============================================================ */
(function (global) {
  'use strict';

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var TONES = [
    { bg: '#e9e4d8', fg: '#17151a', ac: '#d63a1e' },
    { bg: '#dfe4e2', fg: '#17151a', ac: '#0d6b63' },
    { bg: '#ece3d2', fg: '#17151a', ac: '#8a6100' },
    { bg: '#e3dfe6', fg: '#17151a', ac: '#d63a1e' },
    { bg: '#dde3e8', fg: '#17151a', ac: '#a93220' }
  ];

  /** 生成一张占位图（data URI SVG），不发出任何网络请求。 */
  function ph(w, h, text, tone, sub) {
    tone = tone || TONES[0];
    var hatch = '';
    for (var i = -h; i < w; i += 16) {
      hatch += '<path d="M' + i + ' 0L' + (i + h) + ' ' + h + '"/>';
    }
    var min = Math.min(w, h);
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
      '<rect width="' + w + '" height="' + h + '" fill="' + tone.bg + '"/>' +
      '<g stroke="' + tone.fg + '" stroke-width="1" opacity=".13" fill="none">' + hatch + '</g>' +
      '<rect x="1" y="1" width="' + (w - 2) + '" height="' + (h - 2) + '" fill="none" stroke="' + tone.fg + '" stroke-width="2"/>' +
      '<rect x="1" y="1" width="' + Math.round(w * 0.46) + '" height="' + Math.round(h * 0.12) + '" fill="' + tone.ac + '"/>' +
      '<text x="' + Math.round(w / 2) + '" y="' + Math.round(h * 0.55) + '" text-anchor="middle" ' +
      'font-family="Georgia,\'Times New Roman\',serif" font-size="' + Math.round(min * 0.24) + '" fill="' + tone.fg + '">' +
      esc(text) + '</text>' +
      '<text x="' + Math.round(w / 2) + '" y="' + Math.round(h * 0.7) + '" text-anchor="middle" ' +
      'font-family="Consolas,\'Courier New\',monospace" font-size="' + Math.round(min * 0.075) + '" fill="' + tone.fg + '" opacity=".55">' +
      esc(sub || 'PLACEHOLDER') + '</text>' +
      '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function cover(seed, no) { return ph(400, 600, no, TONES[seed % TONES.length], 'COVER'); }
  function still(seed, no, k) { return ph(1280, 720, no + ' · ' + k, TONES[(seed + k) % TONES.length], 'STILL'); }
  function avatar(seed, k) { return ph(160, 160, '', TONES[(seed + k) % TONES.length], ''); }

  var CATEGORIES = ['动画下载', '原画设定', '本季度番剧', '重要事件'];

  var MAGNET_STUB = 'magnet:?xt=urn:btih:0000000000000000000000000000000000000000&dn=placeholder';
  var NET_STUB = 'https://xdzf.example/s/placeholder';

  function magnets(n, label) {
    var out = [];
    for (var i = 1; i <= n; i++) {
      out.push({
        label: (label || '整季') + (n > 1 ? ' · 资源 ' + i : ''),
        uri: MAGNET_STUB,
        tag: i === 1 ? '做种' : '',
        note: i === 1 ? '占位条目，无真实文件' : ''
      });
    }
    return out;
  }

  function nets(list) {
    return list.map(function (n) {
      return { name: n[0], url: NET_STUB, code: '0000' };
    });
  }

  function episodes(count, title) {
    var out = [];
    for (var i = 1; i <= count; i++) {
      var no = i < 10 ? '0' + i : '' + i;
      out.push({
        no: no,
        label: '第 ' + no + ' 话',
        magnet: MAGNET_STUB,
        lines: ['', '', ''],
        // 三条线路分别用 mp4 / mkv / m3u8，好让播放器三条解码路线（原生 / WASM / HLS）都能走到
        exts: ['mp4', 'mkv', 'm3u8']
      });
    }
    return out;
  }

  function staff(list) { return list.map(function (s) { return { role: s[0], who: s[1] }; }); }
  function cast(list) { return list.map(function (c) { return { kind: c[0], char: c[1], cv: c[2] }; }); }

  var ENTRIES = [
    {
      id: 1001,
      title: '星屑の観測者 BDRIP 1920x1080 10bit FLAC',
      listName: '星屑的观测者',
      original: '星屑の観測者',
      romaji: 'Hoshikuzu no Kansokusha',
      aliases: '星屑观测者, Stardust Observer',
      zh: '星屑的观测者',
      platform: 'TV',
      season: 1,
      year: 2024,
      eps: 12,
      version: ['BDRIP', '1920x1080', '10bit', 'FLAC', '12话'],
      category: '动画下载',
      score: '8.4',
      rank: 512,
      sourceId: '000001',
      sourceUrl: 'https://xdzf.example/source/000001',
      pin: '占位条目：链接与文件均为演示数据。',
      summary: '占位简介。高中天文部的四名成员在山顶观测站记录流星雨时，发现其中一颗流星的轨道并非自然形成，由此展开的一段关于「观测」与「记录」的故事。',
      synopsis: '占位剧情简介。故事以天文部的日常观测为主线，每一话围绕一次观测记录展开；整体节奏偏慢，演出以静物与夜空镜头居多。',
      staff: staff([['原作', '占位作者甲'], ['导演', '占位导演乙'], ['系列构成', '占位构成丙'], ['角色设计', '占位设计丁'], ['音乐', '占位作曲戊'], ['动画制作', '占位工作室']]),
      cast: cast([['主演', '占位角色 · 朔', '占位声优 A'], ['主演', '占位角色 · 澄', '占位声优 B'], ['配角', '占位角色 · 导师', '占位声优 C'], ['配角', '占位角色 · 前辈', '占位声优 D'], ['背景', '占位角色 · 站长', '占位声优 E']]),
      magnets: magnets(2, '整季'),
      nets: nets([['百度盘', ''], ['阿里云盘', '']]),
      episodes: episodes(12),
      tags: ['占位', '天文', '日常'],
      updated: '2026-11-28'
    },
    {
      id: 1002,
      title: '潮騒と紙飛行機 BDRIP 1920x1080 10bit',
      listName: '潮声与纸飞机',
      original: '潮騒と紙飛行機',
      romaji: 'Shiosai to Kamihikouki',
      aliases: '潮声纸飞机, Tide and Paper Planes',
      zh: '潮声与纸飞机',
      platform: 'TV',
      season: 1,
      year: 2023,
      eps: 24,
      version: ['BDRIP', '1920x1080', '10bit', '24话'],
      category: '动画下载',
      score: '8.1',
      rank: 874,
      sourceId: '000002',
      sourceUrl: 'https://xdzf.example/source/000002',
      pin: '',
      summary: '占位简介。海边小镇的初中生们用纸飞机把愿望投进潮水里，十年后有人回到镇上，寻找当年那架没有落下的纸飞机。',
      synopsis: '占位剧情简介。全 24 话，分前后两章；前章是日常，后章转入十年后的视角。',
      staff: staff([['原作', '占位作者己'], ['导演', '占位导演庚'], ['系列构成', '占位构成辛'], ['角色设计', '占位设计壬'], ['音乐', '占位作曲癸'], ['动画制作', '占位工作室']]),
      cast: cast([['主演', '占位角色 · 汐', '占位声优 F'], ['主演', '占位角色 · 航', '占位声优 G'], ['配角', '占位角色 · 祖母', '占位声优 H'], ['配角', '占位角色 · 店主', '占位声优 I']]),
      magnets: magnets(1, '整季'),
      nets: nets([['百度盘', '']]),
      episodes: episodes(24),
      tags: ['占位', '海边', '日常'],
      updated: '2026-11-20'
    },
    {
      id: 1003,
      title: '第七機巧都市 BDRIP 1920x1080 10bit',
      listName: '第七机巧都市',
      original: '第七機巧都市',
      romaji: 'Dai Nana Kikou Toshi',
      aliases: '第七机巧都市, The Seventh Clockwork City',
      zh: '第七机巧都市',
      platform: 'TV',
      season: 1,
      year: 2022,
      eps: 12,
      version: ['BDRIP', '1920x1080', '10bit', '12话'],
      category: '动画下载',
      score: '7.9',
      rank: 1203,
      sourceId: '000003',
      sourceUrl: 'https://xdzf.example/source/000003',
      pin: '',
      summary: '占位简介。蒸汽与齿轮驱动的都市里，修理铺的少年接到一份订单：修好一台据说能记住主人声音的自动人偶。',
      synopsis: '占位剧情简介。单元剧结构，每两话处理一台机巧；主线在最后三话收束。',
      staff: staff([['原作', '占位作者甲'], ['导演', '占位导演乙'], ['机械设定', '占位设定丙'], ['角色设计', '占位设计丁'], ['音乐', '占位作曲戊']]),
      cast: cast([['主演', '占位角色 · 修', '占位声优 J'], ['主演', '占位角色 · 人偶', '占位声优 K'], ['配角', '占位角色 · 师傅', '占位声优 L']]),
      magnets: magnets(2, '整季'),
      nets: nets([['百度盘', ''], ['阿里云盘', '']]),
      episodes: episodes(12),
      tags: ['占位', '蒸汽', '单元剧'],
      updated: '2026-10-30'
    },
    {
      id: 1004,
      title: '夏色エコー 2026 新番 WEB 1080p',
      listName: '夏色回声',
      original: '夏色エコー',
      romaji: 'Natsuiro Echo',
      aliases: '夏色回声, Summer Colored Echo',
      zh: '夏色回声',
      platform: 'TV',
      season: 1,
      year: 2026,
      eps: 12,
      version: ['WEB', '1080p', '12话', '更新中'],
      category: '本季度番剧',
      score: '—',
      rank: 0,
      sourceId: '000004',
      sourceUrl: 'https://xdzf.example/source/000004',
      pin: '占位条目：本条目用于演示「本季度番剧」分类的展示效果。',
      summary: '占位简介。广播社的三人在暑假前最后一次播音后，决定把整个夏天的声音录进一盘磁带。',
      synopsis: '占位剧情简介。更新中条目，仅用于演示。',
      staff: staff([['原作', '占位作者己'], ['导演', '占位导演庚'], ['音乐', '占位作曲癸']]),
      cast: cast([['主演', '占位角色 · 响', '占位声优 M'], ['主演', '占位角色 · 夏', '占位声优 N']]),
      magnets: magnets(1, '已更新'),
      nets: nets([]),
      episodes: episodes(6),
      tags: ['占位', '新番', '广播'],
      updated: '2026-12-08'
    },
    {
      id: 1005,
      title: '白鴉紀行 BDRIP 1920x1080 10bit',
      listName: '白鸦纪行',
      original: '白鴉紀行',
      romaji: 'Hakua Kikou',
      aliases: '白鸦纪行, White Crow Travels',
      zh: '白鸦纪行',
      platform: 'TV',
      season: 1,
      year: 2026,
      eps: 13,
      version: ['BDRIP', '1920x1080', '10bit', '13话'],
      category: '本季度番剧',
      score: '8.0',
      rank: 965,
      sourceId: '000005',
      sourceUrl: 'https://xdzf.example/source/000005',
      pin: '',
      summary: '占位简介。一只白鸦带着旅人穿过三片大陆，沿途每座城都有一则关于「归来」的传说。',
      synopsis: '占位剧情简介。公路片结构，13 话，每话一座城。',
      staff: staff([['原作', '占位作者甲'], ['导演', '占位导演乙'], ['美术', '占位美术丙'], ['音乐', '占位作曲戊']]),
      cast: cast([['主演', '占位角色 · 旅人', '占位声优 O'], ['配角', '占位角色 · 守城人', '占位声优 P']]),
      magnets: magnets(1, '整季'),
      nets: nets([['阿里云盘', '']]),
      episodes: episodes(13),
      tags: ['占位', '公路', '新番'],
      updated: '2026-12-05'
    },
    {
      id: 1006,
      title: '機械庭園の昼寝 BDRIP 1920x1080 10bit',
      listName: '机械庭园的午睡',
      original: '機械庭園の昼寝',
      romaji: 'Kikai Teien no Hirune',
      aliases: '机械庭园午睡, Nap in the Mechanical Garden',
      zh: '机械庭园的午睡',
      platform: 'TV',
      season: 1,
      year: 2021,
      eps: 12,
      version: ['BDRIP', '1920x1080', '10bit', '12话', '特典'],
      category: '动画下载',
      score: '7.7',
      rank: 1520,
      sourceId: '000006',
      sourceUrl: 'https://xdzf.example/source/000006',
      pin: '',
      summary: '占位简介。废弃温室里的园丁机器人每天中午准时午睡，直到一位植物学家带着一株不肯开花的幼苗住进来。',
      synopsis: '占位剧情简介。含两话特典。',
      staff: staff([['原作', '占位作者己'], ['导演', '占位导演庚'], ['角色设计', '占位设计壬']]),
      cast: cast([['主演', '占位角色 · 园丁', '占位声优 Q'], ['主演', '占位角色 · 学者', '占位声优 R']]),
      magnets: magnets(2, '整季'),
      nets: nets([['百度盘', '']]),
      episodes: episodes(12),
      tags: ['占位', '治愈', '特典'],
      updated: '2026-09-18'
    },
    {
      id: 1007,
      title: '深層シグナル 剧场版 BDRIP 1920x1080 10bit',
      listName: '深层信号 剧场版',
      original: '深層シグナル',
      romaji: 'Shinsou Signal',
      aliases: '深层信号, Deep Signal',
      zh: '深层信号',
      platform: '剧场版',
      season: 0,
      year: 2023,
      eps: 1,
      version: ['BDRIP', '1920x1080', '10bit', '剧场版'],
      category: '重要事件',
      score: '7.5',
      rank: 2104,
      sourceId: '000007',
      sourceUrl: 'https://xdzf.example/source/000007',
      pin: '',
      summary: '占位简介。深海探测站收到一段来自海床以下的重复信号，值守员用了四十天确认那不是回声。',
      synopsis: '占位剧情简介。剧场版，单话；本条目同时用于演示「重要事件」分类。',
      staff: staff([['原作', '占位作者甲'], ['导演', '占位导演乙'], ['音乐', '占位作曲戊']]),
      cast: cast([['主演', '占位角色 · 值守员', '占位声优 S'], ['配角', '占位角色 · 指挥官', '占位声优 T']]),
      magnets: magnets(1, '正片'),
      nets: nets([['百度盘', ''], ['阿里云盘', '']]),
      episodes: episodes(1),
      tags: ['占位', '剧场版', '事件'],
      updated: '2026-08-11'
    },
    {
      id: 1008,
      title: '雨巷灯影 原画设定集 扫描版',
      listName: '雨巷灯影 · 原画设定',
      original: '雨巷灯影',
      romaji: 'Amekou Touei',
      aliases: '雨巷灯影 设定集',
      zh: '雨巷灯影',
      platform: '设定集',
      season: 0,
      year: 2025,
      eps: 0,
      version: ['原画', '设定', '扫描版'],
      category: '原画设定',
      score: '—',
      rank: 0,
      sourceId: '000008',
      sourceUrl: 'https://xdzf.example/source/000008',
      pin: '',
      summary: '占位简介。收录角色设定稿、背景美术与分镜示例的设定集条目，用于演示「原画设定」分类。',
      synopsis: '',
      staff: staff([['原画', '占位画师甲'], ['美术', '占位美术丙'], ['监修', '占位监修丁']]),
      cast: cast([]),
      magnets: magnets(1, '设定集'),
      nets: nets([['百度盘', '']]),
      episodes: [],
      tags: ['占位', '设定', '原画'],
      updated: '2026-07-02'
    },
    {
      id: 1009,
      title: '月面郵便 BDRIP 1920x1080 10bit',
      listName: '月面邮差',
      original: '月面郵便',
      romaji: 'Getsumen Yuubin',
      aliases: '月面邮差, Lunar Mail',
      zh: '月面邮差',
      platform: 'TV',
      season: 1,
      year: 2020,
      eps: 26,
      version: ['BDRIP', '1920x1080', '10bit', '26话'],
      category: '动画下载',
      score: '8.2',
      rank: 730,
      sourceId: '000009',
      sourceUrl: 'https://xdzf.example/source/000009',
      pin: '',
      summary: '占位简介。月球居住区的邮差每天往返于六个舱段之间，把迟到了二十年的信送到收件人手里。',
      synopsis: '占位剧情简介。全 26 话，含一话总集篇。',
      staff: staff([['原作', '占位作者己'], ['导演', '占位导演庚'], ['系列构成', '占位构成辛'], ['音乐', '占位作曲癸']]),
      cast: cast([['主演', '占位角色 · 邮差', '占位声优 U'], ['配角', '占位角色 · 站长', '占位声优 V'], ['配角', '占位角色 · 收件人', '占位声优 W']]),
      magnets: magnets(2, '整季'),
      nets: nets([['百度盘', ''], ['阿里云盘', '']]),
      episodes: episodes(26),
      tags: ['占位', '科幻', '日常'],
      updated: '2026-06-14'
    },
    {
      id: 1010,
      title: '霜の刃 劇場版 BDRIP 1920x1080 10bit',
      listName: '霜之刃 剧场版',
      original: '霜の刃',
      romaji: 'Shimo no Yaiba',
      aliases: '霜之刃, Frost Blade',
      zh: '霜之刃',
      platform: '剧场版',
      season: 0,
      year: 2024,
      eps: 1,
      version: ['BDRIP', '1920x1080', '10bit', '剧场版', '特典'],
      category: '动画下载',
      score: '7.8',
      rank: 1388,
      sourceId: '000010',
      sourceUrl: 'https://xdzf.example/source/000010',
      pin: '',
      summary: '占位简介。剧场版条目，用于演示「剧场版」在列表与详情页的展示差异。',
      synopsis: '占位剧情简介。含片尾特典。',
      staff: staff([['原作', '占位作者甲'], ['导演', '占位导演乙'], ['动作作画', '占位作画丙']]),
      cast: cast([['主演', '占位角色 · 刃', '占位声优 X'], ['配角', '占位角色 · 师', '占位声优 Y']]),
      magnets: magnets(1, '正片'),
      nets: nets([['百度盘', '']]),
      episodes: episodes(1),
      tags: ['占位', '剧场版'],
      updated: '2026-05-22'
    },
    {
      id: 1011,
      title: '压制笔记 · x265 10bit 常用参数整理',
      listName: '压制笔记',
      original: 'x265 10bit パラメータメモ',
      romaji: 'x265 10bit Parameter Memo',
      aliases: '压制笔记, 编码参数',
      zh: '压制笔记',
      platform: '笔记',
      season: 0,
      year: 2025,
      eps: 0,
      version: ['笔记', 'x265', '10bit'],
      category: '重要事件',
      score: '—',
      rank: 0,
      sourceId: '000011',
      sourceUrl: 'https://xdzf.example/source/000011',
      pin: '占位条目：本条目只有文字说明，没有下载链接。',
      summary: '占位简介。整理压制 BDrip 时常用的 x265 参数与取舍，供「重要事件」分类演示使用。',
      synopsis: '占位内容。此条目不挂任何下载链接，详情页应显示「这条档案还没有挂上下载链接」的占位状态。',
      staff: staff([['整理', '占位收录者']]),
      cast: cast([]),
      magnets: [],
      nets: [],
      episodes: [],
      tags: ['占位', 'x265', '笔记'],
      updated: '2026-04-09'
    },
    {
      id: 1012,
      title: '新番速览 2026 冬 · 片单整理',
      listName: '新番速览 2026 冬',
      original: '2026 冬アニメ一覧',
      romaji: '2026 Winter Anime Ichiran',
      aliases: '新番速览, 2026 冬季番',
      zh: '新番速览 2026 冬',
      platform: '片单',
      season: 0,
      year: 2026,
      eps: 0,
      version: ['片单', '整理中'],
      category: '本季度番剧',
      score: '—',
      rank: 0,
      sourceId: '000012',
      sourceUrl: 'https://xdzf.example/source/000012',
      pin: '',
      summary: '占位简介。冬季番片单整理条目，用于演示「条目无下载链接」时的详情页状态。',
      synopsis: '',
      staff: staff([['整理', '占位收录者']]),
      cast: cast([]),
      magnets: [],
      nets: [],
      episodes: [],
      tags: ['占位', '片单'],
      updated: '2026-12-01'
    }
  ];

  var GUESTBOOK = [
    {
      id: 1,
      name: '占位访客甲',
      text: '占位留言。想看《星屑的观测者》的 10bit 版本，麻烦站长补一下。',
      at: '2026-12-06 21:14',
      reply: { text: '占位回复：已登记，等片源到位就补。', at: '2026-12-07 09:02' }
    },
    {
      id: 2,
      name: '占位访客乙',
      text: '占位留言。分话资源里第 07 话的线路二好像打不开。',
      at: '2026-12-03 13:40',
      reply: null
    },
    {
      id: 3,
      name: '',
      text: '占位留言。分类里「原画设定」那个条目能不能再加一份背景美术？',
      at: '2026-11-29 08:26',
      reply: null
    }
  ];

  var NOTICE = {
    title: '片源与画质',
    body: [
      '站内片源由站长逐条登记：版本、码率、磁力与网盘链接按实际收录的文件填写，在线播放直接读取本地媒体文件，不做二次转码。',
      '播放地址由服务端签发短签，15 分钟失效；磁力与网盘链接默认折叠，需要时点一次单独取。'
    ]
  };

  global.FC_DATA = {
    categories: CATEGORIES,
    entries: ENTRIES,
    guestbook: GUESTBOOK,
    notice: NOTICE,
    cover: cover,
    still: still,
    avatar: avatar,
    reload: reload
  };

  // 服务器数据覆盖层：拉取 /api/posts 后按 id 合并进 FC_DATA.entries，
  // 服务端条目优先（占位条目同 id 被覆盖，新条目 id>=2001 追加）。
  function reload() {
    return fetch('/api/posts?limit=500', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !j.items || !j.items.length) return FC_DATA;
        var server = {};
        j.items.forEach(function (p) { server[p.id] = p; });
        var merged = [];
        var seen = {};
        ENTRIES.forEach(function (e) {
          if (server[e.id]) { merged.push(server[e.id]); seen[e.id] = 1; }
          else merged.push(e);
        });
        j.items.forEach(function (p) { if (!seen[p.id]) merged.push(p); });
        merged.sort(function (a, b) { return b.id - a.id; });
        FC_DATA.entries = merged;
        return FC_DATA;
      })
      .catch(function () { return FC_DATA; })
      .then(function (d) {
        try { window.dispatchEvent(new CustomEvent('fc-data-ready')); } catch (err) {}
        return d;
      });
  }

  reload();
})(window);
