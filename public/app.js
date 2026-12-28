const raiz = document.getElementById('app');
const aviso = document.getElementById('aviso');
let config = { moneda: 'USD', decimales: 2 };
let productos = [];
let yo = { nombre: '', rol: '', dueno: false, permisos: [] };
// Solo decide qué se muestra; el servidor revisa cada permiso por su cuenta.
const puede = (permiso) => yo.permisos.includes(permiso);
let vista = 'inventario';
let admin = null; // las secciones de /admin, solo en esa dirección
let busqueda = '';
let periodo = 'hoy';
let filtro = 'todos';
let modo = 'lista';
try { modo = localStorage.getItem('modo') === 'fotos' ? 'fotos' : 'lista'; } catch { /* sin almacenamiento */ }

// ---------- utilidades ----------
// Todo texto entra como texto, nunca como HTML: un nombre raro no puede inyectar código.
function h(etiqueta, attrs = {}, ...hijos) {
  const el = document.createElement(etiqueta);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  el.append(...hijos.flat().filter((x) => x != null && x !== false));
  return el;
}
function icono(d) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', d);
  svg.append(p);
  return svg;
}
const CORONA = 'M3 7l4.5 4L12 4l4.5 7L21 7l-2 12H5z';
const ICONOS = {
  inventario: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  nuevo: 'M12 5v14M5 12h14',
  movimientos: 'M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4',
  ganancias: 'M3 17l6-6 4 4 8-9M15 6h6v6',
  finanzas: 'M3 21h18M5 10h14M12 3l8 5H4zM6 10v8M10 10v8M14 10v8M18 10v8',
  camara: 'M4 8.5h3l1.8-2.5h6.4L17 8.5h3V19H4zM12 16.5a3.2 3.2 0 100-6.4 3.2 3.2 0 000 6.4z',
  asistencia: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3.5 2',
  equipo: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20a6.5 6.5 0 0113 0M16 4.3a3.5 3.5 0 010 6.4M18.5 14.6a6.5 6.5 0 013 5.4',
  socios: 'M3 11l4-4 5 3 5-3 4 4M7 7v6l5 5 5-5V7M10 13l2 2 2-2',
};

function plata(centavos) {
  return new Intl.NumberFormat('es-US', {
    style: 'currency', currency: config.moneda, currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: config.decimales, maximumFractionDigits: config.decimales,
  }).format(centavos / 100);
}
// Acepta 12.50, 12,50 y 1,234.50. Devuelve centavos, o null si no es un monto.
function aCentavos(texto) {
  let t = texto.replace(/[\s$]/g, '');
  if (!/^\d[\d.,]*$/.test(t)) return null;
  const m = config.decimales > 0 && t.match(/^(.*)[.,](\d{0,2})$/);
  const enteros = (m ? m[1] : t).replace(/[.,]/g, '') || '0';
  return Number(enteros) * 100 + (m ? Number(m[2].padEnd(2, '0')) : 0);
}
const aTexto = (c) => (c / 100).toFixed(config.decimales).replace(/\.00$/, '');
const uuid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
const normal = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

async function api(metodo, ruta, cuerpo) {
  const esFoto = cuerpo instanceof Blob;
  let r;
  try {
    r = await fetch(`/api${ruta}`, {
      method: metodo,
      headers: { 'X-Anime-King': '1', ...(cuerpo && { 'Content-Type': esFoto ? cuerpo.type || 'image/jpeg' : 'application/json' }) },
      body: esFoto ? cuerpo : cuerpo && JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(esFoto ? 60000 : 15000),
    });
  } catch {
    throw new Error('No hay conexión. Revisa tu internet y prueba otra vez.');
  }
  const datos = await r.json().catch(() => ({}));
  if (r.status === 401 && ruta !== '/entrar') { pantallaEntrar(); }
  if (r.status === 403) revisarPermisos();
  if (!r.ok) throw new Error(datos.error ?? 'Algo falló. Prueba otra vez.');
  return datos;
}

// Si el dueño cambió el rol mientras la app estaba abierta, la pantalla se acomoda sola.
async function revisarPermisos() {
  try {
    const nuevo = await api('GET', '/yo');
    if (JSON.stringify(nuevo) === JSON.stringify(yo)) return;
    yo = nuevo;
    document.querySelectorAll('dialog').forEach((d) => d.close());
    await abrir({ ganancias: puede('ganancias.ver'), finanzas: puede('ganancias.ver'), equipo: yo.dueno, socios: puede('socios.ver') }[vista] === false ? 'inventario' : vista);
  } catch { /* se intenta de nuevo la próxima vez */ }
}

let relojAviso;
function avisar(texto, accion) {
  clearTimeout(relojAviso);
  aviso.replaceChildren(h('span', {}, texto), ...(accion ? [h('button', { class: 'enlace', onclick: () => { aviso.replaceChildren(); accion.hacer(); } }, accion.texto)] : []));
  relojAviso = setTimeout(() => aviso.replaceChildren(), accion ? 7000 : 3500);
}

// Evita dobles toques: mientras trabaja, el botón queda apagado.
async function enviar(boton, error, tarea) {
  if (boton.disabled) return;
  boton.disabled = true;
  error.textContent = '';
  try { await tarea(); } catch (e) { error.textContent = e.message; } finally { boton.disabled = false; }
}

const imagen = (foto, chica = true) => foto
  ? h('img', { src: `/fotos/${foto}${chica ? '-m' : ''}.webp`, alt: '', loading: 'lazy', decoding: 'async' })
  : icono(CORONA);

function hoja(titulo, ...contenido) {
  const d = h('dialog', { 'aria-label': titulo, onclose: () => d.remove(), onclick: (e) => { if (e.target === d) d.close(); } },
    h('div', { class: 'cabeza' }, h('h2', {}, titulo), h('button', { class: 'cerrar', type: 'button', 'aria-label': 'Cerrar', onclick: () => d.close() }, '×')),
    ...contenido.filter(Boolean));
  document.body.append(d);
  d.showModal();
  return d;
}

// ---------- entrar ----------
function pantallaEntrar() {
  document.querySelectorAll('dialog').forEach((d) => d.close());
  if (raiz.querySelector('.entrar')) return;
  const error = h('p', { class: 'error', role: 'alert' });
  const boton = h('button', { class: 'boton' }, 'Entrar');
  const u = h('input', { name: 'usuario', autocomplete: 'username', autocapitalize: 'none', required: true });
  const c = h('input', { name: 'clave', type: 'password', autocomplete: 'current-password', required: true });
  raiz.replaceChildren(h('div', { class: 'entrar' },
    h('img', { src: '/logo.webp', width: 554, height: 140, alt: 'Anime King' }),
    h('form', { class: 'tarjeta', onsubmit: (e) => {
      e.preventDefault();
      enviar(boton, error, async () => {
        yo = await api('POST', '/entrar', { usuario: u.value, clave: c.value });
        await inicio();
      });
    } }, h('label', {}, 'Usuario', u), h('label', {}, 'Contraseña', c), error, boton)));
}

// ---------- estructura ----------
let turno = 0;
// La cuenta de la pantalla de la tienda solo muestra el QR.
const soloQr = () => yo.permisos.length === 1 && puede('asistencia.qr');
async function abrir(cual) {
  if (admin) return abrirAdmin(cual);
  if (soloQr()) cual = 'asistencia';
  vista = cual;
  const mio = ++turno;
  const main = h('main', {}, h('header', { class: 'tope' }, h('img', { src: '/logo.webp', width: 554, height: 140, alt: 'Anime King' })));
  const tab = (id, texto) => h('button', { 'aria-current': vista === id && 'page', onclick: () => abrir(id) }, icono(ICONOS[id]), texto);
  const nav = h('nav', { class: 'nav', 'aria-label': 'Secciones' },
    h('img', { src: '/logo.webp', width: 554, height: 140, alt: '' }),
    !soloQr() && tab('inventario', 'Inventario'),
    puede('productos.crear') && h('button', { class: 'nuevo', onclick: nuevoProducto }, icono(ICONOS.nuevo), 'Nuevo'),
    !soloQr() && tab('movimientos', 'Movimientos'), puede('ganancias.ver') && tab('ganancias', 'Ganancias'),
    puede('ganancias.ver') && tab('finanzas', 'Finanzas'), tab('asistencia', 'Asistencia'), yo.dueno && tab('equipo', 'Equipo'),
    puede('socios.ver') && !soloQr() && tab('socios', 'Socios'));
  raiz.replaceChildren(main, nav);
  scrollTo(0, 0);
  try {
    const contenido = await { inventario: verInventario, movimientos: verMovimientos, ganancias: verGanancias, finanzas: verFinanzas, asistencia: verAsistencia, equipo: verEquipo, socios: verSocios }[cual]();
    if (mio === turno && main.isConnected) main.append(...contenido);
  } catch (e) {
    if (mio === turno && main.isConnected) {
      main.append(h('div', { class: 'vacio tarjeta' }, h('p', {}, e.message), h('button', { class: 'boton', onclick: () => abrir(cual) }, 'Reintentar')));
    }
  }
}
// /admin: el mismo marco con las secciones del dueño, que viven en admin.js.
async function abrirAdmin(cual) {
  if (!yo.dueno) {
    return raiz.replaceChildren(h('div', { class: 'vacio' }, h('h1', {}, 'Solo para el dueño'), h('p', {}, `Entraste como ${yo.nombre}. Este panel lo ve únicamente el dueño.`),
      h('a', { class: 'boton enlace-boton', href: '/' }, 'Ir a la tienda'), pieSesion()));
  }
  vista = admin.secciones[cual] ? cual : 'resumen';
  const mio = ++turno;
  const main = h('main', {}, h('header', { class: 'tope' }, h('img', { src: '/logo.webp', width: 554, height: 140, alt: 'Anime King' })));
  raiz.replaceChildren(main, h('nav', { class: 'nav', 'aria-label': 'Administración' },
    h('img', { src: '/logo.webp', width: 554, height: 140, alt: '' }),
    Object.entries(admin.secciones).map(([id, s]) => h('button', { 'aria-current': vista === id && 'page', onclick: () => abrir(id) }, icono(s.icono), s.nombre))));
  scrollTo(0, 0);
  try {
    const contenido = await admin.secciones[vista].ver();
    if (mio === turno && main.isConnected) main.append(...contenido.filter(Boolean), pieSesion());
  } catch (e) {
    if (mio === turno && main.isConnected) {
      main.append(h('div', { class: 'vacio tarjeta' }, h('p', {}, e.message), h('button', { class: 'boton', onclick: () => abrir(vista) }, 'Reintentar')));
    }
  }
}
const refrescar = () => (vista === 'inventario' && pintarRejilla ? cargarProductos().then(() => pintarRejilla()) : abrir(vista));

// ---------- inventario ----------
let pintarRejilla;
async function cargarProductos() { productos = await api('GET', '/productos'); }

