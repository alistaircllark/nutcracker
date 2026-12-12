// Ugly-Christmas-sweater bands, knitted in white and red on black. Drawn as plain SVG rects, one per stitch:
// no images and no page resources.
(function (root) {
  const SNOW = ["W..W..W", ".W.W.W.", "..WWW..", "WWWWWWW", "..WWW..", ".W.W.W.", "W..W..W"];
  const TREE = ["...R...", "..RRR..", "..RRR..", ".RRRRR.", ".RRRRR.", "RRRRRRR", "...W..."];
  const ZIG = ["R...R...R...R...", ".R.R.R.R.R.R.R.R", "..R...R...R...R."];
  const DOTS = "..W...W...W...W.";
  const BLANK = "................";
  const LINE = "WWWWWWWWWWWWWWWW";
  const MOTIFS = SNOW.map((row, i) => "." + row + "." + TREE[i]);
  const PATTERNS = {
    // the full band: line, zigzag, dots, snowflakes and trees, dots, zigzag, line
    full: [LINE, BLANK, ...ZIG, BLANK, DOTS, BLANK, ...MOTIFS, BLANK, DOTS, BLANK, ...[...ZIG].reverse(), BLANK, LINE],
    // a narrow trim: line, zigzag, line
    trim: [LINE, BLANK, ...ZIG, BLANK, LINE],
  };
  const INK = { W: "#ffffff", R: "#d2202f" };

  /** An <svg> band `width` px wide. `kind` is "full" or "trim"; `stitch` is one knitted stitch in px. */
  function knitBand(width, kind = "full", stitch = 2) {
    const NS = "http://www.w3.org/2000/svg";
    const rows = PATTERNS[kind] || PATTERNS.full;
    const height = rows.length * stitch;
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("shape-rendering", "crispEdges");
    svg.style.display = "block";
    const rect = (x, y, w, h, fill) => {
      const r = document.createElementNS(NS, "rect");
      r.setAttribute("x", String(x)); r.setAttribute("y", String(y));
      r.setAttribute("width", String(w)); r.setAttribute("height", String(h));
      r.setAttribute("fill", fill);
      svg.append(r);
    };
    rect(0, 0, width, height, "#0b0b0b");
    const tileW = rows[0].length * stitch;
    rows.forEach((row, r) => {
      if (row === LINE) return rect(0, r * stitch, width, stitch, INK.W);
      // merge runs of the same colour into one rect per run, per tile
      for (let x0 = 0; x0 < width; x0 += tileW) {
        for (let c = 0; c < row.length; ) {
          const ink = INK[row[c]];
          let n = 1;
          while (c + n < row.length && row[c + n] === row[c]) n++;
          if (ink) rect(x0 + c * stitch, r * stitch, n * stitch, stitch, ink);
          c += n;
        }
      }
    });
    return svg;
  }
  root.NutcrackerKnit = knitBand;
})(typeof globalThis !== "undefined" ? globalThis : this);
