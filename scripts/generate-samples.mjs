import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import katex from "katex";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "demo/public/samples");
fs.mkdirSync(outDir, { recursive: true });

const katexCssPath = path.join(root, "node_modules/katex/dist/katex.min.css");
const katexFontsDir = path.join(root, "node_modules/katex/dist/fonts");
const katexCss = fs
  .readFileSync(katexCssPath, "utf8")
  .replace(/url\(fonts\//g, `url(file://${katexFontsDir}/`);

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function math(tex, displayMode = false) {
  return katex.renderToString(tex, {
    displayMode,
    throwOnError: false,
    output: "html",
  });
}

function renderPdf(filename, html) {
  const tmpHtml = path.join(os.tmpdir(), `textglide-${filename}.html`);
  const outPdf = path.join(outDir, filename);
  fs.writeFileSync(tmpHtml, html, "utf8");
  execFileSync(
    CHROME,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--allow-file-access-from-files",
      "--no-pdf-header-footer",
      `--print-to-pdf=${outPdf}`,
      `file://${tmpHtml}`,
    ],
    { stdio: "pipe" },
  );
  fs.unlinkSync(tmpHtml);
  const bytes = fs.statSync(outPdf).size;
  console.log(`Generated ${filename} (${(bytes / 1024).toFixed(1)} KB)`);
}

// 1. LaTeX Splines & Equations (3 pages, Czech + English diacritics, dense fractions, matrices, integrals, cross-page prose)
const splinesHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  ${katexCss}
  @page { size: A4; margin: 20mm 20mm 22mm 20mm; }
  body {
    font-family: "Georgia", "Times New Roman", serif;
    font-size: 11pt;
    line-height: 1.56;
    color: #161616;
    margin: 0;
  }
  h1 { font-size: 17pt; margin: 0 0 4pt; letter-spacing: -0.01em; }
  .subtitle { color: #555; font-size: 10pt; margin: 0 0 14pt; font-style: italic; }
  h2 { font-size: 12.5pt; margin: 16pt 0 6pt; border-bottom: 0.6pt solid #ddd; padding-bottom: 3pt; }
  p { margin: 0 0 9pt; text-align: justify; hyphens: auto; }
  .eq { margin: 10pt 0; text-align: center; }
  .theorem {
    background: #f8f9fb;
    border-left: 2.5pt solid #1683d8;
    padding: 8pt 12pt;
    margin: 10pt 0 12pt;
  }
  .theorem strong { font-variant: small-caps; letter-spacing: 0.03em; }
  .page-break { page-break-before: always; }
</style>
</head>
<body>
  <h1>Numerická aproximace a kubické spliny</h1>
  <div class="subtitle">Open-licensed torture fixture · LaTeX fractions, matrices, diacritics, and cross-page drags</div>

  <h2>1. Výhody a nevýhody lineárního a kubického splinu</h2>
  <p>
    Při interpolaci naměřených hodnot funkcí vysokého stupně trpí globální Lagrangeův polynom
    silnými oscilacemi u okrajů intervalu (Rungeho fenomén). Kubický spline ${math("S \\in C^2([a, b])")}
    tento problém řeší tak, že na každém podintervalu ${math("[x_i, x_{i+1}]")} použije lokální
    polynom třetího stupně ${math("S_i(x)")} se spojitými prvními i druhými derivacemi:
  </p>
  <div class="eq">
    ${math("S_i(x) = a_i + b_i (x - x_i) + c_i (x - x_i)^2 + d_i (x - x_i)^3, \\qquad x \\in [x_i, x_{i+1}]", true)}
  </div>
  <p>
    Díky lokálnímu charakteru bázových funkcí se změna jedné uzlové hodnoty ${math("y_k = f(x_k)")}
    projeví pouze v nejbližším okolí uzlu ${math("x_k")}. Všimněte si, jak klasický prohlížeč při
    označování textu kolem dolních indexů ${math("h_i = x_{i+1} - x_i")} nebo uvnitř zlomků často
    nečekaně přeskočí na konec celé stránky.
  </p>

  <div class="theorem">
    <strong>Věta 1 (Minimální křivost).</strong>
    Mezi všemi funkcemi ${math("g \\in C^2([a, b])")} interpolujícími body ${math("(x_i, y_i)_{i=0}^n")}
    minimalizuje přirozený kubický spline funkcionál celkové energie ohybu:
    <div class="eq">
      ${math("J(S) = \\int_{a}^{b} \\left[ S''(x) \\right]^2 \\, dx \\;\\le\\; \\int_{a}^{b} \\left[ g''(x) \\right]^2 \\, dx", true)}
    </div>
  </div>

  <h2>2. Sestavení tridiagonální soustavy pro momenty ${math("M_i = S''(x_i)")}</h2>
  <p>
    Z podmínky spojitosti první derivace ${math("S'_{i-1}(x_i) = S'_i(x_i)")} plyne soustava lineárních
    rovnic pro druhé derivace ${math("M_i")} v jednotlivých uzlech. Po zavedení poměrových koeficientů
    ${math("\\mu_i = \\frac{h_{i-1}}{h_{i-1} + h_i}")} a ${math("\\lambda_i = 1 - \\mu_i = \\frac{h_i}{h_{i-1} + h_i}")}
    dostáváme kompaktní zápis s rozdělenými diferencemi:
  </p>
  <div class="eq">
    ${math("\\mu_i M_{i-1} + 2 M_i + \\lambda_i M_{i+1} = \\frac{6}{h_{i-1} + h_i} \\left( \\frac{y_{i+1} - y_i}{h_i} - \\frac{y_i - y_{i-1}}{h_{i-1}} \\right)", true)}
  </div>
  <p>
    V maticovém tvaru pro přirozené okrajové podmínky ${math("M_0 = M_n = 0")} má tato soustava
    ostře diagonálně dominantní tridiagonální matici, takže ji lze vyřešit Thomasovým algoritmem
    v lineárním čase ${math("\\mathcal{O}(n)")} bez pivotace a s vynikající numerickou stabilitou.
    Pro testování výběru přes konec stránky pokračuje tento odstavec plynule na následující stranu,
    kde uvádíme explicitní blokovou matici soustavy i odhad chyby aproximace pro hladké funkce
    s ohraničenou čtvrtou derivací na uzavřeném intervalu.
  </p>

  <div class="page-break"></div>

  <p>
    Pokračování odstavce z předchozí stránky: díky ostré diagonální dominanci platí
    ${math("|2| > |\\mu_i| + |\\lambda_i| = 1")} pro každé vnitřní ${math("i = 1, \\dots, n-1")}, což zaručuje
    jednoznačnost řešení a podmíněnost nezávislou na počtu dělících uzlů. Zkuste táhnout výběr
    myší plynule z konce první stránky přes tuto mezeru až do matice níže:
  </p>

  <div class="eq">
    ${math("\\begin{pmatrix} 2 & \\lambda_1 & 0 & \\cdots & 0 \\\\ \\mu_2 & 2 & \\lambda_2 & \\ddots & \\vdots \\\\ 0 & \\mu_3 & 2 & \\ddots & 0 \\\\ \\vdots & \\ddots & \\ddots & \\ddots & \\lambda_{n-2} \\\\ 0 & \\cdots & 0 & \\mu_{n-1} & 2 \\end{pmatrix} \\begin{pmatrix} M_1 \\\\ M_2 \\\\ M_3 \\\\ \\vdots \\\\ M_{n-1} \\end{pmatrix} = \\begin{pmatrix} d_1 \\\\ d_2 \\\\ d_3 \\\\ \\vdots \\\\ d_{n-1} \\end{pmatrix}", true)}
  </div>

  <h2>3. Odhad chyby a B-splinová reprezentace</h2>
  <p>
    Nechť ${math("f \\in C^4([a, b])")} a nechť ${math("h = \\max_i h_i")}. Pro chybu přirozeného
    nebo úplného kubického splinu pak platí klasický Hallův–Meyerův odhad, který potvrzuje
    čtvrtý řád konvergence při zjemňování sítě:
  </p>
  <div class="eq">
    ${math("\\max_{x \\in [a, b]} \\left| f(x) - S(x) \\right| \\le \\frac{5}{384} h^4 \\left\\| f^{(4)} \\right\\|_{\\infty}, \\qquad \\max_{x \\in [a, b]} \\left| f'(x) - S'(x) \\right| \\le \\frac{1}{24} h^3 \\left\\| f^{(4)} \\right\\|_{\\infty}", true)}
  </div>
  <p>
    V moderní počítačové grafice a CAD systémech se kubické spliny vyjadřují pomocí Coxova–de Boorova
    rekurzivního vzorce pro normalizované B-spliny ${math("B_{i,k}(x)")}. Tento zápis zaručuje
    konvexní obal, afinní invarianci a snadné vkládání nových uzlů bez narušení tvaru křivky:
  </p>
  <div class="eq">
    ${math("B_{i,k}(x) = \\frac{x - t_i}{t_{i+k} - t_i} B_{i,k-1}(x) + \\frac{t_{i+k+1} - x}{t_{i+k+1} - t_{i+1}} B_{i+1,k-1}(x)", true)}
  </div>
  <p>
    V praxi se často kombinuje adaptivní zjemňování v oblastech s vysokou křivostí se zpětným
    ověřováním numerického rezidua. Následující třetí stránka doplňuje integrální transformaci
    a souhrn složitosti, abyste mohli ověřit plynulý výběr přes tři stránky najednou.
  </p>

  <div class="page-break"></div>

  <h2>4. Integrální norma, Fourierova analýza a závěr</h2>
  <p>
    U periodických dat lze splinovou interpolaci převést do frekvenční domény pomocí diskrétní
    Fourierovy transformace. Přenosová funkce kubického splinu na ekvidistantní síti o kroku ${math("h")}
    má uzavřený tvar podílu trigonometrických polynomů:
  </p>
  <div class="eq">
    ${math("H(\\omega) = \\frac{6 \\left( \\frac{\\sin(\\omega h / 2)}{\\omega h / 2} \\right)^4}{2 + \\cos(\\omega h)} = \\sum_{m=-\\infty}^{\\infty} c_m e^{-i m \\omega h}", true)}
  </div>
  <p>
    Všimněte si, že pro nízké frekvence ${math("\\omega h \\to 0")} se přenosová funkce blíží jedničce
    s chybou řádu ${math("\\mathcal{O}((\\omega h)^4)")}, zatímco vysokofrekvenční šum je přirozeně
    utlumen bez nutnosti dodatečné regularizace.
  </p>
  <p>
    Při výběru delších pasáží přes dvě nebo tři stránky musí dobrý PDF selektor zachovat plynulou
    obrysovou siluetu na každé stránce, udržet čisté mezery kolem zlomků a indexů a při kopírování
    složit čistý čitelný text bez rozpadlých diakritických znamének a přebytečných zalomení řádků.
  </p>
</body>
</html>`;

// 2. Two-Column Academic Paper (2 pages, full-width title + abstract, 2-column body, inline math, hyphenated wraps, running headers)
const twoColHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  ${katexCss}
  @page { size: letter; margin: 16mm 15mm 18mm 15mm; }
  body {
    font-family: "Times New Roman", Georgia, serif;
    font-size: 9.8pt;
    line-height: 1.38;
    color: #141414;
    margin: 0;
  }
  .header-block {
    text-align: center;
    margin-bottom: 12pt;
    padding-bottom: 8pt;
    border-bottom: 0.75pt solid #d4d4d4;
  }
  .header-block h1 { font-size: 15.5pt; margin: 0 0 5pt; line-height: 1.2; }
  .authors { font-size: 9.5pt; color: #333; margin-bottom: 4pt; }
  .abstract {
    text-align: justify;
    margin: 8pt 18pt 12pt;
    font-size: 9pt;
    line-height: 1.36;
  }
  .abstract strong { font-style: italic; }
  .cols {
    column-count: 2;
    column-gap: 20pt;
  }
  h2 {
    font-size: 10.8pt;
    margin: 10pt 0 4pt;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    break-after: avoid;
  }
  p {
    margin: 0 0 7pt;
    text-align: justify;
    hyphens: auto;
  }
  .eq {
    margin: 6pt 0;
    text-align: center;
    break-inside: avoid;
  }
  .running {
    font-size: 8pt;
    color: #666;
    display: flex;
    justify-content: space-between;
    border-bottom: 0.5pt solid #e2e2e2;
    padding-bottom: 3pt;
    margin-bottom: 10pt;
  }
  .page-break { page-break-before: always; }
</style>
</head>
<body>
  <div class="header-block">
    <h1>Geometric Reading-Order Recovery for Interactive PDF Text Selection</h1>
    <div class="authors">O. Pulc · WideMind Research · Technical Note (MIT Demo Fixture)</div>
  </div>
  <div class="abstract">
    <strong>Abstract —</strong> Web-based PDF viewers traditionally delegate pointer text selection to
    transparent HTML overlays emitted in raw content-stream order. On multi-column scientific manuscripts
    and LaTeX-typeset equations, this coupling shows up as visible failures: a selection stops following the
    pointer in blank space, equations fill with overlapping boxes, and copied text keeps the line breaks
    and hyphens of the printed page. We describe a lightweight geometric
    selection architecture combining recursive XY-Cut segmentation, tight non-collapsed grapheme
    hit-testing, and single-contour SVG union silhouettes.
  </div>

  <div class="cols">
    <h2>1. Introduction</h2>
    <p>
      Scientific papers are overwhelmingly distributed in two-column Portable Document Format files
      compiled from LaTeX. Unlike semantic HTML, a PDF page is a sequence of low-level glyph placement
      operators whose serialization order frequently diverges from human reading order. Headers,
      margin annotations, footnotes, and multi-column continuations may be interleaved arbitrarily
      inside the content stream.
    </p>
    <p>
      When a reader drags across lines in the left column, the pointer often strays into the whitespace
      beside a short paragraph or equation. There is no text under it there, so native selection stays
      where it was until the pointer touches a line again. Try dragging vertically down this left column
      and moving your cursor slightly into the whitespace gutter beside this short sentence.
    </p>
    <p>
      With geometric column locking, the pointer remains anchored to the left column until it
      decisively crosses the gutter midpoint. Furthermore, wrapped words containing hyphen-ated
      line breaks are cleanly rejoined when copied to the clipboard.
    </p>

    <h2>2. Recursive XY-Cut Segmentation</h2>
    <p>
      Given normalized glyph boxes ${math("\\mathcal{B} = \\{b_1, \\dots, b_m\\}")} on a page of unit
      dimensions, we project occupied intervals onto the horizontal and vertical axes. A candidate
      vertical gutter ${math("g = [x_L, x_R]")} splits a region into independent columns whenever its
      width exceeds ${math("\\max(1.35\\,\\tilde{h}, 0.016)")} and both resulting sub-blocks span at least
      three prose lines of comparable height.
    </p>
    <div class="eq">
      ${math("\\text{score}(g) = (x_R - x_L) \\left( 0.5 + \\frac{\\min(w_L, w_R)}{\\max(w_L, w_R)} \\right)", true)}
    </div>
    <p>
      Crucially, requiring substantial column width prevents compact inline matrices, multi-line
      aligned equations, and narrow tabular numeric columns from being misclassified as page-level
      columns. Horizontal cuts above the column band isolate full-width titles and abstracts so the
      reading flow proceeds naturally from the abstract into the top of Column 1, down to the bottom
      of Column 1, and only then to the top of Column 2.
    </p>

    <h2>3. Non-Collapsed Grapheme Bounds</h2>
    <p>
      Standard DOM caret estimation often measures collapsed ranges where ${math("\\text{start} = \\text{end}")}.
      Across WebKit and scaled CSS transforms in Chromium, collapsed ranges frequently return degenerate
      zero rectangles ${math("(0, 0, 0, 0)")}, corrupting binary search over character offsets.
    </p>
    <p>
      Instead, we segment each run into extended grapheme clusters via ${math("\\text{Intl.Segmenter}")}
      and measure non-collapsed single-grapheme intervals ${math("[o_k, o_{k+1}]")}. Caret boundaries are
      placed at the exact midpoint projections along each run's true directional vector, supporting
      rotated labels, kerning pairs, ligatures such as figure, affluent, and offline, as well as
      right-to-left scripts without approximation drift.
    </p>

    <h2>4. Unified SVG Silhouettes</h2>
    <p>
      Translucent per-span highlight rectangles inevitably overlap around superscripts, descenders,
      and tight line leading, creating distracting dark seams. By computing the orthogonal polygon
      union of obstacle-checked line and equation boxes and rounding only convex outer corners while
      keeping concave stepped corners sharp, we render one crisp continuous shape per page.
    </p>
  </div>

  <div class="page-break"></div>
  <div class="running"><span>Geometric Reading-Order Recovery for Interactive PDF Selection</span><span>Page 2</span></div>

  <div class="cols">
    <h2>5. Virtualized Multi-Page State</h2>
    <p>
      Large textbooks and research surveys cannot keep hundreds of rendered canvases and DOM text
      layers mounted simultaneously. Traditional DOM-backed selectors immediately destroy an active
      selection the moment the user scrolls far enough for the anchor page to unmount from the
      virtualization window.
    </p>
    <p>
      We decouple selection state from live DOM nodes by storing document-level logical carets
      ${math("c = (p, r, o)")} indexing the page number, visual reading-order run, and UTF-16 offset.
      When a page unmounts, its lightweight geometric layout stays cached in memory without retaining
      detached DOM elements. Dragging across two, three, or ten pages remains uninterrupted, and
      pressing Copy emits clean, de-hyphenated text covering every spanned page.
    </p>
    <div class="eq">
      ${math("\\Delta_{\\text{copy}} = \\bigoplus_{p = p_0}^{p_1} \\operatorname{CleanSlice}\\bigl(\\mathcal{L}_p, s_p, e_p\\bigr)", true)}
    </div>
    <p>
      When the user zooms in or out while a passage is highlighted, newly rendered pages remap the
      stored item indices to the freshly measured text layer and immediately repaint the SVG
      silhouette at the new viewport scale without losing a single character.
    </p>

    <h2>6. Equation &amp; Fraction Grouping</h2>
    <p>
      Mathematical expressions rendered by TeX place numerators and denominators in separate spans
      separated by a vector stroke that has no representation in the text layer. A naive line-by-line
      highlighter leaves an unsightly gap across every horizontal fraction bar.
    </p>
    <div class="eq">
      ${math("\\mathcal{L}(\\theta) = -\\frac{1}{N} \\sum_{i=1}^{N} \\frac{\\exp\\bigl(s_\\theta(x_i, y_i) / \\tau\\bigr)}{\\sum_{k=1}^{K} \\exp\\bigl(s_\\theta(x_i, y_k) / \\tau\\bigr)}", true)}
    </div>
    <p>
      Our highlight grouper inspects vertical pairs with substantial horizontal overlap and verifies
      that no unselected text obstacle lies inside their bounding union. Wide fractions and matrix
      blocks therefore merge into one clean highlight region, while partial first and last prose lines
      never spill onto neighboring unselected words.
    </p>

    <h2>7. Smooth Autoscroll &amp; Ergonomics</h2>
    <p>
      Edge autoscroll uses a quadratic velocity ramp over a 44px margin inside the scroll container,
      operating both vertically across page boundaries and horizontally when zoomed beyond viewport
      width. Holding the pointer gently near the bottom edge glides steadily into the next page;
      pulling farther outside accelerates smoothly across multiple pages.
    </p>
    <p>
      Finally, margin-start drags let readers begin slightly outside a paragraph's left edge without
      triggering stray whole-page jumps on simple margin clicks. Double-clicking stitches across
      kerned spans to select complete words, triple-clicking selects visual lines, and quad-clicking
      selects entire blocks.
    </p>
  </div>
</body>
</html>`;

// 3. Edge Cases Torture Test (2 pages: diagonal watermark, rotated table/sideways text, ligatures, dense symbols, short ragged lines)
const edgeCasesHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  ${katexCss}
  @page { size: A4; margin: 18mm; }
  body {
    font-family: "Georgia", serif;
    font-size: 10.5pt;
    line-height: 1.5;
    color: #1a1a1a;
    margin: 0;
    position: relative;
  }
  .watermark {
    position: fixed;
    top: 38%;
    left: 10%;
    font-family: "Helvetica Neue", Arial, sans-serif;
    font-size: 72pt;
    font-weight: 800;
    letter-spacing: 0.14em;
    color: rgba(180, 180, 190, 0.22);
    transform: rotate(-35deg);
    pointer-events: none;
    z-index: 0;
  }
  .content { position: relative; z-index: 1; }
  h1 { font-size: 16pt; margin: 0 0 6pt; }
  h2 { font-size: 12pt; margin: 14pt 0 6pt; }
  p { margin: 0 0 8pt; }
  .ragged p { max-width: 56%; }
  .sideways-wrap {
    display: flex;
    gap: 18pt;
    align-items: center;
    margin: 14pt 0;
    padding: 12pt;
    border: 0.75pt solid #ddd;
    border-radius: 6pt;
  }
  .vertical-label {
    writing-mode: vertical-rl;
    transform: rotate(180deg);
    font-family: "Helvetica Neue", Arial, sans-serif;
    font-size: 10pt;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: #1683d8;
    padding: 6pt 4pt;
    border-right: 1.5pt solid #1683d8;
  }
  table { border-collapse: collapse; width: 100%; font-size: 9.5pt; }
  th, td { border: 0.5pt solid #ccc; padding: 5pt 8pt; text-align: left; }
  th { background: #f3f5f8; }
  .page-break { page-break-before: always; }
</style>
</head>
<body>
  <div class="watermark">CONFIDENTIAL</div>
  <div class="content">
    <h1>Edge-Case Torture Suite</h1>
    <p>
      This fixture intentionally combines the nastiest PDF selection traps: a giant diagonal
      <strong>CONFIDENTIAL</strong> watermark layered behind prose, short ragged lines with huge right-side
      whitespace, typographic ligatures (<em>fi, fl, ffi, ffl</em> — affluent, official, figure, waffle),
      Czech diacritics (<em>příliš žluťoučký kůň úpěl ďábelské ódy</em>), sideways rotated labels, and
      nested fractions.
    </p>

    <h2>1. Diagonal Watermark Isolation</h2>
    <p>
      Drag straight through the middle of this paragraph right over the giant tilted watermark behind it.
      A watermark is ordinary text to a PDF viewer, so it can end up in your selection. Here, diagonal
      watermarks are detected and excluded from prose drags.
    </p>

    <h2>2. Ragged Short Lines &amp; Empty Margin Whitespace</h2>
    <div class="ragged">
      <p>Short line one.</p>
      <p>Drag far right into the empty void beside this sentence and watch it stay locked.</p>
      <p>No sudden whole-page jump when your cursor wanders into whitespace.</p>
      <p>Even starting a drag slightly in the left margin glides right into the first character.</p>
    </div>

    <h2>3. Vertical / Rotated Sideways Text</h2>
    <div class="sideways-wrap">
      <div class="vertical-label">ROTATED TABLE SECTION · 270 DEG</div>
      <table>
        <thead>
          <tr><th>Benchmark</th><th>Native PDF.js</th><th>textglide</th></tr>
        </thead>
        <tbody>
          <tr><td>Cross-page LaTeX drag</td><td>Jumps / jagged boxes</td><td>Continuous rounded SVG</td></tr>
          <tr><td>Drag down the gutter</td><td>Stops at the last line touched</td><td>Follows line by line</td></tr>
          <tr><td>Wide fractions &amp; matrices</td><td>Split / tall seam boxes</td><td>Unified math silhouette</td></tr>
          <tr><td>Kerned word double-click</td><td>Selects half a word</td><td>Cross-span word stitch</td></tr>
          <tr><td>Virtualized 5-page copy</td><td>Drops unmounted pages</td><td>Full clean clipboard</td></tr>
        </tbody>
      </table>
    </div>

    <div class="page-break"></div>
    <h2>4. Continued Fraction &amp; Nested Radicals (Page 2)</h2>
    <p>
      Drag smoothly from the table on Page 1 across the page break into this nested equation to test
      cross-page math selection and clean text reconstruction:
    </p>
    <div style="text-align: center; margin: 14pt 0;">
      ${math("\\varphi = 1 + \\cfrac{1}{1 + \\cfrac{1}{1 + \\cfrac{1}{1 + \\cdots}}} = \\frac{1 + \\sqrt{5}}{2}, \\qquad \\Gamma(z) = \\int_0^{\\infty} t^{z-1} e^{-t} \\, dt", true)}
    </div>
    <p>
      Double-click words containing tricky ligatures or accents like <strong>official</strong>,
      <strong>efficient</strong>, <strong>workflow</strong>, <strong>žluťoučký</strong>, or
      <strong>ďábelské</strong>—even when the PDF font splits glyphs into separate positioned spans.
      Triple-click any line to select the full visual line, or quad-click to select the entire block.
    </p>
  </div>
</body>
</html>`;

renderPdf("latex-splines.pdf", splinesHtml);
renderPdf("two-column-paper.pdf", twoColHtml);
renderPdf("edge-cases.pdf", edgeCasesHtml);

// 4. Lecture notes with inline math, saved the way people export web pages (demo and tests)
const browserExportHtml = `<!doctype html><meta charset="utf-8"><title>Gradient descent</title><style>${katexCss}
@page{size:150mm 172mm;margin:11mm 12mm}body{font:11.5pt/1.5 Georgia,serif;color:#1b1b1b;margin:0}h1{font-size:17pt;margin:0 0 6pt}h2{font-size:12.5pt;margin:12pt 0 4pt}p{margin:0 0 6pt}.katex-display{margin:9pt 0}</style>
<h1>Gradient descent</h1>
<p>We want the weights ${math("w")} that make the loss ${math("L(w)")} small. The gradient ${math("\\nabla L(w)")} points uphill, so we step the other way with a learning rate ${math("\\eta > 0")}:</p>
${math("w_{t+1} = w_t - \\eta\\,\\nabla L(w_t)", true)}
<p>If ${math("\\eta")} is too large the steps overshoot. If it is too small, ${math("w_t")} barely moves.</p>
<h2>Momentum</h2>
<p>Keep a running average ${math("v_t")} of past gradients, with ${math("\\beta")} close to one:</p>
${math("v_{t+1} = \\beta v_t + (1-\\beta)\\,\\nabla L(w_t)", true)}
<h2>Adam</h2>
<p>Adam also tracks the squared gradient ${math("s_t")} and rescales every step by it:</p>
${math("w_{t+1} = w_t - \\eta\\,\\frac{\\hat v_t}{\\sqrt{\\hat s_t} + \\varepsilon}, \\qquad \\hat v_t = \\frac{v_t}{1-\\beta_1^{t}}", true)}
<p>The hats correct the bias of the first few steps, when ${math("v_t")} and ${math("s_t")} still sit near zero. A common default is ${math("\\beta_1 = 0.9")}.</p>`;

renderPdf("browser-export.pdf", browserExportHtml);