async function verInventario() {
  await cargarProductos();
  const caja = h('div');
  const buscar = h('input', { type: 'search', placeholder: 'Buscar producto', 'aria-label': 'Buscar producto', value: busqueda, enterkeyhint: 'search',
    oninput: () => { busqueda = buscar.value; pintarRejilla(); } });
  const barraBuscar = h('div', { class: 'buscar' }, buscar,
    config.buscarConFoto && h('button', { type: 'button', class: 'con-foto', 'aria-label': 'Buscar con la cámara', title: 'Buscar con la cámara', onclick: buscarConFoto },
      icono(ICONOS.camara)));
  const cuantos = h('p', { class: 'suave' });
  const botonesModo = Object.entries({ lista: ['Ver como lista', 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01'], fotos: ['Ver fotos grandes', ICONOS.inventario] })
    .map(([id, [texto, dibujo]]) => h('button', { type: 'button', 'aria-label': texto, title: texto, onclick: () => {
      modo = id;
      try { localStorage.setItem('modo', id); } catch { /* sin almacenamiento */ }
      pintarRejilla();
    } }, icono(dibujo)));
  const cabecera = h('header', { class: 'encabezado' }, h('div', {}, h('h1', {}, 'Productos'), cuantos),
    h('div', { class: 'opciones modo', role: 'group', 'aria-label': 'Cómo ver los productos' }, botonesModo));
  const filtros = h('div', { class: 'filtros', role: 'group', 'aria-label': 'Filtrar' });
  pintarRejilla = () => {
    cabecera.hidden = barraBuscar.hidden = filtros.hidden = !productos.length;
    if (!productos.length) {
      return caja.replaceChildren(h('div', { class: 'vacio tarjeta' }, h('h1', {}, 'Agrega tu primer producto'),
        h('p', {}, 'Ponle foto, lo que te costó y a cuánto lo vendes.'),
        puede('productos.crear') && h('button', { class: 'boton', onclick: nuevoProducto }, 'Agregar producto')));
    }
    const unidades = productos.reduce((n, p) => n + p.stock, 0);
    cuantos.textContent = `${productos.length} ${productos.length === 1 ? 'producto' : 'productos'}, ${unidades} ${unidades === 1 ? 'unidad' : 'unidades'}`;
    botonesModo.forEach((b, i) => b.setAttribute('aria-pressed', String(['lista', 'fotos'][i] === modo)));
    filtros.replaceChildren(...Object.entries(FILTROS).map(([id, [texto, cumple]]) => h('button', { type: 'button', 'aria-pressed': String(id === filtro),
      onclick: () => { filtro = id; pintarRejilla(); filtros.querySelector('[aria-pressed=true]').focus(); } },
      texto, h('span', {}, String(productos.filter(cumple).length)))));
    const q = normal(busqueda.trim());
    const lista = productos.filter((p) => FILTROS[filtro][1](p) && normal(p.nombre).includes(q));
    caja.replaceChildren(!lista.length
      ? h('div', { class: 'vacio tarjeta' }, h('p', {}, q ? `No hay productos con “${busqueda.trim()}”.` : filtro === 'pocos' ? 'Ningún producto está por acabarse.' : 'No tienes productos agotados.'))
      : modo === 'fotos' ? h('ul', { class: 'rejilla' }, lista.map(ficha)) : listado(lista));
  };
  pintarRejilla();
  return [cabecera, barraBuscar, filtros, caja];
}

// ---------- buscar con la cámara ----------
// Apuntas al producto, tocas el botón y la app dice cuál es. La foto se recorta al cuadro y se achica antes de subirla.
// Se da por encontrado si se parece mucho, o si se parece bastante y le saca mucha ventaja al segundo.
const SEGURO = [[0.6, 0.08], [0.4, 0.2]];
const QUIZAS = 0.3;   // por debajo de esto no se muestra como opción
async function recortarCuadro(fuente, ancho, alto, cuadro) {
  const lado = 336;
  const lienzo = h('canvas', { width: lado, height: lado });
  const ctx = lienzo.getContext('2d');
  const { x, y, l } = cuadro ?? { x: (ancho - Math.min(ancho, alto)) / 2, y: (alto - Math.min(ancho, alto)) / 2, l: Math.min(ancho, alto) };
  ctx.drawImage(fuente, x, y, l, l, 0, 0, lado, lado);
  return new Promise((r) => lienzo.toBlob(r, 'image/jpeg', 0.85));
}

function buscarConFoto() {
  let flujo = null;
  const error = h('p', { class: 'error', role: 'alert' });
  const video = h('video', { autoplay: true, muted: true, playsinline: true, 'aria-hidden': 'true' });
  const cuadro = h('div', { class: 'cuadro' });
  const pista = h('p', { class: 'pista' }, 'Pon el producto dentro del cuadro');
  const visor = h('div', { class: 'visor' }, video, cuadro, pista);
  const disparo = h('button', { type: 'button', class: 'disparo', 'aria-label': 'Tomar foto y buscar', onclick: () => tomar() });
  // Sin cámara en vivo (permiso negado o página sin https) se usa la cámara normal del celular.
  const respaldo = h('input', { type: 'file', accept: 'image/*', capture: 'environment', 'aria-label': 'Tomar foto del producto', onchange: async () => {
    const archivo = respaldo.files[0];
    respaldo.value = '';
    if (!archivo) return;
    try {
      const bmp = await createImageBitmap(archivo, { imageOrientation: 'from-image' });
      const blob = await recortarCuadro(bmp, bmp.width, bmp.height);
      bmp.close();
      await mandar(blob);
    } catch { error.textContent = 'No se pudo leer esa foto. Prueba con otra.'; }
  } });
  const abrirCamara = h('label', { class: 'boton' }, respaldo, 'Abrir la cámara');
  const zona = h('div', { class: 'zona' });
  const d = hoja('Buscar con foto', zona, error);
  d.classList.add('camara');
  d.addEventListener('close', () => flujo?.getTracks().forEach((t) => t.stop()));

  async function encender() {
    error.textContent = '';
    if (!navigator.mediaDevices?.getUserMedia) return sinVivo();
    try {
      flujo = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 1280 } }, audio: false });
      if (!d.open) return flujo.getTracks().forEach((t) => t.stop());
      video.srcObject = flujo;
      zona.replaceChildren(visor, h('div', { class: 'gatillo' }, disparo));
      disparo.focus();
    } catch { sinVivo(); }
  }
  function sinVivo() {
    zona.replaceChildren(h('div', { class: 'vacio' }, icono(ICONOS.camara), h('p', {}, 'Tómale una foto al producto de cerca, que se vea solo él.')), abrirCamara);
  }

  async function tomar() {
    if (disparo.disabled || !video.videoWidth) return;
    // Lo que se ve dentro del cuadro es exactamente lo que se manda.
    const v = video.getBoundingClientRect();
    const c = cuadro.getBoundingClientRect();
    const k = Math.max(v.width / video.videoWidth, v.height / video.videoHeight);
    const ox = (v.width - video.videoWidth * k) / 2;
    const oy = (v.height - video.videoHeight * k) / 2;
    const recorte = { x: (c.left - v.left - ox) / k, y: (c.top - v.top - oy) / k, l: c.width / k };
    disparo.disabled = true;
    visor.classList.add('flash');
    try { await mandar(await recortarCuadro(video, video.videoWidth, video.videoHeight, recorte)); }
    finally { disparo.disabled = false; visor.classList.remove('flash'); }
  }

  async function mandar(blob) {
    error.textContent = '';
    pista.textContent = 'Buscando…';
    const enVivo = visor.isConnected;
    if (!enVivo) zona.replaceChildren(h('div', { class: 'vacio' }, h('p', {}, 'Buscando…')));
    try {
      const { parecidos, sinHuella } = await api('POST', '/buscar-con-foto', blob);
      if (!d.open) return;
      if (!productos.length) await cargarProductos();
      mostrar(parecidos, sinHuella, URL.createObjectURL(blob));
    } catch (e) {
      error.textContent = e.message;
      if (!enVivo) sinVivo();
    } finally { pista.textContent = 'Pon el producto dentro del cuadro'; }
  }

  function mostrar(parecidos, sinHuella, tomada) {
    flujo?.getTracks().forEach((t) => t.stop());
    flujo = null;
    const porId = new Map(productos.map((p) => [p.id, p]));
    const todos = parecidos.map((r) => ({ ...r, p: porId.get(r.id) })).filter((r) => r.p);
    const lista = todos.filter((r) => r.parecido >= QUIZAS);
    const [primero] = lista;
    const ventaja = primero ? primero.parecido - (todos[1]?.parecido ?? 0) : 0;
    const seguro = primero && SEGURO.some(([minimo, margen]) => primero.parecido >= minimo && ventaja >= margen);
    const elegir = (p) => { d.close(); hojaProducto(p); };
    const opcion = (r) => h('li', {}, h('button', { type: 'button', class: 'opcion', onclick: () => elegir(r.p) },
      h('span', { class: 'mini' }, imagen(r.p.foto)),
      h('span', { class: 'que' }, h('strong', {}, r.p.nombre), h('small', { class: 'suave' }, existencias(r.p.stock))),
      h('span', { class: 'num' }, plata(r.p.precio))));
    const otraVez = h('button', { type: 'button', class: 'enlace', onclick: () => { URL.revokeObjectURL(tomada); encender(); } }, 'Tomar otra foto');
    const nota = sinHuella ? h('p', { class: 'suave nota' }, `${sinHuella} ${sinHuella === 1 ? 'producto nuevo se está' : 'productos nuevos se están'} preparando para buscar con foto.`) : null;
    const tuya = h('img', { class: 'tomada', src: tomada, alt: 'La foto que tomaste' });
    const poner = (...partes) => zona.replaceChildren(...partes.filter(Boolean));
    if (seguro) {
      const p = primero.p;
      poner(h('div', { class: 'hallazgo' },
        h('div', { class: 'par' }, tuya, h('span', { class: 'foto' }, imagen(p.foto, false))),
        h('p', { class: 'suave' }, '¡Lo encontré!'),
        h('h3', {}, p.nombre),
        h('p', {}, h('strong', {}, plata(p.precio)), ' · ', existencias(p.stock)),
        h('button', { type: 'button', class: 'boton', onclick: () => elegir(p) }, 'Abrir producto')),
        lista.length > 1 && h('details', {}, h('summary', {}, 'No es este'), h('ul', { class: 'opciones-foto' }, lista.slice(1, 4).map(opcion))),
        h('div', { class: 'pie' }, otraVez), nota);
    } else if (lista.length) {
      poner(h('div', { class: 'duda' }, tuya, h('div', {}, h('h3', {}, '¿Es alguno de estos?'), h('p', { class: 'suave' }, 'Toca el que es.'))),
        h('ul', { class: 'opciones-foto' }, lista.slice(0, 4).map(opcion)), h('div', { class: 'pie' }, otraVez), nota);
    } else {
      poner(h('div', { class: 'duda' }, tuya, h('div', {}, h('h3', {}, 'No lo reconozco'),
        h('p', { class: 'suave' }, 'Acércate más y que se vea solo el producto. Si es nuevo, primero agrégalo con su foto.'))),
        h('div', { class: 'pie' }, otraVez,
          puede('productos.crear') && h('button', { type: 'button', class: 'boton', onclick: () => { d.close(); nuevoProducto(); } }, 'Agregar producto')), nota);
    }
    d.addEventListener('close', () => URL.revokeObjectURL(tomada), { once: true });
  }

  encender();
}

const FILTROS = {
  todos: ['Todos', () => true],
  pocos: ['Pocos', (p) => p.stock > 0 && p.stock <= 2],
  agotados: ['Agotados', (p) => p.stock === 0],
};

// En el celular cada fila muestra lo esencial; en computadora se abren las columnas.
const listado = (lista) => h('div', { class: `tarjeta tabla ${puede('ganancias.ver') ? 'con-ganancia' : puede('costos.ver') ? 'con-costo' : ''}` },
  h('div', { class: 'renglon columnas-titulo', 'aria-hidden': 'true' }, h('span'), h('span', {}, 'Producto'),
    puede('costos.ver') && h('span', { class: 'ancho' }, 'Costó'), puede('ganancias.ver') && h('span', { class: 'ancho' }, 'Ganas'), h('span', { class: 'num' }, 'Precio')),
  h('ul', {}, lista.map((p) => h('li', {}, h('button', { class: `renglon ${p.stock ? '' : 'agotado'}`, onclick: () => hojaProducto(p) },
    h('span', { class: 'mini' }, imagen(p.foto)),
    h('span', { class: 'que' }, h('strong', {}, p.nombre), h('span', { class: `chapa ${p.stock === 0 ? 'perdida' : p.stock <= 2 ? 'pocos' : ''}` }, existencias(p.stock))),
    puede('costos.ver') && h('span', { class: 'ancho suave' }, h('span', { class: 'oculto' }, 'Costó '), plata(p.costo)),
    puede('ganancias.ver') && h('span', { class: `ancho ${p.precio >= p.costo ? 'gana' : 'pierde'}` }, h('span', { class: 'oculto' }, 'Ganas '), plata(p.precio - p.costo)),
    h('span', { class: 'num' }, h('span', { class: 'oculto' }, 'Se vende a '), plata(p.precio)))))));

const existencias = (n) => (n === 0 ? 'Agotado' : n <= 2 ? `Solo ${n === 1 ? 'queda 1' : `quedan ${n}`}` : `${n} disponibles`);

const ficha = (p) => h('li', {}, h('button', { class: `ficha ${p.stock ? '' : 'agotado'}`, onclick: () => hojaProducto(p) },
  h('span', { class: 'foto' }, imagen(p.foto), h('span', { class: 'etiqueta' }, plata(p.precio))),
  h('strong', {}, p.nombre),
  h('small', { class: p.stock <= 2 ? 'pierde' : 'suave' }, existencias(p.stock))));

