import type { Draft, Request } from "./App";

export type Saved = {
  id: string;
  at: string;
  name: string;
  request: Request;
  option: Draft;
};
const CONSENT = "rutas-permiso",
  ROUTES = "rutas-guardadas";

/** Whether this browser may keep routes: null until the visitor answers. */
export const consent = (): "yes" | "no" | null => {
  try {
    const answer = localStorage.getItem(CONSENT);
    return answer === "yes" || answer === "no" ? answer : null;
  } catch {
    return null;
  }
};
/** Taking the permission back deletes what it allowed. */
export function setConsent(answer: "yes" | "no") {
  try {
    if (answer === "no") localStorage.removeItem(ROUTES);
    localStorage.setItem(CONSENT, answer);
  } catch {
    /* Asked again next time. */
  }
}
export function savedRoutes(): Saved[] {
  try {
    const list = JSON.parse(localStorage.getItem(ROUTES) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function write(list: Saved[]) {
  try {
    localStorage.setItem(ROUTES, JSON.stringify(list));
  } catch {
    throw Error(
      "No cabe en este navegador. Borra alguna ruta de «Mis rutas» y vuelve a intentarlo.",
    );
  }
  return list;
}
/** Read again each time: another tab may have saved something. The newest goes first. */
export const keep = (route: Saved) =>
  write([route, ...savedRoutes().filter((r) => r.id !== route.id)]);
export const drop = (id: string) =>
  write(savedRoutes().filter((r) => r.id !== id));
