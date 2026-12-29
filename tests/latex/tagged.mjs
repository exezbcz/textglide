/**
 * A small tagged PDF, written by hand: a sentence with a formula whose MathML comes along, the way
 * LuaLaTeX attaches it as a file ("lua") or the way Word keeps it in an attribute ("word").
 * The page shows the formula as loose letters, so only the MathML can tell that it is a fraction.
 */
export function taggedPdf(mathml, how = "lua") {
  const content = [
    "/P <</MCID 0>> BDC BT /F1 12 Tf 72 700 Td (The slope is ) Tj ET EMC",
    "/Formula <</MCID 1>> BDC BT /F2 12 Tf 150 700 Td (dy dx) Tj ET EMC",
    "/P <</MCID 2>> BDC BT /F1 12 Tf 184 700 Td (at every point of the curve.) Tj ET EMC",
  ].join("\n");
  const hex = [...mathml].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  const stream = (dict, body) => `<<${dict} /Length ${Buffer.byteLength(body)}>>\nstream\n${body}\nendstream`;
  const objects = [
    "<</Type /Catalog /Pages 2 0 R /MarkInfo <</Marked true>> /StructTreeRoot 7 0 R>>",
    "<</Type /Pages /Kids [3 0 R] /Count 1>>",
    "<</Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /StructParents 0 /Resources <</Font <</F1 5 0 R /F2 6 0 R>>>>>>",
    stream("", content),
    "<</Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding>>",
    "<</Type /Font /Subtype /Type1 /BaseFont /Times-Italic /Encoding /WinAnsiEncoding>>",
    "<</Type /StructTreeRoot /K 8 0 R /ParentTree <</Nums [0 [9 0 R 10 0 R 9 0 R]]>>>>",
    "<</Type /StructElem /S /Document /P 7 0 R /K 9 0 R>>",
    "<</Type /StructElem /S /P /P 8 0 R /Pg 3 0 R /K [0 10 0 R 2]>>",
    `<</Type /StructElem /S /Formula /P 9 0 R /Pg 3 0 R /K 1 ${how === "lua" ? "/AF 11 0 R" : `/A <</O /MSFT_Office /MSFT_MathML <feff${hex}>>>`}>>`,
    "<</Type /Filespec /F (formula.xml) /UF (formula.xml) /AFRelationship /Supplement /EF <</F 12 0 R>>>>",
    stream("/Type /EmbeddedFile /Subtype /application#2Fmathml+xml", mathml),
  ];
  let out = "%PDF-2.0\n";
  const offsets = objects.map((body, i) => {
    const at = Buffer.byteLength(out);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<</Size ${objects.length + 1} /Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out));
}