function hojaProducto(p) {
  const TIPOS = Object.fromEntries(Object.entries({ venta: ['Vender', 'ventas.crear'], entrada: ['Entrada', 'entradas.crear'], perdida: ['Pérdida', 'perdidas.crear'] })
    .filter(([, [, permiso]]) => puede(permiso)).map(([t, [texto]]) => [t, texto]));
  let tipo = !p.stock && TIPOS.entrada ? 'entrada' : Object.keys(TIPOS)[0];
  let id = uuid();
  const error = h('p', { class: 'error', role: 'alert' });
  const cant = h('input', { inputmode: 'numeric', value: '1', 'aria-label': 'Cantidad', autocomplete: 'off', oninput: () => cambio(), onfocus: () => cant.select() });
  const monto = h('input', { inputmode: 'decimal', autocomplete: 'off', oninput: () => cambio(), onfocus: () => monto.select() });
  const etiquetaMonto = h('span');
  const campoMonto = h('label', {}, etiquetaMonto, monto);
  const resumen = h('p', { class: 'suave' });
  const boton = h('button', { class: 'boton' });
  const n = () => (/^\d{1,6}$/.test(cant.value.trim()) ? Number(cant.value) : 0);
  const sumar = (d) => { cant.value = Math.max(1, n() + d); cambio(); };

  const botones = Object.entries(TIPOS).map(([t, texto]) => h('button', { type: 'button', onclick: () => elegir(t) }, texto));
  function elegir(t) {
    tipo = t;
    botones.forEach((b, i) => b.setAttribute('aria-pressed', Object.keys(TIPOS)[i] === t));
    const pideMonto = t === 'venta' || (t === 'entrada' && puede('costos.ver'));
    monto.value = pideMonto ? aTexto(t === 'venta' ? p.precio : p.costo) : '';
    etiquetaMonto.textContent = t === 'venta' ? 'Precio por unidad' : 'Costo por unidad';
    campoMonto.hidden = !pideMonto;
    boton.className = `boton ${t}`;
    cambio();
  }
  function cambio() {
    id = uuid();
    error.textContent = '';
    const c = n(), m = aCentavos(monto.value);
    const total = c && m !== null ? plata(c * m) : '';
    boton.textContent = { venta: `Vender ${c || ''} por ${total}`, entrada: `Agregar ${c || ''} al inventario`, perdida: `Descontar ${c || ''}` }[tipo];
    boton.disabled = !c || (!campoMonto.hidden && m === null);
    resumen.className = 'suave';
    if (tipo !== 'entrada' && c > p.stock) {
      resumen.textContent = p.stock ? `Solo hay ${p.stock}.` : 'Está agotado. Anota una entrada primero.';
      boton.disabled = true;
    } else if (tipo === 'venta') {
      if (!puede('ganancias.ver')) { resumen.textContent = ''; return; }
      const g = c * ((m ?? 0) - p.costo);
      resumen.textContent = m === null ? '' : g >= 0 ? `Ganas ${plata(g)}` : `Pierdes ${plata(-g)} con este precio`;
      resumen.className = g >= 0 ? 'gana' : 'pierde';
    } else if (tipo === 'entrada') resumen.textContent = c ? `${total && `Gastas ${total}. `}Quedarán ${p.stock + c}.` : '';
    else resumen.textContent = `Para lo dañado, perdido o regalado.${puede('ganancias.ver') ? ` Resta ${plata(c * p.costo)} de tu ganancia.` : ''}`;
  }

  const fila = (a, b, clase) => h('div', { class: 'fila' }, h('dt', { class: 'suave' }, a), h('dd', { class: clase }, b));
  const d = hoja(p.nombre,
    h('div', { class: 'detalle' }, h('div', { class: 'foto' }, imagen(p.foto, false)),
      h('dl', {}, fila('Hay', String(p.stock)), puede('costos.ver') && fila('Costó', plata(p.costo)), fila('Se vende', plata(p.precio)),
        puede('ganancias.ver') && fila('Ganas', plata(p.precio - p.costo), p.precio >= p.costo ? 'gana' : 'pierde'))),
    tipo && h('form', { onsubmit: (e) => {
      e.preventDefault();
      enviar(boton, error, async () => {
        const c = n();
        const r = await api('POST', '/movimientos', { uuid: id, producto_id: p.id, tipo, cantidad: c, monto: aCentavos(monto.value) ?? 0 });
        d.close();
        sello({ venta: '¡Vendido!', entrada: '¡Adentro!', perdida: 'Anotado' }[tipo]);
        avisar({ venta: `Vendido: ${c} ${p.nombre}`, entrada: `Agregado: ${c} ${p.nombre}`, perdida: `Descontado: ${c} ${p.nombre}` }[tipo],
          puede('movimientos.anular') && { texto: 'Deshacer', hacer: () => anular(r.id) });
        refrescar().catch((x) => avisar(x.message));
      });
    } },
      h('div', { class: 'opciones', role: 'group', 'aria-label': 'Qué quieres anotar', hidden: botones.length < 2 }, botones),
      h('div', { class: 'dos' },
        h('div', { class: 'campo' }, 'Cantidad', h('div', { class: 'pasos' },
          h('button', { type: 'button', 'aria-label': 'Quitar uno', onclick: () => sumar(-1) }, '−'), cant,
          h('button', { type: 'button', 'aria-label': 'Sumar uno', onclick: () => sumar(1) }, '+'))),
        campoMonto),
      resumen, error, boton),
    puede('productos.editar') && h('div', { class: 'pie' },
      h('button', { class: 'enlace', onclick: () => { d.close(); formProducto(p); } }, 'Editar producto')));
  if (!tipo) return;
  elegir(tipo);
  boton.focus({ preventScroll: true });
}

async function anular(id) {
  try {
    await api('POST', `/movimientos/${id}/anular`);
    avisar('Movimiento anulado');
    await refrescar();
  } catch (e) { avisar(e.message); }
}

// Achica la foto en el celular antes de mandarla: sube rápido aun con datos móviles.
async function achicar(archivo) {
  try {
    const bmp = await createImageBitmap(archivo, { imageOrientation: 'from-image' });
    const k = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
    const lienzo = h('canvas', { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
    const ctx = lienzo.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, lienzo.width, lienzo.height);
    ctx.drawImage(bmp, 0, 0, lienzo.width, lienzo.height);
    bmp.close();
    return (await new Promise((r) => lienzo.toBlob(r, 'image/jpeg', 0.85))) ?? archivo;
  } catch { return archivo; }
}

function formProducto(p) {
  let archivo = null;
  let url = null;
  const error = h('p', { class: 'error', role: 'alert' });
  const marco = h('span', { class: 'foto' }, imagen(p.foto));
  const textoFoto = h('span', {}, p.foto ? 'Cambiar foto' : 'Agregar foto');
  const entradaFoto = h('input', { type: 'file', accept: 'image/*', 'aria-label': 'Foto del producto', onchange: () => {
    if (!entradaFoto.files[0]) return;
    archivo = entradaFoto.files[0];
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(archivo);
    marco.replaceChildren(h('img', { src: url, alt: '' }));
    textoFoto.textContent = 'Cambiar foto';
  } });
  const nombre = h('input', { required: true, maxlength: 120, value: p.nombre, autocomplete: 'off' });
  const dinero = (v) => h('input', { required: true, inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00', value: v, oninput: () => margen() });
  const conCosto = puede('costos.ver');
  const costo = dinero(conCosto ? aTexto(p.costo) : '0');
  const precio = dinero(aTexto(p.precio));
  const gana = h('p');
  const boton = h('button', { class: 'boton' }, 'Guardar cambios');
  function margen() {
    const c = aCentavos(costo.value), v = aCentavos(precio.value);
    const ok = puede('ganancias.ver') && c !== null && v !== null;
    gana.hidden = !ok;
    gana.className = v >= c ? 'gana' : 'pierde';
    gana.textContent = ok ? (v >= c ? `Ganas ${plata(v - c)} en cada uno` : `Pierdes ${plata(c - v)} en cada uno`) : '';
  }
  margen();

  const borrar = puede('productos.eliminar') && h('button', { class: 'enlace pierde', type: 'button', onclick: () => {
    if (!borrar.dataset.seguro) {
      borrar.dataset.seguro = '1';
      borrar.textContent = 'Toca otra vez para eliminar';
      return;
    }
    enviar(borrar, error, async () => {
      await api('DELETE', `/productos/${p.id}`);
      d.close();
      avisar(`Eliminado: ${p.nombre}`);
      await refrescar();
    });
  } }, 'Eliminar producto');

  const d = hoja('Editar producto',
    h('form', { onsubmit: (e) => {
      e.preventDefault();
      enviar(boton, error, async () => {
        const datos = { nombre: nombre.value, costo: aCentavos(costo.value), precio: aCentavos(precio.value) };
        if (datos.costo === null) throw new Error('Escribe cuánto te costó, por ejemplo 12.50.');
        if (datos.precio === null) throw new Error('Escribe a cuánto lo vendes, por ejemplo 25.');
        await api('PUT', `/productos/${p.id}`, datos);
        if (archivo) {
          try { await api('PUT', `/productos/${p.id}/foto`, await achicar(archivo)); }
          catch (x) { throw new Error(`Los cambios se guardaron, pero la foto no. ${x.message}`); }
        }
        d.close();
        avisar('Cambios guardados');
        await refrescar();
      });
    } },
      h('label', { class: 'subir' }, marco, textoFoto, entradaFoto),
      h('label', {}, 'Nombre', nombre),
      h('div', { class: conCosto && 'dos' }, conCosto && h('label', {}, 'Me costó', costo), h('label', {}, 'Lo vendo a', precio)),
      gana,
      error, boton),
    borrar && h('div', { class: 'pie' }, borrar));
  d.addEventListener('close', () => { if (url) URL.revokeObjectURL(url); });
}

// ---------- nuevo producto: un paso por pantalla ----------
const vibrar = (ms) => navigator.vibrate?.(ms);

// Un golpe visual corto para celebrar; no bloquea la pantalla.
function sello(texto) {
  const s = h('div', { class: 'sello', 'aria-hidden': 'true' }, h('span', {}, texto));
  document.body.append(s);
  vibrar(30);
  setTimeout(() => s.remove(), 900);
}

function nuevoProducto() {
  const PASOS = ['foto', 'nombre', 'costo', 'precio', 'cantidad'];
  const d = { uuid: uuid(), nombre: '', costo: '', precio: '', cantidad: '' };
  let paso = 0, foto = null, url = null, guardado = null, ocupado = false;

  const marco = h('div', { class: 'foto' }, imagen(null));
  const etiqueta = h('span', { class: 'etiqueta', hidden: true });
  const nombreCarta = h('strong');
  const carta = h('div', { class: 'carta' }, h('div', { class: 'ventana' }, marco, etiqueta), nombreCarta);
  const puntos = h('div', { class: 'puntos', 'aria-hidden': 'true' }, PASOS.map(() => h('i')));
  const atras = h('button', { class: 'cerrar', type: 'button', onclick: () => (paso && !guardado ? ir(paso - 1) : hojaJuego.close()) });
  const zona = h('div', { class: 'zona' });
  const error = h('p', { class: 'error', role: 'alert' });
  const hojaJuego = h('dialog', { class: 'juego', 'aria-label': 'Nuevo producto', onkeydown: teclado,
    onclose: () => { if (url) URL.revokeObjectURL(url); hojaJuego.remove(); if (guardado) abrir('inventario'); } },
    h('div', { class: 'cabeza' }, atras, puntos, h('span', { class: 'hueco' })), carta, zona, error);

  // La pieza recién puesta "cae" sobre la carta.
  function pum(el) {
    vibrar(15);
    el.classList.remove('pum');
    void el.offsetWidth;
    el.classList.add('pum');
  }
  const titulo = (t) => h('h2', { tabindex: '-1' }, t);

  function ir(n) {
    paso = n;
    error.textContent = '';
    atras.textContent = n ? '‹' : '×';
    atras.setAttribute('aria-label', n ? 'Atrás' : 'Cerrar');
    [...puntos.children].forEach((p, i) => p.classList.toggle('lleno', i < n));
    zona.replaceChildren(...{ foto: pasoFoto, nombre: pasoNombre, costo: () => pasoMonto('costo', '¿Cuánto costó?'),
      precio: () => pasoMonto('precio', '¿A cuánto se vende?'), cantidad: pasoCantidad }[PASOS[n]]());
    (zona.querySelector('input[type=text]') ?? zona.querySelector('h2')).focus({ preventScroll: true });
  }

  function pasoFoto() {
    const elegir = (texto, clase, camara) => {
      const i = h('input', { type: 'file', accept: 'image/*', capture: camara && 'environment', 'aria-label': texto, onchange: () => {
        const archivo = i.files[0];
        if (!archivo) return;
        foto = achicar(archivo); // se va preparando mientras siguen los demás pasos
        if (url) URL.revokeObjectURL(url);
        url = URL.createObjectURL(archivo);
        marco.replaceChildren(h('img', { src: url, alt: '' }));
        pum(marco);
        ir(1);
      } });
      return h('label', { class: `boton ${clase}` }, texto, i);
    };
    return [titulo('Tómale una foto'), elegir('Abrir la cámara', 'archivo', true), elegir('Elegir de mis fotos', 'archivo claro', false),
      h('button', { class: 'enlace', type: 'button', onclick: () => ir(1) }, 'Seguir sin foto')];
  }

  function pasoNombre() {
    const i = h('input', { type: 'text', maxlength: 120, value: d.nombre, autocomplete: 'off', enterkeyhint: 'next', 'aria-label': 'Nombre del producto', placeholder: 'Figura de Luffy' });
    return [titulo('¿Cómo se llama?'), h('form', { onsubmit: (e) => {
      e.preventDefault();
      d.nombre = i.value.trim();
      if (!d.nombre) { error.textContent = 'Escribe un nombre para seguir.'; return; }
      nombreCarta.textContent = d.nombre;
      pum(nombreCarta);
      ir(2);
    } }, i, h('button', { class: 'boton' }, 'Listo'))];
  }

  let tecla = null; // lo que hace cada tecla en el paso actual
  function numeros({ valor, mostrar, conPunto, listo, texto }) {
    const pantalla = h('output', { class: 'pantalla' });
    const ok = h('button', { class: 'boton', type: 'button', onclick: () => listo(valor) }, texto);
    const pintar = () => { pantalla.textContent = mostrar(valor); ok.disabled = !valor || valor === '.'; };
    tecla = (t) => {
      let v = valor;
      if (t === '⌫') v = v.slice(0, -1);
      else if (t === 'ok') { if (!ok.disabled) listo(valor); return; }
      else v = v === '0' && t !== '.' ? t : v + t;
      if (!(conPunto ? /^\d{0,7}(\.\d{0,2})?$/ : /^\d{0,9}$/).test(v)) return;
      valor = v;
      vibrar(8);
      pintar();
    };
    const teclas = ['1', '2', '3', '4', '5', '6', '7', '8', '9', conPunto ? '.' : '', '0', '⌫'].map((t) =>
      t ? h('button', { type: 'button', 'aria-label': t === '⌫' ? 'Borrar' : t === '.' ? 'Punto' : t, onclick: () => tecla(t) }, t) : h('span'));
    pintar();
    return [pantalla, h('div', { class: 'teclas' }, teclas), ok];
  }
  function teclado(e) {
    if (!['costo', 'precio', 'cantidad'].includes(PASOS[paso]) || !tecla || guardado) return;
    const t = e.key === 'Backspace' ? '⌫' : e.key === ',' ? '.' : e.key;
    if (/^[\d.⌫]$/.test(t)) { e.preventDefault(); tecla(t); }
    else if (e.key === 'Enter' && !e.target.closest('button')) { e.preventDefault(); tecla('ok'); }
  }

  function pasoMonto(campo, pregunta) {
    const simbolo = plata(0).replace(/[\d.,\s]/g, '');
    return [titulo(pregunta), ...numeros({ valor: d[campo], conPunto: config.decimales > 0, texto: 'Listo',
      mostrar: (v) => simbolo + (v ? v.replace(/^\d+/, (x) => Number(x).toLocaleString('en-US')) : '0'),
      listo: (v) => {
        d[campo] = v;
        if (campo === 'precio') {
          etiqueta.textContent = plata(aCentavos(v.startsWith('.') ? `0${v}` : v));
          etiqueta.hidden = false;
          pum(etiqueta);
        }
        ir(paso + 1);
      } })];
  }

  function pasoCantidad() {
    tecla = (t) => { if (/^[1-9]$/.test(t)) terminar(t); };
    return [titulo('¿Cuántos hay?'),
      h('div', { class: 'teclas' }, ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => h('button', { type: 'button', onclick: () => terminar(n) }, n))),
      h('button', { class: 'boton claro', type: 'button', onclick: () => {
        zona.replaceChildren(titulo('¿Cuántos hay?'), ...numeros({ valor: '', conPunto: false, mostrar: (v) => v || '0', listo: terminar, texto: 'Listo' }));
        zona.querySelector('h2').focus({ preventScroll: true });
      } }, 'Más de 9')];
  }

  async function terminar(n) {
    if (ocupado) return;
    ocupado = true;
    error.textContent = '';
    zona.classList.add('espera');
    const centavos = (v) => aCentavos(v.startsWith('.') ? `0${v}` : v);
    try {
      const p = await api('POST', '/productos', { uuid: d.uuid, nombre: d.nombre, costo: centavos(d.costo), precio: centavos(d.precio), cantidad: Number(n) });
      guardado = p;
      await subirFoto();
    } catch (e) { error.textContent = e.message; } finally { ocupado = false; zona.classList.remove('espera'); }
  }
  async function subirFoto() {
    if (foto) {
      try { await api('PUT', `/productos/${guardado.id}/foto`, await foto); }
      catch (e) {
        error.textContent = `El producto se guardó, pero la foto no. ${e.message}`;
        const b = h('button', { class: 'boton', type: 'button', onclick: () => enviar(b, error, subirFoto) }, 'Subir la foto otra vez');
        zona.replaceChildren(titulo('Falta la foto'), b, h('button', { class: 'enlace', type: 'button', onclick: () => hojaJuego.close() }, 'Dejarlo sin foto'));
        return;
      }
    }
    error.textContent = '';
    await cargarProductos().catch(() => {});
    final();
  }

  function final() {
    [...puntos.children].forEach((p) => p.classList.add('lleno'));
    atras.textContent = '×';
    atras.setAttribute('aria-label', 'Cerrar');
    vibrar([20, 40, 40]);
    pum(carta);
    carta.append(h('div', { class: 'chispas', 'aria-hidden': 'true' }, Array.from({ length: 10 }, () => icono(CORONA))));
    zona.replaceChildren(titulo('¡Carta completa!'),
      h('p', {}, productos.length === 1 ? 'Es la primera de la tienda.' : `La tienda ya tiene ${productos.length} cartas.`),
      h('button', { class: 'boton', type: 'button', onclick: () => { hojaJuego.close(); nuevoProducto(); } }, 'Hacer otra'),
      h('button', { class: 'enlace', type: 'button', onclick: () => hojaJuego.close() }, 'Ver inventario'));
    zona.querySelector('h2').focus({ preventScroll: true });
  }

  busqueda = '';
  filtro = 'todos';
  document.body.append(hojaJuego);
  hojaJuego.showModal();
  ir(0);
}

// ---------- movimientos ----------
async function verMovimientos() {
  const primeros = await api('GET', '/movimientos');
  const titulo = h('h1', {}, 'Movimientos');
  if (!primeros.length) return [titulo, h('div', { class: 'vacio tarjeta' }, h('p', {}, 'Aquí verás cada venta y cada entrada. Toca un producto del inventario para anotar la primera.')), !yo.dueno && pieSesion()].filter(Boolean);
  const caja = h('div', { class: 'dia-caja' });
  const mas = h('button', { class: 'boton', onclick: () => enviar(mas, error, async () => agregar(await api('GET', `/movimientos?antes=${ultimo}`))) }, 'Ver más');
  const error = h('p', { class: 'error', role: 'alert' });
  let ultimo, dia, ul;
  const NOMBRES = { venta: 'Venta', entrada: 'Entrada', perdida: 'Pérdida' };
  function agregar(lista) {
    for (const m of lista) {
      const f = new Date(m.creado_en);
      const deDia = f.toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' });
      if (deDia !== dia) {
        dia = deDia;
        caja.append(h('section', { class: 'tarjeta' }, h('h2', {}, f.toDateString() === new Date().toDateString() ? 'Hoy' : deDia[0].toUpperCase() + deDia.slice(1)), (ul = h('ul', { class: 'lista' }))));
      }
      const unidad = m.tipo === 'venta' ? m.precio : m.costo; // sin permiso de costos llega vacío
      ul.append(h('li', { class: m.anulado_en && 'anulado' },
        h('div', { class: 'mini' }, imagen(m.foto)),
        h('div', {}, h('strong', {}, m.nombre),
          h('span', { class: `chapa ${m.tipo}` }, `${NOMBRES[m.tipo]} de ${m.cantidad}`),
          h('small', { class: 'suave' }, `${f.toLocaleTimeString('es', { hour: 'numeric', minute: '2-digit' })}${puede('movimientos.todos') && m.usuario ? `, ${m.usuario}` : ''}`)),
        h('div', { class: 'der' },
          h('span', { class: `monto ${m.tipo === 'venta' ? 'gana' : m.tipo === 'perdida' ? 'pierde' : ''}` }, unidad === null ? '' : `${m.tipo === 'venta' ? '+' : '−'}${plata(m.cantidad * unidad)}`),
          m.anulado_en ? h('small', { class: 'suave' }, ' Anulado') : puede('movimientos.anular') && h('button', { class: 'enlace', 'aria-label': `Anular ${NOMBRES[m.tipo]} de ${m.nombre}`, onclick: (e) => {
            const b = e.currentTarget;
            if (b.dataset.seguro) return anular(m.id);
            b.dataset.seguro = '1';
            b.textContent = '¿Seguro?';
          } }, 'Anular'))));
    }
    ultimo = lista.at(-1)?.id;
    mas.hidden = lista.length < 50;
  }
  agregar(primeros);
  return [titulo, caja, error, mas, !yo.dueno && pieSesion()].filter(Boolean);
}

// ---------- ganancias ----------
const PERIODOS = { hoy: 'Hoy', semana: 'Semana', mes: 'Mes', todo: 'Todo' };
function inicioDe(p) {
  const f = new Date();
  f.setHours(0, 0, 0, 0);
  if (p === 'semana') f.setDate(f.getDate() - ((f.getDay() + 6) % 7)); // desde el lunes
  if (p === 'mes') f.setDate(1);
  return p === 'todo' ? 0 : f.getTime();
}

// Barra proporcional; la altura va por CSSOM porque la CSP no admite estilos en línea.
function barra(valor, max) {
  const i = h('i');
  i.style.height = `${max > 0 ? (Math.max(0, valor) / max) * 100 : 0}%`;
  return i;
}
// Tope redondo para el eje: 1, 2, 4 o 10 por una potencia de diez.
function topeEje(max) {
  if (max <= 0) return 10000;
  const base = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 4, 10].find((k) => k * base >= max) * base;
}
const plataCorta = (c) => new Intl.NumberFormat('en-US', { style: 'currency', currency: config.moneda, currencyDisplay: 'narrowSymbol',
  notation: c >= 1e6 ? 'compact' : 'standard', minimumFractionDigits: 0, maximumFractionDigits: c < 1000 ? 2 : 1 }).format(c / 100);

function graficaVentas(dias, fechas) {
  const max = topeEje(Math.max(...dias.map((d) => d.ventas)));
  const lectura = h('p', { class: 'lectura suave', 'aria-live': 'polite' });
  const nombreDia = (i) => (i === dias.length - 1 ? 'Hoy' : fechas[i].toLocaleDateString('es', { weekday: 'long', day: 'numeric' }));
  const texto = (i) => `${nombreDia(i)[0].toUpperCase()}${nombreDia(i).slice(1)}: vendiste ${plata(dias[i].ventas)}, ${dias[i].ganancia < 0 ? 'perdiste' : 'ganaste'} ${plata(Math.abs(dias[i].ganancia))}`;
  const botones = dias.map((d, i) => h('button', { type: 'button', 'aria-label': texto(i), onclick: () => elegir(i), onpointerenter: () => elegir(i), onfocus: () => elegir(i) }, barra(d.ventas, max)));
  function elegir(i) {
    botones.forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)));
    lectura.textContent = texto(i);
  }
  elegir(dias.length - 1);
  const guias = [0, 0.25, 0.5, 0.75, 1].map((k) => {
    const g = h('div', { class: 'guia', 'aria-hidden': 'true' }, h('span', {}, plataCorta(max * k)));
    g.style.bottom = `${k * 100}%`;
    return g;
  });
  return h('section', { class: 'tarjeta' }, h('h2', {}, 'Ventas de los últimos 7 días'), lectura,
    h('div', { class: 'grafica' }, guias, h('div', { class: 'columnas' }, botones)),
    h('div', { class: 'dias', 'aria-hidden': 'true' }, fechas.map((f, i) => h('span', {}, i === dias.length - 1 ? 'Hoy' : f.toLocaleDateString('es', { weekday: 'short' })))));
}

