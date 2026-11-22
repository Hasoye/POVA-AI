"""Renders FICTIONAL 'Demo Dairy' packaging photos for real-AI testing (no real brand is depicted).
genuine-front/back match the trusted reference; counterfeit-back has a wrong manufacturer address,
misspelled brand and different ingredients — a real vision model should report differences."""
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import random, os

OUT = "tests/e2e/fixtures/real"
F = "/usr/share/fonts/truetype/dejavu/"
def font(name, size): return ImageFont.truetype(F + name, size)

# EAN-13 encoding for a realistic barcode
L = ["0001101","0011001","0010011","0111101","0100011","0110001","0101111","0111011","0110111","0001011"]
G = ["0100111","0110011","0011011","0100001","0011101","0111001","0000101","0010001","0001001","0010111"]
R = ["1110010","1100110","1101100","1000010","1011100","1001110","1010000","1000100","1001000","1110100"]
PAR = ["LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG","LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL"]
def ean13(code):
    d = [int(c) for c in code]; bits = "101"
    for i, c in enumerate(d[1:7]): bits += (L if PAR[d[0]][i] == "L" else G)[c]
    bits += "01010"
    for c in d[7:]: bits += R[c]
    return bits + "101"

def carton(side, brand="Demo Dairy", address="Demo Dairy Ltd, 12 Allen Avenue, Ikeja, Lagos",
           ingredients="Pasteurised milk, sugar, live yoghurt cultures, stabiliser (pectin).", barcode="6151100000017"):
    W, H = 900, 1500
    im = Image.new("RGB", (W, H), (248, 249, 252)); d = ImageDraw.Draw(im)
    d.rectangle((0, H - 420, W, H), fill=(28, 78, 170))
    if side == "front":
        d.ellipse((250, 120, 650, 520), fill=(28, 78, 170))
        d.text((W // 2, 320), brand.upper(), font=font("DejaVuSerif-Bold.ttf", 46), fill="white", anchor="mm")
        d.text((W // 2, 640), "YOGHURT DRINK", font=font("DejaVuSans-Bold.ttf", 78), fill=(20, 30, 70), anchor="mm")
        d.text((W // 2, 730), "Original · Sweetened", font=font("DejaVuSans.ttf", 40), fill=(60, 70, 110), anchor="mm")
        d.text((W // 2, H - 210), "500 ml", font=font("DejaVuSans-Bold.ttf", 96), fill="white", anchor="mm")
    else:
        y = 70
        d.text((60, y), "INGREDIENTS", font=font("DejaVuSans-Bold.ttf", 40), fill=(20, 30, 70)); y += 60
        for line in [ingredients[i:i + 38] for i in range(0, len(ingredients), 38)]:
            d.text((60, y), line, font=font("DejaVuSans.ttf", 34), fill=(30, 30, 30)); y += 46
        y += 30
        d.text((60, y), "Manufactured by:", font=font("DejaVuSans-Bold.ttf", 34), fill=(20, 30, 70)); y += 50
        for line in [address[i:i + 40] for i in range(0, len(address), 40)]:
            d.text((60, y), line, font=font("DejaVuSans.ttf", 34), fill=(30, 30, 30)); y += 46
        y += 30
        d.text((60, y), "Keep refrigerated. Shake well before use.", font=font("DejaVuSans.ttf", 30), fill=(30, 30, 30)); y += 80
        d.text((60, y), "BATCH: DD2611A   EXP: 15/02/2027", font=font("DejaVuSansMono.ttf", 38), fill=(0, 0, 0)); y += 90
        bits = ean13(barcode); x0 = 150; mod = 5
        d.rectangle((x0 - 30, y - 20, x0 + len(bits) * mod + 30, y + 300), fill="white")
        for i, b in enumerate(bits):
            if b == "1": d.rectangle((x0 + i * mod, y, x0 + i * mod + mod - 1, y + 220), fill="black")
        d.text((x0 + len(bits) * mod // 2, y + 260), barcode, font=font("DejaVuSansMono.ttf", 44), fill="black", anchor="mm")
        d.text((W // 2, H - 200), brand + " · 500 ml", font=font("DejaVuSans-Bold.ttf", 54), fill="white", anchor="mm")
    return im

def photo(im, seed):
    """Place the carton on a table-like background with a slight tilt, like a phone photo."""
    random.seed(seed)
    bg = Image.new("RGB", (1200, 1600), (196, 186, 170)); g = ImageDraw.Draw(bg)
    for i in range(0, 1600, 40): g.line((0, i, 1200, i + 30), fill=(188, 178, 162), width=3)
    c = im.rotate(random.uniform(-4, 4), expand=True, fillcolor=(196, 186, 170), resample=Image.BICUBIC)
    c.thumbnail((900, 1400)); bg.paste(c, ((1200 - c.width) // 2, (1600 - c.height) // 2))
    return bg.filter(ImageFilter.GaussianBlur(0.6))

os.makedirs(OUT, exist_ok=True)
carton("front").save(f"{OUT}/reference-front.jpg", quality=92)       # trusted (manufacturer) pack shot
carton("back").save(f"{OUT}/reference-back.jpg", quality=92)
photo(carton("front"), 1).save(f"{OUT}/genuine-front.jpg", quality=88)  # user photos of the genuine pack
photo(carton("back"), 2).save(f"{OUT}/genuine-back.jpg", quality=88)
photo(carton("front", brand="Demo Dairi"), 3).save(f"{OUT}/counterfeit-front.jpg", quality=88)
photo(carton("back", brand="Demo Dairi", address="Demo Foods Intl, Plot 4, Unknown Road, Accra",
             ingredients="Water, milk powder, sugar, flavouring, colour (E129)."), 4).save(f"{OUT}/counterfeit-back.jpg", quality=88)
print(sorted(os.listdir(OUT)))
