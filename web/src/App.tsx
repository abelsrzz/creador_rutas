import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconArrowBackUp,
  IconArrowLeft,
  IconBookmark,
  IconBrandGithub,
  IconBike,
  IconDownload,
  IconGrain,
  IconMaximize,
  IconCheck,
  IconMountain,
  IconRefresh,
  IconRoute,
  IconRun,
  IconSwitchHorizontal,
  IconTrash,
  IconTrekking,
  IconWalk,
} from "@tabler/icons-react";
import { ISSUES, REPO, api, fmt } from "./data";
import { download, gpx } from "./gpx";
import { Choice } from "./Choice";
import { Altitude } from "./Altitude";
import { RoutePoints, letter, newStop, reordered, role } from "./RoutePoints";
import type { Stop } from "./RoutePoints";
import RouteMap from "./RouteMap";
import type { Line, Place } from "./RouteMap";
import { Consent, PrivacyText } from "./Privacy";
import { Dialog } from "./Dialog";
import { consent, drop, keep, savedRoutes, setConsent } from "./saved";
import type { Saved } from "./saved";
import "./App.css";

export type Sport = "run" | "road" | "mtb" | "gravel" | "hike" | "walk";
type Kind = "green" | "dirt" | "quiet" | "minor" | "main";
/** `out`: from one place, there and back by the same way. */
type Shape = "points" | "loop" | "out";
type Hills = "any" | "flat" | "steep" | "custom";
type Ground = "any" | "paved" | "dirt";
type Option = {
  distanceM: number;
  ascentM: number;
  shares: Partial<Record<Kind, number>>;
  repeatedPct: number;
  track: [number, number, number | null][];
  sections: { kind: Kind; end: number }[];
  turns?: [number, number][];
};
type Wind = { speed: number; from: number } | null;
export type Request = {
  sport: Sport;
  avoid: boolean;
  shape: Shape;
  points: (Place & { name?: string | null })[];
  km: number | null;
  back?: boolean;
  hills?: Hills;
  /** Metres up in all, with custom hills. */
  ascent?: number | null;
  ground?: Ground;
};
const sports = [
  { id: "run", name: "Correr", icon: IconRun },
  { id: "walk", name: "Caminar", icon: IconWalk },
  { id: "hike", name: "Senderismo", icon: IconTrekking },
  { id: "road", name: "Bici carretera", icon: IconBike },
  { id: "gravel", name: "Gravel", icon: IconGrain },
  { id: "mtb", name: "MTB", icon: IconMountain },
] as const;
const shapes = [
  { id: "loop", name: "Circular" },
  { id: "out", name: "Ida y vuelta" },
  { id: "points", name: "De A a B" },
] as const;
const about: Record<Shape, string> = {
  loop: "Sales y vuelves al mismo sitio por caminos distintos.",
  out: "Vas hasta la mitad y vuelves por el mismo camino.",
  points: "Tú eliges la salida, la llegada y las paradas.",
};
const climbs = [
  { id: "any", name: "Libre" },
  { id: "flat", name: "Mínimo" },
  { id: "steep", name: "Máximo" },
  { id: "custom", name: "Custom" },
] as const;
/** The other sports already say what they go on. */
const asksGround = (sport: Sport) => sport === "run" || sport === "walk";
const grounds = [
  { id: "any", name: "Mixta" },
  { id: "paved", name: "Asfalto" },
  { id: "dirt", name: "Tierra" },
] as const;
const kinds: Record<Kind, [string, string]> = {
  green: ["Vía verde o carril bici", "var(--way-green)"],
  dirt: ["Tierra y grava", "var(--way-dirt)"],
  quiet: ["Asfalto con poco tráfico", "var(--way-quiet)"],
  minor: ["Carretera secundaria", "var(--way-minor)"],
  main: ["Carretera con tráfico", "var(--way-main)"],
};
const colorOf = (kind: string) => kinds[kind as Kind][1];
/** The next hour, as the date field writes it. */
const nextHour = () =>
  `${new Date(Date.now() + 3600000).toLocaleString("sv-SE").replace(" ", "T").slice(0, 13)}:00`;
const POINTS = ["N", "NE", "E", "SE", "S", "SO", "O", "NO"];
const windText = (speed: number, from: number) =>
  `${fmt(speed)} km/h${speed ? ` del ${POINTS[Math.round(from / 45) % 8]}` : ""}`;
