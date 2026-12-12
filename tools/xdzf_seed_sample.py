# -*- coding: utf-8 -*-
"""把《学生会也有洞！》做成站内真实样品。

做四件事：
  1. 从 EP01 的 MP4 容器里抽出内嵌封面 PNG，经 /api/media/put 写进 fetched/
  2. 解析 bt/torrents/raw-EP0x.torrent 的 bencode，算出真实 infohash → magnet
  3. 建（或更新）这条档案：真实元数据 + 真实 magnet + 真实封面
  4. 把 9 集硬链接进 content/media/<id>/<i>.1.mp4（零额外磁盘占用）
  5. 解析 MP4 内封的 mov_text 字幕轨，转成 WebVTT 写成 <i>.1.vtt（简体优先）

可选：若 FC_FFMPEG 或临时目录里能拿到 ffmpeg，再抽 4 张真实剧照。
脚本可重复执行：按标题前缀找到已有档案就 PATCH，媒体文件已存在则跳过。

环境变量：FC_BASE（默认 http://127.0.0.1:8765）、FC_ADMIN_PASSWORD（默认 xdzf-admin）、
          FC_FFMPEG（ffmpeg.exe 绝对路径，可选）

用法：python xdzf_seed_sample.py            全量（需后端在跑）
      python xdzf_seed_sample.py --dry      只算 magnet，不写后端
      python xdzf_seed_sample.py --subs ID  只重写该档案的字幕（不联网、不登录）
"""
import glob
import hashlib
import http.cookiejar
import json
import os
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

BASE = os.environ.get('FC_BASE', 'http://127.0.0.1:8765')
PW = os.environ.get('FC_ADMIN_PASSWORD', 'xdzf-admin')
ROOT = r'E:\work space deepseek'
SRC = os.path.join(ROOT, '学生会也有洞')
FINAL = os.path.join(SRC, '最终收藏')
TORRENTS = os.path.join(SRC, 'bt', 'torrents')
CONTENT = os.path.join(ROOT, 'xdzf-content')
MEDIA = os.path.join(CONTENT, 'media')
TMP = os.environ.get('TEMP', '.')
EPN = 9
TITLE_PREFIX = '生徒会にも穴はある！'

SUMMARY = ('高一生水之江梅有着极其高超的文学造诣，文科成绩无人能及，但数理化等理科却不太理想，'
           '有留级甚至影响保送的风险，为此班主任平冢推荐他加入学生会。水之江成为学生会书记后，'
           '才发现内里都是些怪人，包括遗留内裤在学生会室的会长古都吹寿子、会敲诈男生的「雌小鬼」'
           '伪娘宣传委员尾鸟绽、看似温柔却无比腹黑的会计照井有栖、以及因受伤而住院一个月才复学的'
           '不幸少女陆奥小麻吕。水之江在这些充满个性的同学围绕之下，为了顺利毕业，正式展开学生会生涯。')

STAFF = [
    ('原作', 'むちまろ（无知麻吕）'),
    ('监督', '龙轮直征'),
    ('系列构成・脚本', '横谷昌宏'),
    ('角色设计・总作画监督', '今村亮'),
    ('美术监督', '伊东广道'),
    ('色彩设计', '小松亚理沙'),
    ('摄影监督', '高津纯平'),
    ('编辑', '泷川三智'),
    ('音响监督', '本山哲'),
    ('音乐', '菊谷知树'),
    ('动画制作', 'Passione'),
    ('制作', '生徒会にも穴はある！製作委員会'),
]

CAST = [
    ('主演', '水之江梅', '坂田将吾'),
    ('主演', '古都吹寿子', '白石晴香'),
    ('主演', '陆奥小麻吕', '富田美忧'),
    ('主演', '尾鸟绽', '河野日和'),
    ('主演', '照井有栖', '石上静香'),
    ('配角', '平冢敏深', '内山夕实'),
]

TAGS = ['2026年10月新番', '校园', '搞笑', 'Passione', 'WEB-DL']
TRAD = set('會學這說們個為與對國時間開關點愛馬鳥車東書見覺華萬傷員將來長電話語氣風飛場聲響題節達遠進過還沒後麼裡兩內寫讀買賣錢銀鐵門閉貝')


# ---------- HTTP ----------
def make_opener():
    return urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))


