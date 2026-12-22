/** The gap between the margin's cards, in pixels. */
export const cardGap = 18;

/**
 * Places cards beside their text, in order, each pushed down when it would overlap the one above. The active card
 * stays level with its text: the cards above it move up instead, when there is room under `floor`.
 */
export function stackCards(cards: { id: string; top: number; height: number }[], active: string | null, floor = 0) {
  const tops: number[] = [];
  const pushDown = (from: number) => {
    for (let index = from; index < cards.length; index += 1) {
      const above = index ? tops[index - 1] + cards[index - 1].height + cardGap : floor;
      tops[index] = Math.max(cards[index].top, above);
    }
  };
  pushDown(0);
  const index = cards.findIndex(({ id }) => id === active);
  if (index > 0 && tops[index] > cards[index].top) {
    const before = [...tops];
    tops[index] = cards[index].top;
    for (let above = index - 1; above >= 0; above -= 1) tops[above] = Math.min(tops[above], tops[above + 1] - cards[above].height - cardGap);
    if (tops[0] < floor) tops.splice(0, tops.length, ...before);
    else pushDown(index + 1);
  }
  return new Map(cards.map(({ id }, position) => [id, tops[position]]));
}