/** A proposal and what was changed on it by hand. */
export type Draft = Option & { bends?: Place[]; before?: Draft };
const plain = ({ bends: _bends, before: _before, ...option }: Draft): Option =>
  option;
const kmLabel = (m: number) => `${fmt(m / 1000, 1)} km`;
const shareText = (pct: number) => (pct < 1 ? "<1 %" : `${fmt(pct)} %`);

/** One coloured line per kind of road, joined at their ends. */
function coloured({
  track,
  sections,
}: Pick<Option, "track" | "sections">): Line[] {
  let start = 0;
  return sections.map(({ kind, end }) => {
    const points = track
      .slice(start, end + 1)
      .map(([lat, lon]) => ({ lat, lon }));
    start = end;
    return { points, color: kinds[kind][1] };
  });
}
function Shares({ shares }: { shares: Option["shares"] }) {
  const found = (Object.keys(kinds) as Kind[]).filter(
    (k) => shares[k] !== undefined,
  );
  const paint = (k: Kind) =>
    ({ "--kind": kinds[k][1], flexGrow: shares[k] }) as React.CSSProperties;
  return (
    <section className="shares" aria-labelledby="ground">
      <h3 id="ground">Superficie</h3>
      <div aria-hidden="true">
        {found.map((k) => !!shares[k] && <i key={k} style={paint(k)} />)}
      </div>
      <ul>
        {found.map((k) => (
          <li key={k} style={paint(k)}>
            {kinds[k][0]} <strong>{shareText(shares[k]!)}</strong>
          </li>
        ))}
      </ul>
    </section>
  );
}
/** The same loop the other way round. A loop climbs what it goes down. */
const reversed = (o: Draft): Draft => {
  const last = o.track.length - 1;
  return {
    ...o,
    track: [...o.track].reverse(),
    sections: o.sections
      .map(({ kind }, i) => ({
        kind,
        end: last - (i ? o.sections[i - 1].end : 0),
      }))
      .reverse(),
    turns: [],
  };
};
/** Places a route goes through, start and arrival included. */
const STOPS = 12;
const suggested = (shape: Shape, option: Option) =>
  `${{ loop: "Circular", out: "Ida y vuelta", points: "Ruta" }[shape]} ${kmLabel(option.distanceM)}`;

/** A name that only tells the length follows it; one written by the user stays. */
const renamed = (now: string, shape: Shape, option: Option) =>
  !now || /^(Circular|Ida y vuelta|Ruta) \d+(,\d+)? km$/.test(now)
    ? suggested(shape, option)
    : now;
