import json
import os
import sys
from PIL import Image, ImageDraw, ImageFont

mode = sys.argv[1] if len(sys.argv) > 1 else "compact"
source = ".preview-audit/render-all-full.jsonl" if mode == "full" else ".preview-audit/render-all.jsonl"
rows = [json.loads(line) for line in open(source, encoding="utf-8") if line.strip()]

width = 980 if mode == "full" else 380
height = 760 if mode == "full" else 240
cols = 3 if mode == "full" else 4
rows_per_sheet = 4
per_sheet = cols * rows_per_sheet
label_height = 27
gap = 8
font = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 12 if mode == "compact" else 14)
out_dir = os.path.join(".preview-audit", "sheets")
os.makedirs(out_dir, exist_ok=True)

for sheet_index in range((len(rows) + per_sheet - 1) // per_sheet):
    chunk = rows[sheet_index * per_sheet : (sheet_index + 1) * per_sheet]
    sheet = Image.new(
        "RGB",
        (cols * width + (cols + 1) * gap, rows_per_sheet * (height + label_height) + gap),
        (235, 232, 226),
    )
    draw = ImageDraw.Draw(sheet)
    for index, row in enumerate(chunk):
        col = index % cols
        line = index // cols
        x = gap + col * (width + gap)
        y = gap + line * (height + label_height)
        draw.text((x + 3, y + 5), row["name"], fill=(35, 35, 35), font=font)
        try:
            image = Image.open(row["png"]).convert("RGB")
            image.thumbnail((width, height))
            sheet.paste(image, (x, y + label_height))
        except Exception as error:
            draw.text((x + 3, y + label_height + 8), f"missing: {error}", fill=(160, 40, 40), font=font)
    path = os.path.join(out_dir, f"{mode}-{sheet_index + 1}.jpg")
    sheet.save(path, quality=90)
    print(path)
