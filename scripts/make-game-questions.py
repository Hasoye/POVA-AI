"""Renders the educational question bank for "Spot the original" (FICTIONAL products only).

Every product below is invented for teaching ("Demo …" brands, made-up addresses, made-up barcodes). No real brand,
real packaging, real photo or real counterfeit finding is depicted. Each question pairs a clean simulated pack with a
SIMULATED counterfeit that carries one clear, visible warning sign, so the answer is unambiguous from the two images.

Output:
  public/game/q/<hash>.jpg              neutral, content-hashed file names (the answer is never in a URL)
  src/lib/game/question-bank.json       question records (server-only; never served to the browser)

Run from the repo root:  python3 scripts/make-game-questions.py   (deterministic: fixed seeds)
"""
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import hashlib, io, json, os, random

IMG_DIR = "public/game/q"
BANK = "src/lib/game/question-bank.json"
F = "/usr/share/fonts/truetype/dejavu/"
def font(n, s): return ImageFont.truetype(F + n, s)
SANS, BOLD, SERIF_B, MONO = "DejaVuSans.ttf", "DejaVuSans-Bold.ttf", "DejaVuSerif-Bold.ttf", "DejaVuSansMono.ttf"

# ---- Fictional products -------------------------------------------------------------------------------------------
P = [
    dict(key="malt", brand="Demo Malt", product="COCOA MALT DRINK", tag="Chocolate · Fortified", net="400 g", band=(122, 62, 32),
         accent=(250, 196, 70), cat="Beverages", maker="Demo Beverages Ltd, 8 Harbour Road, Apapa, Lagos",
         ingredients="Malt extract, sugar, cocoa powder, milk solids, vitamins and minerals.", code="6150000100012",
         use="Add 3 heaped teaspoons to a cup of hot or cold milk. Stir well.", store="Store in a cool, dry place. Close lid after use."),
    dict(key="water", brand="Demo Pure", product="TABLE WATER", tag="Purified · Sealed", net="75 cl", band=(20, 120, 190),
         accent=(255, 255, 255), cat="Beverages", maker="Demo Pure Waters, 3 Lake Close, Abeokuta, Ogun",
         ingredients="Purified water treated by reverse osmosis and ozonation.", code="6150000100029",
         use="Best served chilled. Do not refill this bottle.", store="Keep away from direct sunlight and chemicals."),
    dict(key="oil", brand="Demo Golden", product="VEGETABLE OIL", tag="Cholesterol free", net="1 litre", band=(214, 160, 20),
         accent=(255, 240, 190), cat="Cooking", maker="Demo Agro Oils Ltd, Km 12 Sagamu Road, Ogun",
         ingredients="Refined soybean oil, vitamin A, antioxidant (TBHQ).", code="6150000100036",
         use="Suitable for frying, baking and salads.", store="Store below 30°C. Keep tightly closed."),
    dict(key="paste", brand="Demo Smile", product="FLUORIDE TOOTHPASTE", tag="Fresh mint · Cavity care", net="140 g", band=(220, 40, 60),
         accent=(255, 255, 255), cat="Personal care", maker="Demo Oral Care Ltd, 21 Factory Lane, Ikeja, Lagos",
         ingredients="Calcium carbonate, water, sorbitol, sodium fluoride (1450 ppm F), flavour.", code="6150000100043",
         use="Brush twice daily. Children under 6: pea-sized amount, supervised.", store="Do not swallow. Store below 30°C."),
    dict(key="lotion", brand="Demo Glow", product="BODY LOTION", tag="Shea & cocoa butter", net="400 ml", band=(150, 100, 170),
         accent=(255, 230, 245), cat="Personal care", maker="Demo Cosmetics Ltd, 5 Unity Road, Ilupeju, Lagos",
         ingredients="Aqua, glycerin, shea butter, cocoa butter, cetyl alcohol, parfum.", code="6150000100050",
         use="Apply to clean skin daily. For external use only.", store="Keep out of reach of children."),
    dict(key="noodles", brand="Demo Quick", product="INSTANT NOODLES", tag="Chicken flavour", net="70 g", band=(240, 120, 20),
         accent=(255, 236, 160), cat="Food", maker="Demo Foods Plc, 2 Mills Avenue, Ota, Ogun",
         ingredients="Wheat flour, palm oil, salt, seasoning (chicken flavour), spices.", code="6150000100067",
         use="Boil 300 ml water, add noodles and seasoning, cook for 3 minutes.", store="Store in a cool, dry place."),
    dict(key="rice", brand="Demo Farms", product="PARBOILED RICE", tag="Long grain · Stone free", net="5 kg", band=(40, 120, 70),
         accent=(250, 240, 210), cat="Food", maker="Demo Farms Ltd, Rice Mill Road, Kano",
         ingredients="100% parboiled long grain rice.", code="6150000100074",
         use="Rinse, then cook 1 cup rice in 2 cups water for 20 minutes.", store="Keep dry and sealed. Protect from pests."),
    dict(key="cubes", brand="Demo Spice", product="SEASONING CUBES", tag="Beef flavour", net="40 × 10 g", band=(200, 30, 30),
         accent=(255, 214, 0), cat="Food", maker="Demo Seasonings Ltd, 14 Coast Road, Port Harcourt",
         ingredients="Salt, starch, flavour enhancers (E621, E635), vegetable fat, spices.", code="6150000100081",
         use="Crumble one cube into soups and stews while cooking.", store="Store in a cool, dry place."),
    dict(key="soap", brand="Demo Clean", product="ANTIBACTERIAL SOAP", tag="Lemon fresh", net="110 g", band=(30, 150, 140),
         accent=(230, 255, 200), cat="Household", maker="Demo Hygiene Ltd, 9 Industrial Estate, Aba, Abia",
         ingredients="Sodium palmate, sodium cocoate, water, glycerin, parfum, triclocarban.", code="6150000100098",
         use="Lather on wet hands for 20 seconds, then rinse.", store="Keep dry between uses."),
    dict(key="milk", brand="Demo Dairy", product="EVAPORATED MILK", tag="Full cream", net="160 g", band=(28, 78, 170),
         accent=(255, 255, 255), cat="Food", maker="Demo Dairy Ltd, 12 Allen Avenue, Ikeja, Lagos",
         ingredients="Milk, milk solids, stabiliser (E407), vitamins A and D.", code="6150000100104",
         use="Shake well. Refrigerate after opening and use within 2 days.", store="Store in a cool, dry place."),
]

