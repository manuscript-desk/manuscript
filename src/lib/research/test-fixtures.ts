/**
 * Self-contained synthetic research fixtures (BibTeX, registry records, notes,
 * and valid multi-page PDF 1.4 documents) so research tests run without a
 * parent thesis repository.
 */

export const PAPER_A_KEY = "morgan2024perovskite";
export const PAPER_B_KEY = "chen2022encapsulation";

export const PAPER_A_DOI = "10.1000/perovskite.2024";
export const PAPER_B_DOI = "10.1000/encapsulation.2022";

export const FIXTURE_LIBRARY_BIB = `@article{${PAPER_A_KEY},
  author  = {Morgan, Alex and Chen, Mei and Patel, Priya and Silva, Marco},
  title   = {Thermal Stability of Halide Perovskite Solar Cells Under Damp Heat},
  journal = {Journal of Photovoltaics Stability},
  year    = {2024},
  volume  = {14},
  pages   = {112--128},
  doi     = {${PAPER_A_DOI}},
}

@article{${PAPER_B_KEY},
  author  = {Chen, Mei and Okafor, Chidi and Lindqvist, Nora and Santos, Elena},
  title   = {An Experimental Study Evaluating the Performance of Bilayer Alumina Barriers},
  journal = {Thin Film Materials},
  year    = {2022},
  volume  = {18},
  number  = {11},
  pages   = {3721},
  doi     = {${PAPER_B_DOI}},
}
`;

export const FIXTURE_RECORDS: Record<string, object> = {
  [PAPER_A_DOI]: {
    kind: "registry",
    doi: PAPER_A_DOI,
    type: "journal-article",
    bibtex_types: ["article"],
    title: "Thermal Stability of Halide Perovskite Solar Cells Under Damp Heat",
    subtitle: null,
    authors: [{ family: "Morgan" }, { family: "Chen" }, { family: "Patel" }, { family: "Silva" }],
    year: 2024,
    containers: ["Journal of Photovoltaics Stability"],
    volume: "14",
    issue: null,
    first_page: "112",
  },
  [PAPER_B_DOI]: {
    kind: "registry",
    doi: PAPER_B_DOI,
    type: "journal-article",
    bibtex_types: ["article"],
    title: "An Experimental Study Evaluating the Performance of Bilayer Alumina Barriers",
    subtitle: null,
    authors: [{ family: "Chen" }, { family: "Okafor" }, { family: "Lindqvist" }, { family: "Santos" }],
    year: 2022,
    containers: ["Thin Film Materials"],
    volume: "18",
    issue: "11",
    first_page: "3721",
  },
};

export const FIXTURE_QUOTES = [
  [PAPER_A_KEY, "Alumina barriers provide a lightweight solution for halide retention without pre-annealing.", 9],
  [PAPER_A_KEY, "the proposed encapsulation is evaluated on each batch independently, and cannot generalize across different substrate geometries.", 9],
  [PAPER_B_KEY, "We conclude that the performance of the bilayer barrier in combination with glass edge seals is analogous to that of a vacuum-laminated module in a low temperature (<65 C) ageing test", 1],
  [PAPER_B_KEY, "the performance evaluation of the bilayer barrier performed in this research should be interpreted in relation with the used glass substrate (Soda-Lime Bench-A) and the test chamber (DampHeat V3-32 chamber)", 12],
] as const;

export const PAPER_A_NEW_QUOTE = "Besides, the edge-seal adhesive contributes a large fraction of moisture ingress.";
export const PAPER_A_PAGEBREAK_QUOTE = "the barrier integrity computed by the thermal model is quickly lost after a few stress cycles.";
export const PAPER_B_MARKS_QUOTE = "the two barriers across the tests. '***' represents p-value less than 0.001.";
export const PAPER_B_LINK_QUOTE = "The data processing and statistical analysis pipeline is available on GitHub at https://github.com/example/perovskite-bench.";

export const FIXTURE_NOTES: Record<string, string> = {
  [PAPER_A_KEY]: `# Thermal Stability of Halide Perovskite Solar Cells Under Damp Heat

- Key: \`${PAPER_A_KEY}\`
- DOI: ${PAPER_A_DOI}
- PDF: \`sources/papers/${PAPER_A_KEY}.pdf\`

## Quotes

- "${FIXTURE_QUOTES[0][1]}" (p. 9).
- "${FIXTURE_QUOTES[1][1]}" (p. 9).

## Follow-up

- Compare bromide-substituted cohorts.
`,
  [PAPER_B_KEY]: `# An Experimental Study Evaluating the Performance of Bilayer Alumina Barriers

- Key: \`${PAPER_B_KEY}\`
- DOI: ${PAPER_B_DOI}
- PDF: \`sources/papers/${PAPER_B_KEY}.pdf\`

## Quotes

- "${FIXTURE_QUOTES[2][1]}" (p. 1).
- "${FIXTURE_QUOTES[3][1]}" (p. 12).

## Follow-up

- Measure water vapour transmission rate.
`,
};

function pdfStringLiteral(text: string): string {
  let out = "";
  for (const ch of text) {
    if (ch === "\\" || ch === "(" || ch === ")") out += `\\${ch}`;
    else if (ch === "\u2018") out += "\\221";
    else if (ch === "\u2019") out += "\\222";
    else out += ch;
  }
  return `(${out})`;
}