export function App() {
  const [sport, setSport] = useState<Sport>("run"),
    [shape, setShape] = useState<Shape>("loop"),
    [avoid, setAvoid] = useState(true),
    [back, setBack] = useState(false),
    [hills, setHills] = useState<Hills>("any"),
    [ascent, setAscent] = useState(""),
    [ground, setGround] = useState<Ground>("any"),
    [km, setKm] = useState("10"),
    [stops, setStops] = useState<Stop[]>(() => [newStop()]);
  const [asked, setAsked] = useState<Request | null>(null),
    [options, setOptions] = useState<Draft[]>([]),
    [chosen, setChosen] = useState(0),
    [turn, setTurn] = useState(0),
    [name, setName] = useState("");
  /** Back in the options with a proposal still on the map. */
  const [editing, setEditing] = useState(false),
    /** On a phone the map can take the whole screen. */
    [wide, setWide] = useState(false),
    /** Metres up asked for, when no proposal comes near. */
    [none, setNone] = useState(0),
    /** The place of the altitude profile being looked at. */
    [spot, setSpot] = useState<Place | null>(null),
    [dialog, setDialog] = useState<"" | "mine" | "gpx" | "privacy">("");
  const [allowed, setAllowed] = useState(consent),
    [mine, setMine] = useState(savedRoutes),
    /** The saved copy of what is on screen: saving again replaces it. */
    [savedId, setSavedId] = useState(""),
    [kept, setKept] = useState(false);
  /** Hour to leave when the route starts against the wind; empty leaves the wind out. */
  const [depart, setDepart] = useState(""),
    [wind, setWind] = useState<Wind>(null);
  const [busy, setBusy] = useState<"" | "plan" | "bend">(""),
    [error, setError] = useState(""),
    /** Of the last stretch dragged: told on the map, where one is looking. */
    [bendError, setBendError] = useState(""),
    [locating, setLocating] = useState<number | null>(null),
    [fit, setFit] = useState<object | null>(null);
  /** One place and the km, instead of a way through several places. */
  const single = shape !== "points";
  const option = options[chosen];
  const lines = useMemo(() => (option ? coloured(option) : []), [option]);
  const marks = useMemo(
    () => [
      ...stops.flatMap((s, i) =>
        s.at
          ? [
              {
                at: s.at,
                color: "var(--ink)",
                text: letter(i, stops.length),
                name: role(i, stops.length),
              },
            ]
          : [],
      ),
      ...(option?.bends ?? []).map((at) => ({
        at,
        color: "var(--ink)",
        fixed: true,
      })),
      ...(spot ? [{ at: spot, color: "var(--accent)", fixed: true }] : []),
    ],
    [stops, option, spot],
  );
  const ready =
    !!stops[0].at &&
    (single ? +km >= 1 : !!stops[stops.length - 1].at) &&
    (hills !== "custom" || +ascent >= 1);

  /** Which request is the last one: answers to earlier ones are dropped. */
  const work = useRef(0);
  /** What was planned no longer matches the form. */
  function changed() {
    work.current++;
    setBusy("");
    setOptions([]);
    setEditing(false);
    setSpot(null);
    setAsked(null);
    setBendError("");
    setSavedId("");
    setKept(false);
    setTurn(0);
    setError("");
  }
  const choosing = useRef(true);
  choosing.current = !option || editing;
  const add = useCallback(
    (at: Place) => {
      if (!choosing.current) return;
      changed();
      const stop = newStop(at, "Punto del mapa");
      setStops((now) => {
        const empty = now.findIndex((s) => !s.at);
        if (single) return [stop];
        if (empty >= 0) return now.map((s, i) => (i === empty ? stop : s));
        // Later taps are places to go through, before the arrival.
        return now.length < STOPS
          ? [...now.slice(0, -1), stop, now[now.length - 1]]
          : now;
      });
    },
    [single],
  );
  const move = useCallback((pin: number, at: Place) => {
    changed();
    setStops((now) => {
      const moved = now.filter((s) => s.at)[pin];
      return now.map((s) =>
        s === moved ? { ...s, at, name: "Punto del mapa" } : s,
      );
    });
  }, []);
  function locate(index: number) {
    if (!navigator.geolocation)
      return setError(
        "Este dispositivo no permite leer tu posición. Escribe una dirección o toca el mapa.",
      );
    const id = stops[index].id;
    setLocating(index);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        changed();
        const at = { lat: coords.latitude, lon: coords.longitude };
        setStops((now) =>
          now.map((s) => (s.id === id ? { ...s, at, name: "Mi posición" } : s)),
        );
        setFit({});
        setLocating(null);
      },
      () => {
        setError(
          "No se ha podido leer tu posición. Revisa el permiso de ubicación o toca el mapa.",
        );
        setLocating(null);
      },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }
  function reorder(from: number, to: number) {
    const next = reordered(stops, from, to),
      again =
        (!!option || busy === "plan") &&
        !!next[0].at &&
        !!next[next.length - 1].at;
    changed();
    setStops(next);
    if (again) void plan(0, next);
  }
  async function plan(nextTurn: number, through = stops) {
    const points = through.flatMap((s) =>
      s.at ? [{ lat: s.at.lat, lon: s.at.lon, name: s.name }] : [],
    );
    const request = {
      sport,
      avoid,
      shape,
      points,
      km: single ? +km : null,
      back: shape === "out" || (!single && back),
      hills,
      ascent: hills === "custom" ? +ascent : null,
      ground: asksGround(sport) ? ground : "any",
    };
    const mine = ++work.current;
    setBusy("plan");
    setBendError("");
    setError("");
    try {
      const found = await api<{ options: Option[]; wind: Wind }>(
        "/plan",
        "POST",
        { ...request, turn: nextTurn, depart: (single && depart) || null },
      );
      if (mine !== work.current) return;
      setOptions(found.options);
      setEditing(false);
      setWind(found.wind);
      setNone(
        request.ascent &&
          found.options.every(
            (o) =>
              Math.abs(o.ascentM - request.ascent!) >
              Math.max(20, request.ascent! * 0.15),
          )
          ? request.ascent
          : 0,
      );
      setChosen(0);
      setSavedId("");
      setKept(false);
      setFit({});
      setAsked(request);
      setTurn(nextTurn);
      setName((now) => renamed(now, shape, found.options[0]));
    } catch (e) {
      if (mine === work.current) setError((e as Error).message);
    } finally {
      if (mine === work.current) setBusy("");
    }
  }
  const heading = useRef<HTMLHeadingElement>(null),
    showing = !!option && !editing;
  useEffect(() => {
    document.querySelector(".panel")?.scrollTo({ top: 0 });
    if (!showing) return;
    heading.current?.focus({ preventScroll: true });
    if (matchMedia("(max-width: 860px)").matches) scrollTo({ top: 0 });
  }, [showing]);
  // The map changes its size with these: the route is framed once it has the new one.
  const drawn = useRef(false);
  useEffect(() => {
    if (!drawn.current) {
      drawn.current = true;
      return;
    }
    const later = setTimeout(() => setFit({}), 60);
    return () => clearTimeout(later);
  }, [wide, showing]);
  useEffect(() => {
    if (!wide) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && setWide(false);
    addEventListener("keydown", close);
    return () => removeEventListener("keydown", close);
  }, [wide]);
  const replace = (draft: Draft) => {
    setBendError("");
    setKept(false);
    setOptions(options.map((o, i) => (i === chosen ? draft : o)));
  };
  async function bend(segment: number, grab: Place, to: Place) {
    if (busy || !option) return;
    const mine = ++work.current;
    setBusy("bend");
    setBendError("");
    try {
      const found = await api<{ option: Option; bends: Place[] }>(
        "/bend",
        "POST",
        {
          request: asked,
          option: plain(option),
          segment,
          grab,
          to,
          bends: option.bends ?? [],
        },
      );
      if (mine !== work.current) return;
      replace({ ...found.option, bends: found.bends, before: option });
      setName((now) => renamed(now, shape, found.option));
    } catch (e) {
      if (mine === work.current) setBendError((e as Error).message);
    } finally {
      if (mine === work.current) setBusy("");
    }
  }
  function save() {
    if (!asked) return;
    const id = savedId || crypto.randomUUID(),
      { before: _before, ...draft } = option;
    try {
      setMine(
        keep({
          id,
          at: new Date().toISOString(),
          name,
          request: asked,
          option: draft,
        }),
      );
      setSavedId(id);
      setKept(true);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function open({ id, name, request, option }: Saved) {
    changed();
    setSport(request.sport);
    setShape(request.shape);
    setAvoid(request.avoid);
    setBack(request.shape === "points" && !!request.back);
    setHills(request.hills ?? "any");
    setAscent(String(request.ascent ?? ""));
    setNone(0);
    setGround(request.ground ?? "any");
    if (request.km) setKm(String(request.km));
    setDepart("");
    setWind(null);
    setStops(request.points.map((p) => newStop(p, p.name || "Punto del mapa")));
    setAsked(request);
    setOptions([option]);
    setChosen(0);
    setName(name);
    setSavedId(id);
    setKept(true);
    setFit({});
    setDialog("");
    scrollTo({ top: 0 });
  }
  function choose(answer: "yes" | "no") {
    setConsent(answer);
    setAllowed(answer);
    setMine(savedRoutes());
  }
  const failure = error && (
    <p className="error" role="alert">
      {error}
    </p>
  );
  const setup = (
    <form
      className="setup"
      aria-label="Opciones de la ruta"
      onSubmit={(e) => {
        e.preventDefault();
        void plan(0);
      }}
    >
      {option && (
        <button
          type="button"
          className="text-button"
          onClick={() => setEditing(false)}
        >
          <IconArrowLeft size={18} aria-hidden="true" />
          Volver a las rutas sin cambiar nada
        </button>
      )}
      <Choice
        legend="Tipo de recorrido"
        hint={about[shape]}
        options={shapes}
        value={shape}
        onChange={(id) => {
          setShape(id);
          setStops(id !== "points" ? stops.slice(0, 1) : [stops[0], newStop()]);
          changed();
        }}
      />
      <fieldset className="choice">
        <legend>{single ? "Punto de salida" : "Puntos de paso"}</legend>
        <RoutePoints
          stops={stops}
          max={STOPS}
          locating={locating}
          onLocate={locate}
          onReorder={reorder}
          onChange={(next) => {
            changed();
            setStops(next);
          }}
          onPlace={(id, at, name) => {
            changed();
            setStops((now) =>
              now.map((s) => (s.id === id ? { ...s, at, name } : s)),
            );
            setFit({});
          }}
        />
        <p className="hint">
          Escribe una dirección, usa tu posición o toca el mapa.
        </p>
      </fieldset>
      {single && (
        <label className="field inline">
          {shape === "out" ? "Distancia, ida y vuelta" : "Distancia"}
          <input
            type="number"
            inputMode="decimal"
            min={1}
            max={200}
            step="any"
            required
            value={km}
            onChange={(e) => {
              setKm(e.target.value);
              changed();
            }}
          />
          <span className="hint">km</span>
        </label>
      )}
      <Choice
        legend="Deporte"
        options={sports}
        value={sport}
        columns={3}
        onChange={(id) => {
          setSport(id);
          changed();
        }}
      />
      <Choice
        legend="Desnivel positivo (D+)"
        options={climbs}
        value={hills}
        onChange={(id) => {
          setHills(id);
          changed();
        }}
      />
      {hills === "custom" && (
        <label className="field inline">
          Metros de desnivel
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={10000}
            step={1}
            required
            value={ascent}
            onChange={(e) => {
              setAscent(e.target.value);
              changed();
            }}
          />
          <span className="hint">m</span>
        </label>
      )}
      {asksGround(sport) && (
        <Choice
          legend="Superficie"
          options={grounds}
          value={ground}
          onChange={(id) => {
            setGround(id);
            changed();
          }}
        />
      )}
      <div className="checks">
        {!single && (
          <label>
            Volver a la salida por el mismo camino
            <input
              type="checkbox"
              checked={back}
              onChange={(e) => {
                setBack(e.target.checked);
                changed();
              }}
            />
          </label>
        )}
        <label>
          Evitar carreteras con tráfico
          <input
            type="checkbox"
            checked={avoid}
            onChange={(e) => {
              setAvoid(e.target.checked);
              changed();
            }}
          />
        </label>
        {single && (
          <label>
            Empezar con el viento en contra y volver a favor
            <input
              type="checkbox"
              checked={!!depart}
              onChange={(e) => {
                setDepart(e.target.checked ? nextHour() : "");
                changed();
              }}
            />
          </label>
        )}
      </div>
      {single && depart && (
        <label className="field">
          Hora de salida (hasta 6 días vista)
          <input
            type="datetime-local"
            required
            value={depart}
            onChange={(e) => {
              setDepart(e.target.value);
              changed();
            }}
          />
        </label>
      )}
      <div className="go" data-ready={ready}>
        {failure}
        <button
          className="primary"
          disabled={!!busy || !ready}
          aria-describedby={ready ? undefined : "missing"}
        >
          <IconRoute size={20} aria-hidden="true" />
          {busy === "plan" ? "Buscando caminos…" : "Crear ruta"}
        </button>
        {!ready && (
          <p className="hint" id="missing">
            {!stops[0].at
              ? "Falta el punto de salida."
              : single && !(+km >= 1)
                ? "La distancia mínima es 1 km."
                : !single && !stops[stops.length - 1].at
                  ? "Falta el punto de llegada."
                  : "Faltan los metros de desnivel."}
          </p>
        )}
        {busy === "plan" && (
          <p className="hint" role="status">
            Puede tardar hasta un minuto si la ruta es larga.
          </p>
        )}
      </div>
    </form>
  );
  const result = option && (
    <section className="result" aria-label="Rutas propuestas">
      <button
        type="button"
        className="text-button"
        onClick={() => setEditing(true)}
      >
        <IconArrowLeft size={18} aria-hidden="true" />
        Cambiar opciones
      </button>
      <h2 ref={heading} tabIndex={-1}>
        {options.length > 1 ? "Elige una ruta" : "Tu ruta"}
      </h2>
      <div className="options" role="radiogroup" aria-label="Rutas">
        {options.map((o, i) => (
          <label key={i}>
            <input
              type="radio"
              name="option"
              checked={i === chosen}
              onChange={() => {
                setChosen(i);
                setSavedId("");
                setKept(false);
                setBendError("");
                setName((now) => renamed(now, shape, o));
                setError("");
                setFit({});
              }}
            />
            <strong>{kmLabel(o.distanceM)}</strong>
            <span>D+ {fmt(o.ascentM)} m</span>
          </label>
        ))}
      </div>
      {none > 0 && (
        <p className="hint">
          Ninguna llega a sumar D+ {fmt(none)} m: estas son las más cercanas.
          Prueba con otra distancia u otra salida.
        </p>
      )}
      {option.repeatedPct >= 5 && !(shape === "out" || back) && (
        <p className="hint">
          Pasa dos veces por el {fmt(option.repeatedPct)} % del camino.
        </p>
      )}
      {wind && single && (
        <p className="hint">
          Viento de {windText(wind.speed, wind.from)} a esa hora, según{" "}
          <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
            Open-Meteo
          </a>
          .
        </p>
      )}
      <div className="tools">
        {single && (
          <button
            type="button"
            disabled={!!busy}
            onClick={() => void plan((turn + 1) % 4)}
          >
            <IconRefresh size={18} aria-hidden="true" />
            {busy === "plan" ? "Buscando…" : "Ver otras rutas"}
          </button>
        )}
        {/* Not by bike: it could go up a one-way street. */}
        {shape === "loop" && ["run", "walk", "hike"].includes(sport) && (
          <button
            type="button"
            disabled={!!busy}
            onClick={() => replace({ ...reversed(option), before: option })}
          >
            <IconSwitchHorizontal size={18} aria-hidden="true" />
            Invertir sentido
          </button>
        )}
      </div>
      <Shares shares={option.shares} />
      <form
        className="take"
        onSubmit={(e) => {
          e.preventDefault();
          download(name, gpx(name, option.track));
          if (allowed === "yes") save();
        }}
      >
        <label className="field">
          Nombre de la ruta
          <input
            required
            maxLength={60}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setKept(false);
            }}
          />
        </label>
        {failure}
        <button className="primary" disabled={!!busy}>
          <IconDownload size={20} aria-hidden="true" />
          Descargar GPX
        </button>
        {allowed === "yes" && (
          <button
            type="button"
            disabled={!!busy || kept || !name.trim()}
            onClick={save}
          >
            <IconBookmark size={20} aria-hidden="true" />
            {kept ? "Guardada en este navegador" : "Guardar en Mis rutas"}
          </button>
        )}
        <p className="hint">
          El GPX se abre en relojes, ciclocomputadores y apps.{" "}
          <button
            type="button"
            className="link"
            onClick={() => setDialog("gpx")}
          >
            Cómo usarlo
          </button>
        </p>
        <p className="hint">
          El mapa puede tener errores: comprueba el terreno antes de salir.
        </p>
      </form>
    </section>
  );
  return (
    <div className="app">
      <header className="bar" inert={wide}>
        <h1>
          <IconRoute aria-hidden="true" />
          Creador de rutas
        </h1>
        <div>
          <button type="button" onClick={() => setDialog("mine")}>
            <IconBookmark size={18} aria-hidden="true" />
            Mis rutas{mine.length > 0 && ` (${mine.length})`}
          </button>
          <a
            href={REPO}
            target="_blank"
            rel="noreferrer"
            title="Código en GitHub"
            aria-label="Código en GitHub"
          >
            <IconBrandGithub size={22} aria-hidden="true" />
          </a>
        </div>
      </header>
      <section
        className="stage"
        aria-label="Mapa"
        data-wide={wide}
        data-showing={showing}
      >
        <div className="map-area">
          <RouteMap
            label="Mapa de la ruta"
            lines={lines}
            directed
            marks={marks}
            fit={fit}
            onTap={add}
            onMove={move}
            onBend={bend}
          />
          <button
            type="button"
            className="route-expand"
            aria-label={wide ? "Listo" : "Ampliar mapa"}
            onClick={() => setWide(!wide)}
          >
            {wide ? (
              <IconCheck size={20} aria-hidden="true" />
            ) : (
              <IconMaximize size={20} aria-hidden="true" />
            )}
            {wide ? "Listo" : !showing && "Ampliar"}
          </button>
          {wide && !showing && (
            <div className="map-note">
              <p>
                {single
                  ? "Toca el mapa para marcar la salida."
                  : "Toca el mapa para marcar los puntos."}
              </p>
            </div>
          )}
          {option && !editing && (
            <div className="map-note" data-error={!!bendError}>
              <p role="status">
                {busy === "bend"
                  ? "Buscando camino por ahí…"
                  : bendError ||
                    (option.before
                      ? "Ruta cambiada."
                      : "Arrastra la línea para cambiarla.")}
              </p>
              {option.before && busy !== "bend" && (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => {
                    setName((now) => renamed(now, shape, option.before!));
                    replace(option.before!);
                  }}
                >
                  <IconArrowBackUp size={18} aria-hidden="true" />
                  Deshacer
                </button>
              )}
            </div>
          )}
        </div>
        {option && (
          <Altitude
            track={option.track}
            sections={option.sections}
            color={colorOf}
            onPlace={setSpot}
          />
        )}
      </section>
      <main className="panel" inert={wide}>
        {option && !editing ? result : setup}
        <footer>
          <button
            type="button"
            className="link"
            onClick={() => setDialog("gpx")}
          >
            Cómo usar el GPX
          </button>
          <button
            type="button"
            className="link"
            onClick={() => setDialog("privacy")}
          >
            Privacidad y cookies
          </button>
          <a className="link" href={ISSUES} target="_blank" rel="noreferrer">
            Avisar de un fallo o pedir una mejora
          </a>
        </footer>
      </main>
      {!allowed && (
        <Consent onChoose={choose} onMore={() => setDialog("privacy")} />
      )}
      {dialog === "mine" && (
        <Dialog title="Mis rutas" onClose={() => setDialog("")}>
          {allowed !== "yes" ? (
            <div className="answer">
              <p>
                Puedes guardar tus rutas en este navegador y encontrarlas aquí
                al volver, sin crear una cuenta.
              </p>
              <button type="button" onClick={() => choose("yes")}>
                Guardar mis rutas en este navegador
              </button>
            </div>
          ) : (
            !mine.length && (
              <p>
                Aún no hay ninguna. Crea una ruta y pulsa «Guardar en Mis
                rutas»; las que descargas también se guardan.
              </p>
            )
          )}
          <ul className="my-routes">
            {mine.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className="my-route"
                  onClick={() => open(r)}
                >
                  <strong>{r.name}</strong>
                  <span>
                    {sports.find((s) => s.id === r.request.sport)?.name},{" "}
                    {kmLabel(r.option.distanceM)}, D+ {fmt(r.option.ascentM)} m
                  </span>
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Descargar GPX de ${r.name}`}
                  title="Descargar GPX"
                  onClick={() => download(r.name, gpx(r.name, r.option.track))}
                >
                  <IconDownload size={20} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Borrar ${r.name}`}
                  title="Borrar"
                  onClick={() => {
                    if (r.id === savedId) {
                      setSavedId("");
                      setKept(false);
                    }
                    setMine(drop(r.id));
                  }}
                >
                  <IconTrash size={20} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </Dialog>
      )}
      {dialog === "gpx" && (
        <Dialog title="Cómo usar el GPX" onClose={() => setDialog("")}>
          <p>
            Un GPX es un archivo con el recorrido. Lo leen las apps de Garmin,
            Wahoo, Suunto, COROS o Polar, y otras como Komoot, Wikiloc, Strava u
            OsmAnd: busca en ellas la opción de importar una ruta.
          </p>
          <h3>Con Garmin</h3>
          <ol>
            <li>
              Entra en{" "}
              <a
                href="https://connect.garmin.com/modern/courses"
                target="_blank"
                rel="noreferrer"
              >
                Recorridos de Garmin Connect
              </a>{" "}
              desde un ordenador.
            </li>
            <li>Pulsa «Importar» y elige el archivo descargado.</li>
            <li>Abre el recorrido y pulsa «Enviar a dispositivo».</li>
          </ol>
        </Dialog>
      )}
      {dialog === "privacy" && (
        <Dialog title="Privacidad y cookies" onClose={() => setDialog("")}>
          <PrivacyText choice={allowed} onChoose={choose} />
        </Dialog>
      )}
    </div>
  );
}
