import { useEffect, useId, useRef, useState } from "react";
import { IconCurrentLocation, IconPlus, IconX } from "@tabler/icons-react";
import { api } from "./data";
import type { Place } from "./RouteMap";

/** A place of the route: found by name, tapped on the map or still to choose. */
export type Stop = { id: number; at: Place | null; name: string };
type Found = {
  id: string;
  type: string;
  name: string;
  detail: string;
  /** Some places come without coordinates: they are asked for when chosen. */
  at: Place | null;
};
let lastId = 0;
export const newStop = (at: Place | null = null, name = ""): Stop => ({
  id: ++lastId,
  at,
  name,
});
export const letter = (i: number, count: number) =>
  i === 0 ? "A" : i === count - 1 ? "B" : String(i);
export const role = (i: number, count: number) =>
  i === 0 ? "Salida" : i === count - 1 ? "Llegada" : `Parada ${i}`;
export const reordered = (stops: Stop[], from: number, to: number) => {
  const next = stops.filter((_, i) => i !== from);
  next.splice(to, 0, stops[from]);
  return next;
};

/** An address field with its suggestions. */
export function PlaceField({
  label,
  stop,
  onPick,
}: {
  label: string;
  stop: Stop;
  onPick: (at: Place, name: string) => void;
}) {
  // null: not being edited, it shows the name of the chosen place.
  const [text, setText] = useState<string | null>(null),
    [found, setFound] = useState<Found[] | null>(null),
    [active, setActive] = useState(0),
    [error, setError] = useState("");
  const list = useId(),
    input = useRef<HTMLInputElement>(null),
    query = (text ?? "").trim();
  useEffect(() => {
    setFound(null);
    setError("");
    if (query.length < 3) return;
    let live = true;
    const wait = setTimeout(() => {
      api<{ places: Found[] }>("/places", "POST", { text: query })
        .then((r) => {
          if (!live) return;
          setFound(r.places);
          setActive(0);
        })
        .catch((e: Error) => live && setError(e.message));
    }, 300);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [query]);
  async function pick(place: Found) {
    try {
      const at =
        place.at ??
        (await api<Place>("/places/at", "POST", {
          id: place.id,
          type: place.type,
          name: place.name,
        }));
      onPick(at, place.name);
      setText(null);
      input.current?.blur();
    } catch (e) {
      setFound(null);
      setError((e as Error).message);
    }
  }
  const open = !!found?.length;
  return (
    <div className="place-field">
      <input
        ref={input}
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={list}
        aria-autocomplete="list"
        aria-activedescendant={open ? `${list}-${active}` : undefined}
        placeholder={"Calle y municipio, o un lugar"}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
        maxLength={120}
        value={text ?? stop.name}
        onFocus={(e) => {
          const field = e.target;
          field.select();
          // Room for the suggestions once the phone shows its keyboard.
          if (matchMedia("(pointer: coarse)").matches)
            setTimeout(() => field.scrollIntoView({ block: "start" }), 300);
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => setText(null)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setText(null);
          if (e.key === "Enter") {
            // Choosing a place must not send the form.
            e.preventDefault();
            if (open) void pick(found[active]);
          }
          if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            const step = e.key === "ArrowDown" ? 1 : -1;
            setActive((active + step + found.length) % found.length);
          }
        }}
      />
      {open && (
        <ul id={list} role="listbox" aria-label={`Sitios para ${label}`}>
          {found.map((place, i) => (
            <li
              key={`${place.type}-${place.id}`}
              id={`${list}-${i}`}
              role="option"
              aria-selected={i === active}
              // The field keeps the focus, so the list is still there on click.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void pick(place)}
            >
              {place.name}
              <small>{place.detail}</small>
            </li>
          ))}
        </ul>
      )}
      {text !== null && (error || (found && !found.length)) && (
        <p role="status">
          {error || "No aparece. Prueba a añadir el municipio."}
        </p>
      )}
    </div>
  );
}