async function verGanancias() {
  // Siete días y el fin de hoy, a medianoche local aunque haya cambio de hora.
  const marcas = Array.from({ length: 8 }, (_, i) => { const f = new Date(); f.setHours(0, 0, 0, 0); f.setDate(f.getDate() - 6 + i); return f; });
  const r = await api('GET', `/resumen?desde=${inicioDe(periodo)}&dias=${marcas.map(Number).join(',')}`);
  const { periodo: t, inventario: inv, dias } = r;
  const cuando = { hoy: 'hoy', semana: 'esta semana', mes: 'este mes', todo: 'en total' }[periodo];
  const menos = (c) => `${c ? '−' : ''}${plata(c)}`;
  const kpi = (clase, dibujo, texto, valor, nota, campo) => {
    const max = Math.max(...dias.map((d) => d[campo]));
    return h('div', { class: `kpi ${clase}` }, icono(dibujo), h('dt', {}, texto), h('dd', {}, valor, h('br'), h('small', {}, nota)),
      h('div', { class: 'barritas', 'aria-hidden': 'true' }, dias.map((d) => barra(d[campo], max))));
  };
  const hora = new Date().getHours();
  const saludo = hora < 12 ? 'Buenos días' : hora < 19 ? 'Buenas tardes' : 'Buenas noches';
  const hoy = dias.at(-1);
  const posible = inv.venta - inv.costo;
  const partes = h('div', { class: 'partes', 'aria-hidden': 'true' });
  if (inv.venta > 0) {
    for (const v of posible > 0 ? [inv.costo, posible] : [1]) {
      const i = h('i');
      i.style.flex = `${v} 1 0`;
      partes.append(i);
    }
  }
  return [
    h('header', { class: 'saludo' }, h('h1', {}, `${saludo}, ${yo.nombre}`),
      h('p', { class: 'suave' }, hoy.unidades ? `Hoy llevas ${hoy.unidades} ${hoy.unidades === 1 ? 'producto vendido' : 'productos vendidos'}.` : 'Hoy todavía no hay ventas.')),
    h('section', { class: 'tarjeta' },
      h('div', { class: 'titulo' }, h('h2', {}, 'Resultados de la tienda'),
        h('div', { class: 'opciones', role: 'group', 'aria-label': 'Periodo' }, Object.entries(PERIODOS).map(([id, texto]) =>
          h('button', { 'aria-pressed': String(id === periodo), onclick: () => { periodo = id; abrir('ganancias'); } }, texto)))),
      h('dl', { class: 'kpis' },
        kpi('', ICONOS.ganancias, `${t.ganancia < 0 ? 'Perdiste' : 'Ganaste'} ${cuando}`, plata(Math.abs(t.ganancia)), 'ya sin el costo', 'ganancia'),
        kpi('c2', 'M6 8h12l1 12H5zM9 8V7a3 3 0 016 0v1', 'Ventas', plata(t.ventas), `costó ${plata(t.costo)}`, 'ventas'),
        kpi('c3', 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9', 'Vendidos', t.unidades.toLocaleString('es-US'), t.unidades === 1 ? 'producto' : 'productos', 'unidades'),
        kpi('c4', 'M12 4l9 16H3zM12 10v4M12 17h.01', 'Pérdidas', plata(t.perdidas), 'dañado o regalado', 'perdidas')),
      h('p', { class: 'nota suave' }, 'Las barritas muestran los últimos 7 días. La oscura es hoy.')),
    h('div', { class: 'pareja' },
      graficaVentas(dias, marcas.slice(0, 7)),
      h('section', { class: 'tarjeta' }, h('h2', {}, 'Tu inventario'),
        h('p', { class: 'lectura suave' }, 'Si lo vendes todo, recibes'), h('p', { class: 'grande' }, plata(inv.venta)), partes,
        h('dl', { class: 'leyenda' },
          h('div', { class: 'fila p1' }, h('dt', {}, 'Invertido'), h('dd', {}, plata(inv.costo))),
          h('div', { class: 'fila p2' }, h('dt', {}, posible < 0 ? 'Perderías' : 'Ganarías'), h('dd', {}, plata(Math.abs(posible)))),
          h('div', { class: 'fila' }, h('dt', {}, 'Unidades'), h('dd', {}, inv.unidades.toLocaleString('es-US')))))),
    h('section', { class: 'tarjeta' }, h('h2', {}, 'Lo que más te deja'),
        r.mejores.length
          ? h('ul', { class: 'lista' }, r.mejores.map((m) => h('li', {}, h('div', { class: 'mini' }, imagen(m.foto)),
            h('div', {}, h('strong', {}, m.nombre), h('small', { class: 'suave' }, `${m.unidades} ${m.unidades === 1 ? 'vendido' : 'vendidos'}`)),
            h('div', { class: 'der' }, m.ganancia < 0 ? menos(-m.ganancia) : plata(m.ganancia)))))
          : h('p', { class: 'suave' }, 'Cuando vendas algo, aquí verás qué productos te dejan más.')),
  ];
}

// ---------- finanzas: todo el dinero en un solo lugar ----------
const CATEGORIAS_GASTO = { alquiler: 'Alquiler', envios: 'Envíos', servicios: 'Servicios', otro: 'Otro' };
const ICONO_GASTO = 'M4 6h16v12H4zM4 10h16M8 15h3';

// La sección de socios es opcional: si el servidor aún no la tiene (o no hay permiso), simplemente no se muestra.
async function saldosSocios() {
  if (!puede('socios.ver')) return null;
  try {
    const r = await api('GET', '/socios/saldos');
    const lista = Array.isArray(r) ? r : Array.isArray(r?.saldos) ? r.saldos : Array.isArray(r?.socios) ? r.socios : null;
    if (!lista) return null;
    const filas = lista.map((s) => ({ nombre: s?.nombre ?? s?.socio, saldo: Number(s?.saldo ?? s?.monto) }))
      .filter((s) => typeof s.nombre === 'string' && Number.isFinite(s.saldo));
    return filas.length === lista.length ? filas : null;
  } catch { return null; }
}

async function verFinanzas() {
  const desde = inicioDe(periodo);
  const hoyFin = new Date(); hoyFin.setHours(0, 0, 0, 0); hoyFin.setDate(hoyFin.getDate() + 1);
  const [r, gastos, socios] = await Promise.all([
    api('GET', `/resumen?desde=${desde}&dias=${desde},${Math.max(desde, hoyFin.getTime())}`),
    puede('gastos.ver') ? api('GET', `/gastos?desde=${desde}`) : null,
    saldosSocios(),
  ]);
  const t = r.periodo;
  const cuando = { hoy: 'hoy', semana: 'esta semana', mes: 'este mes', todo: 'en total' }[periodo];
  const menos = (c) => `${c ? '−' : ''}${plata(c)}`;
  const kpi = (clase, dibujo, texto, valor, nota) =>
    h('div', { class: `kpi ${clase}` }, icono(dibujo), h('dt', {}, texto), h('dd', {}, valor, h('br'), h('small', {}, nota)));
  const neta = t.ganancia_neta ?? t.ganancia - (t.gastos ?? 0);
  const fechaCorta = (ms) => new Date(ms).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' });
  const vivos = gastos?.filter((g) => !g.anulado) ?? [];

  return [
    h('h1', {}, 'Finanzas'),
    h('section', { class: 'tarjeta' },
      h('div', { class: 'titulo' }, h('h2', {}, 'Resultado del negocio'),
        h('div', { class: 'opciones', role: 'group', 'aria-label': 'Periodo' }, Object.entries(PERIODOS).map(([id, texto]) =>
          h('button', { 'aria-pressed': String(id === periodo), onclick: () => { periodo = id; abrir('finanzas'); } }, texto)))),
      h('dl', { class: 'kpis' },
        kpi('', ICONOS.ganancias, `Ganancia neta ${cuando}`, h('span', { class: neta < 0 ? 'pierde' : '' }, neta < 0 ? menos(-neta) : plata(neta)), 'después de todo'),
        kpi('c2', 'M6 8h12l1 12H5zM9 8V7a3 3 0 016 0v1', 'Ventas', plata(t.ventas), `${t.unidades} ${t.unidades === 1 ? 'producto' : 'productos'}`),
        kpi('c3', ICONO_GASTO, 'Gastos generales', plata(t.gastos ?? 0), 'alquiler, envíos...'),
        kpi('c4', 'M12 4l9 16H3zM12 10v4M12 17h.01', 'Pérdidas', plata(t.perdidas), 'dañado o regalado'))),
    h('section', { class: 'tarjeta' }, h('h2', {}, 'Cómo se llega a la ganancia'),
      h('dl', { class: 'leyenda' },
        h('div', { class: 'fila' }, h('dt', {}, 'Ventas'), h('dd', {}, plata(t.ventas))),
        h('div', { class: 'fila' }, h('dt', {}, 'Costo de lo vendido'), h('dd', {}, menos(t.costo))),
        h('div', { class: 'fila' }, h('dt', {}, 'Pérdidas'), h('dd', {}, menos(t.perdidas))),
        h('div', { class: 'fila' }, h('dt', {}, 'Gastos generales'), h('dd', {}, menos(t.gastos ?? 0))),
        h('div', { class: 'fila' }, h('dt', {}, h('strong', {}, 'Ganancia neta')),
          h('dd', { class: neta < 0 ? 'pierde' : 'gana' }, neta < 0 ? menos(-neta) : plata(neta))))),
    gastos && h('section', { class: 'tarjeta' },
      h('div', { class: 'titulo' }, h('h2', {}, 'Gastos generales'),
        puede('gastos.gestionar') && h('button', { class: 'boton', onclick: nuevoGasto }, 'Anotar gasto')),
      vivos.length
        ? h('ul', { class: 'lista' }, vivos.map((g) => h('li', {}, h('div', { class: 'mini' }, icono(ICONO_GASTO)),
          h('div', {}, h('strong', {}, CATEGORIAS_GASTO[g.categoria] ?? g.categoria, g.nota && ` · ${g.nota}`),
            h('small', { class: 'suave' }, `${fechaCorta(g.fecha)}${g.creado_por ? ` · ${g.creado_por}` : ''}`)),
          h('div', { class: 'der' }, plata(g.monto)))))
        : h('p', { class: 'suave' }, `No hay gastos anotados ${cuando}.`)),
    socios && h('section', { class: 'tarjeta' }, h('h2', {}, 'Saldos de socios'),
      socios.length
        ? h('dl', { class: 'leyenda' }, socios.map((s) => h('div', { class: 'fila' }, h('dt', {}, s.nombre),
          h('dd', { class: s.saldo < 0 ? 'pierde' : '' }, s.saldo < 0 ? menos(-s.saldo) : plata(s.saldo)))))
        : h('p', { class: 'suave' }, 'Todavía no hay socios.')),
  ].filter(Boolean);
}

function nuevoGasto() {
  const id = uuid(); // el mismo en cada reintento, para no anotarlo dos veces
  const error = h('p', { class: 'error', role: 'alert' });
  const boton = h('button', { class: 'boton' }, 'Guardar gasto');
  const categoria = h('select', { required: true }, Object.entries(CATEGORIAS_GASTO).map(([v, t]) => h('option', { value: v }, t)));
  const monto = h('input', { required: true, inputmode: 'decimal', autocomplete: 'off', placeholder: '0' });
  const hoy = new Date();
  const fecha = h('input', { type: 'date', required: true,
    value: `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}` });
  const nota = h('input', { maxlength: 300, autocomplete: 'off', placeholder: 'Opcional' });
  const d = hoja('Anotar gasto', h('form', { onsubmit: (e) => {
    e.preventDefault();
    enviar(boton, error, async () => {
      const m = aCentavos(monto.value);
      if (!m) throw new Error('Revisa el monto.');
      const [a, mes, dia] = fecha.value.split('-').map(Number);
      const f = new Date(a, mes - 1, dia);
      if (!a || Number.isNaN(f.getTime())) throw new Error('Revisa la fecha.');
      // Si es hoy, guarda la hora actual; si es otro día, el mediodía de ese día.
      const esHoy = f.toDateString() === new Date().toDateString();
      if (!esHoy) f.setHours(12);
      await api('POST', '/gastos', { uuid: id, categoria: categoria.value, monto: m, nota: nota.value, fecha: esHoy ? Date.now() : f.getTime() });
      d.close();
      avisar(`Gasto anotado: ${plata(m)}`);
      await abrir('finanzas');
    });
  } },
    h('label', {}, 'Categoría', categoria), h('label', {}, 'Monto', monto), h('label', {}, 'Fecha', fecha), h('label', {}, 'Nota', nota),
    error, boton));
}

const pieSesion = () => h('div', { class: 'pie seccion' }, h('span', { class: 'suave' }, `Entraste como ${yo.nombre}`),
  yo.dueno && h('a', { class: 'enlace irse', href: admin ? '/' : '/admin' }, admin ? 'Volver a la tienda' : 'Administración'),
  h('button', { class: 'enlace', onclick: async () => { try { await api('POST', '/salir'); pantallaEntrar(); } catch (e) { avisar(e.message); } } }, 'Salir'));

// ---------- asistencia ----------
const RANGOS = { dia: 'Día', semana: 'Semana', quincena: 'Quincena', mes: 'Mes' };
let rango = 'dia';
let salto = 0; // 0 es hoy, esta semana, quincena o mes; -1 el anterior
function fechasDe(tipo, n) {
  const a = new Date();
  a.setHours(0, 0, 0, 0);
  if (tipo === 'quincena') { // del 1 al 15 y del 16 a fin de mes
    const q = a.getMonth() * 2 + (a.getDate() > 15 ? 1 : 0) + n;
    const inicioQ = (k) => new Date(a.getFullYear(), Math.floor(k / 2), k % 2 ? 16 : 1);
    return [inicioQ(q), inicioQ(q + 1)];
  }
  if (tipo === 'semana') a.setDate(a.getDate() - ((a.getDay() + 6) % 7) + 7 * n); // desde el lunes
  else if (tipo === 'mes') a.setMonth(a.getMonth() + n, 1);
  else a.setDate(a.getDate() + n);
  const b = new Date(a);
  if (tipo === 'mes') b.setMonth(b.getMonth() + 1);
  else b.setDate(b.getDate() + (tipo === 'semana' ? 7 : 1));
  return [a, b];
}
const mayuscula = (t) => t[0].toUpperCase() + t.slice(1);
function nombreRango(tipo, n, [a, b]) {
  if (n === 0) return { dia: 'Hoy', semana: 'Esta semana', quincena: 'Esta quincena', mes: 'Este mes' }[tipo];
  if (tipo === 'mes') return mayuscula(a.toLocaleDateString('es', { month: 'long', year: 'numeric' }));
  if (tipo === 'dia') return n === -1 ? 'Ayer' : mayuscula(a.toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' }));
  const ultimo = new Date(b);
  ultimo.setDate(ultimo.getDate() - 1);
  const corta = (f) => f.toLocaleDateString('es', { day: 'numeric', month: 'short' });
  return `${corta(a)} al ${corta(ultimo)}`;
}
const horaDe = (ms) => new Date(ms).toLocaleTimeString('es', { hour: 'numeric', minute: '2-digit' });
const diaDe = (ms) => mayuscula(new Date(ms).toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'short' }));
const duracion = (t, ahora) => (t.salida ?? (t.en_curso ? ahora : t.entrada)) - t.entrada; // una salida olvidada no suma
const enHoras = (ms) => {
  const m = Math.floor(ms / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
};
const sumar = (turnos, ahora) => turnos.reduce((n, t) => n + duracion(t, ahora), 0);
const contarDias = (turnos) => new Set(turnos.map((t) => new Date(t.entrada).toDateString())).size;
const enDias = (n) => `${n} ${n === 1 ? 'día' : 'días'}`;
const chapaTurno = (t) => (t.salida !== null ? null : h('span', { class: `chapa ${t.en_curso ? '' : 'perdida'}` }, t.en_curso ? 'Trabajando' : 'Falta la salida'));
const horasTurno = (t) => (t.salida !== null ? `${horaDe(t.entrada)} a ${horaDe(t.salida)}` : `Entró ${horaDe(t.entrada)}`);

// ----- turnos programados y pago por hora -----
const DIAS = [['Lunes', 1], ['Martes', 2], ['Miércoles', 3], ['Jueves', 4], ['Viernes', 5], ['Sábado', 6], ['Domingo', 0]];
const TOLERANCIA = 10; // minutos antes de contar como tarde
const medianoche = (ms) => new Date(ms).setHours(0, 0, 0, 0);
const enMinuto = (dia, m) => new Date(dia).setHours(0, m, 0, 0);
const horaMinuto = (m) => horaDe(enMinuto(Date.now(), m));
const largo = ([entra, sale]) => (sale > entra ? sale - entra : sale + 1440 - entra); // si termina antes de empezar, cruza la medianoche
// undefined: sin horario para esa fecha. null: le toca descansar.
const turnoDe = (g, dia) => g?.condiciones.findLast((c) => c.desde <= dia)?.semana[new Date(dia).getDay()];
function tardanza(g, t, turnos) {
  const dia = medianoche(t.entrada);
  const toca = turnoDe(g, dia);
  if (!toca || turnos.some((o) => o.entrada < t.entrada && medianoche(o.entrada) === dia)) return null;
  const minutos = Math.floor((t.entrada - enMinuto(dia, toca[0])) / 60000);
  return minutos > TOLERANCIA ? h('span', { class: 'chapa pocos' }, `Tarde ${enHoras(minutos * 60000)}`) : null;
}
function sinMarcar(g, dia, ahora) {
  const toca = turnoDe(g, dia);
  if (toca === undefined || !g.condiciones.findLast((c) => c.desde <= dia).semana.some(Boolean)) return 'Sin marcar';
  if (toca === null) return 'Descansa';
  const entra = enMinuto(dia, toca[0]);
  if (ahora >= entra + largo(toca) * 60000) return 'No vino';
  return ahora > entra + TOLERANCIA * 60000 ? `No ha llegado, entraba ${horaMinuto(toca[0])}` : `Entra ${horaMinuto(toca[0])}`;
}
const sumarPago = (turnos) => (turnos.some((t) => t.pago != null) ? turnos.reduce((n, t) => n + (t.pago ?? 0), 0) : null);
const minutosSemana = (semana) => semana.reduce((n, d) => n + (d ? largo(d) : 0), 0);

function hojaCondiciones(gente) {
  const d = hoja('Turnos y pago por hora',
    h('p', { class: 'suave' }, 'Toca a cada persona para poner sus días, sus horas y cuánto gana.'),
    h('ul', { class: 'filas condiciones' }, gente.filter((g) => g.activo).map((g) => {
      const c = g.condiciones.at(-1);
      const dias = c?.semana.filter(Boolean).length;
      return h('li', {}, h('button', { type: 'button', onclick: () => { d.close(); hojaCondicion(g); } },
        h('span', { class: `inicial ${c ? '' : 'ausente'}`, 'aria-hidden': 'true' }, g.nombre[0].toUpperCase()),
        h('span', {}, h('strong', {}, g.nombre), h('small', { class: 'suave' }, !c ? 'Falta configurar'
          : `${c.pago_hora ? `${plata(c.pago_hora)} por hora` : 'Sin pago'}, ${dias ? `${enDias(dias)} por semana` : 'sin horario'}`)),
        h('span', { class: 'flecha', 'aria-hidden': 'true' }, '›')));
    })));
}

// Un día con su interruptor y sus horas. "toca" lo deja prendido; "propuesta" son las horas que salen escritas.
function filaDia(texto, toca, propuesta, anteriores, alCambiar) {
  const aHora = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const aMinutos = (v) => { const [a, b] = v.split(':').map(Number); return a * 60 + b; };
  const previas = [...anteriores];
  const entra = h('input', { type: 'time', 'aria-label': `${texto}: entra`, value: aHora(propuesta?.[0] ?? 540), oninput: alCambiar });
  const sale = h('input', { type: 'time', 'aria-label': `${texto}: sale`, value: aHora(propuesta?.[1] ?? 1020), oninput: alCambiar });
  const horas = h('div', { class: 'dos', hidden: !toca }, entra, sale);
  const activo = h('input', { type: 'checkbox', role: 'switch', checked: !!toca, onchange: () => {
    // Un día nuevo copia las horas del anterior que trabaja, para no escribirlas cada vez.
    const previo = previas.findLast((f) => f.activo.checked);
    if (activo.checked && !propuesta && previo) { entra.value = previo.entra.value; sale.value = previo.sale.value; }
    horas.hidden = !activo.checked;
    alCambiar();
  } });
  // [entra, sale] en minutos, o null si no están bien.
  const leer = () => (!entra.value || !sale.value || entra.value === sale.value ? null : [aMinutos(entra.value), aMinutos(sale.value)]);
  return { activo, entra, sale, leer, el: h('div', { class: 'dia-turno' }, h('label', { class: 'permiso' }, h('span', {}, texto), activo), horas) };
}

// Carga de una vez los días que alguien ya trabajó, quincena por quincena.
function hojaPasadas(gente) {
  const personas = gente.filter((g) => g.activo);
  const error = h('p', { class: 'error', role: 'alert' });
  const boton = h('button', { class: 'boton' }, 'Guardar horas');
  const quien = h('select', { required: true, onchange: () => cargar() }, personas.map((g) => h('option', { value: g.id }, g.nombre)));
  const cual = h('select', { onchange: () => cargar() }, Array.from({ length: 12 }, (_, i) => {
    const [a, b] = fechasDe('quincena', -i);
    return h('option', { value: -i }, `Del ${a.getDate()} al ${new Date(b - 43200000).getDate()} de ${a.toLocaleDateString('es', { month: 'long', year: 'numeric' })}`);
  }));
  const caja = h('div', {});
  const cuenta = h('p', { class: 'nota suave', role: 'status' });
  let filas = [];
  let pedido = 0;
  const marcadas = () => filas.filter((f) => f.activo.checked);
  function calcular() {
    const minutos = marcadas().reduce((n, f) => n + (f.leer() ? largo(f.leer()) : 0), 0);
    cuenta.textContent = minutos ? `${enDias(marcadas().length)}, ${enHoras(minutos * 60000)} en total.` : '';
    boton.disabled = !marcadas().length;
  }
  async function cargar() {
    const mio = ++pedido;
    error.textContent = '';
    filas = [];
    calcular();
    caja.replaceChildren(h('p', { class: 'suave' }, 'Cargando…'));
    const g = personas.find((p) => p.id === Number(quien.value));
    const [a, b] = fechasDe('quincena', Number(cual.value));
    let turnos;
    try {
      ({ turnos } = await api('GET', `/asistencia?desde=${+a}&hasta=${+b}`));
    } catch (e) { if (mio === pedido) { caja.replaceChildren(); error.textContent = e.message; } return; }
    if (mio !== pedido) return;
    const partes = [];
    for (const f = new Date(a); f < b && f <= new Date(); f.setDate(f.getDate() + 1)) {
      const dia = +f;
      const texto = mayuscula(f.toLocaleDateString('es', { weekday: 'long', day: 'numeric' }));
      const ya = turnos.filter((t) => t.usuario_id === g.id && medianoche(t.entrada) === dia);
      if (ya.length) { // lo que ya está anotado se corrige aparte, aquí no se duplica
        partes.push(h('div', { class: 'dia-turno ya' }, h('span', {}, texto), h('small', { class: 'suave' }, ya.map(horasTurno).join(', '))));
        continue;
      }
      // Las horas de su turno de ese día; si es anterior al primero que se configuró, usa ese.
      const propuesta = turnoDe(g, dia) ?? g.condiciones[0]?.semana[f.getDay()];
      const fila = { dia, texto, propuesta, ...filaDia(texto, null, propuesta, filas, () => calcular()) };
      filas.push(fila);
      partes.push(fila.el);
    }
    const conTurno = filas.filter((f) => f.propuesta);
    caja.replaceChildren(
      ...(conTurno.length ? [h('button', { type: 'button', class: 'enlace', onclick: () => {
        for (const f of conTurno) if (!f.activo.checked) f.activo.click();
      } }, 'Marcar todos los días de su turno')] : []),
      h('fieldset', {}, h('legend', {}, 'Días que trabajó'), h('div', {}, partes)));
    calcular();
  }
  const d = hoja('Agregar horas pasadas', h('form', { onsubmit: (e) => {
    e.preventDefault();
    enviar(boton, error, async () => {
      const turnos = marcadas().map((f) => {
        const horas = f.leer();
        if (!horas) throw new Error(`Revisa las horas del ${f.texto.toLowerCase()}.`);
        const entrada = enMinuto(f.dia, horas[0]);
        const salida = enMinuto(f.dia, horas[0] + largo(horas));
        if (salida > Date.now()) throw new Error(`El ${f.texto.toLowerCase()} todavía no termina. Déjalo sin marcar.`);
        return { entrada, salida };
      });
      await api('POST', '/asistencia/turnos/varios', { usuario_id: Number(quien.value), turnos });
      d.close();
      avisar(`${turnos.length === 1 ? 'Turno agregado' : `${turnos.length} turnos agregados`}: ${quien.selectedOptions[0].textContent}`);
      rango = 'quincena';
      salto = Number(cual.value);
      await abrir('asistencia');
    });
  } }, h('label', {}, 'Quién', quien), h('label', {}, 'Quincena', cual), caja, cuenta, error, boton));
  cargar();
}

function hojaCondicion(g) {
  const c = g.condiciones.at(-1);
  const error = h('p', { class: 'error', role: 'alert' });
  const boton = h('button', { class: 'boton' }, 'Guardar');
  const pago = h('input', { inputmode: 'decimal', autocomplete: 'off', placeholder: '0', value: c?.pago_hora ? aTexto(c.pago_hora) : '', oninput: () => calcular() });
  const hoy = medianoche(Date.now());
  const aFecha = (ms) => { const f = new Date(ms); return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`; };
  const desde = h('input', { type: 'date', required: true, max: aFecha(hoy), value: aFecha(hoy) });
  const cuenta = h('p', { class: 'nota suave', role: 'status' });
  const filas = [];
  for (const [texto, n] of DIAS) filas.push({ n, ...filaDia(texto, c?.semana[n], c?.semana[n], filas, () => calcular()) });
  function leerSemana() {
    const semana = Array(7).fill(null);
    for (const f of filas) {
      if (!f.activo.checked) continue;
      if (!f.leer()) return null;
      semana[f.n] = f.leer();
    }
    return semana;
  }
  function calcular() {
    const semana = leerSemana();
    const minutos = semana ? minutosSemana(semana) : 0;
    const p = aCentavos(pago.value);
    cuenta.textContent = minutos ? `Con este turno: ${enHoras(minutos * 60000)} por semana${p ? `, ${plata(Math.round((minutos * p) / 60))}` : ''}.` : '';
  }
  calcular();
  const d = hoja(g.nombre, h('form', { onsubmit: (e) => {
    e.preventDefault();
    enviar(boton, error, async () => {
      const semana = leerSemana();
      if (!semana) throw new Error('Revisa las horas: la entrada y la salida no pueden ser iguales ni quedar vacías.');
      const p = pago.value.trim() ? aCentavos(pago.value) : null;
      if (pago.value.trim() && !p) throw new Error('Revisa cuánto gana por hora.');
      const [a, mes, dia] = desde.value.split('-').map(Number);
      await api('PUT', `/asistencia/condiciones/${g.id}`, { desde: new Date(a, mes - 1, dia).getTime(), pago_hora: p, semana });
      d.close();
      avisar(`Guardado: ${g.nombre}`);
      await abrir('asistencia');
    });
  } },
    h('label', {}, 'Gana por hora', pago),
    h('fieldset', {}, h('legend', {}, 'Días que trabaja'), h('div', {}, filas.map((f) => f.el))),
    cuenta,
    c && h('label', {}, 'Aplica desde', desde, h('small', { class: 'suave' }, 'Lo trabajado antes de esta fecha se paga como estaba.')),
    error, boton));
}

const listaTurnos = (turnos, ahora, corregir, g) => h('ul', { class: 'lista turnos' }, turnos.toReversed().map((t) => h('li', {},
  h('div', {}, h('strong', {}, diaDe(t.entrada)), h('small', { class: 'suave' }, horasTurno(t)),
    t.anotado_por && h('small', { class: 'suave' }, `Anotado por ${t.anotado_por}`), chapaTurno(t), tardanza(g, t, turnos)),
  h('div', { class: 'der' }, t.salida !== null || t.en_curso ? enHoras(duracion(t, ahora)) : '',
    t.pago ? h('small', { class: 'suave' }, plata(t.pago)) : null,
    corregir && h('button', { type: 'button', class: 'enlace', 'aria-label': `Corregir el turno del ${diaDe(t.entrada)}`, onclick: () => corregir(t) }, 'Corregir')))));

// Dibuja el QR y lo renueva solo mientras esté a la vista.
function pantallaQr() {
  const img = h('img', { alt: 'Código QR para marcar asistencia', width: 320, height: 320 });
  const nota = h('p', { class: 'suave', role: 'status' }, 'Cargando el código…');
  img.hidden = true;
  let candado, enlace;
  async function renovar() {
    try {
      const { svg } = await api('GET', `/asistencia/qr?origen=${encodeURIComponent(location.origin)}`);
      if (enlace) URL.revokeObjectURL(enlace);
      img.src = enlace = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      img.hidden = false;
      nota.textContent = 'El código cambia solo cada pocos segundos.';
      // Que la pantalla de la tienda no se apague.
      if (!candado || candado.released) candado = await navigator.wakeLock?.request('screen').catch(() => null);
    } catch (e) {
      img.hidden = true; // uno vencido solo confundiría
      nota.textContent = e.message;
    }
    setTimeout(() => {
      if (img.isConnected) return renovar();
      if (enlace) URL.revokeObjectURL(enlace);
      candado?.release().catch(() => {});
    }, 8000);
  }
  renovar();
  return h('div', { class: 'qr' }, h('p', {}, 'Escanéalo con tu celular al llegar y al irte.'), img, nota);
}

let lectorQr;
const cargarLector = () => (lectorQr ??= new Promise((bien, mal) => {
  document.head.append(h('script', { src: '/jsqr.js', onload: () => bien(window.jsQR), onerror: () => { lectorQr = null; mal(new Error('No se pudo abrir el lector. Prueba otra vez.')); } }));
}));
const codigoDe = (texto) => texto.match(/#qr=([\w-]{22})$/)?.[1];

function escanearQr(tipo) {
  let flujo = null;
  const error = h('p', { class: 'error', role: 'alert' });
  const video = h('video', { autoplay: true, muted: true, playsinline: true, 'aria-hidden': 'true' });
  video.muted = true;
  const zona = h('div', {}, h('div', { class: 'visor' }, video, h('div', { class: 'cuadro' }), h('p', { class: 'pista' }, 'Apunta al QR de la tienda')));
  const d = hoja(`Marcar ${tipo}`, zona, error);
  d.classList.add('camara');
  d.addEventListener('close', () => flujo?.getTracks().forEach((t) => t.stop()));
  const lienzo = h('canvas');
  const ctx = lienzo.getContext('2d', { willReadFrequently: true });
  let malo; // un código rechazado no se manda otra vez

  async function leer(jsQR) {
    if (!d.open) return;
    if (video.videoWidth) {
      const k = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      lienzo.width = Math.round(video.videoWidth * k);
      lienzo.height = Math.round(video.videoHeight * k);
      ctx.drawImage(video, 0, 0, lienzo.width, lienzo.height);
      const r = jsQR(ctx.getImageData(0, 0, lienzo.width, lienzo.height).data, lienzo.width, lienzo.height, { inversionAttempts: 'dontInvert' });
      const codigo = r && codigoDe(r.data);
      if (r?.data && !codigo) error.textContent = 'Ese no es el QR de la tienda.';
      if (codigo && codigo !== malo) {
        error.textContent = '';
        try {
          await marcar(tipo, null, codigo);
          return d.close();
        } catch (e) { malo = codigo; error.textContent = e.message; }
      }
    }
    setTimeout(() => leer(jsQR), 150);
  }
  (async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('sin camara');
      flujo = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
      if (!d.open) return flujo.getTracks().forEach((t) => t.stop());
      video.srcObject = flujo;
    } catch {
      return zona.replaceChildren(h('div', { class: 'vacio' }, icono(ICONOS.camara),
        h('p', {}, 'No se pudo usar la cámara aquí. Dale permiso, o abre la cámara normal del celular, apunta al QR y toca el enlace.')));
    }
    try { leer(await cargarLector()); } catch (e) { error.textContent = e.message; }
  })();
}

// Quien escanea con la cámara normal llega con el código en la dirección. Se quita de ahí apenas se lee.
let codigoPendiente;
function tomarCodigo() {
  codigoPendiente = codigoDe(location.hash) ?? codigoPendiente;
  if (location.hash.startsWith('#qr=')) history.replaceState(null, '', location.pathname);
}
async function inicio() {
  if (admin) return abrir('resumen');
  if (!codigoPendiente) return abrir('inventario');
  const codigo = codigoPendiente;
  codigoPendiente = null;
  await abrir('asistencia');
  if (yo.dueno || soloQr()) return;
  try {
    const [a, b] = fechasDe('dia', 0);
    const { mio, ahora } = await api('GET', `/asistencia?desde=${+a}&hasta=${+b}`);
    // Escanear dos veces seguidas al llegar no debe marcar la salida.
    if (mio && ahora - mio.entrada < 5 * 60000) return avisar(`Tu entrada ya está marcada: ${horaDe(mio.entrada)}`);
    await marcar(mio ? 'salida' : 'entrada', null, codigo);
  } catch (e) { avisar(e.message); }
}
tomarCodigo();
addEventListener('hashchange', () => { tomarCodigo(); if (codigoPendiente && raiz.querySelector('main')) inicio(); });

async function verAsistencia() {
  if (soloQr()) return [h('section', { class: 'tarjeta' }, h('h1', {}, 'Marca tu asistencia'), pantallaQr()), pieSesion()];
  const todos = puede('asistencia.todos');
  if (!todos && rango === 'dia') rango = 'semana';
  const fechas = fechasDe(rango, salto);
  const { ahora, gente, turnos, mio } = await api('GET', `/asistencia?desde=${+fechas[0]}&hasta=${+fechas[1]}`);
  const mover = (tipo, n) => { rango = tipo; salto = n; abrir('asistencia'); };
  const boton = h('button', { class: 'boton', onclick: () => escanearQr(mio ? 'salida' : 'entrada') }, mio ? 'Marcar salida' : 'Marcar entrada');
  const toca = !todos && turnoDe(gente[0], medianoche(ahora));
  const miTurno = !yo.dueno && h('section', { class: 'tarjeta marcar' }, h('h2', {}, mio ? 'Estás trabajando' : 'Tu turno'),
    h('p', { class: 'suave' }, mio ? `Entraste a las ${horaDe(mio.entrada)}. Llevas ${enHoras(ahora - mio.entrada)}.` : 'Al llegar, escanea el QR de la tienda. La hora se anota sola.'),
    toca && h('p', {}, `Hoy te toca de ${horaMinuto(toca[0])} a ${horaMinuto(toca[1])}.`), boton);
  const controles = h('section', { class: 'tarjeta' },
    h('div', { class: 'opciones', role: 'group', 'aria-label': 'Periodo' }, Object.entries(RANGOS).filter(([id]) => todos || id !== 'dia').map(([id, texto]) =>
      h('button', { type: 'button', 'aria-pressed': String(id === rango), onclick: () => mover(id, 0) }, texto))),
    h('div', { class: 'fechas' },
      h('button', { type: 'button', 'aria-label': 'Anterior', onclick: () => mover(rango, salto - 1) }, '‹'),
      h('h2', {}, nombreRango(rango, salto, fechas)),
      h('button', { type: 'button', 'aria-label': 'Siguiente', disabled: salto >= 0, onclick: () => mover(rango, salto + 1) }, '›')));
  const verQr = puede('asistencia.qr') && h('button', { class: 'boton claro', onclick: () => hoja('Marca tu asistencia', pantallaQr()) }, 'Mostrar el QR de la tienda');
  const partes = [h('h1', {}, 'Asistencia'), miTurno, verQr,
    puede('pagos.gestionar') && gente.some((g) => g.activo) && h('button', { class: 'boton claro', onclick: () => hojaCondiciones(gente) }, 'Turnos y pago por hora'),
    todos && gente.some((g) => g.activo) && h('button', { class: 'boton claro', onclick: () => hojaPasadas(gente) }, 'Agregar horas pasadas'), controles];

  if (!todos) {
    partes.push(h('section', { class: 'tarjeta' }, turnos.length
      ? [h('p', { class: 'suave' }, `${enDias(contarDias(turnos))}, ${enHoras(sumar(turnos, ahora))} en total`), listaTurnos(turnos, ahora, null, gente[0])]
      : h('p', { class: 'suave' }, 'No hay turnos en estas fechas.')));
  } else if (!gente.length) {
    partes.push(h('div', { class: 'vacio tarjeta' }, h('p', {}, salto ? 'No hay turnos en estas fechas.' : 'Todavía no tienes colaboradores. Crea un usuario para cada uno y aquí llevas su asistencia.'),
      yo.dueno && !salto && h('button', { class: 'boton', onclick: () => abrir('equipo') }, 'Ir a Equipo')));
  } else {
    const vinieron = new Set(turnos.map((t) => t.usuario_id)).size;
    const trabajando = turnos.filter((t) => t.en_curso).length;
    const total = sumarPago(turnos);
    partes.push(
      h('p', { class: 'suave' }, `${vinieron} de ${gente.length} con asistencia${trabajando ? `, ${trabajando} trabajando ahora` : ''}`),
      total !== null && h('section', { class: 'tarjeta total-pago' }, h('span', {}, 'Total a pagar'), h('strong', { class: 'grande' }, plata(total))),
      h('ul', { class: 'tarjeta filas' }, gente.map((g) => {
        const suyos = turnos.filter((t) => t.usuario_id === g.id);
        const pendiente = suyos.find((t) => t.salida === null && !t.en_curso) ?? suyos.find((t) => t.en_curso);
        const detalle = !suyos.length ? (rango === 'dia' && g.activo ? sinMarcar(g, +fechas[0], ahora) : 'Sin marcar') : rango === 'dia' ? suyos.map(horasTurno).join(', ') : enDias(contarDias(suyos));
        return h('li', {}, h('button', { onclick: () => hojaAsistencia(g, suyos, ahora, fechas) },
          h('span', { class: `inicial ${suyos.length ? '' : 'ausente'}`, 'aria-hidden': 'true' }, g.nombre[0].toUpperCase()),
          h('span', {}, h('strong', {}, g.nombre), h('small', { class: 'suave' }, detalle), h('span', { class: 'chapas' }, pendiente && chapaTurno(pendiente), rango === 'dia' && suyos.map((t) => tardanza(g, t, suyos)))),
          h('span', { class: 'horas' }, h('span', {}, suyos.length ? enHoras(sumar(suyos, ahora)) : '', sumarPago(suyos) !== null && h('small', { class: 'gana' }, plata(sumarPago(suyos)))), h('span', { class: 'flecha', 'aria-hidden': 'true' }, ' ›'))));
      })));
  }
  return [...partes, !yo.dueno && pieSesion()].filter(Boolean);
}

async function marcar(tipo, persona, codigo) {
  await api('POST', '/asistencia/marcar', { tipo, codigo, usuario_id: persona?.id });
  avisar(`${tipo === 'entrada' ? 'Entrada' : 'Salida'} marcada${persona ? `: ${persona.nombre}` : ''}`);
  await abrir('asistencia');
}

function hojaAsistencia(persona, turnos, ahora, [desde, hasta]) {
  const error = h('p', { class: 'error', role: 'alert' });
  const actual = persona.id !== yo.id && ahora >= +desde && ahora < +hasta; // lo propio va con el QR
  const tipo = turnos.some((t) => t.en_curso) ? 'salida' : 'entrada';
  const boton = h('button', { type: 'button', class: 'boton', onclick: () => enviar(boton, error, async () => { await marcar(tipo, persona); d.close(); }) }, `Marcar ${tipo} ahora`);
  const editar = (t) => { d.close(); hojaTurno(persona, t, desde); };
  const d = hoja(persona.nombre,
    turnos.length
      ? h('div', {}, h('p', { class: 'suave' }, `${enDias(contarDias(turnos))}, ${enHoras(sumar(turnos, ahora))} en total${sumarPago(turnos) !== null ? `. A pagar: ${plata(sumarPago(turnos))}` : ''}`), listaTurnos(turnos, ahora, editar, persona))
      : h('p', { class: 'suave' }, 'No hay turnos en estas fechas.'),
    error,
    persona.activo && h('div', { class: 'acciones' }, actual && boton,
      h('button', { type: 'button', class: 'boton claro', onclick: () => editar(null) }, 'Agregar turno a mano')));
}

function hojaTurno(persona, turno, dia) {
  // El campo trabaja en minutos y hora local; si no lo tocan, se manda la hora exacta que ya tenía.
  const aCampo = (ms) => { const f = new Date(ms); return new Date(ms - f.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  const campo = (ms, obligatorio, propuesto = '') => h('input', { type: 'datetime-local', required: obligatorio, value: ms ? aCampo(ms) : propuesto });
  const leer = (el, antes) => (!el.value ? null : antes && el.value === aCampo(antes) ? antes : new Date(el.value).getTime());
  const error = h('p', { class: 'error', role: 'alert' });
  const boton = h('button', { class: 'boton' }, turno ? 'Guardar cambios' : 'Agregar turno');
  const entrada = campo(turno?.entrada, true, `${aCampo(+dia).slice(0, 10)}T09:00`);
  const salida = campo(turno?.salida, false);
  const d = hoja(turno ? `Corregir: ${persona.nombre}` : `Turno de ${persona.nombre}`, h('form', { onsubmit: (e) => {
    e.preventDefault();
    enviar(boton, error, async () => {
      const datos = { usuario_id: persona.id, entrada: leer(entrada, turno?.entrada), salida: leer(salida, turno?.salida) };
      await (turno ? api('PUT', `/asistencia/turnos/${turno.id}`, datos) : api('POST', '/asistencia/turnos', datos));
      d.close();
      avisar(turno ? 'Turno corregido' : 'Turno agregado');
      await abrir('asistencia');
    });
  } },
    h('label', {}, 'Entrada', entrada),
    h('label', {}, 'Salida', salida, h('small', { class: 'suave' }, 'Déjala vacía si todavía no ha salido.')),
    error, boton),
    turno && delicado('Eliminar turno', 'Toca otra vez para eliminar', error, async () => {
      await api('DELETE', `/asistencia/turnos/${turno.id}`);
      d.close();
      avisar('Turno eliminado');
      await abrir('asistencia');
    }));
}

// ---------- socios: saldos y movimientos ----------
let parteSocios = 'saldos';
const TIPOS_SOCIO = { aporte: 'Aporte', retiro: 'Retiro', gasto: 'Gasto', ajuste: 'Ajuste' };
// Retiro resta; el ajuste ya trae su signo; aporte y gasto suman a favor del socio.
const efectoSocio = (m) => (m.tipo === 'retiro' ? -m.monto : m.monto);
const conSigno = (c) => `${c < 0 ? '−' : '+'}${plata(Math.abs(c))}`;
async function verSocios() {
  const [saldos, primeros] = await Promise.all([api('GET', '/socios/saldos'), api('GET', '/socios/movimientos')]);
  const caja = h('div', { class: 'dia-caja' });
  const botones = Object.entries({ saldos: 'Saldos', movimientos: 'Movimientos' }).map(([id, texto]) =>
    h('button', { type: 'button', onclick: () => { parteSocios = id; pintar(); } }, texto));
  const gestiona = puede('socios.gestionar');
  const error = h('p', { class: 'error', role: 'alert' });
  const lista = h('ul', { class: 'lista sin-foto' });
  let ultimo;
  const mas = h('button', { class: 'boton claro', onclick: () => enviar(mas, error, async () => agregar(await api('GET', `/socios/movimientos?antes=${ultimo}`))) }, 'Ver más');
  function agregar(filas) {
    lista.append(...filas.map((m) => h('li', { class: m.anulado_en && 'anulado' },
      h('div', {}, h('strong', {}, m.socio),
        h('span', { class: 'chapa' }, TIPOS_SOCIO[m.tipo] ?? m.tipo),
        h('small', { class: 'suave' }, new Date(m.fecha).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' })),
        m.nota && h('small', { class: 'suave' }, m.nota)),
      h('div', { class: 'der' },
        h('span', { class: `monto ${efectoSocio(m) < 0 ? 'pierde' : 'gana'}` }, conSigno(efectoSocio(m))),
        m.anulado_en ? h('small', { class: 'suave' }, ' Anulado')
          : m.gasto_id || m.inversion_id ? h('small', { class: 'suave' }, m.gasto_id ? 'Viene de Gastos' : 'Viene de Tienda')
            : gestiona && h('button', { class: 'enlace', type: 'button', 'aria-label': `Anular ${TIPOS_SOCIO[m.tipo]} de ${m.socio}`, onclick: (e) => {
              const b = e.currentTarget;
              if (!b.dataset.seguro) { b.dataset.seguro = '1'; b.textContent = '¿Seguro?'; return; }
              enviar(b, error, async () => { await api('POST', `/socios/movimientos/${m.id}/anular`); avisar('Movimiento anulado'); await abrir('socios'); });
            } }, 'Anular')))));
    ultimo = filas.at(-1)?.id;
    mas.hidden = filas.length < 50;
  }
  agregar(primeros);
  function pintar() {
    botones.forEach((b, i) => b.setAttribute('aria-pressed', String(['saldos', 'movimientos'][i] === parteSocios)));
    if (parteSocios === 'saldos') {
      return caja.replaceChildren(saldos.length
        ? h('div', { class: 'dia-caja' }, saldos.map((s) => h('section', { class: 'tarjeta' }, h('h2', {}, s.nombre),
          h('dl', { class: 'leyenda' }, h('div', { class: 'fila' }, h('dt', {}, 'Saldo neto'),
            h('dd', { class: s.saldo < 0 ? 'pierde' : 'gana' }, `${s.saldo < 0 ? '−' : ''}${plata(Math.abs(s.saldo))}`))))))
        : h('div', { class: 'vacio tarjeta' }, h('p', {}, 'Todavía no hay socios.')));
    }
    caja.replaceChildren(
      gestiona && saldos.length && h('button', { class: 'boton', onclick: () => hojaMovimientoSocio(saldos) }, 'Nuevo movimiento'),
      primeros.length ? h('section', { class: 'tarjeta' }, lista, mas) : h('div', { class: 'vacio tarjeta' }, h('p', {}, 'Aquí verás cada aporte, retiro, gasto y ajuste de los socios.')),
      error);
  }
  pintar();
  return [h('h1', {}, 'Socios'), h('div', { class: 'opciones', role: 'group', 'aria-label': 'Sección' }, botones), caja, !yo.dueno && pieSesion()].filter(Boolean);
}

function hojaMovimientoSocio(socios) {
  const id = uuid(); // si la señal falla y se reintenta, no se anota dos veces
  const error = h('p', { class: 'error', role: 'alert' });
  const boton = h('button', { class: 'boton' }, 'Guardar');
  const socio = h('select', { required: true }, socios.map((s) => h('option', { value: s.id }, s.nombre)));
  const tipo = h('select', { required: true, onchange: () => { sentidoCampo.hidden = tipo.value !== 'ajuste'; } },
    Object.entries(TIPOS_SOCIO).map(([v, t]) => h('option', { value: v }, t)));
  const sentido = h('select', {}, h('option', { value: '1' }, 'A favor del socio'), h('option', { value: '-1' }, 'En contra del socio'));
  const sentidoCampo = h('label', { hidden: true }, 'El ajuste es', sentido);
  const monto = h('input', { required: true, inputmode: 'decimal', autocomplete: 'off', placeholder: '0' });
  const nota = h('input', { maxlength: 500, autocomplete: 'off', placeholder: 'Opcional' });
  const d = hoja('Nuevo movimiento', h('form', { onsubmit: (e) => {
    e.preventDefault();
    enviar(boton, error, async () => {
      const c = aCentavos(monto.value);
      if (!c) throw new Error('Revisa el monto.');
      await api('POST', '/socios/movimientos', { uuid: id, socio_id: Number(socio.value), tipo: tipo.value,
        monto: tipo.value === 'ajuste' ? c * Number(sentido.value) : c, nota: nota.value });
      d.close();
      avisar('Movimiento guardado');
      parteSocios = 'movimientos';
      await abrir('socios');
    });
  } }, h('label', {}, 'Socio', socio), h('label', {}, 'Tipo', tipo), sentidoCampo, h('label', {}, 'Monto', monto), h('label', {}, 'Nota', nota), error, boton));
}

// ---------- equipo: usuarios y roles ----------
let parteEquipo = 'usuarios';
async function verEquipo() {
  const [usuarios, { catalogo, roles }] = await Promise.all([api('GET', '/usuarios'), api('GET', '/roles')]);
  const caja = h('div', { class: 'dia-caja' });
  const botones = Object.entries({ usuarios: 'Usuarios', roles: 'Roles y permisos' }).map(([id, texto]) =>
    h('button', { type: 'button', onclick: () => { parteEquipo = id; pintar(); } }, texto));
  const flecha = () => h('span', { class: 'flecha', 'aria-hidden': 'true' }, '›');
  function pintar() {
    botones.forEach((b, i) => b.setAttribute('aria-pressed', String(['usuarios', 'roles'][i] === parteEquipo)));
    caja.replaceChildren(...(parteEquipo === 'usuarios' ? [
      h('p', { class: 'suave' }, 'Cada persona entra con su nombre y su contraseña. Su rol decide qué puede hacer.'),
      h('ul', { class: 'tarjeta filas' }, usuarios.map((u) => h('li', {}, h('button', { onclick: () => hojaUsuario(u, roles) },
        h('span', { class: 'inicial', 'aria-hidden': 'true' }, u.nombre[0].toUpperCase()),
        h('span', {}, h('strong', {}, u.nombre, u.id === yo.id && ' (tú)'), h('small', { class: 'suave' }, u.rol)), flecha())))),
      h('button', { class: 'boton', onclick: () => hojaUsuario(null, roles) }, 'Crear usuario'),
    ] : [
      h('p', { class: 'suave' }, 'Crea un rol, por ejemplo Cajero, y elige qué puede hacer. Los cambios aplican al momento.'),
      h('ul', { class: 'tarjeta filas' }, roles.map((r) => {
        const gente = `${r.usuarios} ${r.usuarios === 1 ? 'usuario' : 'usuarios'}`;
        const datos = [h('span', { class: 'inicial rol', 'aria-hidden': 'true' }, icono(r.dueno ? CORONA : 'M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z')),
          h('span', {}, h('strong', {}, r.nombre), h('small', { class: 'suave' }, r.dueno ? `Puede hacer todo, siempre. ${gente}` : `${r.permisos.length} de ${catalogo.length} permisos. ${gente}`))];
        return h('li', {}, r.dueno ? h('div', { class: 'fijo' }, datos) : h('button', { onclick: () => hojaRol(r, catalogo) }, datos, flecha()));
      })),
      h('button', { class: 'boton', onclick: () => hojaRol(null, catalogo) }, 'Crear rol'),
    ]));
  }
  pintar();
  return [h('h1', {}, 'Equipo'), h('div', { class: 'opciones', role: 'group', 'aria-label': 'Sección' }, botones), caja, pieSesion()];
}

// Botón que pide un segundo toque antes de hacer algo delicado.
function delicado(texto, seguro, error, tarea) {
  const b = h('button', { class: 'enlace pierde', type: 'button', onclick: () => {
    if (b.dataset.seguro) return enviar(b, error, tarea);
    b.dataset.seguro = '1';
    b.textContent = seguro;
  } }, texto);
  return h('div', { class: 'pie' }, b);
}

function hojaUsuario(u, roles) {
  const soyYo = u?.id === yo.id;
  const error = h('p', { class: 'error', role: 'alert' });
  const boton = h('button', { class: 'boton' }, u ? 'Guardar cambios' : 'Crear usuario');
  const nombre = h('input', { required: true, maxlength: 50, autocomplete: 'off', autocapitalize: 'none' });
  const clave = h('input', { required: !u, minlength: 10, maxlength: 200, autocomplete: 'new-password', autocapitalize: 'none', spellcheck: 'false' });
  const elegido = u?.rol_id ?? roles.find((r) => !r.dueno)?.id;
  const rol = h('select', { required: true, disabled: soyYo }, roles.map((r) => h('option', { value: r.id, selected: r.id === elegido }, r.nombre)));
  const d = hoja(u ? u.nombre : 'Crear usuario', h('form', { onsubmit: (e) => {
    e.preventDefault();
    enviar(boton, error, async () => {
      const datos = { nombre: nombre.value, clave: clave.value, rol_id: Number(rol.value) };
      await (u ? api('PUT', `/usuarios/${u.id}`, datos) : api('POST', '/usuarios', datos));
      d.close();
      if (soyYo && datos.clave) { pantallaEntrar(); return avisar('Contraseña cambiada. Entra de nuevo.'); }
      avisar(u ? 'Cambios guardados' : `${datos.nombre.trim()} ya puede entrar`);
      await abrir('equipo');
    });
  } },
    !u && h('label', {}, 'Nombre para entrar', nombre),
    h('label', {}, 'Rol', rol, soyYo && h('small', { class: 'suave' }, 'No puedes cambiar tu propio rol.')),
    h('label', {}, u ? 'Contraseña nueva' : 'Contraseña', clave,
      h('small', { class: 'suave' }, u ? 'Déjala vacía para no cambiarla.' : '10 letras o más. Una frase corta sirve.')),
    error, boton),
    u && !soyYo && delicado('Quitar acceso', 'Toca otra vez para quitar el acceso', error, async () => {
      await api('DELETE', `/usuarios/${u.id}`);
      d.close();
      avisar(`${u.nombre} ya no puede entrar`);
      await abrir('equipo');
    }));
}

function hojaRol(rol, catalogo) {
  const error = h('p', { class: 'error', role: 'alert' });
  const boton = h('button', { class: 'boton' }, rol ? 'Guardar cambios' : 'Crear rol');
  const nombre = h('input', { required: true, maxlength: 50, autocomplete: 'off', value: rol?.nombre ?? '', placeholder: 'Cajero' });
  const cajas = new Map(catalogo.map((p) => [p.id, h('input', { type: 'checkbox', role: 'switch', checked: rol?.permisos.includes(p.id), onchange: () => cambio(p) })]));
  // Prender uno prende los que necesita; apagar uno apaga los que dependen de él.
  function cambio(p) {
    if (cajas.get(p.id).checked) p.incluye?.forEach((x) => { cajas.get(x).checked = true; });
    else catalogo.filter((x) => x.incluye?.includes(p.id)).forEach((x) => { cajas.get(x.id).checked = false; });
  }
  const grupos = [...new Set(catalogo.map((p) => p.grupo))];
  const d = hoja(rol ? 'Editar rol' : 'Crear rol', h('form', { onsubmit: (e) => {
    e.preventDefault();
    enviar(boton, error, async () => {
      const datos = { nombre: nombre.value, permisos: catalogo.filter((p) => cajas.get(p.id).checked).map((p) => p.id) };
      await (rol ? api('PUT', `/roles/${rol.id}`, datos) : api('POST', '/roles', datos));
      d.close();
      avisar(rol ? 'Rol guardado' : `Rol creado: ${datos.nombre.trim()}`);
      await abrir('equipo');
    });
  } },
    h('label', {}, 'Nombre del rol', nombre),
    grupos.map((g) => h('fieldset', {}, h('legend', {}, g), catalogo.filter((p) => p.grupo === g).map((p) =>
      h('label', { class: 'permiso' }, h('span', {}, p.nombre, p.nota && h('small', { class: 'suave' }, p.nota)), cajas.get(p.id))))),
    error, boton),
    rol && delicado('Eliminar rol', 'Toca otra vez para eliminar', error, async () => {
      await api('DELETE', `/roles/${rol.id}`);
      d.close();
      avisar(`Rol eliminado: ${rol.nombre}`);
      await abrir('equipo');
    }));
}

// ---------- arranque ----------
// Si otra persona vendió algo, al volver a la app se ve lo último.
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !raiz.querySelector('main')) return;
  revisarPermisos();
  if (['inventario', 'asistencia'].includes(vista) && raiz.querySelector('main') && !document.querySelector('dialog')) refrescar().catch(() => {});
});
async function arrancar() {
  try {
    config = await api('GET', '/config');
    yo = await api('GET', '/yo');
    await inicio();
  } catch (e) {
    if (!raiz.querySelector('.entrar')) {
      raiz.replaceChildren(h('div', { class: 'vacio' }, h('p', {}, e.message), h('button', { class: 'boton', onclick: arrancar }, 'Reintentar')));
    }
  }
}
if (/^\/admin\/?$/.test(location.pathname)) {
  document.title = 'Anime King: administración';
  admin = (await import('/admin.js')).default({ h, icono, ICONOS, api, hoja, enviar, avisar, plata, aCentavos, aTexto, uuid, imagen, abrir, anular, inicioDe, PERIODOS, CATEGORIAS_GASTO, mayuscula, horaDe });
}
arrancar();
