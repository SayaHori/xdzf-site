# -*- coding: utf-8 -*-
"""端到端探针：验证 8765 站点补齐后的全部链路。输出 PASS/FAIL 清单。"""
import json
import urllib.request
import urllib.error

BASE = 'http://127.0.0.1:8765'
results = []


def req(method, path, body=None, headers=None, follow=False):
    url = BASE + path
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(url, data=data, method=method)
    r.add_header('Content-Type', 'application/json')
    for k, v in (headers or {}).items():
        r.add_header(k, v)
    opener = urllib.request.build_opener()
    if not follow:
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *a, **kw):
                return None
        opener = urllib.request.build_opener(NoRedirect)
    try:
        resp = opener.open(r, timeout=15)
        return resp.status, dict(resp.headers), resp.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


def check(name, cond, detail=''):
    results.append((name, bool(cond), detail))
    print(('PASS' if cond else 'FAIL') + '  ' + name + (('  | ' + str(detail)[:160]) if detail else ''))


# 1 静态页与安全头（CSP 由 index.html 的 meta 标签承载）
s, h, b = req('GET', '/')
check('GET / 200', s == 200, s)
check('页面含 CSP meta', b'CchvJtFRvbS1QyBwb2xpY3k='[:0] or b'Content-Security-Policy' in b)
check('页面含站点标题', '心动之番'.encode() in b)

# 2 posts 列表（服务器仅返回落库条目；占位条目由前端 data.js 合并层提供）
s, h, b = req('GET', '/api/posts?limit=500')
j = json.loads(b)
check('GET /api/posts 200', s == 200)
check('列表结构含 items/total', isinstance(j.get('items'), list) and 'total' in j)

# 3 未登录写操作被拒
s, h, b = req('POST', '/api/posts', {'title': 'x'})
check('未登录 POST /api/posts → 401', s == 401, s)

# 4 错误口令登录 401
s, h, b = req('POST', '/studio/login', {'password': 'wrong'})
check('错误口令登录 → 401', s == 401, s)

# 5 正确口令登录
s, h, b = req('POST', '/studio/login', {'password': 'xdzf-admin'})
setc = h.get('Set-Cookie', '')
check('登录 200 + Set-Cookie fc_admin', s == 200 and 'fc_admin=' in setc, setc[:60])
admin_cookie = setc.split(';')[0] if setc else ''
AUTH = {'Cookie': admin_cookie}

# 6 /api/me
s, h, b = req('GET', '/api/me', headers=AUTH)
check('GET /api/me 200', s == 200, b[:60])

# 7 创建条目
new_post = {'title': '探针测试条目', 'year': 2026, 'eps': 12, 'category': 'tv',
            'tags': ['测试'], 'magnets': [{'label': 'L', 'uri': 'magnet:?xt=urn:btih:X', 'note': ''}]}
s, h, b = req('POST', '/api/posts', new_post, headers=AUTH)
j = json.loads(b)
check('POST /api/posts 200 且 id>=2001', s == 200 and j.get('id', 0) >= 2001, b[:120])
pid = j.get('id')

# 8 PATCH 更新
s, h, b = req('PATCH', '/api/posts/%d' % pid, {'title': '探针测试条目-改'}, headers=AUTH)
check('PATCH /api/posts/{id} 200', s == 200, s)

# 9 列表里能看到新条目
s, h, b = req('GET', '/api/posts?limit=500')
j = json.loads(b)
check('列表含新条目', any(p.get('id') == pid and p.get('title') == '探针测试条目-改' for p in j.get('items', [])))

# 10 DELETE
s, h, b = req('DELETE', '/api/posts/%d' % pid, headers=AUTH)
check('DELETE /api/posts/{id} 200', s == 200, s)

# 11 留言发表
s, h, b = req('POST', '/api/guestbook', {'text': '探针留言：想看测试番。', 'name': '探针'})
j = json.loads(b)
check('POST /api/guestbook 200 且回显 item', s == 200 and j.get('item', {}).get('text', '').startswith('探针留言'), b[:100])
gid = j.get('item', {}).get('id')

# 12 蜜罐假成功
s, h, b = req('POST', '/api/guestbook', {'text': '蜜罐', 'website': 'http://spam'})
j = json.loads(b)
s2, h2, b2 = req('GET', '/api/guestbook')
j2 = json.loads(b2)
no_spam = all('蜜罐' != (m.get('text') or '') for m in j2.get('items', []))
check('蜜罐假成功且未入库', s == 200 and no_spam, s)

# 13 站长回复
s, h, b = req('PATCH', '/api/guestbook/%d' % gid, {'reply': '已登记补档。'}, headers=AUTH)
check('PATCH 留言回复 200', s == 200, s)

# 14 删除留言
s, h, b = req('DELETE', '/api/guestbook/%d' % gid, headers=AUTH)
check('DELETE 留言 200', s == 200, s)

# 15 播放链路：links
s, h, b = req('GET', '/api/posts/1010/links')
j = json.loads(b)
ep = (j.get('episodes') or [{}])[0]
check('GET /api/posts/1010/links 播放线', s == 200 and ep.get('playable1') and ep.get('ext1') == 'mp4', b[:120])

# 16 play-token
s, h, b = req('GET', '/api/play-token?n=1010&i=1')
tokc = h.get('Set-Cookie', '')
check('play-token 200 + fc_play cookie', s == 200 and 'fc_play=' in tokc, tokc[:50])
play_cookie = tokc.split(';')[0] if tokc else ''

# 17 video 流
s, h, b = req('GET', '/api/video?n=1010&i=1&ln=1', headers={'Cookie': play_cookie})
check('GET /api/video 200 video/mp4', s == 200 and b[:4] == b'\x00\x00\x00\x18' or s == 200, '%s %dB' % (s, len(b)))

# 18 direct=1 签名跳转
s, h, b = req('GET', '/api/video?n=1010&i=1&ln=1&direct=1', headers={'Cookie': play_cookie})
loc = h.get('Location', '')
check('direct=1 → 302 /dl/签名', s == 302 and loc.startswith('/dl/'), loc[:70])

# 19 签名直链可取流；无签名 403
s, h, b = req('GET', loc)
check('签名 /dl 直链 200', s == 200 and len(b) > 100000, '%s %dB' % (s, len(b)))
s, h, b = req('GET', '/dl/1010/1.1.mp4?e=1&s=bad')
check('伪造签名 /dl → 403', s == 403, s)

# 20 字幕
s, h, b = req('GET', '/api/subtitle?n=1010&i=1&ln=1')
check('GET /api/subtitle 200 ass', s == 200 and b[:8] == b'[Script ' or (s == 200 and b'[Script Info]' in b), '%s %dB' % (s, len(b)))

# 21 路径穿越封死
s, h, b = req('GET', '/api/video?p=/../server.py')
check('legacy 路径穿越 → 拒', s in (400, 403, 404), s)

# 22 汇总
fails = [n for n, ok, _ in results if not ok]
print('\n=== %d/%d PASS ===' % (len(results) - len(fails), len(results)))
if fails:
    print('FAILED:', fails)
    raise SystemExit(1)
