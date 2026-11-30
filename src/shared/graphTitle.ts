// How many lines a Graph node's title takes in the UI font (Graph's titleFont="text", which wraps a long title to a
// second line), estimated from its length, for the layouts that size nodes: Graph lays nothing out. Graph clamps a title
// to the lines its node has room for, so an estimate that is too short ends in an ellipsis, never an overlap.

// A title line's height, in graph units: what a node grows by for a second one.
export const GRAPH_TITLE_LINE = 18

/**
 * 1 or 2: whether `title` fits on one line of a node `width` wide with `padding` (both sides) taken off. About 7.2 units
 * a letter at 13px semibold and 13 a CJK character, against 90% of the room, since a line breaks between words.
 */
export function graphTitleLines(title: string, width: number, padding = 20): 1 | 2 {
  const text = [...title].reduce((w, c) => w + ((c.codePointAt(0) ?? 0) >= 0x2e80 ? 13 : 7.2), 0)
  return text > (width - padding) * 0.9 ? 2 : 1
}
