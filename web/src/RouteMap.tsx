import { useEffect, useRef, useState } from "react";
import { IconPlayerPause, IconPlayerPlay } from "@tabler/icons-react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { arrows } from "./routeArrows";
import "./RouteMap.css";

export type Place = { lat: number; lon: number };
export type Line = { points: Place[]; color: string };
export type Mark = {
  at: Place;
  color: string;
  name?: string;
  /** Written inside the mark. */
  text?: string;
  ring?: boolean;
  /** Only shown: the finger or the mouse reach what is below. */
  fixed?: boolean;
};

const VIEW = "rutas-map-view",
  LAYER = "rutas-map-layer";
/** The Iberian Peninsula. */
const START = { lat: 40.2, lon: -3.7, zoom: 6 };
const IGN =
  '© <a href="https://www.ign.es/" target="_blank" rel="noreferrer">Instituto Geográfico Nacional</a> · Rutas: © colaboradores de <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>';
/** Service, layer and format of each background; the photo carries the place names over it. */
const layers: Record<string, [string, string, string][]> = {
  "Foto aérea": [
    ["pnoa-ma", "OI.OrthoimageCoverage", "jpeg"],
    ["ign-base", "IGNBaseOrto", "png"],
  ],
  Mapa: [["ign-base", "IGNBaseTodo", "jpeg"]],
  Topográfico: [["mapa-raster", "MTN", "jpeg"]],
};
const tiles = (sources: [string, string, string][], photo: boolean) =>
  L.layerGroup(
    sources.map(([service, layer, format], i) =>
      L.tileLayer(
        `https://www.ign.es/wmts/${service}?service=WMTS&request=GetTile&version=1.0.0&layer=${layer}&style=default&format=image/${format}&tilematrixset=GoogleMapsCompatible&tilematrix={z}&tilerow={y}&tilecol={x}`,
        {
          maxZoom: 19,
          attribution: IGN,
          zIndex: i + 1,
          className: photo ? "" : "route-paper",
        },
      ),
    ),
  );
const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Works without storage too. */
  }
};
function lastView(): typeof START {
  try {
    const saved = JSON.parse(read(VIEW) ?? "");
    if ([saved.lat, saved.lon, saved.zoom].every(Number.isFinite)) return saved;
  } catch {
    /* First visit. */
  }
  return START;
}
const at = (p: Place): L.LatLngTuple => [p.lat, p.lon];

