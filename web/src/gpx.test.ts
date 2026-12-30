import { expect, test } from "vitest";
import { fileName, gpx } from "./gpx";

test("names cannot break the file, and unknown heights are left out", () => {
  const text = gpx(`A <b> & "c"\u0001`, [
    [42.5, -7.5, 100],
    [42.51, -7.5, null],
  ]);
  expect(text).toContain("<name>A &lt;b&gt; &amp; &quot;c&quot;</name>");
  expect(text).toContain(
    '<trkpt lat="42.500000" lon="-7.500000"><ele>100.0</ele></trkpt>',
  );
  expect(text).toContain('<trkpt lat="42.510000" lon="-7.500000"></trkpt>');
});
test("file names", () => {
  expect(fileName("Circular 10,3 km: Coruña/Ézaro")).toBe(
    "circular-10-3-km-coruna-ezaro.gpx",
  );
  expect(fileName("../..")).toBe("ruta.gpx");
});
