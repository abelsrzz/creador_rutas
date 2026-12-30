const escape = (text: string) =>
  text
    // Not allowed in XML, not even escaped.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(
      /[<>&"']/g,
      (c) =>
        ({
          "<": "&lt;",
          ">": "&gt;",
          "&": "&amp;",
          '"': "&quot;",
          "'": "&apos;",
        })[c]!,
    );

/** A GPX 1.1 track, which Garmin Connect imports as a course. */
export const gpx = (name: string, track: [number, number, number | null][]) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Creador de rutas" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>${escape(name)}</name><copyright author="OpenStreetMap contributors"><license>https://www.openstreetmap.org/copyright</license></copyright></metadata>
<trk><name>${escape(name)}</name><trkseg>
${track.map(([lat, lon, up]) => `<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}">${up === null ? "" : `<ele>${up.toFixed(1)}</ele>`}</trkpt>`).join("\n")}
</trkseg></trk>
</gpx>
`;

export const fileName = (name: string) =>
  `${
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase() || "ruta"
  }.gpx`;

export function download(name: string, text: string) {
  const url = URL.createObjectURL(
      new Blob([text], { type: "application/gpx+xml" }),
    ),
    link = document.createElement("a");
  link.href = url;
  link.download = fileName(name);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
