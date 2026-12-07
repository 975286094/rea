#!/usr/bin/env python3
"""
部署器：把微信小程序广告净化脚本写进现网 Surge 配置的 [Script] / [MITM] 段。

用法：
  python3 deploy.py --check    只读取现网段内容 + 打印将写入的内容，不落盘
  python3 deploy.py --apply    追加脚本行与 MITM 主机，reload 生效
  python3 deploy.py --revert   移除本脚本行与追加的主机，恢复原状

只改两个 section；写入带 revision，Surge 全量校验失败则不落盘。
"""
import json, subprocess, sys, re

SECTION_SCRIPT, SECTION_MITM = 'Script', 'MITM'
MARK_START = '# === 微信小程序广告净化（小雅 2026-12-07）==='
MARK_END = '# === /微信小程序广告净化 ==='
RAW = 'https://raw.githubusercontent.com/975286094/rea/main/surge/wxad-blocker.js?v=1'
ARG = 'mode=normal&log=0&gif=1'

HOSTS_APPEND = [
    'wximg.wxs.qq.com', 'api.hellobike.com', '*.chelaile.net.cn',
    'atrace.chelaile.net.cn', 'cdn.web.chelaile.net.cn',
]

SCRIPT_LINES = '\n'.join([
    MARK_START,
    '微信小程序广告-请求 = type=http-request,'
    r'pattern=^https?://(?:[^/]*\.)?(?:wximg\.wxs\.qq\.com|wxs\.qq\.com|api\.hellobike\.com|chelaile\.net\.cn|ugdtimg\.com|pgdt\.gtimg\.cn|qzs\.gdtimg\.com|ad\.qq\.com|sdk\.e\.qq\.com|gdt\.qq\.com|lf-cdn-tos\.bytescm\.com|pglstatp-toutiao\.com|mobads\.baidu\.com)(?:[/:?]|$)|^https?://[^\s]*?(?:[?&]posid=|adx\.ssp\.|/goocity/flowPos/|/wxad/|/mmad/),'
    f'script-path={RAW},timeout=10,argument={ARG}',
    '微信小程序广告-响应 = type=http-response,'
    r'pattern=^https?://(?:[^/]*\.)?(?:api\.hellobike\.com|chelaile\.net\.cn|wximg\.wxs\.qq\.com|gdt\.qq\.com|ad\.qq\.com)(?:[/:?]|$),'
    f'requires-body=true,max-size=1048576,script-path={RAW},timeout=10,argument={ARG}',
    MARK_END,
])


def surge(tool, args):
    r = subprocess.run(['minis-mcp-cli', 'call', 'surge', tool, json.dumps(args, ensure_ascii=False)],
                       capture_output=True, text=True, timeout=120)
    out = r.stdout.strip()
    if not out:
        raise RuntimeError(f'{tool}: empty output; stderr={r.stderr[:300]}')
    o = json.loads(out)
    if o.get('isError'):
        raise RuntimeError(f'{tool}: {out[:500]}')
    txt = o['result']['content'][0]['text']
    # get_profile_section 返回纯文本；其它工具返回 JSON
    try:
        return json.loads(txt)
    except json.JSONDecodeError:
        return txt


def parse_section(raw):
    """拆掉 Section/File/Revision/Lines 头，返回 (revision, 正文)"""
    m = re.search(r'^Revision:\s*(\S+)\s*$', raw, re.M)
    revision = m.group(1) if m else ''
    m = re.search(r'^Lines:\s*\d+\s*$', raw, re.M)
    body = raw[m.end():].lstrip('\n') if m else raw
    return revision, body.rstrip('\n')


def replace(section, revision, content):
    return surge('replace_profile_section', {'section': section, 'revision': revision, 'content': content})


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else '--check'
    s_raw = surge('get_profile_section', {'section': SECTION_SCRIPT})
    m_raw = surge('get_profile_section', {'section': SECTION_MITM})
    s_rev, s_body = parse_section(s_raw)
    m_rev, m_body = parse_section(m_raw)
    print(f'[Script] revision={s_rev} lines={len(s_body.splitlines())}')
    print(f'[MITM]   revision={m_rev} lines={len(m_body.splitlines())}')

    if mode == '--revert':
        new_s = re.sub(re.escape(MARK_START) + r'.*?' + re.escape(MARK_END) + r'\n?', '', s_body, flags=re.S).rstrip('\n')
        new_m = m_body
        for h in HOSTS_APPEND:
            new_m = re.sub(r',\s*' + re.escape(h), '', new_m)
        print('\n--- revert: writing back ---')
        r1 = replace(SECTION_SCRIPT, s_rev, new_s)
        r2 = replace(SECTION_MITM, m_rev, new_m)
        print('Script:', str(r1)[:300])
        print('MITM  :', str(r2)[:300])
        return

    # 追加主机到 hostname 行（保留 ca-p12 / ca-passphrase 不动）
    new_m_lines = []
    for line in m_body.splitlines():
        if line.strip().startswith('hostname') and '=' in line:
            existing = line.split('=', 1)[1]
            add = [h for h in HOSTS_APPEND if h not in existing]
            line = line.rstrip() + (', ' + ', '.join(add) if add else '')
        new_m_lines.append(line)
    new_m = '\n'.join(new_m_lines)

    # 脚本段：幂等，已存在则替换
    if MARK_START in s_body:
        new_s = re.sub(re.escape(MARK_START) + r'.*?' + re.escape(MARK_END), SCRIPT_LINES, s_body, flags=re.S)
    else:
        new_s = s_body + '\n\n' + SCRIPT_LINES

    print('\n--- planned [Script] addition ---\n' + SCRIPT_LINES)
    print('\n--- planned [MITM] hostname delta ---\n' + ', '.join(HOSTS_APPEND))
    if mode != '--apply':
        print('\n[check-only] 未写入。加 --apply 落盘。')
        return

    print('\n[apply] writing [Script] ...')
    r1 = replace(SECTION_SCRIPT, s_rev, new_s)
    print(str(r1)[:400])
    print('[apply] writing [MITM] ...')
    r2 = replace(SECTION_MITM, m_rev, new_m)
    print(str(r2)[:400])
    print('\n[apply] verifying via list_scripts ...')
    scripts = surge('list_scripts', {})
    hits = [x.get('name') for x in scripts.get('scripts', []) if '微信小程序广告' in str(x.get('name'))]
    print('installed scripts:', hits)


if __name__ == '__main__':
    main()
