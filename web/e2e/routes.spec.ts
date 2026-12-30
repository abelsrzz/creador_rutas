import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test as base } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";

/** Fails if the browser complains, above all about the security policy. */
const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    const complaints: string[] = [];
    page.on("console", (m) => {
      if (
        m.type() === "error" &&
        !/net::ERR_FAILED|status of 422/.test(m.text())
      )
        complaints.push(m.text());
    });
    page.on("pageerror", (e) => complaints.push(String(e)));
    await page.route("https://www.ign.es/**", (r) => r.abort());
    await use(page);
    expect(complaints).toEqual([]);
  },
});
// Invented square.
const track = [
  [42.5, -7.5, 100],
  [42.52, -7.5, 140],
  [42.52, -7.47, null],
  [42.5, -7.47, 100],
  [42.5, -7.5, 100],
];
const option = (distanceM: number) => ({
  distanceM,
  ascentM: 140,
  shares: { dirt: 60, quiet: 39, main: 0 },
  repeatedPct: 0,
  track,
  sections: [
    { kind: "dirt", end: 2 },
    { kind: "quiet", end: 4 },
  ],
  turns: [],
});
async function engine(page: Page) {
  const asked: Record<string, unknown>[] = [];
  await page.route("**/api/plan", (r) => {
    asked.push(r.request().postDataJSON());
    return r.fulfill({
      json: { options: [option(9900), option(10300)], wind: null },
    });
  });
  return asked;
}
const map = (page: Page) =>
  page.getByRole("group", { name: "Mapa de la ruta" });

test("creates a loop and downloads it as GPX, having refused", async ({
  page,
}) => {
  const asked = await engine(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Rechazar" }).click();
  await expect(
    page.getByRole("link", { name: "Código en GitHub" }),
  ).toHaveAttribute("href", "https://github.com/abelsrzz/creador_rutas");
  const create = page.getByRole("button", { name: "Crear ruta" });
  await expect(create).toBeDisabled();
  await map(page).click({ position: { x: 150, y: 100 } });
  await create.click();
  await expect(page.locator(".route-line")).toHaveCount(2);
  expect(asked[0]).toMatchObject({ sport: "run", shape: "loop", km: 10 });
  await page.getByRole("radio", { name: /10,3 km/ }).check();
  const drawn = page.locator(".route-arrows");
  await expect(page.locator(".route-flow")).toHaveCount(1);
  await expect(drawn).toHaveCount(0);
  // Paused, arrows tell the direction.
  await page.getByRole("button", { name: "Pausar la animación" }).click();
  await expect(page.locator(".route-flow")).toHaveCount(0);
  const before = await drawn.getAttribute("d");
  await page.getByRole("button", { name: "Invertir sentido" }).click();
  await expect(drawn).not.toHaveAttribute("d", before!);
  await page.getByRole("button", { name: "Deshacer" }).click();
  await expect(drawn).toHaveAttribute("d", before!);
  await expect(page.getByText("De 100 a 140 m")).toBeVisible();
  await page.getByLabel("Nombre de la ruta").fill("Vuelta <1> & más");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Descargar GPX" }).click(),
  ]);
  expect(file.suggestedFilename()).toBe("vuelta-1-mas.gpx");
  const text = readFileSync(await file.path(), "utf8");
  expect(text.match(/<trkpt /g)).toHaveLength(5);
  expect(text.match(/<ele>/g)).toHaveLength(4);
  expect(
    await page.evaluate(
      (t) =>
        new DOMParser()
          .parseFromString(t, "application/xml")
          .querySelector("trk > name")?.textContent,
      text,
    ),
  ).toBe("Vuelta <1> & más");
  await expect(
    page.getByRole("button", { name: "Guardar en Mis rutas" }),
  ).toBeHidden();
  expect(
    await page.evaluate(() => localStorage.getItem("rutas-guardadas")),
  ).toBeNull();
  expect(await page.context().cookies()).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
});

