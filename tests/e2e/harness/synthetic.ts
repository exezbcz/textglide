export type SyntheticRun = { text: string; x: number; y: number; size: number };
export type SyntheticPage = { width: number; height: number; runs: SyntheticRun[] };

const SIZE = 15;
const LEADING = 22;

const LONG = [
  "The selection should follow the pointer across every line",
  "without ever losing the column that the reader started in",
  "because a reader who presses the same key several times is",
  "asking for the text directly below and not for some other",
  "place that happens to be nearby in the order of the file",
  "which is what most viewers will hand back to them instead",
];

function column(lines: string[], x: number, y: number): SyntheticRun[] {
  return lines.map((text, i) => ({ text, x, y: y + i * LEADING, size: SIZE }));
}

const left = [
  "Left column opens the story",
  "and carries on to line two",
  "then the third line follows",
  "the fourth keeps the thread",
  "the fifth begins to wrap up",
  "and the sixth is where it ends",
];
const right = [
  "Right column takes over here",
  "with its own second sentence",
  "a third line of new material",
  "the fourth brings evidence",
  "the fifth draws a conclusion",
  "and the sixth closes the page",
];

/** Pages with exactly known geometry, for behaviour the sample PDFs can't pin down. */
export const SYNTHETIC: Record<string, SyntheticPage[]> = {
  // Stream order is row by row (L1 R1 L2 R2 ...) while reading order is column by column,
  // so a later reading position can sit earlier in the DOM.
  interleaved: [
    {
      width: 600,
      height: 780,
      runs: left.flatMap((_, i) => [
        { text: left[i], x: 50, y: 80 + i * LEADING, size: SIZE },
        { text: right[i], x: 330, y: 80 + i * LEADING, size: SIZE },
      ]),
    },
  ],
  // One paragraph per page; line 3 is far shorter than its neighbours.
  shortline: [0, 1, 2].map((p) => ({
    width: 600,
    height: 780,
    runs: column(
      [LONG[0], LONG[1], "short one", LONG[2], LONG[3], LONG[4], LONG[5]].map((t) => (p ? `${t}` : t)),
      60,
      p === 0 ? 560 : 60,
    ),
  })),
};