def call(op, method, path, data=None, form=None, raw=None, ctype=None, headers=None):
    url = BASE + path
    hdr = dict(headers or {})
    body = None
    if data is not None:
        body = json.dumps(data, ensure_ascii=False).encode('utf-8')
        hdr['Content-Type'] = 'application/json'
    elif form is not None:
        body = urllib.parse.urlencode(form).encode('utf-8')
        hdr['Content-Type'] = 'application/x-www-form-urlencoded'
    elif raw is not None:
        body = raw
        hdr['Content-Type'] = ctype or 'application/octet-stream'
    req = urllib.request.Request(url, data=body, headers=hdr, method=method)
    try:
        with op.open(req, timeout=120) as r:
            payload = r.read()
            status = r.status
    except urllib.error.HTTPError as e:
        payload = e.read()
        status = e.code
    try:
        return status, json.loads(payload.decode('utf-8'))
    except ValueError:
        return status, payload.decode('utf-8', 'replace')


# ---------- 素材解析 ----------
def bdec(b, i):
    """bencode 解码，返回 (值, 下一个下标, 原始字节区间)。"""
    start = i
    c = b[i:i + 1]
    if c == b'i':
        j = b.index(b'e', i)
        return int(b[i + 1:j]), j + 1, (start, j + 1)
    if c == b'l':
        i += 1
        out = []
        while b[i:i + 1] != b'e':
            v, i, _ = bdec(b, i)
            out.append(v)
        return out, i + 1, (start, i + 1)
    if c == b'd':
        i += 1
        out = {}
        while b[i:i + 1] != b'e':
            k, i, _ = bdec(b, i)
            v, i, _ = bdec(b, i)
            out[k] = v
        return out, i + 1, (start, i + 1)
    j = b.index(b':', i)
    ln = int(b[i:j])
    return b[j + 1:j + 1 + ln], j + 1 + ln, (start, j + 1 + ln)


def torrent_magnet(path):
    b = open(path, 'rb').read()
    i = 1
    while b[i:i + 1] != b'e':
        k, i, _ = bdec(b, i)
        v, i, span = bdec(b, i)
        if k == b'info':
            h = hashlib.sha1(b[span[0]:span[1]]).hexdigest()
            name = v.get(b'name', b'').decode('utf-8', 'replace')
            return 'magnet:?xt=urn:btih:%s&dn=%s' % (h, urllib.parse.quote(name)), name
    raise ValueError('no info dict in %s' % path)


def extract_png(path):
    """流式扫描 MP4，把内嵌封面（PNG）整段读出来。"""
    sig = b'\x89PNG\r\n\x1a\n'
    size = os.path.getsize(path)
    chunk = 4 << 20
    with open(path, 'rb') as f:
        pos, tail = 0, b''
        while pos < size:
            f.seek(pos)
            buf = tail + f.read(chunk)
            idx = buf.find(sig)
            if idx >= 0:
                start = pos - len(tail) + idx
                f.seek(start)
                out = [f.read(8)]
                ok = True
                while True:
                    hdr = f.read(8)
                    if len(hdr) < 8:
                        ok = False
                        break
                    ln = int.from_bytes(hdr[:4], 'big')
                    typ = hdr[4:8]
                    out += [hdr, f.read(ln), f.read(4)]
                    if typ == b'IEND':
                        break
                if ok and out[1][4:8] == b'IHDR':
                    return b''.join(out)
            tail = buf[-(len(sig) - 1):] if len(buf) >= len(sig) else buf
            pos += chunk
    return None


def find_ffmpeg():
    if os.environ.get('FC_FFMPEG') and os.path.isfile(os.environ['FC_FFMPEG']):
        return os.environ['FC_FFMPEG']
    for p in glob.glob(os.path.join(TMP, 'fcffmpeg', '**', '*.exe'), recursive=True):
        if 'ffmpeg' in os.path.basename(p).lower():
            return p
    return ''


