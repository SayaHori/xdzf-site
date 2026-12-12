#!/usr/bin/env python3
"""心动之番 · 站点后端：静态站点 + 播放接口（只用标准库）。"""
import difflib
import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import threading
import time
import urllib.error
import urllib.request
from email.utils import formatdate
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

ROOT = Path(__file__).resolve().parent
MEDIA = Path(os.environ.get('FC_CONTENT', ROOT / 'content')).resolve() / 'media'
HOST = os.environ.get('FC_HOST', '127.0.0.1')
PORT = int(os.environ.get('FC_PORT', '8080'))
SECRET = (os.environ.get('FC_SECRET') or secrets.token_hex(32)).encode()
TOKEN_TTL = int(os.environ.get('FC_TOKEN_TTL', '900'))
DIRECT_TTL = int(os.environ.get('FC_DIRECT_TTL', '900'))
VERBOSE = os.environ.get('FC_VERBOSE') == '1'
COOKIE = 'fc_play'

# ---- 录入后台 / 数据存储 / 媒体代取（补齐部分） ----
DATA_DIR = Path(os.environ.get('FC_DATA', ROOT / 'data'))
FETCHED = MEDIA.parent / 'fetched'
ADMIN_COOKIE = 'fc_admin'
ADMIN_TTL = 12 * 3600
ADMIN_PASSWORD = os.environ.get('FC_ADMIN_PASSWORD', 'xdzf-admin')
BODY_CAP = 32 * 1024 * 1024
FETCH_SIZE_CAP = 64 * 1024 * 1024
FETCH_URL_CAP = 10
INT_FIELDS = ('season', 'year', 'eps', 'rank')
LIST_FIELDS = ('version', 'tags', 'staff', 'cast', 'magnets', 'nets', 'episodes', 'stills')
STR_FIELDS = ('title', 'listName', 'original', 'romaji', 'aliases', 'zh', 'platform', 'score',
              'sourceId', 'sourceUrl', 'pin', 'summary', 'synopsis', 'updated',
              'category', 'cover', 'backdrop')
POST_FIELDS = STR_FIELDS + INT_FIELDS + LIST_FIELDS
RE_FILE_NAME = re.compile(r'^[0-9a-f]{1,32}\.[a-z0-9]{1,8}$')
_LOCK = threading.Lock()
_RATE = {}

# 只放行站点自身用到的目录，server.py 与 content/ 不对外
STATIC_ALLOW = ('index.html', 'assets', 'app', 'bn')
VIDEO_EXT = ('.mp4', '.mkv', '.m4v', '.webm', '.mov', '.ts')
SUB_EXT = ('.ass', '.ssa')
MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.otf': 'font/otf',
    '.ttf': 'font/ttf',
    '.wasm': 'application/wasm',
    '.mp4': 'video/mp4',
    '.mkv': 'video/x-matroska',
    '.m4v': 'video/x-m4v',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.ts': 'video/mp2t',
    '.m3u8': 'application/vnd.apple.mpegurl',
    '.ass': 'text/plain; charset=utf-8',
    '.ssa': 'text/plain; charset=utf-8',
    '.vtt': 'text/vtt; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
}

RE_N = re.compile(r'^\d{1,10}$')
RE_I = re.compile(r'^\d{1,3}$')
RE_LINE = re.compile(r'^[1-9]$')
RE_SEG = re.compile(r'^[^\x00-\x1f\\/:*?"<>|]{1,200}$')
RE_LEGACY = re.compile(r'^/(?:139|wo|189)/(?:[^/\\]{1,200}/)*[^/\\]{1,200}$')
RE_URI_ATTR = re.compile(r'URI="([^"]*)"')
CHUNK = 65536


def sign(msg):
    return hmac.new(SECRET, msg.encode('utf-8'), hashlib.sha256).hexdigest()[:32]


def signed_url(rel):
    exp = int(time.time()) + DIRECT_TTL
    return '/dl/' + quote(rel) + '?e=%d&s=%s' % (exp, sign(rel + '\n' + str(exp)))


def verify_signed(rel, exp, s):
    try:
        e = int(exp)
    except (TypeError, ValueError):
        return False
    if e < time.time():
        return False
    return hmac.compare_digest(sign(rel + '\n' + str(e)), s or '')


def make_token(n, i):
    exp = int(time.time()) + TOKEN_TTL
    body = '%s:%s:%d' % (n, i, exp)
    return body + '.' + sign('t\n' + body)


def check_token(value, n, i):
    body, _, s = (value or '').rpartition('.')
    if not body or not hmac.compare_digest(sign('t\n' + body), s):
        return False
    parts = body.split(':')
    if len(parts) != 3 or parts[0] != n or parts[1] != i:
        return False
    try:
        return int(parts[2]) > time.time()
    except ValueError:
        return False


def resolve_under(base, parts):
    if not parts:
        return None
    for p in parts:
        if p in ('', '.', '..') or not RE_SEG.match(p):
            return None
    try:
        rp = base.joinpath(*parts).resolve()
    except OSError:
        return None
    return rp if base in rp.parents else None


def ep_dir(n):
    return MEDIA / n


def find_video(n, i, line):
    d = ep_dir(n)
    for ext in VIDEO_EXT:
        p = d / ('%s.%s%s' % (i, line, ext))
        if p.is_file():
            return p
    return None


def find_hls(n, i):
    d = ep_dir(n)
    p = d / ('%s.m3u8' % i)
    if p.is_file():
        return p
    try:
        for f in sorted(d.glob('%s.*.m3u8' % i)):
            if f.is_file():
                return f
    except OSError:
        pass
    return None


def find_sub(n, i, line):
    d = ep_dir(n)
    for base in ('%s.%s' % (i, line), i):
        for ext in SUB_EXT:
            p = d / (base + ext)
            if p.is_file():
                return p
    return None


def find_vtt(n, i, line):
    d = ep_dir(n)
    for base in ('%s.%s' % (i, line), i):
        p = d / (base + '.vtt')
        if p.is_file():
            return p
    return None


def sibling_sub(fp):
    for ext in SUB_EXT:
        p = fp.with_suffix(ext)
        if p.is_file():
            return p
    return None


