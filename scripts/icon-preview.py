"""Render icon.svg's geometry to a PNG so the composition can be reviewed.

The shapes mirror icon.svg exactly: gradient card, white text lines, and two
sparkles. Scale is 4x of the 36x36 viewBox.
"""
from PIL import Image, ImageDraw

S = 4
W = H = 36 * S

def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))

def gradient(size, c1, c2, x1, y1, x2, y2):
    img = Image.new('RGB', size)
    px = img.load()
    dx, dy = x2 - x1, y2 - y1
    length = dx * dx + dy * dy
    for y in range(size[1]):
        for x in range(size[0]):
            t = ((x - x1) * dx + (y - y1) * dy) / length
            px[x, y] = lerp(c1, c2, min(1.0, max(0.0, t)))
    return img

canvas = Image.new('RGBA', (W, H), (0, 0, 0, 0))

# Card: rounded rect x5 y8 w18 h20 rx3 with the blue panel gradient.
card_grad = gradient((W, H), (0x6D, 0xB9, 0xFB), (0x36, 0x50, 0xDE), 5 * S, 8 * S, 23 * S, 28 * S)
mask = Image.new('L', (W, H), 0)
ImageDraw.Draw(mask).rounded_rectangle([5 * S, 8 * S, 23 * S, 28 * S], radius=3 * S, fill=255)
canvas.paste(card_grad, (0, 0), mask)

draw = ImageDraw.Draw(canvas)
white = (255, 255, 255, 255)
for x2, y in ((19, 15), (16, 18.5), (14, 22)):
    draw.line([9 * S, y * S, x2 * S, y * S], fill=white, width=round(1.75 * S))
    draw.ellipse([9 * S - 3.5, y * S - 3.5, 9 * S + 3.5, y * S + 3.5], fill=white)
    draw.ellipse([x2 * S - 3.5, y * S - 3.5, x2 * S + 3.5, y * S + 3.5], fill=white)

# Sparkles: quadratic Bezier four-point stars, teal to blue.
spark_grad = gradient((W, H), (0x41, 0xE1, 0xAC), (0x65, 0x8E, 0xFF), 21 * S, 3 * S, 34 * S, 28 * S)

def sparkle(cx, cy, r):
    k = 0.13 * r
    points = [(cx, cy - r), (cx + k, cy - k), (cx + r, cy), (cx + k, cy + k),
              (cx, cy + r), (cx - k, cy + k), (cx - r, cy), (cx - k, cy - k)]
    out = []
    for i in range(0, 8, 2):
        p0, c, p1 = points[i], points[(i + 1) % 8], points[(i + 2) % 8]
        for step in range(17):
            t = step / 16
            x = (1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * c[0] + t * t * p1[0]
            y = (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * c[1] + t * t * p1[1]
            out.append((x * S, y * S))
    return out

spark_mask = Image.new('L', (W, H), 0)
sdraw = ImageDraw.Draw(spark_mask)
sdraw.polygon(sparkle(27, 9, 6), fill=255)
sdraw.polygon(sparkle(31, 24.5, 3.5), fill=255)
canvas.paste(spark_grad, (0, 0), spark_mask)

canvas.save(r'E:\Git\dsh-plugin\ui-prompt-optimizer\scripts\icon-preview.png')
print('saved')
