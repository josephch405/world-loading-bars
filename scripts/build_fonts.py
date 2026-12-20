#!/usr/bin/env python3
"""Self-host the site's webfonts with a glyph-subset latin face.

Why: the Google Fonts latin files were ~207 KB of every page's first
load (Newsreader opsz variable alone 132 KB). This script downloads the
exact files Google serves for the css2 request below, then for the
*latin* subset only:

  1. narrows the variable weight axis to the weights the site's
     @font-face descriptors actually expose (Newsreader wght 400:500,
     IBM Plex Sans wght 400:600; Newsreader's opsz axis is left fully
     intact, so optical sizing renders exactly as before), and
  2. subsets glyphs to printable ASCII plus the non-ASCII characters
     the site uses (CHARSET_EXTRA below).

Every other subset (latin-ext, vietnamese, cyrillic, greek, symbols2)
is copied verbatim, and the full latin file is kept as a second
@font-face whose unicode-range is Google's latin range minus the
subset's codepoints. So a character outside the subset still renders
in the real font -- it just downloads the full latin file on the rare
page that needs it. Net effect: identical rendering, ~98 KB of fonts
on a normal first load instead of ~207 KB, and no third-party font
requests. Trade-off: GitHub Pages serves fonts/ with max-age=600
(revalidated with a cheap 304) instead of gstatic's 1-year cache.

Output (committed; GitHub Pages serves it as-is):
  fonts/*.woff2   subset + full latin + other subsets
  fonts.css       @font-face rules mirroring Google's descriptors

Re-run after changing the families/weights in CSS2_URL or the charset.
Requires fonttools + brotli (`uv run --with fonttools --with brotli
python scripts/build_fonts.py`). To revert to Google Fonts, restore
the three <link> tags (preconnect x2 + css2 stylesheet) in each page
and in scripts/build_question_pages.py; nothing else depends on this.

Licenses: Newsreader and IBM Plex are SIL OFL 1.1; see
fonts/LICENSE-*.txt. Subsetting/instancing is permitted under OFL.
"""

import hashlib
import os
import re
import subprocess
import sys
import tempfile
import urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
FONTS_DIR = os.path.join(ROOT, 'fonts')
CSS2_URL = (
    'https://fonts.googleapis.com/css2'
    '?family=IBM+Plex+Mono:wght@400;500'
    '&family=IBM+Plex+Sans:wght@400;500;600'
    '&family=Newsreader:opsz,wght@6..72,400;6..72,500'
    '&display=swap'
)
# A modern-browser UA is required or Google serves TTF instead of woff2
# subset files.
UA = ('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 '
      'Chrome/120 Safari/537.36')

# Printable ASCII plus every non-ASCII character used in site copy,
# JS strings, and data JSON as of 2026-12-20, plus curly quotes and
# ellipsis for future copy. Characters a font lacks (e.g. U+2192,
# U+2082 in the latin files) are dropped by the subsetter and excluded
# from the generated unicode-range, preserving today's fallback.
CHARSET = ''.join(chr(c) for c in range(0x20, 0x7F)) + \
    '\u00a0\u00b7\u2019\u2013\u2014\u2022\u00d7\u00b0\u00a2\u00b9\u00b2' \
    '\u201c\u201d\u2018\u2026\u2192\u2082\u2084\u2076'

# Partial instancing for the latin subset, per family. Only the weight
# axis is narrowed, to exactly the weights exposed by the @font-face
# descriptors Google emits (so font matching cannot tell the
# difference). Newsreader's opsz axis is deliberately untouched.
INSTANCE_AXES = {
    'Newsreader': ['wght=400:500'],
    'IBM Plex Sans': ['wght=400:600'],
    'IBM Plex Mono': [],
}


def fetch(url):
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read()


def slug(family):
    return re.sub(r'[^a-z0-9]+', '-', family.lower()).strip('-')


def parse_faces(css):
    faces = []
    for subset, body in re.findall(
            r'/\* (\S+) \*/\s*@font-face \{(.*?)\}', css, re.S):
        faces.append({
            'subset': subset,
            'family': re.search(r"font-family: '([^']+)'", body).group(1),
            'style': re.search(r'font-style: ([^;]+);', body).group(1),
            'weight': re.search(r'font-weight: ([^;]+);', body).group(1),
            'url': re.search(r'url\((https://[^)]+)\)', body).group(1),
            'unicode_range': re.search(
                r'unicode-range: ([^;]+);', body).group(1),
        })
    return faces


def range_codepoints(spec):
    """Expand a CSS unicode-range value to a set of codepoints."""
    points = set()
    for part in spec.split(','):
        part = part.strip().removeprefix('U+')
        if '-' in part:
            lo, hi = part.split('-')
            points.update(range(int(lo, 16), int(hi, 16) + 1))
        elif '?' in part:
            lo = int(part.replace('?', '0'), 16)
            hi = int(part.replace('?', 'F'), 16)
            points.update(range(lo, hi + 1))
        else:
            points.add(int(part, 16))
    return points


def codepoints_range(points):
    """Format a set of codepoints as a compact CSS unicode-range."""
    ordered = sorted(points)
    parts, start, prev = [], ordered[0], ordered[0]
    for cp in ordered[1:]:
        if cp == prev + 1:
            prev = cp
            continue
        parts.append((start, prev))
        start = prev = cp
    parts.append((start, prev))
    return ', '.join(
        f'U+{lo:04X}' if lo == hi else f'U+{lo:04X}-{hi:04X}'
        for lo, hi in parts)


