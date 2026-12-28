# Anime King: inventario

Inventario para la tienda: productos con foto, ventas, entradas, pérdidas y ganancia. Pensado para el celular.

## Probar en tu computadora

```sh
npm install
npm run modelo           # baja el modelo para buscar con foto (24 MB, una sola vez)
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

## Administración

En `/admin` (por ejemplo `https://inventario.tudominio.com/admin`), solo para el dueño, con su mismo usuario:

- **Ventas** y **Gastos** por periodo, con detalle. Todo se anula, nada se borra.
- **Tienda**: lo que costó montarla. No se resta de la ganancia; el resumen dice cuánto se ha recuperado. La mercancía no va ahí.
- **Socios**: cuánto puso y sacó cada uno. Si un socio paga un gasto o un costo de la tienda, se suma solo a lo que ha puesto.
- **Deudas**: lo que falta pagar de la tienda o a un socio que salió, quién hace cada pago y cuánto le falta poner a cada socio según su parte. Pagar una deuda no baja la ganancia.
- **Cierres** de caja: compara lo contado con lo vendido y dice cuánto sobra o falta. Cada cierre empieza donde terminó el anterior.

## Asistencia

En la tienda se muestra un QR que cambia cada 15 segundos. Cada colaborador entra con su usuario, toca lo que va a marcar (entrada, comienzo del almuerzo, fin del almuerzo o salida) y lo escanea (también sirve la cámara normal del celular). La hora la pone el servidor.

Para la pantalla de la tienda (tablet, computadora o celular viejo):

1. En **Equipo**, crea un rol **Pantalla** con un solo permiso: **Mostrar el QR de la tienda**.
2. Crea un usuario con ese rol y entra con él en ese aparato. Solo verá el QR y no sale en la lista de asistencia. La sesión dura 30 días.

El código vence a los 45 segundos o menos, así que una foto guardada no sirve. No des ese permiso a quien marca asistencia: podría ver el QR desde su casa.

- El dueño ve a todos por día, semana, quincena (1 al 15 y 16 a fin de mes) o mes, con días y horas. Puede marcar por alguien, agregar un turno o corregirlo, y queda anotado quién lo hizo.
- En **Turnos y pago por hora** se ponen los días, las horas y cuánto gana cada quien. Con eso la app avisa quién llegó tarde (más de 10 minutos) o no vino.
- En **Agregar horas pasadas** se carga de una vez lo que alguien ya trabajó en una quincena.
- El almuerzo no cuenta como trabajado ni se paga. Es uno por turno; si alguien no lo marca, no se descuenta nada. Si se va sin marcar el fin, el almuerzo termina con la salida.
- **A pagar** = horas marcadas sin el almuerzo × pago por hora, por minuto trabajado. Si cambia el pago, lo trabajado antes de la fecha elegida no se altera. No se resta de Ganancias ni de Finanzas.
- El pago solo lo ve el dueño o quien tenga el permiso **Turnos y pago por hora**.
- Otro rol puede llevar la asistencia con el permiso **Llevar la asistencia de todos**. Sin él, cada quien ve y marca solo lo suyo.
- Si alguien olvida la salida, a las 16 horas el turno queda como **Falta la salida** y no suma horas hasta corregirlo.
- Un turno cuenta el día en que empezó, aunque termine después de medianoche.

## Buscar con foto

En Productos, el botón de la cámara junto al buscador abre la cámara: pones el producto dentro del cuadro, tocas el botón y la app te dice cuál es. Si no está segura, te muestra los más parecidos para que elijas.

- Lo reconoce un modelo abierto (DINOv2 small de Meta, licencia Apache 2.0) que corre **en tu propio servidor**: ninguna foto sale a otro servicio. Cada búsqueda tarda menos de medio segundo.
- Solo encuentra productos que tienen foto. Funciona mejor si la foto del producto y la que tomas muestran solo el producto, de cerca.
- La cámara en vivo necesita HTTPS (en `localhost` también funciona). Por `http://` en la red local, el celular abre su cámara normal.
- Con Docker el modelo ya viene dentro de la imagen. Sin el modelo, la app funciona igual y el botón no aparece.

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
