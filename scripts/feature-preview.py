"""Render the plugins-page feature preview scenes (zh and en).

The layout mirrors the official plugin preview structure: a soft canvas, a
header block (accent bar, blue label, big dark heading, gray subtitle), and one
white card split into a left pane (two-tone bar + status-dot rail) and a right
pane (dot rail + two rounded row cards). Everything is drawn at 2x and saved
as a 1280x720 PNG per language.
"""
from PIL import Image, ImageDraw, ImageFont

S = 2
W, H = 640 * S, 360 * S

COLORS = {
    'canvas': '#f1f3fa', 'accent': '#6274dc', 'label': '#3f54b6', 'ink': '#202840',
    'sub': '#46536a', 'card': '#ffffff', 'card_edge': '#d8dfef', 'divider': '#e2e7f3',
    'bar_track': '#e7edf5', 'bar_fill': '#6d7ee0', 'rail': '#c8d1ed', 'dot_done': '#318260',
    'dot_active': '#6579de', 'dot_idle_edge': '#9aa9ca', 'row_a': '#eaf0ff', 'row_b': '#f0f3f9',
}

FONTS = {
    'zh': ('C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/msyhbd.ttc'),
    'en': ('C:/Windows/Fonts/segoeui.ttf', 'C:/Windows/Fonts/segoeuib.ttf'),
}

TEXT = {
    'zh': {
        'label': '提示词优化',
        'heading': '发送前预览，多候选择优替换',
        'subtitle': '模板与自定义风格 · 并发与超时可控',
        'left_title': '工作流程', 'left_tag': '3 步',
        'steps': ['输入草稿', '点击星形按钮，生成多个候选', '预览确认后替换草稿'],
        'right_title': '优化候选',
        'rows': [('候选 1', '请查询天气预报，先确认范围'), ('候选 2', '用表格给出三天的天气')],
    },
    'en': {
        'label': 'Prompt Optimizer',
        'heading': 'Preview candidates before replacing your draft',
        'subtitle': 'Templates and custom styles · controlled concurrency and timeouts',
        'left_title': 'How it works', 'left_tag': '3 steps',
        'steps': ['Type your draft', 'Click the sparkles button to generate candidates',
                  'Confirm a candidate to replace the draft'],
        'right_title': 'Optimized candidates',
        'rows': [('Candidate 1', 'confirm scope first'), ('Candidate 2', 'three-day weather table')],
    },
}


def font(size, bold=False, lang='zh'):
    path = FONTS[lang][1 if bold else 0]
    return ImageFont.truetype(path, size * S)


def render(lang):
    t = TEXT[lang]
    img = Image.new('RGB', (W, H), COLORS['canvas'])
    d = ImageDraw.Draw(img)

    def rrect(x0, y0, x1, y1, radius, **kw):
        d.rounded_rectangle([x0 * S, y0 * S, x1 * S, y1 * S], radius * S, **kw)

    def line(x0, y0, x1, y1, fill, width=1):
        d.line([x0 * S, y0 * S, x1 * S, y1 * S], fill=fill, width=round(width * S))

    def dot(cx, cy, r, fill, outline=None, width=1.5):
        d.ellipse([(cx - r) * S, (cy - r) * S, (cx + r) * S, (cy + r) * S],
                  fill=fill, outline=outline, width=round(width * S))

    def text(x, baseline, value, size, color, bold=False):
        d.text((x * S, baseline * S), value, font=font(size, bold, lang), fill=color, anchor='ls')

    # Canvas tile with the official corner radius.
    rrect(0, 0, 640, 360, 12, fill=COLORS['canvas'])

    # Header block (the official nested stage starts 30px down).
    rrect(32, 58, 36, 70, 2, fill=COLORS['accent'])
    text(44, 69, t['label'], 11, COLORS['label'], bold=True)
    text(34, 108, t['heading'], 19, COLORS['ink'], bold=True)
    text(36, 130, t['subtitle'], 10.5, COLORS['sub'])

    # Main card with the two panes.
    rrect(32, 152, 608, 298, 13, fill=COLORS['card'], outline=COLORS['card_edge'], width=1)
    line(335, 153, 335, 297, COLORS['divider'])

    # Left pane: heading, two-tone bar, status-dot rail.
    text(51, 181, t['left_title'], 11, COLORS['ink'], bold=True)
    text(285, 181, t['left_tag'], 11, COLORS['label'], bold=True)
    rrect(50, 192, 312, 198, 3, fill=COLORS['bar_track'])
    rrect(50, 192, 233, 198, 3, fill=COLORS['bar_fill'])
    line(56, 215, 56, 273, COLORS['rail'], 1.5)
    dot(56, 218, 5, COLORS['dot_done'])
    dot(56, 243, 5, COLORS['dot_active'])
    dot(56, 268, 5, COLORS['card'], outline=COLORS['dot_idle_edge'])
    text(72, 221.5, t['steps'][0], 10, COLORS['ink'])
    text(72, 246.5, t['steps'][1], 10, COLORS['ink'])
    text(72, 271.5, t['steps'][2], 10, COLORS['sub'])

    # Right pane: heading, dot rail, two rounded row cards.
    text(355, 181, t['right_title'], 11, COLORS['ink'], bold=True)
    line(360, 208, 360, 270, COLORS['rail'], 1.5)
    dot(360, 215, 4, COLORS['dot_active'])
    dot(360, 258, 4, '#8ca1cf')
    rrect(374, 196, 588, 232, 7, fill=COLORS['row_a'])
    rrect(374, 240, 588, 276, 7, fill=COLORS['row_b'])
    for (label, value), baseline, label_color, value_color in (
        ((t['rows'][0]), 218, COLORS['label'], COLORS['ink']),
        ((t['rows'][1]), 262, COLORS['sub'], COLORS['sub']),
    ):
        text(390, baseline, label, 9.5, label_color, bold=True)
        label_width = d.textlength(label, font=font(9.5, True, lang)) / S
        text(390 + label_width + 12, baseline, value, 9.5, value_color)

    img.save(f'E:/Git/dsh-plugin/ui-prompt-optimizer/docs/preview.{lang}.png' if lang != 'zh'
             else 'E:/Git/dsh-plugin/ui-prompt-optimizer/docs/preview.zh.png')
    print(lang, 'saved')


render('zh')
render('en')
