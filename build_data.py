#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Parse ruanyf/weekly markdown files into structured navigation data."""
import json, re, os, hashlib
from urllib.parse import urlparse

ROOT = os.path.dirname(os.path.abspath(__file__))
DOCS = os.path.join(ROOT, '..', 'weekly-src', 'docs')
README = os.path.join(ROOT, '..', 'weekly-src', 'README.md')

SECTION_MAP = {
    '科技动态': '科技动态', '新闻': '科技动态', '资讯': '科技动态',
    '文章': '文章', '文摘': '文摘',
    '工具': '工具', '软件': '工具', 'AI 相关软件': '工具',
    '资源': '资源',
    '图片': '图片', '本周图片': '图片', '图片和视频': '图片', '图片与视频': '图片', '每周图片': '图片', '封面': '图片', '封面图': '图片', '封面图片': '图片',
    '言论': '金句', '本周金句': '金句', '言论与数字': '金句', '言论和数字': '金句', '一句话消息': '金句',
    'AI 相关': 'AI/大模型',
    '教程': '教育/学习',
    '新奇': '科技动态',
    '招聘信息': '其他', '活动': '其他', '活动消息': '其他', '鸣谢': '其他', '订阅': '其他',
    '欢迎订阅': '其他', '说明': '其他', '刊首语': '其他', '回顾': '其他',
    '历史上的本周': '其他', '往年回顾': '其他',
}

TAG_RULES = [
    ('AI/大模型', ['ai', '人工智能', '大模型', '机器学习', '深度学习', '神经网络', 'gpt', 'llm', 'chatgpt', 'agent', 'claude', 'gemini', 'diffusion', 'stable diffusion', 'midjourney', 'copilot', 'transformer', '语言模型', '生成式']),
    ('前端', ['前端', 'javascript', 'typescript', 'css', 'html', 'react', 'vue', 'angular', 'svelte', '浏览器', 'web', 'node.js', 'nodejs', 'webpack', 'vite', 'next.js', 'tailwind', 'jquery', 'dom', '网页']),
    ('后端/服务端', ['后端', '服务端', '服务器', '数据库', 'database', 'sql', 'mysql', 'postgresql', 'redis', 'nginx', 'docker', 'kubernetes', 'linux', 'api', '微服务', '分布式', '缓存', '消息队列', '云计算', '云原生', 'rpc']),
    ('开源/项目', ['github', '开源', 'gitlab', 'open source', 'opensource', '项目', '仓库', 'bitbucket', 'gitee']),
    ('教育/学习', ['教育', '学习', '教程', '课程', '大学', '学校', '学生', '考研', '培训', '读书', '书籍', '电子书', '论文', '知识', '考试', '老师', '教授']),
    ('图像/设计', ['设计', '图像', '图片', '摄影', '视频', 'ui', 'ux', 'figma', 'photoshop', '图标', '字体', '排版', '可视化', '绘图', '动画', 'svg']),
    ('安全/隐私', ['安全', '隐私', '加密', '漏洞', '黑客', '密码', '认证', '病毒', '攻击', '后门', '监控', ' surveillance']),
    ('硬件/设备', ['硬件', '芯片', 'cpu', 'gpu', '手机', '电脑', '笔记本', '显示器', '键盘', '鼠标', '电池', '传感器', '机器人', '无人机', '半导体']),
    ('创业/商业', ['创业', '商业', '公司', '融资', '投资', '市场', '商业模式', '赚钱', '收入', 'IPO', '上市', '估值', '裁员', '招聘', '就业', '职场']),
    ('数据/统计', ['数据', '统计', '调查', '报告', '数字', '图表', '分析', 'research', 'survey']),
    ('游戏/娱乐', ['游戏', '电影', '音乐', '视频', '小说', '漫画', '娱乐', '游戏机', 'steam']),
    ('科学/自然', ['科学', '物理', '化学', '生物', '天文', '气候', '地球', '宇宙', '数学', 'environment', 'nature']),
    ('独立开发/创业', ['独立开发', '独立软件', '自由职业', '副业', '个人项目', 'indie', 'solo']),
]

