# Anime King: inventario

Inventario para la tienda: productos con foto, ventas, entradas, pérdidas y ganancia. Pensado para el celular.

## Probar en tu computadora

```sh
npm install
npm run usuario -- ron   # crea al dueño, pide la contraseña
npm run dev              # http://localhost:3000
npm test
```

## Subir al VPS

```sh
cp .env.example .env      # ajusta la moneda si hace falta
docker compose up -d --build
docker compose exec app node server/usuario.js ron
```

La app escucha solo en `127.0.0.1:3000` y **necesita HTTPS** delante: sin él no deja iniciar sesión.
Con Caddy basta esto en `/etc/caddy/Caddyfile` (saca el certificado solo):

```
inventario.tudominio.com {
	reverse_proxy 127.0.0.1:3000
}
```

Con Nginx, el proxy debe mandar `proxy_set_header X-Forwarded-For $remote_addr;` y `client_max_body_size 12m;`.
Debe haber un solo proxy delante; la app confía en uno.

Para actualizar: `git pull && docker compose up -d --build`. Los datos quedan en el volumen `datos`.
**No uses `docker compose down -v`: borra el inventario.**

## Usuarios

El primer dueño se crea por consola con el comando de arriba; repetirlo cambia su contraseña y cierra sus sesiones.
Lo demás se maneja en la app, en **Equipo** (solo lo ve el dueño):

- **Usuarios**: crear, cambiar rol o contraseña, quitar acceso.
- **Roles y permisos**: crear roles y elegir qué puede hacer cada uno. El servidor revisa cada permiso y los cambios aplican al momento.

El rol Dueño puede todo y no se puede modificar. La lista de permisos está en `server/permisos.js`.

## Respaldos

```sh
docker compose exec app node server/respaldo.js         # copia segura, guarda las últimas 14
docker compose cp app:/app/datos ./respaldo-completo    # base, respaldos y fotos fuera del contenedor
```

Programa el primero con `cron` cada noche y copia `datos` fuera del VPS de vez en cuando.

## Cómo se calcula la ganancia

- Ganancia = lo vendido − lo que costó lo vendido − lo dañado, perdido o regalado.
- Si llega mercancía a otro costo, el costo del producto pasa a ser el promedio.
- Cada venta guarda el costo de ese momento: cambiar un precio después no altera las ganancias pasadas.
- No se restan otros gastos como alquiler o envíos.
