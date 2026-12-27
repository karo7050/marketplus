#!/usr/bin/env python3
"""Post-process MarketPlus report docx (WPS compatibility):
1. Map footer XML parts to sections via document.xml sectPr order.
2. Patch footer PAGE instrText: TOC section -> ROMAN, body section -> arabic.
3. Strip empty <w:pgNumType/> elements.
"""
import re, sys, zipfile, shutil

PATH = "/home/z/my-project/download/MarketPlus_Final_Implementation_Report_2026-12-26.docx"
TMP = PATH + ".tmp"

with zipfile.ZipFile(PATH, "r") as z:
    names = z.namelist()
    files = {n: z.read(n) for n in names}

doc = files["word/document.xml"].decode("utf-8")
rels = files["word/_rels/document.xml.rels"].decode("utf-8")

# rId -> footer target map
rid_map = dict(re.findall(r'<Relationship[^>]*Id="([^"]+)"[^>]*Target="(footer\d+\.xml)"', rels))
# also handle attribute order variations
for m in re.finditer(r'<Relationship\b[^>]*/>', rels):
    tag = m.group(0)
    rid = re.search(r'Id="([^"]+)"', tag)
    tgt = re.search(r'Target="(footer\d+\.xml)"', tag)
    if rid and tgt:
        rid_map[rid.group(1)] = tgt.group(1)

# sectPr blocks in document order
sects = re.findall(r"<w:sectPr\b.*?</w:sectPr>", doc, re.S)
print(f"sections found: {len(sects)}")
sect_footers = []
for s in sects:
    m = re.search(r'<w:footerReference[^>]*w:type="default"[^>]*r:id="([^"]+)"', s)
    if not m:
        m = re.search(r'<w:footerReference[^>]*r:id="([^"]+)"', s)
    sect_footers.append(rid_map.get(m.group(1)) if m else None)
print("section footers:", sect_footers)

# Expect: [cover(None or footer?), TOC(roman), body(arabic)] — cover has no footerReference
footer_targets = [f for f in sect_footers if f]
if len(footer_targets) != 2:
    print("WARN: expected exactly 2 footer refs (TOC + body); got", footer_targets)

def patch_footer(fname, fmt):
    key = "word/" + fname
    xml = files[key].decode("utf-8")
    new_xml, n = re.subn(
        r'(<w:instrText[^>]*>)\s*PAGE\s*(</w:instrText>)',
        r'\1PAGE \\* ' + fmt + r' \\* MERGEFORMAT\2',
        xml)
    print(f"patched {fname} -> {fmt} ({n} field(s))")
    files[key] = new_xml.encode("utf-8")

if len(footer_targets) == 2:
    patch_footer(footer_targets[0], "ROMAN")   # TOC section (first with footer)
    patch_footer(footer_targets[1], "arabic")  # body section

# Strip empty pgNumType (no attributes)
doc2, n = re.subn(r"<w:pgNumType/>", "", doc)
print(f"stripped empty pgNumType: {n}")
files["word/document.xml"] = doc2.encode("utf-8")

with zipfile.ZipFile(TMP, "w", zipfile.ZIP_DEFLATED) as z:
    for n_, data in files.items():
        z.writestr(n_, data)
shutil.move(TMP, PATH)
print("OK post-processing complete")