MONTHS = {'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10,'十一':11,'十二':12}

def parse_readme():
    text = open(README, encoding='utf-8').read()
    issues = {}
    year = month = None
    for line in text.splitlines():
        m = re.match(r'^## (\d{4})\s*$', line)
        if m: year = int(m.group(1)); continue
        m = re.match(r'^\*\*(.+?)月\*\*\s*$', line)
        if m: month = MONTHS.get(m.group(1).strip()); continue
        m = re.match(r'^- 第 (\d+) 期：\[(.+?)\]\(docs/issue-\d+\.md\)', line)
        if m and year and month:
            num = int(m.group(1))
            issues[num] = {'issue': num, 'title': m.group(2), 'year': year, 'month': month,
                           'date': f'{year}-{month:02d}', 'url': f'https://github.com/ruanyf/weekly/blob/master/docs/issue-{num}.md'}
    return issues

LINK_RE = re.compile(r'\[([^\]]*)\]\((https?://[^\s\)]+)\)')
IMG_RE = re.compile(r'!\[[^\]]*\]\((https?://[^\s\)]+)\)')

def clean_text(s):
    s = IMG_RE.sub('', s)
    s = LINK_RE.sub(lambda m: m.group(1), s)
    s = re.sub(r'^>\s?', '', s, flags=re.M)
    s = re.sub(r'[*_`#]', '', s)
    s = re.sub(r'\s+', ' ', s).strip()
    return s

def domain_of(url):
    try: return urlparse(url).netloc.replace('www.', '')
    except: return ''

def classify_tags(title, desc, section):
    text = (title + ' ' + desc).lower()
    tags = []
    for tag, kws in TAG_RULES:
        if any(kw in text for kw in kws): tags.append(tag)
    if section == 'AI/大模型' and 'AI/大模型' not in tags: tags.insert(0, 'AI/大模型')
    if section == '工具' and '开源/项目' not in tags and 'github.com' in text: tags.append('开源/项目')
    if not tags: tags = ['其他']
    return tags[:4]

def detect_lang(entry_text):
    m = re.search(r'（(英文|法文|日文|德文|韩文|西班牙文|俄文)）', entry_text)
    if m: return m.group(1)
    return '中文'

def parse_issue(path, meta):
    raw = open(path, encoding='utf-8').read()
    lines = raw.splitlines()
    # issue title
    title = meta['title']
    for line in lines[:5]:
        m = re.match(r'^#\s+(?:科技爱好者周刊|每周分享)[（(]第\s*(\d+)\s*期[)）][：:]?\s*(.*)', line)
        if m: title = m.group(2).strip() or title; break
        m = re.match(r'^#\s*(.+)$', line)
        if m: title = re.sub(r'^科技爱好者周刊[（(]第\d+期[)）][：:]\s*', '', m.group(1)).strip() or title
        if '第' in line: break
    # split sections
    sections = []
    cur = None
    for line in lines:
        m = re.match(r'^##\s+(.+?)\s*$', line)
        if m:
            name = m.group(1).strip()
            cur = {'raw': name, 'norm': SECTION_MAP.get(name, None), 'lines': []}
            sections.append(cur)
        elif cur is not None:
            cur['lines'].append(line)
    entries = []
    for sec in sections:
        norm = sec['norm'] or '其他'
        text = '\n'.join(sec['lines'])
        # split by numbered items
        parts = re.split(r'(?m)^(\d+)\s*、\s*', text)
        for i in range(1, len(parts), 2):
            num = parts[i]
            body = parts[i+1] if i+1 < len(parts) else ''
            body = body.strip()
            if not body: continue
            # title: find first markdown link with URL; otherwise first line text
            links = LINK_RE.findall(body)
            first_line = body.split('\n')[0].strip()
            if links:
                link_text, url = links[0]
                title_text = clean_text(first_line)
                # strip language markers
                title_text = re.sub(r'（(?:英文|法文|日文|德文|韩文|西班牙文|俄文)）', '', title_text).strip()
                if not title_text: title_text = clean_text(link_text)
            else:
                url = ''
                title_text = clean_text(first_line)
                if not title_text or len(title_text) < 2: continue
            # remove title line from body for description
            desc_raw = body[len(body.split('\n')[0]):].strip()
            # if first line only has the title link, desc starts after
            desc = clean_text(desc_raw)
            desc = re.sub(r'^，?\s*by\s+.*$', '', desc, flags=re.I).strip()
            if not desc:
                # fallback: use remainder of first line after the link
                idx = first_line.find(')' ) if url else -1
                if idx > 0:
                    tail = first_line[idx+1:].strip(' ，,。;；')
                    desc = clean_text(tail)
            if not title_text or len(title_text) < 2: continue
            lang = detect_lang(first_line + ' ' + desc[:100])
            tags = classify_tags(title_text, desc, norm)
            imgs = IMG_RE.findall(body)
            entries.append({
                'id': hashlib.md5(f"{meta['issue']}-{norm}-{num}-{title_text}".encode()).hexdigest()[:12],
                'issue': meta['issue'], 'issueTitle': title, 'year': meta['year'], 'date': meta['date'],
                'section': norm, 'title': title_text[:200], 'desc': desc[:1200],
                'url': url, 'domain': domain_of(url), 'lang': lang, 'tags': tags,
                'image': imgs[0] if imgs else '', 'allLinks': [u for _, u in links],
            })
    return title, entries

def main():
    issues = parse_readme()
    all_entries = []
    issue_titles = {}
    for num in sorted(issues):
        path = os.path.join(DOCS, f'issue-{num}.md')
        if not os.path.exists(path): continue
        title, entries = parse_issue(path, issues[num])
        issues[num]['title'] = title
        issue_titles[num] = title
        all_entries.extend(entries)
    # stats — count from raw markdown to match the reference site
    all_links = []
    word_count = 0
    for num in issues:
        p = os.path.join(DOCS, f'issue-{num}.md')
        if os.path.exists(p):
            t = open(p, encoding='utf-8').read()
            all_links.extend(re.findall(r'https?://[^\s\)]+', t))
            word_count += len(t)
    tool_count = sum(1 for e in all_entries if e['section'] == '工具')
    from collections import Counter
    tag_counter = Counter(t for e in all_entries for t in e['tags'])
    section_counter = Counter(e['section'] for e in all_entries)
    year_counter = Counter(e['year'] for e in all_entries)
    domain_counter = Counter(e['domain'] for e in all_entries if e['domain'])
    data = {
        'meta': {
            'generated': '2026-12-01',
            'source': 'https://github.com/ruanyf/weekly',
            'issues': len(issues),
            'entries': len(all_entries),
            'links': len(all_links),
            'uniqueLinks': len(set(all_links)),
            'tools': tool_count,
            'words': word_count,
        },
        'issues': [issues[n] for n in sorted(issues)],
        'entries': all_entries,
        'stats': {
            'tags': tag_counter.most_common(),
            'sections': section_counter.most_common(),
            'years': sorted(year_counter.items()),
            'domains': domain_counter.most_common(40),
        }
    }
    out = os.path.join(ROOT, 'data.json')
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    print(json.dumps(data['meta'], ensure_ascii=False, indent=2))
    print('sections:', data['stats']['sections'])
    print('tags:', data['stats']['tags'][:15])
    print('size:', os.path.getsize(out)//1024, 'KB')

if __name__ == '__main__':
    main()
