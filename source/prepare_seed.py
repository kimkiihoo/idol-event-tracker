"""生成公开空白安装种子数据及紧凑型通用离线拼音字典。

绝不读取桌面端记录、配置、照片或备份。个人数据仅能由用户在应用内主动导入恢复。
"""
from pathlib import Path
import json
import re

ROOT = Path(__file__).resolve().parent
ASSETS = ROOT / 'app/src/main/assets'
CHAR_RANGE = range(0x3400, 0xA000)


def public_seed():
    return {
        'format': 'idol-tracker-backup',
        'version': 7,
        'app_version': '1.4.1',
        'records': [],
        'members': [],
        'config': {'monthly_budget': 0, 'backup_reminder_days': 0},
        'assets': {'images': {}},
    }


def _load_existing_dictionary(pinyin_path: Path):
    source = pinyin_path.read_text(encoding='utf-8').strip()
    flat_prefix = 'window.IdolPinyin='
    if source.startswith(flat_prefix) and source.endswith(';'):
        return json.loads(source[len(flat_prefix):-1])
    match = re.match(
        r'^\(function\(b,e\)\{[\s\S]*?\}\)\((\{[\s\S]*\}),("(?:[^"\\]|\\.)*")\);?$',
        source,
    )
    if not match:
        raise RuntimeError('缺少 pypinyin，且未找到可复用的通用离线拼音字典。')
    buckets = json.loads(match.group(1))
    identities = json.loads(match.group(2))
    dictionary = {}
    for py, chars in buckets.items():
        for ch in chars:
            dictionary[ch] = py
    for ch in identities:
        dictionary[ch] = ch
    return dictionary


def encode_compact_pinyin(dictionary: dict) -> str:
    buckets = {}
    identities = []
    for code in CHAR_RANGE:
        ch = chr(code)
        value = dictionary[ch]
        if value == ch:
            identities.append(ch)
        else:
            buckets.setdefault(value, []).append(ch)
    compact_buckets = {py: ''.join(chars) for py, chars in sorted(buckets.items())}
    buckets_json = json.dumps(compact_buckets, ensure_ascii=False, separators=(',', ':'))
    identities_json = json.dumps(''.join(identities), ensure_ascii=False)
    return (
        '(function(b,e){var m={};'
        'for(var k in b){var s=b[k];for(var i=0;i<s.length;i++)m[s[i]]=k;}'
        'for(var j=0;j<e.length;j++)m[e[j]]=e[j];'
        'window.IdolPinyin=m;'
        '})(' + buckets_json + ',' + identities_json + ');\n'
    )


def main():
    ASSETS.mkdir(parents=True, exist_ok=True)
    (ASSETS / 'www').mkdir(exist_ok=True)
    (ASSETS / 'seed-backup.json').write_text(
        json.dumps(public_seed(), ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8',
    )
    pinyin_path = ASSETS / 'www/pinyin.js'
    try:
        from pypinyin import lazy_pinyin
        dictionary = {chr(code): lazy_pinyin(chr(code))[0] for code in CHAR_RANGE}
    except ImportError:
        dictionary = _load_existing_dictionary(pinyin_path)

    if set(dictionary) != {chr(code) for code in CHAR_RANGE}:
        raise RuntimeError('通用拼音字典的字符范围不完整。')
    if any(
        not isinstance(value, str) or not (value == key or (value.isascii() and value.isalpha()))
        for key, value in dictionary.items()
    ):
        raise RuntimeError('通用拼音字典包含异常内容。')

    pinyin_path.write_text(encode_compact_pinyin(dictionary), encoding='utf-8')
    print(
        f'Public seed generated: records=0, interactions=0, images=0, monthly_budget=0; '
        f'pinyin.js={pinyin_path.stat().st_size} bytes. No desktop data read.'
    )


if __name__ == '__main__':
    main()
