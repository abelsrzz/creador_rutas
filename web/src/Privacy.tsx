const CONTACT: string = import.meta.env.VITE_CONTACT || "";
type Answer = "yes" | "no";

/** Asked once. The site works the same either way. */
export function Consent({
  onChoose,
  onMore,
}: {
  onChoose: (answer: Answer) => void;
  onMore: () => void;
}) {
  return (
    <section className="consent" aria-label="Cookies">
      <p>
        <strong>¿Guardamos tus rutas en este navegador?</strong> Las tendrás al
        volver, sin crear una cuenta. No salen de tu dispositivo.{" "}
        <button type="button" className="link" onClick={onMore}>
          Más información
        </button>
      </p>
      <div>
        <button type="button" onClick={() => onChoose("no")}>
          Rechazar
        </button>
        <button type="button" onClick={() => onChoose("yes")}>
          Aceptar
        </button>
      </div>
    </section>
  );
}

export function PrivacyText({
  choice,
  onChoose,
}: {
  choice: Answer | null;
  onChoose: (answer: Answer) => void;
}) {
  return (
    <>
      <h3>Tus rutas</h3>
      <p>
        Si aceptas, las rutas que guardas o descargas quedan en este navegador,
        con la misma función que una cookie. No se envían a ningún sitio: si
        borras los datos del navegador o cambias de dispositivo, no estarán.
      </p>
      <p>
        Si rechazas, puedes crear y descargar rutas igual. Tu navegador solo
        recuerda la respuesta y la última zona del mapa.
      </p>
      <div className="answer">
        {choice === "yes" ? (
          <>
            <p>Ahora se guardan en este navegador.</p>
            <button type="button" onClick={() => onChoose("no")}>
              Dejar de guardar y borrar mis rutas
            </button>
          </>
        ) : (
          <>
            <p>Ahora no se guardan.</p>
            <button type="button" onClick={() => onChoose("yes")}>
              Guardar mis rutas en este navegador
            </button>
          </>
        )}
      </div>
      <h3>Qué datos salen de tu dispositivo</h3>
      <ul>
        <li>
          Los puntos de la ruta llegan a nuestro servidor para calcularla. No
          los guarda.
        </li>
        <li>
          Por seguridad, el servidor apunta durante un tiempo limitado la
          dirección IP y la hora de cada petición. La web pasa por Cloudflare.
        </li>
        <li>
          El Instituto Geográfico Nacional sirve las imágenes del mapa a tu
          navegador y busca las direcciones que escribes.
        </li>
        <li>
          Si pides contar con el viento, enviamos a Open-Meteo la salida
          redondeada a unos 10 km.
        </li>
      </ul>
      {CONTACT && <p>Responsable: {CONTACT}.</p>}
    </>
  );
}