# ---- 人物头像：条目里没登记就上 AniList 抓，抓到的图落进 fetched/ ----
ANILIST_URL = 'https://graphql.anilist.co'
AVATAR_SIZE_CAP = 4 * 1024 * 1024
AVATAR_EXT = ('png', 'jpg', 'jpeg', 'webp', 'gif')
_AV_MEDIA = {}   # 作品键 -> 角色/声优列表，一次查询全页复用
_AV_MISS = set()  # 确认抓不到的键，避免反复打外网
_AV_LOCK = threading.Lock()

_AV_MEDIA_Q = '''query ($id: Int, $s: String) {
  Media(id: $id, search: $s, type: ANIME) {
    characters(perPage: 50, sort: [ROLE, RELEVANCE]) {
      edges {
        node { id name { full native alternative } image { large } }
        voiceActors(language: JAPANESE) { id name { full native } image { large } }
      }
    }
  }
}'''
_AV_ONE_Q = {
    'char': 'query ($s: String) { Character(search: $s) { image { large } } }',
    'cv': 'query ($s: String) { Staff(search: $s) { image { large } } }',
}

# 站内登记的是简体中文，AniList 用日文原名；匹配前先把这批字归一
_KANJI = str.maketrans({
    '鸟': '鳥', '鸣': '鳴', '鸡': '鶏', '鹅': '鵝', '鹰': '鷹', '鸽': '鴿', '鸿': '鴻', '鹤': '鶴',
    '绽': '綻', '织': '織', '线': '線', '练': '練', '细': '細', '绍': '紹', '继': '継', '续': '続',
    '绪': '緒', '缘': '縁', '绿': '緑', '红': '紅', '纲': '綱', '纳': '納', '纵': '縦', '纷': '紛',
    '纸': '紙', '纹': '紋', '纺': '紡', '组': '組', '终': '終', '经': '経', '绘': '絵', '给': '給',
    '络': '絡', '绝': '絶', '统': '統', '绩': '績', '绳': '縄', '维': '維', '绵': '綿', '缓': '緩',
    '编': '編', '缩': '縮', '网': '網', '罗': '羅', '罚': '罰', '罢': '罷', '义': '義', '习': '習',
    '乡': '郷', '书': '書', '买': '買', '赞': '賛', '赠': '贈', '贤': '賢', '质': '質', '购': '購',
    '贵': '貴', '贺': '賀', '资': '資', '赖': '頼', '赛': '賽', '趋': '趨', '跃': '躍', '车': '車',
    '软': '軟', '轻': '軽', '载': '載', '较': '較', '辉': '輝', '输': '輸', '辩': '弁', '达': '達',
    '迁': '遷', '过': '過', '运': '運', '还': '還', '进': '進', '远': '遠', '违': '違', '连': '連',
    '迟': '遅', '选': '選', '逊': '遜', '递': '逓', '遗': '遺', '邮': '郵', '郑': '鄭', '邻': '隣',
    '酱': '醤', '释': '釈', '针': '針', '钉': '釘', '钓': '釣', '钟': '鐘', '钢': '鋼', '钥': '鍵',
    '钦': '欽', '铃': '鈴', '铁': '鉄', '铅': '鉛', '铜': '銅', '银': '銀', '铺': '舗', '锁': '鎖',
    '锅': '鍋', '锋': '鋒', '错': '錯', '锡': '錫', '镇': '鎮', '镜': '鏡', '长': '長', '门': '門',
    '闪': '閃', '闭': '閉', '问': '問', '闲': '閑', '间': '間', '闷': '悶', '闹': '鬧', '闻': '聞',
    '阀': '閥', '阁': '閣', '阅': '閲', '队': '隊', '阳': '陽', '阴': '陰', '阵': '陣', '际': '際',
    '陆': '陸', '陈': '陳', '陕': '陝', '险': '険', '隐': '隠', '隶': '隷', '难': '難', '雾': '霧',
    '韦': '韋', '韩': '韓', '韵': '韻', '页': '頁', '顶': '頂', '项': '項', '顺': '順', '须': '須',
    '顽': '頑', '顾': '顧', '顿': '頓', '颁': '頒', '颂': '頌', '预': '預', '领': '領', '颇': '頗',
    '颗': '顆', '题': '題', '颜': '顔', '额': '額', '风': '風', '飞': '飛', '饥': '飢', '饭': '飯',
    '饮': '飲', '饰': '飾', '饱': '飽', '饲': '飼', '饶': '饒', '饼': '餅', '馆': '館', '马': '馬',
    '驰': '馳', '驱': '駆', '驳': '駁', '驴': '驢', '驶': '駛', '驻': '駐', '驾': '駕', '验': '験',
    '骑': '騎', '骗': '騙', '骤': '驟', '鱼': '魚', '鲁': '魯', '鲜': '鮮', '齿': '歯', '龄': '齢',
    '龙': '竜', '龟': '亀', '冢': '塚', '樱': '桜', '滨': '浜', '边': '辺', '齐': '斉', '国': '國',
    '学': '學', '园': '園', '濑': '瀬', '伟': '偉', '传': '伝', '优': '優', '儿': '児', '兰': '蘭',
    '关': '関', '兴': '興', '军': '軍', '农': '農', '冲': '沖', '决': '決', '况': '況', '冻': '凍',
    '净': '浄', '凉': '涼', '减': '減', '凤': '鳳', '凭': '憑', '凯': '凱', '击': '撃', '剑': '剣',
    '剧': '劇', '劳': '労', '势': '勢', '勋': '勲', '动': '動', '务': '務', '胜': '勝', '华': '華',
    '协': '協', '单': '単', '卖': '売', '卫': '衛', '厅': '庁', '历': '歴', '压': '圧', '厌': '厭',
    '县': '県', '变': '変', '叹': '嘆', '员': '員', '咏': '詠', '响': '響', '唤': '喚', '喷': '噴',
    '严': '厳', '丧': '喪', '场': '場', '块': '塊', '坚': '堅', '坛': '壇', '垒': '塁', '壮': '壯',
    '壳': '殻', '处': '処', '备': '備', '复': '復', '头': '頭', '夹': '挟', '夺': '奪', '奋': '奮',
    '奖': '奨', '妆': '粧', '妇': '婦', '姊': '姉', '娱': '娯', '孙': '孫', '宁': '寧', '审': '審',
    '宪': '憲', '宫': '宮', '宽': '寛', '宾': '賓', '对': '対', '寻': '尋', '导': '導', '尔': '爾',
    '尘': '塵', '尝': '嘗', '层': '層', '岁': '歳', '岛': '島', '岭': '嶺', '币': '幣', '帅': '帥',
    '师': '師', '帐': '帳', '带': '帯', '广': '広', '庄': '荘', '庆': '慶', '库': '庫', '应': '応',
    '庙': '廟', '废': '廃', '开': '開', '异': '異', '弃': '棄', '张': '張', '弹': '弾', '强': '強',
    '归': '帰', '录': '録', '彻': '徹', '德': '徳', '忆': '憶', '忧': '憂', '怀': '懐', '态': '態',
    '总': '総', '恼': '悩', '恶': '悪', '惊': '驚', '愿': '願', '战': '戦', '戏': '戯', '户': '戸',
    '扩': '拡', '扫': '掃', '扬': '揚', '拥': '擁', '择': '択', '挂': '掛', '挥': '揮', '损': '損',
    '换': '換', '摇': '揺', '搜': '捜', '摄': '摂', '敌': '敵', '斩': '斬', '无': '無', '时': '時',
    '显': '顕', '晓': '暁', '术': '術', '机': '機', '杀': '殺', '权': '権', '标': '標', '栈': '桟',
    '栋': '棟', '树': '樹', '样': '様', '桥': '橋', '梦': '夢', '检': '検', '欢': '歓', '气': '気',
    '汇': '彙', '汉': '漢', '汤': '湯', '沟': '溝', '泪': '涙', '泽': '沢', '洁': '潔', '济': '済',
    '测': '測', '浊': '濁', '浓': '濃', '润': '潤', '涩': '渋', '渊': '淵', '渐': '漸', '渔': '漁',
    '满': '満', '灭': '滅', '灵': '霊', '灾': '災', '烧': '焼', '烟': '煙', '热': '熱', '爱': '愛',
    '狮': '獅', '环': '環', '现': '現', '产': '産', '疗': '療', '盐': '塩', '监': '監', '盖': '蓋',
    '盘': '盤', '矿': '鉱', '确': '確', '祸': '禍', '离': '離', '种': '種', '积': '積', '稳': '穏',
    '稻': '稲', '穷': '窮', '竖': '竪', '竞': '競', '笔': '筆', '笼': '籠', '简': '簡', '类': '類',
    '粮': '糧', '紧': '緊', '纠': '糾', '纤': '繊', '约': '約', '级': '級', '纪': '紀', '纯': '純',
    '实': '実', '俩': '倆', '杰': '傑', '凛': '凜', '剑': '剣', '卫': '衛', '叶': '葉', '圣': '聖',
    '亚': '亜', '爱': '愛', '欧': '欧', '贝': '貝', '贞': '貞', '银': '銀', '刘': '劉', '则': '則',
    '刚': '剛', '创': '創', '力': '力', '办': '辦', '务': '務', '医': '醫', '华': '華', '卫': '衛',
})


