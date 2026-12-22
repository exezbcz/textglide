import type { PdfSelectionController } from "textglide";

type Words = readonly [from: string, to: string];

/** What dragging from the first word to the last leaves selected in the browser. */
export function selectWithBrowser(layer: HTMLElement, [from, to]: Words): void {
  const find = (word: string, after?: Text): [Text, number] | null => {
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    if (after) walker.currentNode = after;
    for (let node = after ?? (walker.nextNode() as Text | null); node; node = walker.nextNode() as Text | null) {
      const at = node.data.indexOf(word);
      if (at >= 0) return [node, at];
    }
    return null;
  };
  const start = find(from);
  const end = start && find(to, start[0]);
  if (end) getSelection()?.setBaseAndExtent(start[0], start[1], end[0], end[1] + to.length);
}

/** The same words through the library. */
export function selectWithTextglide(controller: PdfSelectionController, [from, to]: Words): void {
  const runs = controller.getPageLayout(1)?.runs ?? [];
  const first = runs.findIndex((run) => run.text.includes(from));
  const last = runs.findIndex((run, i) => i >= first && run.text.includes(to));
  if (first < 0 || last < 0) return;
  controller.setSelection(
    { page: 1, runIndex: first, itemIndex: runs[first].itemIndex, offset: runs[first].text.indexOf(from) },
    { page: 1, runIndex: last, itemIndex: runs[last].itemIndex, offset: runs[last].text.indexOf(to) + to.length },
  );
}
