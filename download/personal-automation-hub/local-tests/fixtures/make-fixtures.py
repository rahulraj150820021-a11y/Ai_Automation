#!/usr/bin/env python3
"""Regenerates the real file-intelligence test fixtures.

Creates a real DOCX and XLSX (real ZIP archives with DEFLATE-compressed
XML, exactly like Word/Excel produce), a hand-built PDF with a text
stream, and a 300 KB incompressible-but-XML-safe stress document used
to exercise the worker's DEFLATE decoder.

Usage: python3 local-tests/fixtures/make-fixtures.py
"""
import os
import random
import string
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))

doc_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>Quarterly Automation Report</w:t></w:r></w:p>
<w:p><w:r><w:t>The hub executed 42 automations this quarter with a 95% success rate.</w:t></w:r></w:p>
<w:p><w:r><w:t>Memory growth was 12 entries; three goals reached completion.</w:t></w:r></w:p>
</w:body></w:document>"""

content_types = """<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>"""

with zipfile.ZipFile(os.path.join(HERE, "sample.docx"), "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("[Content_Types].xml", content_types)
    z.writestr("word/document.xml", doc_xml)

shared = """<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4">
<si><t>Task</t></si><si><t>Status</t></si><si><t>Write tests</t></si><si><t>done</t></si></sst>"""
sheet = """<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>
</sheetData></worksheet>"""
with zipfile.ZipFile(os.path.join(HERE, "sample.xlsx"), "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("[Content_Types].xml", content_types)
    z.writestr("xl/sharedStrings.xml", shared)
    z.writestr("xl/worksheets/sheet1.xml", sheet)


def pdf_with_text(text):
    lines = text.split("\n")
    content = "BT /F1 12 Tf 72 720 Td\n" + "\n".join(
        f"({line}) Tj 0 -16 Td" for line in lines
    ) + "\nET"
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        f"<< /Length {len(content)} >>\nstream\n{content}\nendstream",
    ]
    out = "%PDF-1.4\n"
    offsets = []
    for i, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n{body}\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects)+1}\n0000000000 65535 f \n"
    for off in offsets:
        out += f"{off:010d} 00000 n \n"
    out += f"trailer\n<< /Size {len(objects)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    return out.encode("latin-1")


with open(os.path.join(HERE, "sample.pdf"), "wb") as f:
    f.write(pdf_with_text("Automation Hub Invoice\nTotal runs: 128\nSuccess rate: 97 percent"))

# Real PPTX (deflated slides XML).
slide_xml = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>'
    '<a:p><a:r><a:t>Hub Architecture Overview</a:t></a:r></a:p>'
    '<a:p><a:r><a:t>Gateway routes to free providers</a:t></a:r></a:p>'
    '</p:spTree></p:cSld></p:sld>'
)
with zipfile.ZipFile(os.path.join(HERE, "sample.pptx"), "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("ppt/slides/slide1.xml", slide_xml)
    z.writestr("ppt/slides/slide2.xml", slide_xml.replace(
        "Hub Architecture Overview", "Security and Recovery").replace(
        "Gateway routes to free providers", "Backups restore as awaiting approval"))

random.seed(42)
safe = string.ascii_letters + string.digits + "!#$%'()*+,-./:;=?@[]^_`{|}~ "
stress = "".join(random.choice(safe) for _ in range(300000))
stress_xml = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
    f'<w:p><w:r><w:t>{stress}</w:t></w:r></w:p></w:body></w:document>'
)
with zipfile.ZipFile(os.path.join(HERE, "stress.docx"), "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("word/document.xml", stress_xml)

print("fixtures written:", sorted(os.listdir(HERE)))