test("who accepts keeps the routes in the browser, and can take it back", async ({
  page,
}) => {
  const asked = await engine(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Aceptar" }).click();
  await page.getByRole("radio", { name: "Ida y vuelta" }).check();
  await map(page).click({ position: { x: 150, y: 100 } });
  await page.getByLabel(/^Distancia/).fill("12");
  await page.getByRole("button", { name: "Crear ruta" }).click();
  await page.getByLabel("Nombre de la ruta").fill("La del río");
  await page.getByRole("button", { name: "Guardar en Mis rutas" }).click();
  // Downloading what is saved does not repeat it.
  await page.getByRole("button", { name: "Descargar GPX" }).click();
  const mine = page.getByRole("button", { name: /^Mis rutas/ }),
    list = page.locator(".my-routes li");
  await expect(mine).toHaveText("Mis rutas (1)");
  await page.reload();
  await mine.click();
  await expect(list).toHaveCount(1);
  await page.getByRole("button", { name: /^La del río/ }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.locator(".route-line")).toHaveCount(2);
  await expect(page.getByLabel("Nombre de la ruta")).toHaveValue("La del río");
  await expect(
    page.getByRole("button", { name: "Guardada en este navegador" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Cambiar opciones" }).click();
  await expect(page.getByLabel(/^Distancia/)).toHaveValue("12");
  await page.getByRole("button", { name: "Crear ruta" }).click();
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1]).toMatchObject({ shape: "out", km: 12 });
  // Another calculation is another route.
  await page.getByRole("button", { name: "Guardar en Mis rutas" }).click();
  await mine.click();
  await expect(list).toHaveCount(2);
  await page
    .getByRole("button", { name: /^Borrar/ })
    .first()
    .click();
  await expect(list).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(mine).toBeFocused();
  await page.getByRole("button", { name: "Privacidad y cookies" }).click();
  await page.getByRole("button", { name: /^Dejar de guardar/ }).click();
  await page.getByRole("button", { name: "Cerrar" }).click();
  await expect(mine).toHaveText("Mis rutas");
  expect(
    await page.evaluate(() => localStorage.getItem("rutas-guardadas")),
  ).toBeNull();
  expect(await page.context().cookies()).toEqual([]);
});

test("the ground is only asked where it is in doubt", async ({ page }) => {
  const asked = await engine(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Rechazar" }).click();
  await page.getByRole("radio", { name: "Caminar" }).check();
  await page.getByRole("radio", { name: "Tierra" }).check();
  await map(page).click({ position: { x: 150, y: 100 } });
  await page.getByRole("button", { name: "Crear ruta" }).click();
  await expect(page.getByRole("radio", { name: /9,9 km/ })).toBeVisible();
  expect(asked[0]).toMatchObject({ sport: "walk", ground: "dirt" });
  // Back to the options and out again without touching anything.
  await page.getByRole("button", { name: "Cambiar opciones" }).click();
  await page.getByRole("button", { name: /^Volver a las rutas/ }).click();
  await expect(page.getByRole("radio", { name: /9,9 km/ })).toBeChecked();
  await page.getByRole("button", { name: "Cambiar opciones" }).click();
  for (const name of ["Senderismo", "Bici carretera", "Gravel", "MTB"]) {
    await page.getByRole("radio", { name }).check();
    await expect(page.getByRole("group", { name: "Superficie" })).toBeHidden();
  }
  await page.getByRole("button", { name: "Crear ruta" }).click();
  await expect
    .poll(() => asked[1])
    .toMatchObject({ sport: "mtb", ground: "any" });
  await expect(
    page.getByRole("button", { name: "Ver otras rutas" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Invertir sentido" }),
  ).toBeHidden();
});

for (const colorScheme of ["light", "dark"] as const)
  test(`nothing to object about accessibility, ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await engine(page);
    const check = async (where: string) => {
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(
        violations.map((v) => [v.id, v.nodes.map((n) => n.target.join(" "))]),
        where,
      ).toEqual([]);
    };
    await page.goto("/");
    await check("cookies");
    await page.getByRole("button", { name: "Aceptar" }).click();
    await map(page).click({ position: { x: 150, y: 100 } });
    await check("options");
    // All of it with the keyboard.
    await page.getByRole("radio", { name: "Correr" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "Caminar" })).toBeChecked();
    await page.getByRole("button", { name: "Crear ruta" }).focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Elige una ruta" }),
    ).toBeFocused();
    // The first proposal is in sight, however far down the options were.
    await expect(page.getByRole("radio", { name: /9,9 km/ })).toBeInViewport();
    // Whoever asks for less motion gets no animation.
    await expect(page.locator(".route-arrows")).toHaveCount(1);
    await expect(page.locator(".route-flow")).toHaveCount(0);
    await check("result");
    await page.getByRole("button", { name: "Guardar en Mis rutas" }).click();
    for (const name of [/^Mis rutas/, "Cómo usar el GPX", /^Privacidad/]) {
      await page.getByRole("button", { name }).click();
      await check(String(name));
      await page.keyboard.press("Escape");
    }
  });

test("a stretch is dragged elsewhere, or not", async ({ page }) => {
  await engine(page);
  const asked: Record<string, unknown>[] = [];
  let works = true;
  await page.route("**/api/bend", async (r) => {
    asked.push(r.request().postDataJSON());
    await new Promise((done) => setTimeout(done, 400));
    return works
      ? r.fulfill({
          json: { option: option(11000), bends: [{ lat: 42.51, lon: -7.52 }] },
        })
      : r.fulfill({
          status: 422,
          json: { detail: "Ese camino no tiene otra salida" },
        });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Rechazar" }).click();
  await map(page).click({ position: { x: 150, y: 100 } });
  await page.getByRole("button", { name: "Crear ruta" }).click();
  await expect(page.getByText("Arrastra la línea")).toBeVisible();
  await map(page).scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  const drag = async (drop: () => Promise<void>) => {
    const [x, y] = await page.locator(".route-grip").evaluate((e) => {
      const path = e as unknown as SVGPathElement,
        p = path.getPointAtLength(path.getTotalLength() * 0.1),
        m = path.getScreenCTM()!;
      return [p.x * m.a + m.e, p.y * m.d + m.f];
    });
    await page.mouse.move(x, y);
    await expect(page.locator(".route-handle-dot")).toHaveCount(1);
    await page.mouse.down();
    await page.mouse.move(x + 40, y + 10, { steps: 4 });
    await expect(page.locator(".route-drag")).toHaveCount(1);
    await expect(page.locator(".route-faded")).toHaveCount(1);
    await drop();
  };
  await drag(() => page.keyboard.press("Escape"));
  await expect(page.locator(".route-drag")).toHaveCount(0);
  await page.mouse.up();
  expect(asked).toHaveLength(0);
  await drag(() => page.mouse.up());
  await expect(page.locator(".route-drag.is-waiting")).toHaveCount(1);
  await expect(page.getByText("Ruta cambiada.")).toBeVisible();
  await expect(page.locator(".route-drag")).toHaveCount(0);
  await page.getByRole("button", { name: "Deshacer" }).click();
  works = false;
  await drag(() => page.mouse.up());
  await expect(page.getByText("no tiene otra salida")).toBeVisible();
  await expect(page.locator(".route-drag")).toHaveCount(0);
  expect(asked).toHaveLength(2);
  // Neither letting go nor Escape marked a new start.
  await expect(page.locator(".route-line")).toHaveCount(2);
});

test("the mark ends under the chosen option", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Rechazar" }).click();
  const box = (selector: string) =>
    page.locator(selector).first().boundingBox();
  for (const name of ["MTB", "Senderismo", "Bici carretera", "Correr"]) {
    await page.getByRole("radio", { name }).check();
    await expect
      .poll(async () => {
        const [mark, option] = [
          await box(".segmented > i"),
          await box(".segmented label:has(:checked)"),
        ];
        return (["x", "y", "width", "height"] as const).every(
          (k) => Math.abs(mark![k] - option![k]) < 1,
        );
      })
      .toBe(true);
  }
});

test("an unknown address is told in words", async ({ page }) => {
  await page.route("**/api/places", (r) =>
    r.fulfill({ status: 200, json: { places: [] } }),
  );
  await page.goto("/");
  await page.getByRole("combobox", { name: "Salida" }).fill("zzzz");
  await expect(page.getByText("No aparece")).toBeVisible();
});

test("a figure for the climb is asked, and told when there is none", async ({
  page,
}) => {
  const asked = await engine(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Rechazar" }).click();
  await map(page).click({ position: { x: 150, y: 100 } });
  await page.getByRole("radio", { name: "Custom" }).check();
  const create = page.getByRole("button", { name: "Crear ruta" });
  await expect(create).toBeDisabled();
  await expect(page.getByText("Faltan los metros de desnivel.")).toBeVisible();
  await page.getByLabel("Metros de desnivel").fill("140");
  await create.click();
  await expect(page.getByRole("radio", { name: /9,9 km/ })).toBeVisible();
  expect(asked[0]).toMatchObject({ hills: "custom", ascent: 140 });
  await expect(page.getByText("Ninguna llega a sumar")).toHaveCount(0);
  await page.getByRole("button", { name: "Cambiar opciones" }).click();
  await page.getByLabel("Metros de desnivel").fill("900");
  await create.click();
  await expect(page.getByText("Ninguna llega a sumar D+ 900 m")).toBeVisible();
  await page.getByRole("button", { name: "Cambiar opciones" }).click();
  await page.getByRole("radio", { name: "Libre" }).check();
  await create.click();
  await expect
    .poll(() => asked[2])
    .toMatchObject({ hills: "any", ascent: null });
});

test("on a phone the map takes the whole screen and comes back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await engine(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Rechazar" }).click();
  // What has to be filled in is there without scrolling.
  await expect(page.getByLabel(/^Distancia/)).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Ampliar mapa" }).click();
  await expect(
    page.getByText("Toca el mapa para marcar la salida."),
  ).toBeVisible();
  const done = page.getByRole("button", { name: "Listo" });
  // Nothing of the page is left over the map.
  expect(
    await page.evaluate(() =>
      [20, 330, 640].every(
        (y) => !!document.elementFromPoint(195, y)?.closest("[data-wide=true]"),
      ),
    ),
  ).toBe(true);
  await map(page).click({ position: { x: 190, y: 400 } });
  await done.click();
  await expect(done).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Salida" })).toHaveValue(
    "Punto del mapa",
  );
  await page.getByRole("button", { name: "Crear ruta" }).click();
  await expect(page.locator(".route-flow")).toHaveCount(1);
  await page.getByRole("button", { name: "Ampliar mapa" }).click();
  await expect(page.getByText("Arrastra la línea")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(done).toHaveCount(0);
  await expect(page.getByRole("radio", { name: /9,9 km/ })).toBeInViewport();
});