L_ = ["0001101","0011001","0010011","0111101","0100011","0110001","0101111","0111011","0110111","0001011"]
G_ = ["0100111","0110011","0011011","0100001","0011101","0111001","0000101","0010001","0001001","0010111"]
R_ = ["1110010","1100110","1101100","1000010","1011100","1001110","1010000","1000100","1001000","1110100"]
PAR = ["LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG","LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL"]
def ean13(code):
    d = [int(c) for c in code]; bits = "101"
    for i, c in enumerate(d[1:7]): bits += (L_ if PAR[d[0]][i] == "L" else G_)[c]
    bits += "01010"
    for c in d[7:]: bits += R_[c]
    return bits + "101"

def wrap(d, text, xy, f, fill, width):
    x, y = xy; words = text.split(); line = ""
    for w in words:
        t = (line + " " + w).strip()
        if d.textlength(t, font=f) > width and line:
            d.text((x, y), line, font=f, fill=fill); y += int(f.size * 1.3); line = w
        else: line = t
    if line: d.text((x, y), line, font=f, fill=fill); y += int(f.size * 1.3)
    return y

W, H = 600, 960
def panel(p, side, **o):
    """One face of a fictional pack. o = overrides that create the simulated warning sign."""
    q = {**p, **o}
    im = Image.new("RGB", (W, H), (250, 250, 252)); d = ImageDraw.Draw(im)
    band = q["band"]
    d.rectangle((0, H - 250, W, H), fill=band)
    d.rectangle((0, 0, W, 18), fill=band)
    if side == "front":
        cx, cy = W // 2, 230 + q.get("logo_dy", 0)
        d.ellipse((cx - 150, cy - 150, cx + 150, cy + 150), fill=band)
        d.ellipse((cx - 132, cy - 132, cx + 132, cy + 132), outline=q["accent"], width=4)
        size = 34
        while d.textlength(q["brand"].upper(), font=font(SERIF_B, size)) > 236: size -= 1
        d.text((cx + q.get("logo_dx", 0), cy), q["brand"].upper(), font=font(SERIF_B, size), fill=q["accent"], anchor="mm")
        if q.get("pixelate_logo"):
            box = (cx - 150, cy - 150, cx + 150, cy + 150)
            region = im.crop(box).resize((30, 30), Image.NEAREST).resize((300, 300), Image.NEAREST)
            im.paste(region, box[:2]); d = ImageDraw.Draw(im)
        name_f = font(BOLD, 50 if len(q["product"]) < 17 else 40)
        d.text((W // 2, 470), q["product"], font=name_f, fill=(25, 25, 40), anchor="mm")
        d.text((W // 2, 530), q["tag"], font=font(SANS, 28), fill=(90, 90, 110), anchor="mm")
        if q.get("claim"):
            d.rounded_rectangle((70, 580, W - 70, 660), 14, fill=(255, 235, 59))
            d.text((W // 2, 620), q["claim"], font=font(BOLD, 26), fill=(150, 0, 0), anchor="mm")
        d.text((W // 2, H - 125), q["net"], font=font(BOLD, 72), fill="white", anchor="mm")
    elif side == "back":
        y = 50
        d.text((40, y), "INGREDIENTS", font=font(BOLD, 28), fill=(25, 25, 60)); y += 40
        y = wrap(d, q["ingredients"], (40, y), font(SANS, 24), (40, 40, 40), W - 80) + 18
        if not q.get("no_maker"):
            d.text((40, y), "Manufactured by:", font=font(BOLD, 24), fill=(25, 25, 60)); y += 34
            y = wrap(d, q["maker"], (40, y), font(SANS, 24), (40, 40, 40), W - 80) + 18
        if not q.get("no_dates"):
            d.text((40, y), f'BATCH: {q.get("batch", "DM2611A")}', font=font(MONO, 26), fill="black"); y += 36
            d.text((40, y), f'MFG: {q.get("mfg", "10/11/2026")}   EXP: {q.get("exp", "10/11/2027")}', font=font(MONO, 26), fill="black"); y += 50
        else:
            y += 20
        code = q["code"]; bits = ean13(code if len(code) == 13 else code + "0" * (13 - len(code)))
        x0, mod = 110, 4; bw = len(bits) * mod
        d.rectangle((x0 - 24, y - 14, x0 + bw + 24, y + 200), fill="white", outline=(220, 220, 220))
        for i, b in enumerate(bits):
            if b == "1": d.rectangle((x0 + i * mod, y, x0 + i * mod + mod - 1, y + 140), fill="black")
        d.text((x0 + bw // 2, y + 172), q.get("code_print", code), font=font(MONO, 30), fill="black", anchor="mm")
        d.text((W // 2, H - 125), f'{q["brand"]} · {q["net"]}', font=font(BOLD, 40), fill="white", anchor="mm")
    else:  # side panel: directions, storage, care line
        y = 60
        d.text((40, y), "DIRECTIONS", font=font(BOLD, 28), fill=(25, 25, 60)); y += 42
        y = wrap(d, q.get("use_text", q["use"]), (40, y), font(SANS, 26), (40, 40, 40), W - 80) + 26
        d.text((40, y), "STORAGE", font=font(BOLD, 28), fill=(25, 25, 60)); y += 42
        y = wrap(d, q.get("store_text", q["store"]), (40, y), font(SANS, 26), (40, 40, 40), W - 80) + 26
        if not q.get("no_care"):
            d.text((40, y), "CUSTOMER CARE", font=font(BOLD, 28), fill=(25, 25, 60)); y += 42
            y = wrap(d, q.get("care", "0800 000 0000 (demo line) · care@demo.example"), (40, y), font(SANS, 24), (40, 40, 40), W - 80) + 26
        d.text((W // 2, H - 125), q["brand"], font=font(BOLD, 46), fill="white", anchor="mm")
    if q.get("smudge"):  # poor print quality: soft, smeared print over the whole face
        im = im.filter(ImageFilter.GaussianBlur(4))
    if q.get("skew"):  # misaligned label print
        im = im.rotate(q["skew"], fillcolor=(250, 250, 252), resample=Image.BICUBIC)
    return im

def photo(im, seed):
    """Neutral 'pack shot on a table' framing, identical treatment for both options (seeded per image)."""
    rnd = random.Random(seed)
    bg = Image.new("RGB", (720, 960), (226, 222, 214)); g = ImageDraw.Draw(bg)
    for i in range(0, 960, 36): g.line((0, i, 720, i + 22), fill=(220, 215, 206), width=2)
    c = im.rotate(rnd.uniform(-2.5, 2.5), expand=True, fillcolor=(226, 222, 214), resample=Image.BICUBIC)
    c.thumbnail((620, 900)); bg.paste(c, ((720 - c.width) // 2, (960 - c.height) // 2))
    return bg.filter(ImageFilter.GaussianBlur(0.4))

def save(im):
    buf = io.BytesIO(); im.save(buf, "JPEG", quality=78, optimize=True, progressive=True)
    data = buf.getvalue(); name = hashlib.sha256(data).hexdigest()[:12]
    with open(f"{IMG_DIR}/{name}.jpg", "wb") as f: f.write(data)
    return f"/game/q/{name}.jpg"

# ---- Warning signs (one per question) -----------------------------------------------------------------------------
def misspell(word):
    """Deterministic, obvious spelling error in a brand or product word."""
    swaps = {"Malt": "Mallt", "Pure": "Puer", "Golden": "Goldan", "Smile": "Smille", "Glow": "Gloww", "Quick": "Quik",
             "Farms": "Farmz", "Spice": "Spise", "Clean": "Cleen", "Dairy": "Dairi"}
    a, b = word.split(" ", 1)
    return f"{a} {swaps[b]}"

TELLS = {
    "brand_spelling": dict(side="front", difficulty="easy",
        make=lambda p: dict(brand=misspell(p["brand"])),
        expl=lambda p: f'The brand name is misspelt: “{misspell(p["brand"])}” instead of “{p["brand"]}”.',
        diffs=lambda p: [f'Brand misspelt as “{misspell(p["brand"])}”', "Genuine makers proofread every pack", "Spelling errors are a common counterfeit warning sign"]),
    "exp_before_mfg": dict(side="back", difficulty="medium",
        make=lambda p: dict(mfg="10/11/2026", exp="10/05/2026"),
        expl=lambda p: "The expiry date (10/05/2026) is earlier than the manufacturing date (10/11/2026) — that is impossible.",
        diffs=lambda p: ["Expiry date comes before the manufacturing date", "Dates on a genuine pack are always consistent", "Always read MFG and EXP together"]),
    "no_dates": dict(side="back", difficulty="medium",
        make=lambda p: dict(no_dates=True),
        expl=lambda p: "The batch number and the manufacturing and expiry dates are missing.",
        diffs=lambda p: ["No batch number", "No manufacturing or expiry date", "Genuine packs are traceable by batch and date"]),
    "no_maker": dict(side="back", difficulty="medium",
        make=lambda p: dict(no_maker=True),
        expl=lambda p: "There is no manufacturer name or address, so nobody is accountable for the product.",
        diffs=lambda p: ["“Manufactured by” details are missing", "No address to trace the product to", "Genuine packs name their manufacturer"]),
    "short_barcode": dict(side="back", difficulty="hard",
        make=lambda p: dict(code_print=p["code"][:11]),
        expl=lambda p: f'The printed barcode number has only 11 digits ({p["code"][:11]}); retail barcodes like this one have 13.',
        diffs=lambda p: ["Barcode number is too short (11 digits, not 13)", "The digits don’t match the bars above them",
                         "A barcode identifies the claimed product. A barcode alone does not prove authenticity."]),
    "loud_claim": dict(side="front", difficulty="easy",
        make=lambda p: dict(claim="100% ORIGINAL — NOT FAKE!!"),
        expl=lambda p: "A shouty “100% ORIGINAL — NOT FAKE!!” sticker is not something genuine brands print.",
        diffs=lambda p: ["Over-the-top “NOT FAKE” claim on the front", "Genuine packaging doesn’t need to insist it’s real", "Unusual claims are a warning sign"]),
    "pixelated_logo": dict(side="front", difficulty="easy",
        make=lambda p: dict(pixelate_logo=True),
        expl=lambda p: "The logo is blocky and pixelated — a sign it was copied from a low-quality image.",
        diffs=lambda p: ["Pixelated, blocky logo", "Genuine printing is sharp at the edges", "Copied artwork often loses detail"]),
    "smudged_print": dict(side="front", difficulty="medium",
        make=lambda p: dict(smudge=True),
        expl=lambda p: "The whole label is soft and smudged — poor print quality is a common sign of copying.",
        diffs=lambda p: ["Blurry, smeared printing across the label", "Text edges aren’t crisp", "Genuine factories print sharply"]),
    "misaligned": dict(side="front", difficulty="medium",
        make=lambda p: dict(skew=6, logo_dx=24),
        expl=lambda p: "The label artwork is printed crooked and the logo text is off-centre.",
        diffs=lambda p: ["Label printed at an angle", "Logo text is off-centre in its badge", "Careless printing is a warning sign"]),
    "bad_grammar": dict(side="side", difficulty="medium",
        make=lambda p: dict(use_text="Use product for good result everytime, its very best for all familys and more.",
                            store_text="Keep in cool place far from sun light and childs."),
        expl=lambda p: "The directions are full of grammar and spelling mistakes instead of clear instructions.",
        diffs=lambda p: ["Broken grammar in the directions", "Misspellings: “everytime”, “familys”, “childs”", "Genuine packs are carefully proofread"]),
    "no_care": dict(side="side", difficulty="hard",
        make=lambda p: dict(no_care=True, store_text="Store anyhow."),
        expl=lambda p: "There is no customer-care contact and the storage advice is just “Store anyhow.”",
        diffs=lambda p: ["No customer-care contact", "Vague storage advice (“Store anyhow.”)", "Genuine makers give clear contact and storage details"]),
}

# Which warning sign each product teaches (3 per product, varied sides so the same reference image isn't reused).
PLAN = {
    "malt": ["brand_spelling", "exp_before_mfg", "bad_grammar"],
    "water": ["loud_claim", "no_dates", "no_care"],
    "oil": ["pixelated_logo", "no_maker", "bad_grammar"],
    "paste": ["misaligned", "short_barcode", "no_care"],
    "lotion": ["brand_spelling", "no_maker", "bad_grammar"],
    "noodles": ["smudged_print", "exp_before_mfg", "no_care"],
    "rice": ["loud_claim", "short_barcode", "bad_grammar"],
    "cubes": ["pixelated_logo", "no_dates", "no_care"],
    "soap": ["misaligned", "exp_before_mfg", "bad_grammar"],
    "milk": ["smudged_print", "no_maker", "no_care"],
}
SIDE_LABEL = {"front": "front", "back": "back label", "side": "side panel"}

os.makedirs(IMG_DIR, exist_ok=True)
for f in os.listdir(IMG_DIR): os.remove(f"{IMG_DIR}/{f}")
questions = []
for p in P:
    for n, tell_key in enumerate(PLAN[p["key"]], 1):
        t = TELLS[tell_key]; side = t["side"]
        seed = int(hashlib.sha256(f'{p["key"]}-{tell_key}'.encode()).hexdigest()[:8], 16)
        ref_src = save(photo(panel(p, side), seed))
        sim_src = save(photo(panel(p, side, **t["make"](p)), seed + 1))
        pname = f'{p["brand"]} {p["product"].title()}'
        questions.append({
            "id": f'sim-{p["key"]}-{n}',
            "productName": f'{pname} {p["net"]} (fictional)',
            "category": p["cat"],
            "topic": tell_key,
            "reference": {"src": ref_src, "label": f'{pname}, {SIDE_LABEL[side]} (simulated reference)'},
            "simulated": {"src": sim_src, "label": f'{pname}, {SIDE_LABEL[side]} (simulated counterfeit)'},
            "explanation": t["expl"](p),
            "differences": t["diffs"](p),
            "difficulty": t["difficulty"],
            "contentSource": "generated:scripts/make-game-questions.py",
            "classification": "educational_simulation",
            "reviewStatus": "approved",
            "publicationStatus": "published",
        })
with open(BANK, "w") as f: json.dump(questions, f, indent=1, ensure_ascii=False); f.write("\n")
print(len(questions), "questions;", len(os.listdir(IMG_DIR)), "images;", sum(os.path.getsize(f"{IMG_DIR}/{x}") for x in os.listdir(IMG_DIR)) // 1024, "KB")