def ext_from(path, ctype):
    m = re.search(r'\.([a-z0-9]{1,8})(?:[?#]|$)', (path or '').lower())
    if m:
        return m.group(1)
    return {'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
            'video/mp4': 'mp4', 'video/x-matroska': 'mkv', 'video/webm': 'webm',
            'application/vnd.apple.mpegurl': 'm3u8', 'text/plain': 'ass'
            }.get((ctype or '').split(';')[0].strip().lower(), 'bin')


def _norm_name(s):
    return re.sub(r'[\s\u3000・·‧]', '', str(s or '')).translate(_KANJI)


def _sim(a, b):
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    return difflib.SequenceMatcher(None, a, b).ratio()


def _anilist(query, variables):
    body = json.dumps({'query': query, 'variables': variables}).encode('utf-8')
    req = urllib.request.Request(ANILIST_URL, data=body, headers={
        'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0'})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read().decode('utf-8') or '{}')
    except Exception:
        return {}   # 查不到时 AniList 回 404 + errors，一并当作没有


def _http_bytes(url):
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=20) as r:
            ctype = r.headers.get('Content-Type', '')
            data = r.read(AVATAR_SIZE_CAP + 1)
        if not data or len(data) > AVATAR_SIZE_CAP:
            return None, ''
        return data, ctype
    except Exception:
        return None, ''


def _media_edges(post):
    """按 AniList id → 原名 → 罗马字 → 标题 找作品，返回 (作品键, 角色/声优列表)。"""
    cands = []
    sid = str(post.get('sourceId') or '')
    if sid.isdigit() and 'anilist' in str(post.get('sourceUrl') or '').lower():
        cands.append(('id', int(sid)))
    for f in ('original', 'romaji', 'title', 'zh'):
        v = str(post.get(f) or '').strip()
        if v:
            cands.append(('s', v))
    for kind, val in cands:
        mkey = '%s:%s' % (kind, val)
        with _AV_LOCK:
            if mkey not in _AV_MEDIA:
                media = (_anilist(_AV_MEDIA_Q, {kind: val}).get('data') or {}).get('Media') or {}
                _AV_MEDIA[mkey] = ((media.get('characters') or {}).get('edges')) or []
        if _AV_MEDIA[mkey]:
            return mkey, _AV_MEDIA[mkey]
    return '', []


def _affix(a, b):
    """名字一个用汉字一个用假名时：返回首尾相接的相同字数（多数是姓氏）。"""
    if not a or not b:
        return 0
    n = min(len(a), len(b))
    i = 0
    while i < n and a[i] == b[i]:
        i += 1
    j = 0
    while j < n - i and a[len(a) - 1 - j] == b[len(b) - 1 - j]:
        j += 1
    return i + j


def _img(n):
    return ((n or {}).get('image') or {}).get('large') or ''


def _ident(n):
    n = n or {}
    return n.get('id') or _img(n) or ((n.get('name') or {}).get('native') or '')


def _edge_rows(edges, item):
    """给作品角色表里的每条边打分：角色名、声优名的相似度与首尾相同字数。"""
    nc, nv = _norm_name(item.get('char')), _norm_name(item.get('cv'))
    rows = []
    for e in edges:
        nm = ((e.get('node') or {}).get('name')) or {}
        names = [_norm_name(x) for x in [nm.get('full'), nm.get('native')] + list(nm.get('alternative') or []) if x]
        cs = max([_sim(nc, x) for x in names] or [0.0])
        ca = max([_affix(nc, x) for x in names] or [0])
        va, vs, vf = None, 0.0, 0
        for a in e.get('voiceActors') or []:
            an = a.get('name') or {}
            vn = [_norm_name(x) for x in (an.get('full'), an.get('native')) if x]
            s = max([_sim(nv, x) for x in vn] or [0.0])
            f = max([_affix(nv, x) for x in vn] or [0])
            if (s, f) > (vs, vf):
                va, vs, vf = a, s, f
        rows.append({'e': e, 'va': va, 'cs': cs, 'ca': ca, 'vs': vs, 'vf': vf})
    return rows