/** Street map, topographic map or aerial photo of the IGN with a track on top. */
export default function RouteMap({
  label,
  lines,
  marks,
  fit,
  directed,
  onTap,
  onMove,
  onBend,
}: {
  label: string;
  lines: Line[];
  marks: Mark[];
  /** The view moves to show the lines, or the marks without them, when this changes. */
  fit?: unknown;
  /** Small arrows tell which way the lines are followed. */
  directed?: boolean;
  onTap?: (at: Place) => void;
  onMove?: (index: number, at: Place) => void;
  /** A stretch dragged to another place: the point of the track where it ends,
   *  counted over all the lines, where it was grabbed and where it was left.
   *  The mark stays there until this is done. */
  onBend?: (segment: number, grab: Place, to: Place) => Promise<void> | void;
}) {
  // Still, fixed arrows tell the direction instead.
  const [moving, setMoving] = useState(
    () => !matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const box = useRef<HTMLDivElement>(null),
    map = useRef<L.Map>(undefined),
    drawn = useRef<L.LayerGroup>(undefined),
    pins = useRef<L.Marker[]>([]);
  const latest = useRef({ onTap, onMove, onBend });
  latest.current = { onTap, onMove, onBend };
  const editable = !!onTap,
    bendable = !!onBend;

  useEffect(() => {
    // On a phone one finger must scroll the page over a map that is only read.
    const touch = matchMedia("(pointer: coarse)").matches;
    const m = L.map(box.current!, {
      maxZoom: 19,
      zoomControl: false,
      dragging: editable || !touch,
      scrollWheelZoom: editable,
      zoomAnimation: !matchMedia("(prefers-reduced-motion: reduce)").matches,
    });
    m.attributionControl.setPrefix(false);
    L.control
      .zoom({
        position: "bottomright",
        zoomInTitle: "Acercar",
        zoomOutTitle: "Alejar",
      })
      .addTo(m);
    const view = lastView();
    m.setView(at(view), view.zoom);
    const base = Object.fromEntries(
      Object.entries(layers).map(([name, sources]) => [
        name,
        tiles(sources, name === "Foto aérea"),
      ]),
    );
    (base[read(LAYER) ?? ""] ?? base["Foto aérea"]).addTo(m);
    const chooser = L.control
      .layers(base, undefined, { autoZIndex: false })
      .addTo(m);
    chooser
      .getContainer()!
      .querySelector(".leaflet-control-layers-toggle")!
      .setAttribute("title", "Cambiar el fondo del mapa");
    m.on("baselayerchange", (e) => write(LAYER, e.name));
    m.on("click", (e) =>
      latest.current.onTap?.({ lat: e.latlng.lat, lon: e.latlng.lng }),
    );
    if (editable)
      m.on("moveend", () => {
        const c = m.getCenter();
        write(
          VIEW,
          JSON.stringify({ lat: c.lat, lon: c.lng, zoom: m.getZoom() }),
        );
      });
    drawn.current = L.layerGroup().addTo(m);
    map.current = m;
    const resize = new ResizeObserver(() => m.invalidateSize());
    resize.observe(box.current!);
    return () => {
      resize.disconnect();
      m.remove();
      pins.current = [];
    };
  }, [editable]);

  useEffect(() => {
    const group = drawn.current!;
    group.clearLayers();
    // A wide edge below keeps the track readable over a photo.
    for (const className of ["route-edge", "route-line"])
      for (const { points, color } of lines) {
        const line = L.polyline(points.map(at), {
          className,
          interactive: false,
        }).addTo(group);
        if (className === "route-line")
          (line.getElement() as SVGElement | undefined)?.style.setProperty(
            "stroke",
            color,
          );
      }
    if (!bendable || !lines.length) return;
    const m = map.current!,
      track = lines.flatMap((l, i) => (i ? l.points.slice(1) : l.points)),
      // Wider than a finger and invisible, over the drawn line.
      grip = L.polyline(track.map(at), {
        className: "route-grip",
        bubblingMouseEvents: false,
        smoothFactor: 0,
      }).addTo(group),
      element = grip.getElement() as SVGElement;
    const dot = (className: string) =>
      L.marker([0, 0], {
        interactive: false,
        keyboard: false,
        zIndexOffset: 1000,
        icon: L.divIcon({ className, iconSize: [0, 0] }),
      });
    /** Metres from the start to each point. */
    const far = [0];
    for (let i = 1; i < track.length; i++)
      far.push(far[i - 1] + m.distance(at(track[i - 1]), at(track[i])));
    /** Where the line passes nearest to a place of the screen. */
    const nearest = (from: L.Point) => {
      let segment = 1,
        best = Infinity,
        a = m.latLngToContainerPoint(at(track[0]));
      let spot = a;
      for (let i = 1; i < track.length; i++) {
        const b = m.latLngToContainerPoint(at(track[i])),
          p = L.LineUtil.closestPointOnSegment(from, a, b),
          d = from.distanceTo(p);
        if (d < best) [segment, best, spot] = [i, d, p];
        a = b;
      }
      return { segment, spot: m.containerPointToLatLng(spot) };
    };
    // Tells that the line can be taken, before taking it.
    const handle = dot("route-handle-dot");
    let held = false;
    const hover = (e: PointerEvent) => {
      if (held || e.pointerType !== "mouse" || e.buttons) return;
      handle.setLatLng(nearest(m.mouseEventToContainerPoint(e)).spot).addTo(m);
    };
    const leave = () => void handle.remove();
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || e.button || held || !latest.current.onBend) return;
      held = true;
      handle.remove();
      const from = m.mouseEventToContainerPoint(e),
        grab = m.containerPointToLatLng(from),
        { segment, spot } = nearest(from),
        middle = far[segment - 1] + m.distance(at(track[segment - 1]), spot),
        // The finger would hide the place it is looking for.
        lift = L.point(0, e.pointerType === "touch" ? 56 : 0);
      let to: L.LatLng | null = null;
      const faded = L.polyline([], {
          className: "route-faded",
          interactive: false,
        }),
        rubber = L.polyline([], {
          className: "route-rubber",
          interactive: false,
        }),
        pin = dot(`route-drag${lift.y ? " is-lifted" : ""}`),
        shown = L.layerGroup([faded, rubber, pin]);
      const move = (e: PointerEvent) => {
        const finger = m.mouseEventToContainerPoint(e);
        if (!to && finger.distanceTo(from) < 8) return;
        if (!to) shown.addTo(m);
        // Past the edge there is more map.
        const size = m.getSize(),
          push = (x: number, end: number) =>
            x < 36 ? -24 : x > end - 36 ? 24 : 0,
          by = L.point(push(finger.x, size.x), push(finger.y, size.y));
        if (by.x || by.y) m.panBy(by, { animate: false });
        to = m.containerPointToLatLng(finger.subtract(lift));
        // About the stretch the server makes again: the further it is taken, the longer.
        const reach = m.distance(spot, to) * 1.5 + 100;
        let start = segment - 1,
          end = segment;
        while (start > 0 && middle - far[start] < reach) start--;
        while (end < track.length - 1 && far[end] - middle < reach) end++;
        faded.setLatLngs(track.slice(start, end + 1).map(at));
        rubber.setLatLngs([at(track[start]), to, at(track[end])]);
        pin.setLatLng(to);
      };
      const stop = () => {
        element.removeEventListener("pointermove", move);
        element.removeEventListener("pointerup", end);
        element.removeEventListener("pointercancel", cancel);
        window.removeEventListener("pointerdown", cancel, true);
        window.removeEventListener("keydown", escape);
        m.dragging.enable();
        if (to) {
          // Letting go also clicks the map, which would mark a point there.
          const click = (e: Event) => e.stopImmediatePropagation(),
            box = m.getContainer();
          box.addEventListener("click", click, true);
          setTimeout(() => box.removeEventListener("click", click, true), 300);
        }
      };
      const finish = () => {
        shown.remove();
        held = false;
      };
      const end = () => {
        stop();
        if (!to) return finish();
        pin.getElement()?.classList.add("is-waiting");
        void Promise.resolve(
          latest.current.onBend?.(
            segment,
            { lat: grab.lat, lon: grab.lng },
            { lat: to.lat, lon: to.lng },
          ),
        ).finally(finish);
      };
      // A second finger means zooming the map, not moving the route.
      const cancel = () => {
        stop();
        finish();
      };
      const escape = (e: KeyboardEvent) => {
        if (e.key === "Escape") cancel();
      };
      window.addEventListener("pointerdown", cancel, true);
      window.addEventListener("keydown", escape);
      m.dragging.disable();
      element.setPointerCapture(e.pointerId);
      element.addEventListener("pointermove", move);
      element.addEventListener("pointerup", end);
      element.addEventListener("pointercancel", cancel);
    };
    element.addEventListener("pointerdown", down);
    element.addEventListener("pointermove", hover);
    element.addEventListener("pointerleave", leave);
    return leave;
  }, [lines, editable, bendable]);

  // Drawn again after each move: the same size and distance at any zoom.
  useEffect(() => {
    const m = map.current;
    if (!directed || !m || !lines.length) return;
    if (moving) {
      // Dots that go along the line, the way it is followed.
      const flow = L.polyline(
        lines.flatMap((l) => l.points.map(at)),
        { className: "route-flow", interactive: false },
      ).addTo(m);
      return () => void flow.remove();
    }
    const shape = L.polyline([], {
      className: "route-arrows",
      interactive: false,
      smoothFactor: 0,
      noClip: true,
    }).addTo(m);
    const draw = () => {
      const seen = m.getPixelBounds().pad(0.1);
      shape.setLatLngs(
        arrows(lines.flatMap((l) => l.points.map((p) => m.project(at(p)))))
          .filter(([, tip]) => seen.contains(tip))
          .map((chevron) => chevron.map((p) => m.unproject(L.point(p)))),
      );
    };
    draw();
    m.on("moveend", draw);
    return () => {
      m.off("moveend", draw);
      shape.remove();
    };
  }, [lines, directed, moving]);

  // Marks move many times a second in a race: reuse them.
  useEffect(() => {
    const m = map.current!;
    pins.current.splice(marks.length).forEach((pin) => pin.remove());
    marks.forEach((mark, i) => {
      let pin = pins.current[i];
      if (!pin) {
        pin = L.marker(at(mark.at), {
          draggable: !!onMove,
          keyboard: false,
          interactive: !!onMove,
          icon: L.divIcon({ className: "route-mark", iconSize: [0, 0] }),
        }).addTo(m);
        pin.on("dragend", () => {
          const p = pin.getLatLng();
          latest.current.onMove?.(i, { lat: p.lat, lon: p.lng });
        });
        pin.getElement()!.append(document.createElement("i"));
        pins.current[i] = pin;
      }
      pin.setLatLng(at(mark.at));
      const dot = pin.getElement()!.firstElementChild as HTMLElement;
      pin.getElement()!.classList.toggle("is-fixed", !!mark.fixed);
      dot.style.setProperty("--mark", mark.color);
      dot.dataset.kind = mark.text ? "text" : mark.ring ? "ring" : "dot";
      dot.textContent = mark.text ?? "";
      dot.title = mark.name ?? "";
    });
  }, [marks, onMove, editable]);

  useEffect(() => {
    const shown = lines.length
      ? lines.flatMap((l) => l.points)
      : marks.map((m) => m.at);
    if (fit && shown.length)
      map.current!.fitBounds(L.latLngBounds(shown.map(at)), {
        // The note goes over the top of a route that can be dragged.
        paddingTopLeft: [28, directed && lines.length ? 72 : 28],
        paddingBottomRight: [28, 28],
        maxZoom: 16,
      });
    // Only when the caller asks for it, not on every redraw.
  }, [fit, editable]);

  return (
    <>
      <div className="route-map" role="group" aria-label={label} ref={box} />
      {directed && lines.length > 0 && (
        <button
          type="button"
          className="route-motion"
          aria-label={
            moving ? "Pausar la animación" : "Animar el sentido de la ruta"
          }
          title={
            moving ? "Pausar la animación" : "Animar el sentido de la ruta"
          }
          onClick={() => setMoving(!moving)}
        >
          {moving ? (
            <IconPlayerPause size={20} aria-hidden="true" />
          ) : (
            <IconPlayerPlay size={20} aria-hidden="true" />
          )}
        </button>
      )}
    </>
  );
}
