// Translating between lines of a note's source and where the preview shows them.

/** A line of the source (from 0, with a fraction for a place within it) and the
 * height it is shown at. */
export type LinePlace = [line: number, top: number];

/** The places from `found` (at least one) that can be translated between: neither the
 * lines nor the heights ever go back. */
export function ascending([first, ...found]: LinePlace[]): LinePlace[] {
  const places: LinePlace[] = [first];
  for (const place of found) {
    const [line, top] = places[places.length - 1];
    if (place[0] >= line && place[1] >= top) places.push(place);
  }
  return places;
}

/** The height that `line` is shown at. */
export function topOf(places: LinePlace[], line: number): number {
  return between(places, line, 0, 1);
}

/** The line that is shown at height `top`. */
export function lineAt(places: LinePlace[], top: number): number {
  return between(places, top, 1, 0);
}

function between(places: LinePlace[], value: number, from: 0 | 1, to: 0 | 1): number {
  const next = places.findIndex((place) => place[from] > value);
  if (next < 0) return places[places.length - 1][to];
  if (next === 0) return places[0][to];
  const [a, b] = [places[next - 1], places[next]];
  return a[to] + ((value - a[from]) / (b[from] - a[from])) * (b[to] - a[to]);
}