def _find_avatar_url(post, item, who):
    """先在作品的角色表里认人，认不出再按名字单查。返回 (图片地址, 作品键)。"""
    mkey, edges = _media_edges(post)
    rows = _edge_rows(edges, item)
    if who == 'char':
        strong = [r for r in rows if r['cs'] >= 0.85]
        weak = [r for r in rows if r['ca'] >= 2 and (r['vs'] >= 0.85 or r['vf'] >= 2)]
    else:
        strong = [r for r in rows if r['va'] and r['vs'] >= 0.85]
        weak = [r for r in rows if r['va'] and r['vf'] >= 2 and (r['cs'] >= 0.85 or r['ca'] >= 2)]
    if strong:
        r = max(strong, key=lambda r: (r['cs'], r['vs'], r['ca'], r['vf']))
        return _img((r['e'].get('node')) if who == 'char' else r['va']), mkey
    ids = {_ident((r['e'].get('node')) if who == 'char' else r['va']) for r in weak}
    if len(ids) == 1 and '' not in ids:
        return _img((weak[0]['e'].get('node')) if who == 'char' else weak[0]['va']), mkey
    name = str(item.get('char' if who == 'char' else 'cv') or '').strip()
    if not name:
        return '', mkey
    node = (_anilist(_AV_ONE_Q[who], {'s': name}).get('data') or {})
    node = node.get('Character') or node.get('Staff') or {}
    return _img(node), mkey


def _avatar_cached(key):
    stem = hashlib.sha1(key.encode('utf-8')).hexdigest()[:16]
    try:
        for fp in FETCHED.glob(stem + '.*'):
            if fp.is_file():
                return fp
    except OSError:
        pass
    return None


def _avatar_store(key, url):
    data, ctype = _http_bytes(url)
    ext = ext_from(url, ctype)
    if not data or ext not in AVATAR_EXT:
        return None
    fp = FETCHED / ('%s.%s' % (hashlib.sha1(key.encode('utf-8')).hexdigest()[:16], ext))
    try:
        FETCHED.mkdir(parents=True, exist_ok=True)
        fp.write_bytes(data)
    except OSError:
        return None
    return fp


def _avatar_from_url(u):
    if u.startswith('/api/file/'):
        name = u[len('/api/file/'):]
        fp = FETCHED / name
        return fp if RE_FILE_NAME.match(name) and fp.is_file() else None
    if u.startswith(('http://', 'https://')):
        return _avatar_cached('url|' + u) or _avatar_store('url|' + u, u)
    return None


def resolve_avatar(post, item, who):
    """返回 fetched/ 里的头像路径；抓不到返回 None。"""
    explicit = str(item.get('avatar' if who == 'char' else 'cvAvatar') or '').strip()
    if explicit:
        return _avatar_from_url(explicit)
    name = str(item.get('char' if who == 'char' else 'cv') or '').strip()
    if not name:
        return None
    url, mkey = _find_avatar_url(post, item, who)
    key = '%s|%s|%s' % (who, name, mkey)
    hit = _avatar_cached(key)
    if hit:
        return hit
    if key in _AV_MISS:
        return None
    if not url:
        _AV_MISS.add(key)
        return None
    fp = _avatar_store(key, url)
    if not fp:
        _AV_MISS.add(key)
    return fp


def legacy_file(ref):
    if not RE_LEGACY.match(ref):
        return None
    parts = ref.strip('/').split('/')
    rp = resolve_under(MEDIA / 'legacy', parts)
    return rp if rp and rp.is_file() else None


def episode_exists(n, i):
    try:
        for f in ep_dir(n).iterdir():
            if f.name.startswith(i + '.') and f.suffix.lower() in VIDEO_EXT + SUB_EXT + ('.m3u8',):
                return True
    except OSError:
        pass
    return False


def store_path(name):
    return DATA_DIR / (name + '.json')


def load_store(name, default):
    try:
        return json.loads(store_path(name).read_text('utf-8'))
    except (OSError, ValueError):
        return default


def save_store(name, obj):
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = store_path(name).with_suffix('.tmp')
        tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=1), 'utf-8')
        tmp.replace(store_path(name))
        return True
    except OSError:
        return False


def admin_sign(msg):
    return sign('a\n' + msg)


def make_admin_token():
    exp = int(time.time()) + ADMIN_TTL
    return str(exp) + '.' + admin_sign(str(exp))


def check_admin(value):
    body, _, s = (value or '').rpartition('.')
    if not body or not hmac.compare_digest(admin_sign(body), s):
        return False
    try:
        return int(body) > time.time()
    except ValueError:
        return False


def rate_ok(key, limit, window):
    now = time.time()
    with _LOCK:
        hits = [t for t in _RATE.get(key, []) if now - t < window]
        allowed = len(hits) < limit
        if allowed:
            hits.append(now)
        _RATE[key] = hits
        return allowed


def sanitize_post(d, partial=False):
    if not isinstance(d, dict):
        return None
    out = {}
    for k in POST_FIELDS:
        if k not in d:
            continue
        v = d[k]
        if k in INT_FIELDS:
            try:
                v = int(v)
            except (TypeError, ValueError):
                v = 0
            out[k] = max(0, min(v, 100000))
        elif k in LIST_FIELDS:
            if not isinstance(v, list) or len(v) > 500:
                return None
            out[k] = v
        else:
            if v is None:
                v = ''
            if not isinstance(v, str):
                v = str(v)
            if len(v) > 20000:
                return None
            out[k] = v
    if not partial and not out.get('title'):
        return None
    return out


def next_post_id(posts):
    ids = [int(k) for k in posts if str(k).isdigit()]
    return max([2000] + ids) + 1


