export const REPO = "https://github.com/abelsrzz/creador_rutas",
  ISSUES = `${REPO}/issues/new/choose`;
export const fmt = (value: number, decimals = 0) =>
  value.toLocaleString("es-ES", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });

export async function api<T = void>(
  path: string,
  method: string,
  body?: unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch("/api" + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Error("No hay conexión. Vuelve a intentarlo.");
  }
  if (!response.ok) {
    const told = await response.json().catch(() => null);
    throw Error(
      typeof told?.detail === "string"
        ? told.detail
        : "Algo ha fallado. Vuelve a intentarlo.",
    );
  }
  return response.status === 204 ? (undefined as T) : response.json();
}