export function buildTestPdf(pages: readonly (readonly string[])[], options: { embeddedFile?: boolean } = {}): Buffer {
  const objects: string[] = [];
  const fontObj = 3;
  const pageObjIds: number[] = [];

  for (let i = 0; i < pages.length; i++) {
    const pageId = 4 + i * 2;
    const contentId = pageId + 1;
    pageObjIds.push(pageId);
    const lines = pages[i];
    const commands = ["BT", "/F1 11 Tf", "14 TL", "54 740 Td"];
    lines.forEach((line, idx) => {
      if (idx === 0) commands.push(`${pdfStringLiteral(line)} Tj`);
      else commands.push(`T* ${pdfStringLiteral(line)} Tj`);
    });
    commands.push("ET");
    const stream = `${commands.join("\n")}\n`;
    objects[pageId - 1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObj} 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId - 1] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream`;
  }

  const catalogExtra = options.embeddedFile ? " /Names << /EmbeddedFiles << /Names [] >> >>" : "";
  objects[0] = `<< /Type /Catalog /Pages 2 0 R${catalogExtra} >>`;
  objects[1] = `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageObjIds.length} >>`;
  objects[2] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n% synthetic fixture\n", "latin1")];
  let offset = chunks[0].length;
  const offsets: number[] = [0];

  for (let i = 0; i < objects.length; i++) {
    offsets.push(offset);
    const body = Buffer.from(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`, "latin1");
    chunks.push(body);
    offset += body.length;
  }

  const xrefOffset = offset;
  const xrefLines = [`xref`, `0 ${objects.length + 1}`, "0000000000 65535 f "];
  for (let i = 1; i <= objects.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n `);
  }
  const trailer = `${xrefLines.join("\n")}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(trailer, "latin1"));
  return Buffer.concat(chunks);
}

let cachedPaperA: Buffer | null = null;
let cachedPaperB: Buffer | null = null;

export function paperAPdf(): Buffer {
  if (!cachedPaperA) {
    cachedPaperA = buildTestPdf(
      [
        [
          "Thermal Stability of Halide Perovskite Solar Cells Under Damp Heat",
          "Alex Morgan, Mei Chen, Priya Patel, Marco Silva",
          `DOI: ${PAPER_A_DOI}`,
          "Abstract: We evaluate damp-heat stability of halide perovskite solar cells.",
          "Without encapsulation, the barrier integrity computed by the thermal model is quickly",
        ],
        [
          "lost after a few stress cycles.",
          "Section 2: Introduction to halide migration and encapsulation barriers.",
        ],
        ["Section 3: Device fabrication and atomic-layer alumina deposition."],
        ["Section 4: Damp-heat chamber calibration at 85 C and 85% RH."],
        ["Section 5: Current-voltage tracking over 1000 hours of ageing."],
        ["Section 6: Optical spectroscopy and photoluminescence decay."],
        ["Section 7: Cross-sectional microscopy of interface delamination."],
        ["Section 8: Comparison of bromide substitution ratios across batches."],
        [
          "Section 9: Discussion of barrier performance.",
          "Alumina barriers provide a lightweight",
          "solution for halide retention without pre-annealing.",
          "In practice, the proposed encapsulation is evaluated on each batch independently,",
          "and cannot generalize across different substrate geometries.",
          PAPER_A_NEW_QUOTE,
        ],
        ["Section 10: Conclusion and future work on bilayer stacks."],
      ],
      { embeddedFile: true },
    );
  }
  return cachedPaperA;
}

export function paperBPdf(): Buffer {
  if (!cachedPaperB) {
    cachedPaperB = buildTestPdf([
      [
        "An Experimental Study Evaluating the Performance of Bilayer Alumina Barriers",
        "Mei Chen, Chidi Okafor, Nora Lindqvist, Elena Santos",
        `DOI: ${PAPER_B_DOI}`,
        "We conclude that the performance of the bilayer barrier in combination with",
        "glass edge seals is analogous to that of a vacuum-laminated module in a",
        "low temperature (<65 C) ageing test during continuous illumination.",
      ],
      ["Section 2: Background on thin-film moisture permeation."],
      ["Section 3: Bilayer deposition protocol and thickness metrology."],
      ["Section 4: Glass substrate preparation and edge sealing."],
      ["Section 5: Environmental chamber instrumentation."],
      ["Section 6: Baseline retention measurements."],
      ["Section 7: Statistical comparison across cohorts."],
      ["Section 8: Humidity sensitivity curves."],
      [
        "Section 9: Significance testing.",
        "Figure 4 compares the two barriers across the tests. \u2018***\u2019 represents p-value less than 0.001.",
      ],
      ["Section 10: Thermal cycling durability."],
      ["Section 11: Failure mode classification."],
      [
        "Section 12: Limitations.",
        "Accordingly, the performance evaluation of the bilayer barrier performed in this research",
        "should be interpreted in relation with the used glass substrate (Soda-Lime Bench-A)",
        "and the test chamber (DampHeat V3-32 chamber) under controlled laboratory conditions.",
      ],
      [
        "Section 13: Data availability.",
        "The data processing and statistical analysis pipeline is available on GitHub",
        "at https://github.com/example/perovskite-bench.",
      ],
    ]);
  }
  return cachedPaperB;
}

export function fixturePdf(key: string): Buffer {
  if (key === PAPER_A_KEY) return paperAPdf();
  if (key === PAPER_B_KEY) return paperBPdf();
  throw new Error(`Unknown fixture paper key: ${key}`);
}