def run(cmd):
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit(f'command failed: {" ".join(cmd)}\n{result.stderr}')


def make_subset(src_bytes, family, tmpdir):
    """Instance (weight axis only) + glyph-subset one latin file.

    Returns (woff2_bytes, cmap_codepoints).
    """
    from fontTools.ttLib import TTFont

    src = os.path.join(tmpdir, 'src.woff2')
    with open(src, 'wb') as f:
        f.write(src_bytes)
    axes = INSTANCE_AXES[family]
    if axes:
        instanced = os.path.join(tmpdir, 'instanced.woff2')
        run([sys.executable, '-m', 'fontTools.varLib.instancer', src,
             *axes, '-o', instanced])
        src = instanced
    charset_file = os.path.join(tmpdir, 'charset.txt')
    with open(charset_file, 'w', encoding='utf-8') as f:
        f.write(CHARSET)
    out = os.path.join(tmpdir, 'subset.woff2')
    run([sys.executable, '-m', 'fontTools.subset', src,
         f'--text-file={charset_file}', '--flavor=woff2',
         f'--output-file={out}', '--layout-features=*',
         '--name-IDs=*', '--notdef-outline', '--recommended-glyphs'])
    with open(out, 'rb') as f:
        data = f.read()
    return data, set(TTFont(out).getBestCmap())


def main():
    css = fetch(CSS2_URL).decode('utf-8')
    faces = parse_faces(css)
    if not faces:
        sys.exit('no @font-face rules parsed from Google Fonts CSS')

    os.makedirs(FONTS_DIR, exist_ok=True)
    downloads = {}   # url -> bytes
    local_name = {}  # url -> filename under fonts/ (full file)
    for face in faces:
        if face['url'] not in downloads:
            downloads[face['url']] = fetch(face['url'])
    # Name full files descriptively; a file shared across weights
    # (the variable fonts) gets no weight suffix.
    weights_per_url = {}
    for face in faces:
        weights_per_url.setdefault(face['url'], set()).add(face['weight'])
    for face in faces:
        if face['url'] in local_name:
            continue
        name = f"{slug(face['family'])}-{face['subset']}"
        if len(weights_per_url[face['url']]) == 1:
            name += f"-{face['weight']}"
        local_name[face['url']] = name + '.woff2'
    for url, name in local_name.items():
        with open(os.path.join(FONTS_DIR, name), 'wb') as f:
            f.write(downloads[url])

    # Build one subset per distinct latin file.
    subsets = {}  # url -> (filename, cmap)
    with tempfile.TemporaryDirectory() as tmpdir:
        for face in faces:
            if face['subset'] != 'latin' or face['url'] in subsets:
                continue
            data, cmap = make_subset(downloads[face['url']],
                                     face['family'], tmpdir)
            digest = hashlib.sha256(data).hexdigest()[:8]
            name = (f"{slug(face['family'])}-latin-subset-{digest}.woff2")
            with open(os.path.join(FONTS_DIR, name), 'wb') as f:
                f.write(data)
            subsets[face['url']] = (name, cmap)
            print(f"{face['family']}: latin {len(downloads[face['url']])} B"
                  f" -> subset {len(data)} B ({name})")

    # Drop stale subset files from previous runs.
    keep = set(local_name.values()) | {n for n, _ in subsets.values()}
    for name in os.listdir(FONTS_DIR):
        if name.endswith('.woff2') and name not in keep:
            os.remove(os.path.join(FONTS_DIR, name))
            print(f'removed stale {name}')

    lines = [
        '/* Generated by scripts/build_fonts.py -- do not edit by hand.',
        '   Self-hosted copies of the Google Fonts files for Newsreader,',
        '   IBM Plex Sans and IBM Plex Mono (SIL OFL 1.1, see',
        '   fonts/LICENSE-*.txt). The latin faces are split in two: a',
        '   glyph-subset file covering the characters the site uses',
        '   (weight axis narrowed to the exposed weights; Newsreader',
        '   opsz untouched), and the full latin file for the remaining',
        '   codepoints, downloaded only if a page needs one. */',
        '',
    ]
    for face in faces:
        def block(filename, unicode_range, comment):
            return [
                f'/* {comment} */',
                '@font-face {',
                f"  font-family: '{face['family']}';",
                f"  font-style: {face['style']};",
                f"  font-weight: {face['weight']};",
                '  font-display: swap;',
                f"  src: url(fonts/{filename}) format('woff2');",
                f'  unicode-range: {unicode_range};',
                '}',
                '',
            ]
        if face['subset'] == 'latin':
            subset_name, cmap = subsets[face['url']]
            latin_points = range_codepoints(face['unicode_range'])
            lines += block(subset_name, codepoints_range(cmap),
                           f"{face['family']} latin subset")
            lines += block(local_name[face['url']],
                           codepoints_range(latin_points - cmap),
                           f"{face['family']} latin (remaining glyphs)")
        else:
            lines += block(local_name[face['url']],
                           face['unicode_range'],
                           f"{face['family']} {face['subset']}")
    with open(os.path.join(ROOT, 'fonts.css'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    print(f'wrote fonts.css ({len(faces)} Google faces, '
          f'{len(subsets)} latin subsets)')


if __name__ == '__main__':
    main()
