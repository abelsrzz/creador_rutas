type Spot = { x: number; y: number };

/** Chevrons inside a line in pixels, wing-tip-wing, pointing the way it is followed. */
export function arrows(
  line: Spot[],
  every = 72,
  size = 3.3,
): [number, number][][] {
  const far = [0];
  for (let i = 1; i < line.length; i++)
    far.push(
      far[i - 1] +
        Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y),
    );
  const total = far[far.length - 1],
    found: [number, number][][] = [];
  let i = 1;
  /** Asked in order of distance, give or take one chevron. */
  const spot = (d: number): Spot => {
    while (i > 1 && far[i - 1] > d) i--;
    while (i < line.length - 1 && far[i] < d) i++;
    const [a, b] = [line[i - 1], line[i]],
      part = (d - far[i - 1]) / (far[i] - far[i - 1] || 1);
    return { x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part };
  };
  for (let d = every / 2; d <= total; d += every) {
    // Along the curve, not along the tiny piece it happens to fall on.
    const reach = Math.min(size * 3, d, total - d),
      from = spot(d - reach),
      { x, y } = spot(d),
      to = spot(d + reach),
      length = Math.hypot(to.x - from.x, to.y - from.y);
    // In a hairpin it would point nowhere.
    if (length < reach) continue;
    const ux = (to.x - from.x) / length,
      uy = (to.y - from.y) / length;
    // Where the route passes twice, one is not drawn over another.
    if (found.some(([, tip]) => Math.hypot(tip[0] - x, tip[1] - y) < size * 6))
      continue;
    const back = size * 0.95;
    found.push([
      [x - ux * back - uy * size, y - uy * back + ux * size],
      [x + ux * back, y + uy * back],
      [x - ux * back + uy * size, y - uy * back - ux * size],
    ]);
  }
  return found;
}