export function RoutePoints({
  stops,
  max,
  locating,
  onChange,
  onPlace,
  onReorder,
  onLocate,
}: {
  stops: Stop[];
  max: number;
  /** Row whose position is being read. */
  locating: number | null;
  onChange: (stops: Stop[]) => void;
  onPlace: (id: number, at: Place, name: string) => void;
  onReorder: (from: number, to: number) => void;
  onLocate: (index: number) => void;
}) {
  const [drag, setDrag] = useState<{
    from: number;
    to: number;
    y: number;
    row: number;
  } | null>(null);
  const count = stops.length;
  function grab(e: React.PointerEvent<HTMLButtonElement>, from: number) {
    if (!e.isPrimary || e.button) return;
    const handle = e.currentTarget,
      rows = handle.closest("ol")!.children,
      row =
        rows[1].getBoundingClientRect().top -
        rows[0].getBoundingClientRect().top,
      start = e.clientY;
    let now = { from, to: from, y: 0, row };
    const move = (e: PointerEvent) => {
      const y = Math.max(
          -from * row,
          Math.min((count - 1 - from) * row, e.clientY - start),
        ),
        to = from + Math.round(y / row);
      setDrag((now = { from, to, y, row }));
    };
    const end = (e: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      setDrag(null);
      if (e.type === "pointerup" && now.to !== from) onReorder(from, now.to);
    };
    handle.setPointerCapture(e.pointerId);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }
  /** Where a row is drawn while another one goes over it. */
  const shift = (i: number) => {
    if (!drag) return 0;
    if (i === drag.from) return drag.y;
    if (i > drag.from && i <= drag.to) return -drag.row;
    if (i < drag.from && i >= drag.to) return drag.row;
    return 0;
  };
  return (
    <div className="route-stops">
      <ol className="route-points" data-dragging={!!drag}>
        {stops.map((stop, i) => {
          const name = role(i, count);
          return (
            <li
              key={stop.id}
              data-dragged={drag?.from === i}
              style={drag ? { transform: `translateY(${shift(i)}px)` } : {}}
            >
              {count > 1 ? (
                <button
                  type="button"
                  className="route-handle"
                  aria-label={`Mover ${name.toLowerCase()}: arrastra o usa las flechas`}
                  onPointerDown={(e) => grab(e, i)}
                  onKeyDown={(e) => {
                    const to =
                      i +
                      (e.key === "ArrowDown"
                        ? 1
                        : e.key === "ArrowUp"
                          ? -1
                          : 0);
                    if (to === i || to < 0 || to >= count) return;
                    e.preventDefault();
                    onReorder(i, to);
                  }}
                >
                  <span>{letter(i, count)}</span>
                </button>
              ) : (
                <span className="route-handle" aria-hidden="true">
                  <span>A</span>
                </span>
              )}
              <PlaceField
                label={name}
                stop={stop}
                onPick={(at, text) => onPlace(stop.id, at, text)}
              />
              {stop.at || count > 2 ? (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Quitar ${name.toLowerCase()}`}
                  onClick={() =>
                    onChange(
                      count > 2
                        ? stops.filter((s) => s.id !== stop.id)
                        : stops.map((s) => (s.id === stop.id ? newStop() : s)),
                    )
                  }
                >
                  <IconX size={18} />
                </button>
              ) : (
                <button
                  type="button"
                  className="icon-button"
                  title="Usar mi posición"
                  aria-label={`Usar mi posición como ${name.toLowerCase()}`}
                  aria-busy={locating === i}
                  disabled={locating !== null}
                  onClick={() => onLocate(i)}
                >
                  <IconCurrentLocation size={20} />
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {count > 1 && count < max && (
        <button
          type="button"
          className="text-button"
          onClick={() =>
            onChange([...stops.slice(0, -1), newStop(), stops[count - 1]])
          }
        >
          <IconPlus size={18} aria-hidden="true" />
          Añadir parada
        </button>
      )}
    </div>
  );
}
