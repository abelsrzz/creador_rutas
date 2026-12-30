import { expect, test } from "vitest";
import { arrows } from "./routeArrows";

test("arrows point the way the line is followed, without piling up", () => {
  const there = [
    { x: 0, y: 0 },
    { x: 200, y: 0 },
    { x: 200, y: 200 },
  ];
  const way = (found: ReturnType<typeof arrows>) =>
    found.map(([a, tip, b]) => [
      Math.sign(Math.round(tip[0] - (a[0] + b[0]) / 2)),
      Math.sign(Math.round(tip[1] - (a[1] + b[1]) / 2)),
    ]);
  expect(way(arrows(there))).toEqual([
    [1, 0],
    [1, 0],
    [1, 0],
    [0, 1],
    [0, 1],
    [0, 1],
  ]);
  expect(way(arrows([...there].reverse()))[0]).toEqual([0, -1]);
  // A small zigzag does not turn them.
  const zigzag = Array.from({ length: 41 }, (_, i) => ({ x: i * 2, y: i % 2 }));
  const [[a, , b]] = arrows(zigzag);
  expect(Math.abs(a[0] - b[0])).toBeLessThan(1);
  // The same way back, at the same distances: nothing over the first ones.
  const both = arrows([...there, { x: 200, y: 5 }, { x: 0, y: 0 }]);
  for (const [i, [, a]] of both.entries())
    for (const [, b] of both.slice(i + 1))
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThan(6);
  expect(arrows([{ x: 0, y: 0 }])).toEqual([]);
});
