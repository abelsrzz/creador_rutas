# Creador de rutas

Web pública, sin cuentas, para crear rutas a pie o en bici lejos del tráfico y descargarlas en GPX. Para correr, caminar, senderismo, carretera, gravel y montaña. Circulares de N km, de ida y vuelta o de A a B con paradas; con más o menos desnivel, o cerca de una cifra; saliendo contra el viento; y arrastrando el trazado para llevarlo por otro camino.

El GPX sirve para cualquier reloj, ciclocomputador o app. En Garmin Connect (web): Entrenamiento y planificación, Recorridos, Importar.

## Piezas

- `web/`: React y Leaflet, con mapas del IGN. El GPX se escribe en el navegador, y ahí se guardan las rutas de quien lo acepte: el servidor no guarda ninguna.
- `app/routes.py`: FastAPI. Propone, puntúa y recorta rutas. Direcciones de CartoCiudad y viento de Open-Meteo.
- `brouter/`: motor [BRouter](https://github.com/abrensch/brouter) (MIT) con perfiles propios y datos de [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL).
- `nginx/`: lo único que recibe conexiones.

## Instalar

```bash
cp .env.example .env   # y rellenarlo
for t in W10_N35 W10_N40 W5_N35 W5_N40 E0_N35 E0_N40 W15_N25 W20_N25; do   # toda España
  curl -fo segments/$t.rd5 https://brouter.de/brouter/segments4/$t.rd5
done
docker compose build && docker compose up -d
```

Cada archivo de `segments/` cubre 5° × 5°. Esos ocho son la península, Baleares, Canarias, Ceuta y Melilla, con partes de Portugal, Francia y el norte de África. Para renovar el mapa, descargarlos otra vez y reiniciar `brouter`.

El proxy inverso (con HTTPS) apunta al puerto 18087 de `BIND_IP`. `PROXY_IP` es la dirección desde la que llega (o varias, separadas por espacios): cualquier otra se corta sin respuesta.

## Seguridad

- Tres contenedores sin privilegios, de solo lectura y con topes de memoria y CPU. El motor no tiene salida a ninguna red.
- Límites por visitante y para todos en nginx, contando la dirección real detrás del proxy y de Cloudflare. Como mucho dos cálculos a la vez y 45 s cada uno.
- Política de contenido sin nada en línea ni de terceros, salvo las imágenes del IGN.
- Los registros de nginx guardan IP, hora y ruta de la petición; nunca coordenadas ni direcciones buscadas, que viajan en el cuerpo.

## Pruebas

```bash
python -m pytest tests/test_app.py          # con requirements-dev.txt
(cd web && npm ci && npm run build && npm test)
scripts/test-stack.sh                       # contenedores en el puerto 18087 de esta máquina
python -m pytest tests/stack && (cd web && npx playwright test)
scripts/test-stack.sh down
```

## Publicar una versión

```bash
git push -f origin HEAD:candidate
gh run watch --exit-status
```

GitHub Actions pasa todas las pruebas y avanza `main`. El servidor lo mira cada dos minutos, construye la versión y vuelve a la anterior si no arranca. GitHub no tiene ninguna clave del servidor. Los cambios en `compose.yaml` o `brouter/` se niegan: se aplican a mano.

Instalar el despliegue automático en el servidor, con el repositorio clonado en `/opt/creador_rutas`:

```bash
install -m 755 scripts/creador-rutas-deploy /usr/local/sbin/
install -m 644 scripts/creador-rutas-deploy.{service,timer} /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now creador-rutas-deploy.timer
journalctl -u creador-rutas-deploy   # qué ha desplegado o por qué no
```