def anilist():
    """可选：取 AniList 真实条目（id / 链接 / 评分 / 横幅图）。失败返回 None。"""
    q = ('query($s:String){Media(search:$s,type:ANIME){id siteUrl averageScore episodes '
         'seasonYear bannerImage title{romaji}}}')
    body = json.dumps({'query': q, 'variables': {'s': 'Seitokai ni mo Ana wa Aru'}}).encode('utf-8')
    req = urllib.request.Request('https://graphql.anilist.co', data=body,
                                 headers={'Content-Type': 'application/json',
                                          'Accept': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            j = json.loads(r.read().decode('utf-8'))
        return (j.get('data') or {}).get('Media')
    except Exception:
        return None


def put_image(op, src_key, data, ctype):
    st, j = call(op, 'PUT', '/api/media/put', raw=data, ctype=ctype,
                 headers={'x-src': src_key})
    if st == 200 and isinstance(j, dict) and j.get('url'):
        return j['url']
    raise RuntimeError('media put failed: %s %s' % (st, j))


def is_simplified(text):
    return sum(1 for ch in text if ch in TRAD) == 0


# ---------- MP4 字幕轨 → WebVTT（纯标准库，不依赖 ffmpeg） ----------
def mp4_boxes(f, start, end):
    """逐个产出 (类型, 内容起点, 内容终点)。"""
    pos = start
    while pos + 8 <= end:
        f.seek(pos)
        head = f.read(8)
        if len(head) < 8:
            return
        size = int.from_bytes(head[:4], 'big')
        typ = head[4:8]
        hdr = 8
        if size == 1:
            size = int.from_bytes(f.read(8), 'big')
            hdr = 16
        elif size == 0:
            size = end - pos
        pstart, pend = pos + hdr, min(pos + size, end)
        if pend <= pstart:
            return
        yield typ, pstart, pend
        pos += size


def mp4_child(f, start, end, path):
    """按路径找子 box，返回 (内容起点, 内容终点)。"""
    want = path[0].encode()
    for typ, s, e in mp4_boxes(f, start, end):
        if typ == want:
            if len(path) == 1:
                return s, e
            hit = mp4_child(f, s, e, path[1:])
            if hit:
                return hit
    return None


def mp4_subtitle_tracks(path):
    """返回 [(格式, 时间刻度, [(采样偏移, 采样大小)], [采样时长])]。"""
    out = []
    size = os.path.getsize(path)
    with open(path, 'rb') as f:
        moov = mp4_child(f, 0, size, ['moov'])
        if not moov:
            return out
        for typ, s, e in mp4_boxes(f, moov[0], moov[1]):
            if typ != b'trak':
                continue
            hdlr = mp4_child(f, s, e, ['mdia', 'hdlr'])
            if not hdlr:
                continue
            f.seek(hdlr[0] + 8)
            if f.read(4) != b'sbtl':
                continue
            mdhd = mp4_child(f, s, e, ['mdia', 'mdhd'])
            f.seek(mdhd[0])
            ver = f.read(1)[0]
            f.seek(mdhd[0] + (20 if ver else 12))
            timescale = int.from_bytes(f.read(4), 'big')

            stsd = mp4_child(f, s, e, ['mdia', 'minf', 'stbl', 'stsd'])
            f.seek(stsd[0] + 12)
            fmt = f.read(4)

            def raw(name):
                hit = mp4_child(f, s, e, ['mdia', 'minf', 'stbl', name])
                if not hit:
                    return b''
                f.seek(hit[0])
                return f.read(hit[1] - hit[0])

            def table(name):
                data = raw(name)
                return data[8:], int.from_bytes(data[4:8], 'big')

            stts, _ = table('stts')
            stsc, _ = table('stsc')
            stco, nco = table('stco')
            co64, n64 = table('co64')

            stsz = raw('stsz')
            sample_size = int.from_bytes(stsz[4:8], 'big')
            sample_n = int.from_bytes(stsz[8:12], 'big')
            if sample_size:
                sizes = [sample_size] * sample_n
            else:
                sizes = [int.from_bytes(stsz[12 + 4 * i:16 + 4 * i], 'big')
                         for i in range(sample_n)]

            if nco:
                chunks = [int.from_bytes(stco[4 * i:4 * i + 4], 'big') for i in range(nco)]
            elif n64:
                chunks = [int.from_bytes(co64[8 * i:8 * i + 8], 'big') for i in range(n64)]
            else:
                continue

            per_chunk = []
            for i in range(0, len(stsc), 12):
                per_chunk.append((int.from_bytes(stsc[i:i + 4], 'big'),
                                  int.from_bytes(stsc[i + 4:i + 8], 'big')))
            durations = []
            for i in range(0, len(stts), 8):
                durations += [int.from_bytes(stts[i + 4:i + 8], 'big')] * \
                    int.from_bytes(stts[i:i + 4], 'big')

            spans, idx = [], 0
            for ci, base in enumerate(chunks):
                per = 0
                for fc, spc in per_chunk:
                    if fc <= ci + 1:
                        per = spc
                off = base
                for _ in range(per):
                    if idx >= len(sizes):
                        break
                    spans.append((off, sizes[idx]))
                    off += sizes[idx]
                    idx += 1
            out.append((fmt.decode('latin-1'), timescale, spans, durations))
    return out


def vtt_time(sec):
    ms = int(round(sec * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return '%02d:%02d:%02d.%03d' % (h, m, s, ms)


def extract_vtt(path):
    """把 MP4 里内封的字幕轨转成 WebVTT，返回 [(是否简体, 文本)]。"""
    tracks = mp4_subtitle_tracks(path)
    res = []
    with open(path, 'rb') as f:
        for fmt, timescale, spans, durations in tracks:
            cues, plain, t = [], [], 0
            for (off, size), dur in zip(spans, durations):
                start = t / float(timescale)
                t += dur
                if size < 2:
                    continue
                f.seek(off)
                raw = f.read(size)
                if fmt == 'text':
                    txt = raw.decode('utf-8', 'replace')
                else:
                    ln = int.from_bytes(raw[:2], 'big')
                    txt = raw[2:2 + ln].decode('utf-8', 'replace')
                txt = txt.strip()
                if not txt:
                    continue
                end = t / float(timescale)
                plain.append(txt)
                esc = txt.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
                cues.append('%s --> %s\n%s\n' % (vtt_time(start), vtt_time(end), esc))
            if not cues:
                continue
            body = 'WEBVTT\n\n' + '\n'.join(cues)
            res.append((is_simplified(''.join(plain)), body))
    return res



def source_eps():
    eps = []
    for i in range(1, EPN + 1):
        hits = glob.glob(os.path.join(FINAL, '*EP%02d*' % i))
        if not hits:
            return None, i
        eps.append(hits[0])
    return eps, 0


def write_subs(ep_dir, eps_src):
    """把每集内封字幕写成 <i>.1.vtt（简体优先）。"""
    n = 0
    for i, src in enumerate(eps_src):
        vtt = extract_vtt(src)
        if not vtt:
            continue
        pick = next((t for ok, t in vtt if ok), vtt[0][1])
        with open(os.path.join(ep_dir, '%d.1.vtt' % i), 'w', encoding='utf-8', newline='\n') as fh:
            fh.write(pick)
        n += 1
    return n


def main():
    if '--subs' in sys.argv:
        pid = sys.argv[sys.argv.index('--subs') + 1]
        eps_src, miss = source_eps()
        if eps_src is None:
            print('缺少 EP%02d 源文件' % miss)
            return 1
        ep_dir = os.path.join(MEDIA, pid)
        os.makedirs(ep_dir, exist_ok=True)
        print('字幕：已写入 %d 集 <i>.1.vtt（简体优先）→ %s' % (write_subs(ep_dir, eps_src), ep_dir))
        return 0

    dry = '--dry' in sys.argv
    op = make_opener()
    st, _ = call(op, 'POST', '/studio/login', data={'password': PW})
    if st != 200:
        print('登录失败 status=%s（检查 FC_ADMIN_PASSWORD）' % st)
        return 1
    print('已登录 %s' % BASE)

    eps_src, miss = source_eps()
    if eps_src is None:
        print('缺少 EP%02d 源文件' % miss)
        return 1

    magnets = []
    for i in range(1, EPN + 1):
        tp = os.path.join(TORRENTS, 'raw-EP%02d.torrent' % i)
        uri, name = torrent_magnet(tp)
        magnets.append({'label': '生肉 EP%02d（限制解除版）' % i, 'uri': uri,
                        'tag': '1080p H.264', 'note': name})

    png = extract_png(eps_src[0])
    if not png:
        print('没在 EP01 里找到内嵌 PNG 封面')
        return 1
    print('封面 %d 字节（来自 %s）' % (len(png), os.path.basename(eps_src[0])))

    meta = anilist()
    print('AniList：%s' % (json.dumps(meta, ensure_ascii=False) if meta else '不可用，跳过'))

    ff = find_ffmpeg()
    print('ffmpeg：%s' % (ff or '不可用，跳过剧照'))

    if dry:
        print('dry-run：共 %d 条 magnet，示例 %s' % (len(magnets), magnets[0]['uri'][:72]))
        return 0

    cover = put_image(op, 'local://sample/seitokai-ana/cover.png', png, 'image/png')
    backdrop = ''
    if meta and meta.get('bannerImage'):
        st, j = call(op, 'POST', '/api/media', data={'urls': [meta['bannerImage']]})
        got = (j or {}).get('map', {}).get(meta['bannerImage'], '') if isinstance(j, dict) else ''
        if got.startswith('/api/file/'):
            backdrop = got

    stills = []
    if ff:
        for k, sec in enumerate((180, 520, 880, 1230), 1):
            tmp = os.path.join(TMP, 'fc_still_%d.jpg' % k)
            subprocess.run([ff, '-y', '-v', 'error', '-ss', str(sec), '-i', eps_src[0],
                            '-frames:v', '1', '-vf', 'scale=960:-2', '-q:v', '3', tmp],
                           check=False)
            if os.path.isfile(tmp) and os.path.getsize(tmp) > 2000:
                stills.append(put_image(op, 'local://sample/seitokai-ana/still%d.jpg' % k,
                                        open(tmp, 'rb').read(), 'image/jpeg'))
                os.remove(tmp)
    if not backdrop:
        backdrop = cover  # 没有横幅图时退回封面，详情页按 object-fit 裁成横幅
    print('封面 %s / 背景 %s / 剧照 %d 张' % (cover, backdrop or '（无）', len(stills)))

    episodes = []
    for i in range(EPN):
        episodes.append({'no': '%02d' % (i + 1), 'label': '第 %02d 话' % (i + 1),
                         'magnet': magnets[i]['uri'], 'lines': ['', '', ''],
                         'exts': ['mp4', '', '']})

    entry = {
        'title': TITLE_PREFIX + ' WEB 1080p H.264 AAC（无修·最高码率）',
        'listName': '学生会也有洞！',
        'original': TITLE_PREFIX,
        'romaji': 'Seitokai ni mo Ana wa Aru!',
        'aliases': '脑洞学生会, Even the Student Council Has Its Holes!, Seitokai ni mo Ana wa Aru',
        'zh': '学生会也有洞！',
        'platform': 'TV',
        'season': 1,
        'year': 2026,
        'eps': 12,
        'category': '本季度番剧',
        'version': ['WEB-DL', '1080p', 'H.264', 'AAC', '无修'],
        'score': ('%.1f' % (meta['averageScore'] / 10.0)) if meta and meta.get('averageScore') else '—',
        'rank': 0,
        'sourceId': str(meta['id']) if meta and meta.get('id') else '',
        'sourceUrl': meta['siteUrl'] if meta and meta.get('siteUrl') else '',
        'pin': '2026 年 10 月新番，站内目前收录前 9 话无修最高码率版本。',
        'summary': SUMMARY,
        'synopsis': '',
        'staff': [{'role': r, 'who': w} for r, w in STAFF],
        'cast': [{'kind': k, 'char': c, 'cv': v} for k, c, v in CAST],
        'magnets': magnets,
        'nets': [],
        'episodes': episodes,
        'stills': stills,
        'tags': TAGS,
        'updated': '2026-12-11',
        'cover': cover,
        'backdrop': backdrop,
    }

    st, items = call(op, 'GET', '/api/posts?limit=500')
    pid = None
    for it in (items or {}).get('items', []) if isinstance(items, dict) else []:
        if str(it.get('title', '')).startswith(TITLE_PREFIX):
            pid = str(it['id'])
            break
    if pid:
        st, j = call(op, 'PATCH', '/api/posts/' + pid, data=entry)
        print('更新档案 NO.%s status=%s' % (pid, st))
    else:
        st, j = call(op, 'POST', '/api/posts', data=entry)
        pid = str((j or {}).get('id')) if isinstance(j, dict) else None
        print('新建档案 NO.%s status=%s' % (pid, st))
    if not pid:
        print('写入失败：%s' % j)
        return 1

    ep_dir = os.path.join(MEDIA, pid)
    os.makedirs(ep_dir, exist_ok=True)
    for i, src in enumerate(eps_src):
        dst = os.path.join(ep_dir, '%d.1.mp4' % i)
        if os.path.exists(dst):
            continue
        os.link(src, dst)
    print('媒体目录 %s（硬链接 %d 集）' % (ep_dir, EPN))

    print('字幕：已写入 %d 集 <i>.1.vtt（简体优先）' % write_subs(ep_dir, eps_src))

    st, links = call(op, 'GET', '/api/posts/%s/links' % pid)
    print('links status=%s %s' % (st, json.dumps(links, ensure_ascii=False)[:400]))
    return 0


if __name__ == '__main__':
    sys.exit(main())
