#!/usr/bin/env python3
"""
修复：现网 DOMAIN-SET reject.conf 含 .wxs.qq.com，会整域拦掉微信广告组件的
UI 素材（wxa.wxs.qq.com 的 xmark_black.png 跳过按钮、feedback_icon*.png、
渐变遮罩；wxsnsdythumb.wxs.qq.com 的遮罩）。按 2026-11 真机抓包报告，
拦掉这些素材会导致广告"关不掉、白块盖页面"。

本脚本在 [Rule] 段里、DOMAIN-SET reject.conf 之前插入两条精确 DIRECT 白名单，
保留 wximg.wxs.qq.com 继续被 REJECT（素材仍拦）。

用法：
  python3 fix-ui-whitelist.py --check    预览
  python3 fix-ui-whitelist.py --apply    落盘
  python3 fix-ui-whitelist.py --revert   移除
"""
import json, subprocess, sys, re

MARK = '# > 微信广告组件 UI 白名单（保留跳过/关闭按钮，勿删）'
LINES = [
    # 抓包报告：wxa.wxs.qq.com/images/wxapp/ 是广告组件 UI（xmark_black 关闭按钮、
    # feedback_icon、image_cover2、渐变遮罩），拦了会导致广告关不掉、白块盖页面。
    'DOMAIN,wxa.wxs.qq.com,DIRECT',
    # wxsnsdythumb.wxs.qq.com 实测为黑色渐变遮罩，属正常 UI，同样放行。
    'DOMAIN,wxsnsdythumb.wxs.qq.com,DIRECT',
]
BLOCK = '\n'.join([MARK] + LINES + ['# > /微信广告组件 UI 白名单'])


def surge(tool, args):
    r = subprocess.run(['minis-mcp-cli', 'call', 'surge', tool, json.dumps(args, ensure_ascii=False)],
                       capture_output=True, text=True, timeout=120)
    o = json.loads(r.stdout.strip())
    if o.get('isError'):
        raise RuntimeError(r.stdout[:500])
    txt = o['result']['content'][0]['text']
    try:
        return json.loads(txt)
    except json.JSONDecodeError:
        return txt


def parse_section(raw):
    m = re.search(r'^Revision:\s*(\S+)\s*$', raw, re.M)
    rev = m.group(1) if m else ''
    m = re.search(r'^Lines:\s*\d+\s*$', raw, re.M)
    return rev, (raw[m.end():].lstrip('\n') if m else raw).rstrip('\n')


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else '--check'
    raw = surge('get_profile_section', {'section': 'Rule'})
    rev, body = parse_section(raw)
    print(f'[Rule] revision={rev} lines={len(body.splitlines())}')

    anchor = '# > 广告拦截/隐私保护/病毒拦截/钓鱼和诈骗域名拦截'
    if mode == '--revert':
        new = re.sub(re.escape(MARK) + r'.*?# > /微信广告组件 UI 白名单\n?', '', body, flags=re.S).rstrip('\n')
        print('[revert] 移除白名单块')
        r = surge('replace_profile_section', {'section': 'Rule', 'revision': rev, 'content': new})
        print(str(r)[:400]); return

    if MARK in body:
        new = re.sub(re.escape(MARK) + r'.*?# > /微信广告组件 UI 白名单', BLOCK, body, flags=re.S)
        print('[apply] 替换已存在的白名单块')
    else:
        if anchor not in body:
            raise RuntimeError('未找到锚点行：' + anchor)
        new = body.replace(anchor, BLOCK + '\n' + anchor, 1)
        print('[apply] 在 REJECT 规则之前插入白名单块')

    print('\n--- 插入内容 ---\n' + BLOCK)
    if mode != '--apply':
        print('\n[check-only] 未写入。')
        return

    r = surge('replace_profile_section', {'section': 'Rule', 'revision': rev, 'content': new})
    print('\n[apply] result:', str(r)[:400])

    print('\n[verify] match_rule 抽样：')
    for u in ['https://wxa.wxs.qq.com/images/wxapp/xmark_black.png',
              'https://wxsnsdythumb.wxs.qq.com/abc',
              'https://wximg.wxs.qq.com/141/20204/snscosdownload/x']:
        m = surge('match_rule', {'target': u})
        print(' ', u, '->', m.get('final') or m.get('policy') or str(m)[:100])


if __name__ == '__main__':
    main()
