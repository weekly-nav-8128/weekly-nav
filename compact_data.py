#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Create a compact data.json for fast browser loading."""
import json, os

ROOT = os.path.dirname(os.path.abspath(__file__))
d = json.load(open(os.path.join(ROOT, 'data.json'), encoding='utf-8'))

entries = []
for e in d['entries']:
    entries.append([
        e['id'], e['issue'], e['section'], e['title'], e['desc'],
        e['url'], e['domain'], e['lang'], e['tags'], e['image'], e['year'], e['date']
    ])

out = {
    'm': d['meta'],
    'i': [[x['issue'], x['title'], x['year'], x['month'], x['date']] for x in d['issues']],
    'e': entries,
    'stats': d['stats'],
}
p = os.path.join(ROOT, 'data.json')
with open(p, 'w', encoding='utf-8') as f:
    json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
print('compact size:', os.path.getsize(p)//1024, 'KB')