def parse_range(header, size):
    if not header or not header.startswith('bytes='):
        return None
    spec = header[6:].strip()
    if ',' in spec:
        return None
    a, sep, b = spec.partition('-')
    if not sep:
        return None
    try:
        if a == '':
            n = int(b)
            if n <= 0:
                return 'bad'
            start, end = max(0, size - n), size - 1
        else:
            start = int(a)
            end = int(b) if b else size - 1
    except ValueError:
        return None
    if size == 0 or start < 0 or start >= size or end < start:
        return 'bad'
    return start, min(end, size - 1)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 128


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'xdzf'
    sys_version = ''
    _body = True

    def log_message(self, fmt, *args):
        if VERBOSE or not self.path.startswith('/dl/'):
            sys.stderr.write('%s %s %s\n' % (self.log_date_time_string(), self.address_string(), fmt % args))

    def do_GET(self):
        self.run(True)

    def do_HEAD(self):
        self.run(False)

    def do_POST(self):
        self._method = 'POST'
        self.run(True)

    def do_PUT(self):
        self._method = 'PUT'
        self.run(True)

    def do_PATCH(self):
        self._method = 'PATCH'
        self.run(True)

    def do_DELETE(self):
        self._method = 'DELETE'
        self.run(True)

    def run(self, with_body):
        self._body = with_body
        if not getattr(self, '_method', None):
            self._method = 'GET'
        try:
            u = urlsplit(self.path)
            self.route(unquote(u.path), parse_qs(u.query))
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        except Exception as e:
            sys.stderr.write('500 %s %s\n' % (self.path, e))
            try:
                self.send_simple(500, b'internal error')
            except Exception:
                self.close_connection = True

    def send_simple(self, status, body=b'', headers=None):
        h = dict(headers or {})
        h.setdefault('Content-Type', 'text/plain; charset=utf-8')
        h.setdefault('X-Content-Type-Options', 'nosniff')
        if status not in (204, 304):
            h.setdefault('Content-Length', str(len(body)))
        self.send_response(status)
        for k, v in h.items():
            self.send_header(k, v)
        self.end_headers()
        if self._body and body and status not in (204, 304):
            self.wfile.write(body)

    def send_file(self, fp, cache):
        try:
            st = fp.stat()
        except OSError:
            return self.send_simple(404, b'not found')
        size = st.st_size
        etag = '"%x-%x"' % (size, int(st.st_mtime))
        lm = formatdate(st.st_mtime, usegmt=True)
        headers = {
            'Content-Type': MIME.get(fp.suffix.lower(), 'application/octet-stream'),
            'Accept-Ranges': 'bytes',
            'ETag': etag,
            'Last-Modified': lm,
            'Cache-Control': cache,
        }
        rng = self.headers.get('Range')
        if_range = self.headers.get('If-Range')
        if rng and if_range and if_range.strip() not in (etag, lm):
            rng = None
        if not rng:
            inm = (self.headers.get('If-None-Match') or '').strip()
            if inm == '*' or etag in [x.strip() for x in inm.split(',')]:
                return self.send_simple(304, b'', headers)
        start, end, status = 0, size - 1, 200
        if rng:
            r = parse_range(rng, size)
            if r == 'bad':
                headers['Content-Range'] = 'bytes */%d' % size
                return self.send_simple(416, b'', headers)
            if r:
                start, end = r
                status = 206
                headers['Content-Range'] = 'bytes %d-%d/%d' % (start, end, size)
        headers['Content-Length'] = str(max(0, end - start + 1))
        self.send_response(status)
        for k, v in headers.items():
            self.send_header(k, v)
        self.end_headers()
        if not self._body or size == 0:
            return
        with fp.open('rb') as f:
            f.seek(start)
            left = end - start + 1
            while left > 0:
                chunk = f.read(min(CHUNK, left))
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)

    def route(self, path, q):
        if path in ('/', '/index.html'):
            return self.send_file(ROOT / 'index.html', 'no-cache')
        if path.startswith('/api/'):
            return self.route_api(path, q, self._method)
        if self._method in ('POST', 'PUT', 'PATCH', 'DELETE'):
            return self.route_api(path, q, self._method)
        if path.startswith('/dl/'):
            return self.serve_signed(path[4:], q)
        rel = path.lstrip('/')
        if rel.split('/', 1)[0] in STATIC_ALLOW:
            rp = resolve_under(ROOT, rel.split('/'))
            if rp and rp.is_file():
                return self.send_file(rp, 'no-cache')
        self.send_simple(404, b'not found')

    def route_api(self, path, q, method='GET'):
        one = lambda k: (q.get(k) or [''])[0]
        if method == 'GET':
            if path == '/api/me':
                return self.send_json(200, {'signed_in': self.admin_ok()})
            if path == '/api/play-token':
                return self.api_token(one('n'), one('i'))
            if path == '/api/video':
                return self.api_video(one('n'), one('i'), one('line'), one('p'), one('direct'))
            if path == '/api/hls':
                return self.api_hls(one('n'), one('i'))
            if path == '/api/subtitle':
                return self.api_subtitle(one('n'), one('i'), one('line'), one('p'), one('fmt'))
            if path == '/api/cast-avatar':
                return self.api_cast_avatar(one('n'), one('k'), one('who'))
            if path == '/api/posts':
                return self.api_posts_list(q)
            if path == '/api/guestbook':
                return self.api_guestbook('GET', None)
            if path == '/api/meta/search':
                return self.api_meta_search(one('q'))
            if path == '/api/extra':
                return self.send_json(200, {'posters': [], 'backdrops': [], 'wallpapers': []})
            if path == '/api/cast':
                return self.send_json(200, {'cast': []})
            m = re.match(r'^/api/posts/(\d{1,10})/links$', path)
            if m:
                return self.api_links(m.group(1))
            m = re.match(r'^/api/posts/(\d{1,10})$', path)
            if m:
                return self.api_post_get(m.group(1))
            m = re.match(r'^/api/meta/subject/([0-9A-Za-z_-]{1,32})$', path)
            if m:
                return self.api_meta_subject(m.group(1), one('src'))
            m = re.match(r'^/api/file/([0-9a-f]{1,32}\.[a-z0-9]{1,8})$', path)
            if m:
                return self.api_file(m.group(1))
        elif method == 'POST':
            if path == '/studio/login':
                return self.api_login()
            if path == '/studio/logout':
                return self.api_logout()
            if path == '/api/posts':
                return self.api_post_create()
            if path == '/api/media':
                return self.api_media_fetch()
            if path == '/api/guestbook':
                return self.api_guestbook('POST', None)
        elif method == 'PUT':
            if path == '/api/media/put':
                return self.api_media_put()
        elif method == 'PATCH':
            m = re.match(r'^/api/posts/(\d{1,10})$', path)
            if m:
                return self.api_post_patch(m.group(1))
            m = re.match(r'^/api/guestbook/(\d{1,15})$', path)
            if m:
                return self.api_guestbook('PATCH', m.group(1))
        elif method == 'DELETE':
            m = re.match(r'^/api/posts/(\d{1,10})$', path)
            if m:
                return self.api_post_delete(m.group(1))
            m = re.match(r'^/api/guestbook/(\d{1,15})$', path)
            if m:
                return self.api_guestbook('DELETE', m.group(1))
        self.send_simple(404, b'not found')

    # ---- JSON / 会话 helpers ----

    def read_json(self):
        try:
            n = int(self.headers.get('Content-Length') or '0')
        except ValueError:
            n = 0
        if n < 0 or n > BODY_CAP:
            return None
        raw = self.rfile.read(n) if n else b''
        try:
            return json.loads(raw.decode('utf-8', 'replace') or '{}')
        except ValueError:
            return None

    def send_json(self, status, obj, headers=None):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        h = dict(headers or {})
        h['Content-Type'] = 'application/json; charset=utf-8'
        h['Cache-Control'] = 'no-store'
        self.send_simple(status, body, h)

    def admin_ok(self):
        for part in (self.headers.get('Cookie') or '').split(';'):
            k, _, v = part.strip().partition('=')
            if k == ADMIN_COOKIE:
                return check_admin(unquote(v))
        return False

    def api_login(self):
        if not rate_ok('login:' + self.client_address[0], 5, 600):
            return self.send_json(429, {'error': {'code': 'rate_limited'}})
        d = self.read_json()
        if not isinstance(d, dict):
            return self.send_json(400, {'error': {'code': 'bad_body'}})
        if not hmac.compare_digest(str(d.get('password') or ''), ADMIN_PASSWORD):
            return self.send_json(401, {'error': {'code': 'wrong_password'}})
        cookie = '%s=%s; Path=/; Max-Age=%d; HttpOnly; SameSite=Lax' % (ADMIN_COOKIE, make_admin_token(), ADMIN_TTL)
        if (self.headers.get('X-Forwarded-Proto') or '').lower() == 'https':
            cookie += '; Secure'
        return self.send_json(200, {'ok': True}, {'Set-Cookie': cookie})

    def api_logout(self):
        cookie = '%s=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax' % ADMIN_COOKIE
        return self.send_json(200, {'ok': True}, {'Set-Cookie': cookie})

    # ---- 档案 CRUD ----

    def api_posts_list(self, q):
        one = lambda k: (q.get(k) or [''])[0]
        posts = load_store('posts', {})
        cat = one('category')
        word = one('q').lower()
        items = []
        for k in sorted(posts, key=lambda x: int(x) if str(x).isdigit() else 0):
            e = posts[k]
            if cat and e.get('category') != cat:
                continue
            if word:
                hay = ' '.join(str(e.get(f, '')) for f in ('title', 'listName', 'original', 'romaji', 'aliases', 'zh')).lower()
                if word not in hay:
                    continue
            items.append(e)
        try:
            page = max(1, int(one('page') or '1'))
        except ValueError:
            page = 1
        try:
            limit = min(200, max(1, int(one('limit') or '50')))
        except ValueError:
            limit = 50
        total = len(items)
        pages = max(1, -(-total // limit))
        page = min(page, pages)
        return self.send_json(200, {
            'items': items[(page - 1) * limit:page * limit],
            'total': total, 'page': page, 'pages': pages,
        })

    def api_post_get(self, pid):
        e = load_store('posts', {}).get(pid)
        if not e:
            return self.send_simple(404, b'not found')
        return self.send_json(200, e)

    def api_post_create(self):
        if not self.admin_ok():
            return self.send_json(401, {'error': {'code': 'login_required'}})
        d = self.read_json()
        if d is None:
            return self.send_json(400, {'error': {'code': 'bad_body'}})
        e = sanitize_post(d)
        if e is None:
            return self.send_json(400, {'error': {'code': 'bad_entry'}})
        posts = load_store('posts', {})
        pid = str(next_post_id(posts))
        e['id'] = int(pid)
        e.setdefault('updated', time.strftime('%Y-%m-%d'))
        posts[pid] = e
        save_store('posts', posts)
        return self.send_json(200, {'ok': True, 'id': int(pid)})

    def api_post_patch(self, pid):
        if not self.admin_ok():
            return self.send_json(401, {'error': {'code': 'login_required'}})
        d = self.read_json()
        if d is None:
            return self.send_json(400, {'error': {'code': 'bad_body'}})
        e = sanitize_post(d, partial=True)
        if e is None:
            return self.send_json(400, {'error': {'code': 'bad_entry'}})
        posts = load_store('posts', {})
        cur = posts.get(pid) or {}
        cur.update(e)
        cur['id'] = int(pid)
        cur.setdefault('updated', time.strftime('%Y-%m-%d'))
        posts[pid] = cur
        save_store('posts', posts)
        return self.send_json(200, {'ok': True, 'id': int(pid)})

    def api_post_delete(self, pid):
        if not self.admin_ok():
            return self.send_json(401, {'error': {'code': 'login_required'}})
        posts = load_store('posts', {})
        if pid not in posts:
            return self.send_simple(404, b'not found')
        del posts[pid]
        save_store('posts', posts)
        return self.send_json(200, {'ok': True})

    # ---- 留言板 ----

    def api_guestbook(self, method, gid):
        gb = load_store('guestbook', [])
        if method == 'GET':
            return self.send_json(200, {'items': gb})
        if method == 'POST':
            if not rate_ok('gb:' + self.client_address[0], 5, 60):
                return self.send_json(429, {'error': {'code': 'rate_limited'}})
            d = self.read_json()
            if not isinstance(d, dict):
                return self.send_json(400, {'error': {'code': 'bad_body'}})
            if str(d.get('website') or '').strip():  # 蜜罐字段：假成功，不落库
                return self.send_json(200, {'ok': True, 'skipped': True})
            text = str(d.get('text') or '').strip()
            if not text or len(text) > 1000:
                return self.send_json(400, {'error': {'code': 'bad_text'}})
            item = {
                'id': int(time.time() * 1000),
                'name': str(d.get('name') or '').strip()[:24],
                'text': text, 'at': time.strftime('%Y-%m-%d %H:%M'), 'reply': None,
            }
            gb.insert(0, item)
            save_store('guestbook', gb)
            return self.send_json(200, {'ok': True, 'item': item})
        if method == 'PATCH':
            d = self.read_json()
            if not isinstance(d, dict):
                return self.send_json(400, {'error': {'code': 'bad_body'}})
            if 'reply' in d and not self.admin_ok():
                return self.send_json(401, {'error': {'code': 'login_required'}})
            text = str(d.get('text') or d.get('reply') or '').strip()
            if not text or len(text) > 1000:
                return self.send_json(400, {'error': {'code': 'bad_text'}})
            for m in gb:
                if str(m.get('id')) == gid:
                    if 'reply' in d:
                        m['reply'] = {'text': text[:1000], 'at': time.strftime('%Y-%m-%d %H:%M')}
                    else:
                        m['text'] = text
                    save_store('guestbook', gb)
                    return self.send_json(200, {'ok': True})
            return self.send_simple(404, b'not found')
        if method == 'DELETE':
            if not self.admin_ok():
                return self.send_json(401, {'error': {'code': 'login_required'}})
            keep = [m for m in gb if str(m.get('id')) != gid]
            if len(keep) == len(gb):
                return self.send_simple(404, b'not found')
            save_store('guestbook', keep)
            return self.send_json(200, {'ok': True})

    # ---- 资料源（离线兜底 + 本库检索） ----

    OFFLINE_META = [
        {'id': 'A01', 'src': 'offline', 'kind': 'tv', 'title': '占位作品 · 观测者', 'sub': '2024 · TV · 12 话'},
        {'id': 'A02', 'src': 'offline', 'kind': 'tv', 'title': '占位作品 · 纸飞机', 'sub': '2023 · TV · 24 话'},
        {'id': 'A03', 'src': 'offline', 'kind': 'tv', 'title': '占位作品 · 机巧都市', 'sub': '2022 · TV · 12 话'},
    ]

    def api_meta_search(self, word):
        word = (word or '').strip().lower()
        results = []
        posts = load_store('posts', {})
        for k in sorted(posts, key=lambda x: int(x) if str(x).isdigit() else 0):
            e = posts[k]
            hay = ' '.join(str(e.get(f, '')) for f in ('title', 'listName', 'original', 'romaji', 'aliases', 'zh')).lower()
            if not word or word in hay:
                results.append({
                    'id': str(e.get('id', k)), 'src': 'local', 'kind': 'tv',
                    'title': e.get('zh') or e.get('listName') or e.get('title', ''),
                    'sub': '%s · %s' % (e.get('year', ''), e.get('platform', '')),
                })
        for r in self.OFFLINE_META:
            if not word or word in (r['title'] + r['sub']).lower():
                results.append(dict(r))
        return self.send_json(200, {'results': results[:20]})

    def api_meta_subject(self, sid, src):
        return self.send_json(200, {'id': sid, 'src': src or 'offline', 'kind': 'tv',
                                    'title': '', 'original': '', 'summary': '', 'posters': []})

    # ---- 媒体代取 / 文件服务 ----

    def api_media_fetch(self):
        if not self.admin_ok():
            return self.send_json(401, {'error': {'code': 'login_required'}})
        d = self.read_json()
        urls = (d or {}).get('urls')
        if not isinstance(urls, list) or not urls or len(urls) > FETCH_URL_CAP:
            return self.send_json(400, {'error': {'code': 'bad_urls'}})
        out = {}
        for u in urls[:FETCH_URL_CAP]:
            if not isinstance(u, str) or not u.startswith(('http://', 'https://')):
                out[u] = u
                continue
            try:
                req = urllib.request.Request(u, headers={'User-Agent': 'Mozilla/5.0'})
                with urllib.request.urlopen(req, timeout=20) as r:
                    ctype = r.headers.get('Content-Type', '')
                    data = r.read(FETCH_SIZE_CAP + 1)
                if len(data) > FETCH_SIZE_CAP:
                    out[u] = u
                    continue
                name = hashlib.sha1(u.encode('utf-8')).hexdigest()[:16] + '.' + ext_from(u, ctype)
                FETCHED.mkdir(parents=True, exist_ok=True)
                (FETCHED / name).write_bytes(data)
                out[u] = '/api/file/' + name
            except Exception:
                out[u] = u  # 代取失败回显原地址，不阻断录入
        return self.send_json(200, {'map': out})

    def api_media_put(self):
        if not self.admin_ok():
            return self.send_json(401, {'error': {'code': 'login_required'}})
        try:
            n = int(self.headers.get('Content-Length') or '0')
        except ValueError:
            n = 0
        if n <= 0 or n > BODY_CAP:
            return self.send_json(400, {'error': {'code': 'bad_size'}})
        data = self.rfile.read(n)
        src = self.headers.get('x-src') or ''
        name = hashlib.sha1((src or str(time.time())).encode('utf-8')).hexdigest()[:16] + '.' + \
            ext_from(src, self.headers.get('Content-Type') or '')
        FETCHED.mkdir(parents=True, exist_ok=True)
        (FETCHED / name).write_bytes(data)
        return self.send_json(200, {'url': '/api/file/' + name})

    def api_file(self, name):
        if not RE_FILE_NAME.match(name):
            return self.send_simple(404, b'not found')
        try:
            rp = (FETCHED / name).resolve()
        except OSError:
            return self.send_simple(404, b'not found')
        if FETCHED not in rp.parents or not rp.is_file():
            return self.send_simple(404, b'not found')
        self.send_file(rp, 'private, max-age=3600')

    def token_ok(self, n, i):
        for part in (self.headers.get('Cookie') or '').split(';'):
            k, _, v = part.strip().partition('=')
            if k == COOKIE:
                return check_token(v, n, i)
        return False

    def api_token(self, n, i):
        if not (RE_N.match(n) and RE_I.match(i)):
            return self.send_simple(400, b'bad ref')
        if not episode_exists(n, i):
            return self.send_simple(404, b'no such episode')
        cookie = '%s=%s; Path=/; Max-Age=%d; HttpOnly; SameSite=Lax' % (COOKIE, make_token(n, i), TOKEN_TTL)
        if (self.headers.get('X-Forwarded-Proto') or '').lower() == 'https':
            cookie += '; Secure'
        body = json.dumps({'ok': True, 'exp': int(time.time()) + TOKEN_TTL}).encode()
        self.send_simple(200, body, {
            'Content-Type': 'application/json; charset=utf-8',
            'Set-Cookie': cookie,
            'Cache-Control': 'no-store',
        })

    def api_video(self, n, i, line, p, direct):
        if p:
            # 旧式云盘路径：前端不申请凭据，这里也不能拦
            fp = legacy_file(p)
            if not fp:
                return self.send_simple(404, b'not found')
        else:
            if not (RE_N.match(n) and RE_I.match(i)):
                return self.send_simple(400, b'bad ref')
            if not self.token_ok(n, i):
                return self.send_simple(403, b'forbidden')
            ln = line or '1'
            if not RE_LINE.match(ln):
                return self.send_simple(400, b'bad line')
            fp = find_video(n, i, ln)
            if not fp:
                return self.send_simple(404, b'not found')
        if direct == '1':
            rel = fp.relative_to(MEDIA).as_posix()
            return self.send_simple(302, b'', {'Location': signed_url(rel), 'Cache-Control': 'no-store'})
        self.send_file(fp, 'no-store')

    def api_hls(self, n, i):
        if not (RE_N.match(n) and RE_I.match(i)):
            return self.send_simple(400, b'bad ref')
        if not self.token_ok(n, i):
            return self.send_simple(403, b'forbidden')
        fp = find_hls(n, i)
        if not fp:
            return self.send_simple(404, b'not found')
        base = fp.parent
        out = []
        for raw in fp.read_text('utf-8', 'replace').splitlines():
            s = raw.strip()
            if not s:
                out.append(raw)
            elif s.startswith('#'):
                out.append(RE_URI_ATTR.sub(lambda m: 'URI="%s"' % self.rewrite_uri(m.group(1), base), s))
            else:
                out.append(self.rewrite_uri(s, base))
        body = ('\n'.join(out) + '\n').encode('utf-8')
        self.send_simple(200, body, {'Content-Type': MIME['.m3u8'], 'Cache-Control': 'no-store'})

    def rewrite_uri(self, uri, base):
        if not uri or uri.startswith(('/', 'http://', 'https://')) or ':' in uri.split('/')[0]:
            return uri
        path_part, sep, query = uri.partition('?')
        rp = resolve_under(base, path_part.split('/'))
        if not rp or not rp.is_file():
            return uri
        url = signed_url(rp.relative_to(MEDIA).as_posix())
        return url + ('&' + query if sep else '')

    def api_subtitle(self, n, i, line, p, fmt):
        # 前端在申请凭据之前就取字幕，这里不能要求 Cookie
        if fmt == 'vtt':
            if not (RE_N.match(n) and RE_I.match(i)):
                return self.send_simple(400, b'bad ref')
            ln = line or '1'
            if not RE_LINE.match(ln):
                return self.send_simple(400, b'bad line')
            vtt = find_vtt(n, i, ln)
            if not vtt:
                return self.send_simple(204)
            return self.send_simple(200, vtt.read_bytes(), {
                'Content-Type': MIME['.vtt'],
                'Cache-Control': 'no-store',
            })
        if p:
            fp = legacy_file(p)
            sub = sibling_sub(fp) if fp else None
        else:
            if not (RE_N.match(n) and RE_I.match(i)):
                return self.send_simple(400, b'bad ref')
            ln = line or '1'
            if not RE_LINE.match(ln):
                return self.send_simple(400, b'bad line')
            sub = find_sub(n, i, ln)
        if not sub:
            return self.send_simple(204)
        self.send_simple(200, sub.read_bytes(), {
            'Content-Type': MIME['.ass'],
            'Cache-Control': 'no-store',
        })

    def api_cast_avatar(self, n, k, who):
        # 名字取自站内条目，不接受外部传入，抓取目标只有 AniList
        if not RE_N.match(n) or who not in ('char', 'cv') or not k.isdigit():
            return self.send_simple(400, b'bad ref')
        post = load_store('posts', {}).get(n)
        cast = (post or {}).get('cast') or []
        if not isinstance(cast, list) or not 0 <= int(k) < len(cast) or not isinstance(cast[int(k)], dict):
            return self.send_simple(404, b'not found', {'Cache-Control': 'private, max-age=600'})
        fp = resolve_avatar(post, cast[int(k)], who)
        if not fp:
            return self.send_simple(404, b'not found', {'Cache-Control': 'private, max-age=600'})
        self.send_file(fp, 'private, max-age=3600')

    def api_links(self, n):
        eps = {}
        try:
            for f in ep_dir(n).iterdir():
                if f.suffix.lower() not in VIDEO_EXT or '.' not in f.stem:
                    continue
                i, _, ln = f.stem.rpartition('.')
                if not (RE_I.match(i) and RE_LINE.match(ln)):
                    continue
                e = eps.setdefault(i, {'i': int(i)})
                if not e.get('playable' + ln):
                    e['playable' + ln] = True
                    e['ext' + ln] = f.suffix.lower().lstrip('.')
        except OSError:
            pass
        body = json.dumps({'episodes': [eps[k] for k in sorted(eps, key=int)]}).encode()
        self.send_simple(200, body, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
        })

    def serve_signed(self, rel, q):
        # 先验签名再查文件：没签名的一律 403，不泄露哪些文件存在
        if not verify_signed(rel, (q.get('e') or [''])[0], (q.get('s') or [''])[0]):
            return self.send_simple(403, b'forbidden')
        rp = resolve_under(MEDIA, rel.split('/'))
        if not rp or not rp.is_file():
            return self.send_simple(404, b'not found')
        self.send_file(rp, 'private, max-age=%d' % DIRECT_TTL)


def main():
    httpd = Server((HOST, PORT), Handler)
    print('心动之番 后端已启动 http://%s:%d' % (HOST, PORT), flush=True)
    print('媒体目录 %s' % MEDIA, flush=True)
    if not os.environ.get('FC_SECRET'):
        print('未设置 FC_SECRET，本次用随机密钥，重启后旧播放凭据失效', flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == '__main__':
    main()
