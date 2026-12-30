import { useMemo, useState } from "react";
import { fmt } from "./data";
import type { Place } from "./RouteMap";

const W = 1000,
  H = 100;
type Track = [number, number, number | null][];
/** Height along the way, in the colours of the map. Going over it shows the place on the map. */
export function Altitude({
  track,
  sections,
  color,
  onPlace,
}: {
  track: Track;
  sections: { kind: string; end: number }[];
  color: (kind: string) => string;
  onPlace: (at: Place | null) => void;
}) {
  const [here, setHere] = useState<number | null>(null);
  const drawn = useMemo(() => {
    const far = [0];
    track.forEach(([lat, lon], i) => {
      if (!i) return;
      const [a, b] = track[i - 1];
      far.push(
        far[i - 1] +
          Math.hypot(lat - a, (lon - b) * Math.cos((lat * Math.PI) / 180)) *
            111195,
      );
    });
    const known = track.flatMap((p) => (p[2] === null ? [] : [p[2]])),
      total = far[far.length - 1];
    if (known.length < 2 || !total) return null;
    const low = known.reduce((a, b) => Math.min(a, b)),
      high = known.reduce((a, b) => Math.max(a, b)),
      // A flat way must look flat.
      range = Math.max(high - low, 40);
    let last = known[0];
    const spots = track.map(([, , up], i) => {
      last = up ?? last;
      return `${((far[i] / total) * W).toFixed(1)},${(H - 6 - ((last - low) / range) * (H - 14)).toFixed(1)}`;
    });
    let start = 0;
    const parts = sections.map(({ kind, end }) => {
      const line = spots.slice(start, end + 1),
        x = (spot: string) => spot.split(",")[0],
        part = {
          kind,
          line: `M${line.join(" L")}`,
          area: `M${x(line[0])},${H} L${line.join(" L")} L${x(line[line.length - 1])},${H} Z`,
        };
      start = end;
      return part;
    });
    return { far, total, low, high, parts };
  }, [track, sections]);
  if (!drawn) return null;
  const { far, total, low, high, parts } = drawn;
  function show(e: React.PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect(),
      wanted =
        Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * total;
    let i = far.findIndex((d) => d >= wanted);
    if (i < 0) i = far.length - 1;
    setHere(i);
    onPlace({ lat: track[i][0], lon: track[i][1] });
  }
  const hide = () => {
    setHere(null);
    onPlace(null);
  };
  const up = here === null ? null : track[here][2];
  return (
    <figure className="altitude">
      <figcaption>
        <strong>Perfil de altitud</strong>
        {here === null
          ? `De ${fmt(low)} a ${fmt(high)} m`
          : `Km ${fmt(far[here] / 1000, 1)}${up === null ? "" : `: ${fmt(up)} m`}`}
      </figcaption>
      <div onPointerMove={show} onPointerDown={show} onPointerLeave={hide}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`Perfil de altitud: entre ${fmt(low)} y ${fmt(high)} metros a lo largo de ${fmt(total / 1000, 1)} km`}
        >
          {parts.map(({ kind, line, area }, i) => (
            <g key={i} style={{ "--kind": color(kind) } as React.CSSProperties}>
              <path className="altitude-area" d={area} />
              <path className="altitude-line" d={line} />
            </g>
          ))}
        </svg>
        {here !== null && (
          <i style={{ left: `${(far[here] / total) * 100}%` }} />
        )}
      </div>
    </figure>
  );
}
