// Secciones de /admin. Las herramientas vienen de app.js para no repetirlas.
export default function crearAdmin({ h, icono, ICONOS, api, hoja, enviar, avisar, plata, aCentavos, aTexto, uuid, imagen, abrir, anular, inicioDe, PERIODOS, CATEGORIAS_GASTO, mayuscula, horaDe }) {
  let periodo = 'mes';
  const DIBUJO = {
    ventas: 'M6 8h12l1 12H5zM9 8V7a3 3 0 016 0v1',
    gastos: 'M4 6h16v12H4zM4 10h16M8 15h3',
    tienda: 'M4 10v10h16V10M3 10l2-6h14l2 6zM10 20v-6h4v6',
    cierres: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 017 0v3M12 14.5v2',
  };
  const vivos = (lista) => lista.filter((x) => !x.anulado_en);
  const sumar = (lista, campo = 'monto') => lista.reduce((n, x) => n + x[campo], 0);
  const signo = (c) => (c < 0 ? `−${plata(-c)}` : plata(c));
  const fechaCorta = (ms) => new Date(ms).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' });
  const fechaHora = (ms) => `${new Date(ms).toLocaleDateString('es', { day: 'numeric', month: 'short' })}, ${horaDe(ms)}`;
  const inicioHoy = () => new Date().setHours(0, 0, 0, 0);
  const cuando = () => ({ hoy: 'hoy', semana: 'esta semana', mes: 'este mes', todo: 'en total' }[periodo]);

  const selector = (seccion) => h('div', { class: 'opciones', role: 'group', 'aria-label': 'Periodo' }, Object.entries(PERIODOS).map(([id, texto]) =>
    h('button', { type: 'button', 'aria-pressed': String(id === periodo), onclick: () => { periodo = id; abrir(seccion); } }, texto)));
  const kpi = (clase, dibujo, texto, valor, nota) => h('div', { class: `kpi ${clase}` }, icono(dibujo), h('dt', {}, texto), h('dd', {}, valor, h('br'), h('small', {}, nota)));
  const fila = (texto, valor, clase = '') => h('div', { class: 'fila' }, h('dt', {}, texto), h('dd', { class: clase }, valor));
  const vacio = (texto) => h('p', { class: 'suave' }, texto);

  // Anular pide un segundo toque; nada se borra, queda tachado en el historial.
  const botonAnular = (nombre, tarea) => h('button', { type: 'button', class: 'enlace', 'aria-label': `Anular ${nombre}`, onclick: async (e) => {
    const b = e.currentTarget;
    if (!b.dataset.seguro) { b.dataset.seguro = '1'; b.textContent = '¿Seguro?'; return; }
    b.disabled = true;
    try { await tarea(); } catch (x) { b.disabled = false; avisar(x.message); }
  } }, 'Anular');
  const anularEn = (ruta, seccion) => async () => { await api('POST', `${ruta}/anular`); avisar('Anulado'); await abrir(seccion); };

  // ----- formularios -----
  const campoMonto = (valor = '') => h('input', { required: true, inputmode: 'decimal', autocomplete: 'off', placeholder: '0', value: valor });
  function campoFecha() {
    const f = new Date();
    const hoy = `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
    const el = h('input', { type: 'date', required: true, max: hoy, value: hoy });
    // Hoy guarda la hora actual; otro día, su mediodía.
    return { el, leer: () => {
      if (el.value === hoy) return Date.now();
      const [a, m, d] = el.value.split('-').map(Number);
      if (!a) throw new Error('Revisa la fecha.');
      return new Date(a, m - 1, d, 12).getTime();
    } };
  }
  function leerMonto(el) {
    const m = aCentavos(el.value);
    if (!m) throw new Error('Revisa el monto.');
    return m;
  }
  const campoSocio = (socios) => h('select', {}, h('option', { value: '' }, 'La tienda'), socios.map((s) => h('option', { value: s.id }, s.nombre)));
  function formulario(titulo, texto, campos, seccion, guardar, listo) {
    const error = h('p', { class: 'error', role: 'alert' });
    const boton = h('button', { class: 'boton' }, texto);
    const d = hoja(titulo, h('form', { onsubmit: (e) => {
      e.preventDefault();
      enviar(boton, error, async () => { await guardar(); d.close(); avisar(listo); await abrir(seccion); });
    } }, campos, error, boton));
  }

  function nuevoGasto(socios) {
    const id = uuid();
    const categoria = h('select', { required: true }, Object.entries(CATEGORIAS_GASTO).map(([v, t]) => h('option', { value: v }, t)));
    const monto = campoMonto(), f = campoFecha(), quien = campoSocio(socios);
    const nota = h('input', { maxlength: 300, autocomplete: 'off', placeholder: 'Opcional' });
    formulario('Anotar gasto', 'Guardar gasto', [
      h('label', {}, 'Categoría', categoria), h('label', {}, 'Monto', monto), h('label', {}, 'Fecha', f.el), h('label', {}, 'Nota', nota),
      h('label', {}, '¿Quién lo pagó?', quien, h('small', { class: 'suave' }, 'Si lo pagó un socio de su bolsillo, sale también en Tienda, a su nombre.')),
    ], 'gastos', () => api('POST', '/gastos', { uuid: id, categoria: categoria.value, monto: leerMonto(monto), fecha: f.leer(), nota: nota.value,
      ...(quien.value && { socio_id: Number(quien.value) }) }), 'Gasto anotado');
  }
  function nuevoCosto() {
    const id = uuid();
    const concepto = h('input', { required: true, maxlength: 120, autocomplete: 'off', value: 'Compra de la tienda' });
    const monto = campoMonto(), f = campoFecha();
    formulario('Costo de la tienda', 'Guardar costo', [
      h('label', {}, '¿Cuánto costó?', monto), h('label', {}, '¿Qué fue?', concepto), h('label', {}, 'Fecha', f.el),
      h('p', { class: 'nota suave' }, 'Lo que puso cada socio se anota aparte, en “Anotar lo que puso un socio”.'),
    ], 'tienda', () => api('POST', '/admin/inversiones', { uuid: id, concepto: concepto.value, monto: leerMonto(monto), fecha: f.leer() }), 'Costo anotado');
  }
  function nuevoSocio() {
    const nombre = h('input', { required: true, maxlength: 50, autocomplete: 'off' });
    formulario('Agregar socio', 'Agregar', [h('label', {}, 'Nombre', nombre)], 'tienda', () => api('POST', '/socios', { nombre: nombre.value }), 'Socio agregado');
  }
  function nuevoAporte(socios) {
    const id = uuid();
    const quien = h('select', { required: true }, socios.map((s) => h('option', { value: s.id }, s.nombre)));
    const monto = campoMonto(), f = campoFecha();
    const porque = h('input', { required: true, maxlength: 300, autocomplete: 'off', placeholder: 'Su parte de la tienda, vitrinas, letrero' });
    formulario('Lo que puso un socio', 'Guardar', [
      h('label', {}, '¿Quién?', quien), h('label', {}, '¿Cuánto puso?', monto), h('label', {}, '¿Por qué?', porque), h('label', {}, 'Fecha', f.el),
    ], 'tienda', () => {
      if (!porque.value.trim()) throw new Error('Escribe por qué lo puso.');
      return api('POST', '/socios/movimientos', { uuid: id, socio_id: Number(quien.value), tipo: 'aporte', monto: leerMonto(monto), fecha: f.leer(), nota: porque.value });
    }, 'Guardado');
  }

  function nuevaDeuda() {
    const id = uuid();
    const quien = h('input', { required: true, maxlength: 50, autocomplete: 'off', placeholder: 'Nombre' });
    const notaSocio = h('small', { class: 'suave' }, 'Si es un socio, escribe su nombre igual que en la lista.');
    const porque = h('input', { required: true, maxlength: 120, autocomplete: 'off', placeholder: 'Lo que puso al inicio' });
    const monto = campoMonto(), f = campoFecha();
    formulario('Agregar deuda', 'Guardar deuda', [
      h('label', {}, '¿A quién se le debe?', quien, notaSocio), h('label', {}, '¿Cuánto?', monto), h('label', {}, '¿Por qué?', porque), h('label', {}, 'Fecha', f.el),
    ], 'tienda', () => api('POST', '/admin/deudas', { uuid: id, a_quien: quien.value, concepto: porque.value, monto: leerMonto(monto), fecha: f.leer() }), 'Deuda anotada');
  }
  function pagarDeuda(d, socios) {
    const id = uuid();
    const monto = campoMonto(), f = campoFecha(), quien = campoSocio(socios);
    formulario(`Pagar a ${d.a_quien}`, 'Guardar pago', [
      h('p', { class: 'suave' }, `Se le deben ${plata(d.falta)}.`),
      h('label', {}, '¿Cuánto se pagó?', monto), h('label', {}, 'Fecha', f.el),
      h('label', {}, '¿Quién pagó?', quien, h('small', { class: 'suave' }, 'Si pagó un socio de su bolsillo, se suma a lo que ha puesto.')),
    ], 'tienda', () => api('POST', '/admin/pagos', { uuid: id, deuda_id: d.id, monto: leerMonto(monto), fecha: f.leer(), ...(quien.value && { de_socio: Number(quien.value) }) }), 'Pago anotado');
  }

  // Lo que alguien ha puesto, contando lo que le pagó a otro socio o lo que otro le devolvió.
  const puso = (s) => s.aportes + s.ajustes_a_favor - s.ajustes_en_contra;

  // ----- secciones -----
  const leerCierres = () => api('GET', `/admin/cierres?inicio=${inicioHoy()}`);
  const cuadre = (dif) => (dif === 0 ? 'Cuadra' : dif > 0 ? `Sobran ${plata(dif)}` : `Faltan ${plata(-dif)}`);

  async function verResumen() {
    const [r, todo, inversiones, saldos, cierres] = await Promise.all([
      api('GET', `/resumen?desde=${inicioDe(periodo)}`), api('GET', '/resumen?desde=0'), api('GET', '/admin/inversiones'), api('GET', '/socios/saldos'), leerCierres()]);
    const t = r.periodo;
    const costo = sumar(vivos(inversiones));
    const ganado = todo.periodo.ganancia_neta;
    const parte = costo ? Math.min(100, Math.max(0, (ganado / costo) * 100)) : 0;
    const relleno = h('i');
    relleno.style.width = `${parte}%`;
    const pendiente = cierres.abierto;
    return [
      h('h1', {}, 'Administración'),
      h('section', { class: 'tarjeta' }, h('div', { class: 'titulo' }, h('h2', {}, 'Cómo va el negocio'), selector('resumen')),
        h('dl', { class: 'kpis' },
          kpi('', ICONOS.ganancias, `${t.ganancia_neta < 0 ? 'Pérdida' : 'Ganancia'} neta ${cuando()}`, signo(t.ganancia_neta), 'después de costos y gastos'),
          kpi('c2', DIBUJO.ventas, 'Ventas', plata(t.ventas), `${t.unidades} ${t.unidades === 1 ? 'producto' : 'productos'}`),
          kpi('c3', DIBUJO.gastos, 'Gastos', plata(t.gastos), 'alquiler, envíos...'),
          kpi('c4', DIBUJO.tienda, 'Inventario', plata(r.inventario.costo), 'lo que te costó'))),
      h('div', { class: 'pareja' },
        h('section', { class: 'tarjeta' }, h('h2', {}, 'Lo que costó la tienda'), h('p', { class: 'grande' }, plata(costo)),
          costo ? h('div', { class: 'avance', role: 'img', 'aria-label': `Recuperado ${Math.round(parte)}%` }, relleno) : null,
          costo ? h('p', { class: 'suave' }, ganado >= costo ? 'Ya la recuperaste completa con las ganancias.'
            : `Con las ganancias has recuperado ${plata(Math.max(0, ganado))}. Faltan ${plata(costo - Math.max(0, ganado))}.`)
            : vacio('Anota en Tienda lo que costó.')),
        h('section', { class: 'tarjeta' }, h('h2', {}, 'Cuánto puso cada uno'), saldos.length
          ? h('dl', { class: 'leyenda' }, saldos.map((s) => fila(s.nombre, signo(puso(s)))))
          : vacio('Agrega a los socios en Tienda.'))),
      h('section', { class: 'tarjeta' }, h('h2', {}, 'Caja por cerrar'),
        h('p', { class: 'suave' }, `${plata(pendiente.ventas)} en ventas desde ${fechaHora(pendiente.desde)}.`),
        h('button', { class: 'enlace', onclick: () => abrir('cierres') }, 'Ir a Cierres')),
    ];
  }

  async function verVentas() {
    const desde = inicioDe(periodo);
    const r = await api('GET', `/admin/ventas?desde=${desde}`);
    const lista = h('ul', { class: 'lista' });
    const error = h('p', { class: 'error', role: 'alert' });
    let ultimo;
    const mas = h('button', { class: 'boton claro', onclick: () => enviar(mas, error, async () => agregar((await api('GET', `/admin/ventas?desde=${desde}&antes=${ultimo}`)).lista)) }, 'Ver más');
    function agregar(ventas) {
      lista.append(...ventas.map((v) => h('li', { class: v.anulado_en && 'anulado' }, h('div', { class: 'mini' }, imagen(v.foto)),
        h('div', {}, h('strong', {}, `${v.cantidad} × ${v.nombre}`), h('small', { class: 'suave' }, `${fechaHora(v.creado_en)}${v.usuario ? `, ${v.usuario}` : ''}`)),
        h('div', { class: 'der' }, h('span', { class: 'monto' }, plata(v.cantidad * v.precio)),
          v.anulado_en ? h('small', { class: 'suave' }, ' Anulada') : botonAnular(`venta de ${v.nombre}`, () => anular(v.id))))));
      ultimo = ventas.at(-1)?.id;
      mas.hidden = ventas.length < 50;
    }
    agregar(r.lista);
    return [h('h1', {}, 'Ventas'), h('section', { class: 'tarjeta' }, selector('ventas'), h('dl', { class: 'leyenda cuentas' },
      fila('Vendido', plata(r.total.ventas)), fila('Ganancia de esas ventas', signo(r.total.ganancia)), fila('Productos vendidos', String(r.total.unidades)))),
    r.vendedores.length > 1 && h('section', { class: 'tarjeta' }, h('h2', {}, 'Quién vendió'), h('dl', { class: 'leyenda' }, r.vendedores.map((v) => fila(v.nombre, plata(v.ventas))))),
    h('section', { class: 'tarjeta' }, h('h2', {}, 'Detalle'), r.lista.length ? lista : vacio(`No hay ventas ${cuando()}.`), error, mas)];
  }

  async function verGastos() {
    const [gastos, socios] = await Promise.all([api('GET', `/gastos?desde=${inicioDe(periodo)}`), api('GET', '/socios')]);
    const validos = vivos(gastos);
    const porTipo = Object.entries(CATEGORIAS_GASTO).map(([id, texto]) => [texto, sumar(validos.filter((g) => g.categoria === id))]).filter(([, m]) => m);
    return [h('h1', {}, 'Gastos'), h('button', { class: 'boton', onclick: () => nuevoGasto(socios) }, 'Anotar gasto'),
      h('section', { class: 'tarjeta' }, selector('gastos'), h('p', { class: 'grande total' }, plata(sumar(validos))),
        h('dl', { class: 'leyenda' }, porTipo.map(([texto, m]) => fila(texto, plata(m))))),
      h('section', { class: 'tarjeta' }, h('h2', {}, 'Detalle'), gastos.length ? h('ul', { class: 'lista sin-foto' }, gastos.map((g) => h('li', { class: g.anulado && 'anulado' },
        h('div', {}, h('strong', {}, g.nota || CATEGORIAS_GASTO[g.categoria]),
          h('small', { class: 'suave' }, `${CATEGORIAS_GASTO[g.categoria]}, ${fechaCorta(g.fecha)}`), g.pagado_por && h('span', { class: 'chapa' }, `Lo pagó ${g.pagado_por}`)),
        h('div', { class: 'der' }, h('span', { class: 'monto' }, plata(g.monto)),
          g.anulado ? h('small', { class: 'suave' }, 'Anulado') : botonAnular('gasto', anularEn(`/gastos/${g.id}`, 'gastos')))))) : vacio(`No hay gastos anotados ${cuando()}.`))];
  }

  async function verTienda() {
    const [costos, saldos, movimientos, cuentas] = await Promise.all([
      api('GET', '/admin/inversiones'), api('GET', '/socios/saldos'), api('GET', '/socios/movimientos'), api('GET', '/admin/cuentas')]);
    const deudas = vivos(cuentas.deudas);
    const pagosDe = (d) => vivos(cuentas.pagos).filter((p) => p.deuda_id === d.id);
    const costo = sumar(vivos(costos)), puesto = saldos.reduce((n, s) => n + puso(s), 0);
    const parte = costo ? Math.min(100, (puesto / costo) * 100) : 0;
    const relleno = h('i');
    relleno.style.width = `${parte}%`;
    const NOMBRES = { aporte: 'Puso', retiro: 'Sacó', gasto: 'Pagó un gasto', ajuste: 'Ajuste' };
    const lista = h('ul', { class: 'lista sin-foto' });
    const error = h('p', { class: 'error', role: 'alert' });
    let ultimo;
    const mas = h('button', { class: 'boton claro', onclick: () => enviar(mas, error, async () => agregar(await api('GET', `/socios/movimientos?antes=${ultimo}`))) }, 'Ver más');
    function agregar(filas) {
      lista.append(...filas.map((m) => h('li', { class: m.anulado_en && 'anulado' },
        h('div', {}, h('strong', {}, m.socio), m.nota && h('span', {}, m.nota), h('small', { class: 'suave' }, `${m.pago_id && m.tipo === 'ajuste' ? (m.monto > 0 ? 'Pagó' : 'Recibió') : NOMBRES[m.tipo]}, ${fechaCorta(m.fecha)}`)),
        h('div', { class: 'der' }, h('span', { class: `monto ${m.tipo === 'retiro' ? 'pierde' : ''}` }, m.tipo === 'retiro' ? `−${plata(m.monto)}` : signo(m.monto)),
          m.anulado_en ? h('small', { class: 'suave' }, 'Anulado')
            : m.gasto_id || m.inversion_id ? h('small', { class: 'suave' }, m.gasto_id ? 'Viene de Gastos' : 'Viene del costo')
              : botonAnular(`lo de ${m.socio}`, anularEn(m.pago_id ? `/admin/pagos/${m.pago_id}` : `/socios/movimientos/${m.id}`, 'tienda'))))));
      ultimo = filas.at(-1)?.id;
      mas.hidden = filas.length < 50;
    }
    agregar(movimientos);
    return [h('h1', {}, 'Tienda'),
      h('section', { class: 'tarjeta' }, h('p', { class: 'suave' }, 'Lo que costó la tienda'), h('p', { class: 'grande' }, plata(costo)),
        costo ? h('div', { class: 'avance', role: 'img', 'aria-label': `Puesto ${Math.round(parte)}%` }, relleno) : null,
        costo ? h('p', { class: 'suave' }, `Entre todos han puesto ${plata(puesto)}. ${puesto < costo ? `Faltan ${plata(costo - puesto)}.` : puesto > costo ? `Son ${plata(puesto - costo)} más de lo que costó.` : 'Está completo.'}`) : null,
        costos.length ? h('ul', { class: 'lista sin-foto' }, costos.map((i) => h('li', { class: i.anulado_en && 'anulado' },
          h('div', {}, h('strong', {}, i.concepto), h('small', { class: 'suave' }, fechaCorta(i.fecha)), i.pagado_por && h('span', { class: 'chapa' }, `Lo pagó ${i.pagado_por}`)),
          h('div', { class: 'der' }, h('span', { class: 'monto' }, plata(i.monto)),
            i.anulado_en ? h('small', { class: 'suave' }, 'Anulado') : botonAnular(i.concepto, anularEn(`/admin/inversiones/${i.id}`, 'tienda')))))) : null,
        h('button', { class: `boton ${costo ? 'claro' : ''}`, onclick: nuevoCosto }, costo ? 'Agregar otro costo' : 'Poner lo que costó')),
      h('section', { class: 'tarjeta' }, h('h2', {}, 'Cuánto ha puesto cada socio'),
        saldos.length ? h('dl', { class: 'leyenda' }, saldos.map((s) => fila(s.nombre, signo(puso(s))))) : vacio('Agrega a cada persona que ha puesto dinero.'),
        h('div', { class: 'acciones' }, saldos.length ? h('button', { class: 'boton', onclick: () => nuevoAporte(saldos) }, 'Anotar lo que puso un socio') : null,
          h('button', { class: `boton ${saldos.length ? 'claro' : ''}`, onclick: nuevoSocio }, 'Agregar socio'))),
      h('section', { class: 'tarjeta' }, h('div', { class: 'titulo' }, h('h2', {}, 'Lo que se debe'), deudas.length ? h('strong', {}, plata(cuentas.por_pagar)) : null),
        deudas.length ? deudas.map((d) => h('div', { class: 'deuda' },
          h('div', { class: 'titulo' }, h('strong', {}, `A ${d.a_quien}`), h('span', { class: `chapa ${d.falta ? 'perdida' : ''}` }, d.falta ? `Faltan ${plata(d.falta)} de ${plata(d.monto)}` : 'Pagada')),
          d.concepto ? h('p', { class: 'suave' }, d.concepto) : null,
          h('ul', { class: 'lista sin-foto' }, pagosDe(d).map((p) => h('li', {}, h('div', {}, `Pagó ${p.de ?? 'la tienda'}`, h('small', { class: 'suave' }, fechaCorta(p.fecha))),
            h('div', { class: 'der' }, h('span', { class: 'monto' }, plata(p.monto)), botonAnular('pago', anularEn(`/admin/pagos/${p.id}`, 'tienda')))))),
          d.falta ? h('button', { class: 'boton', onclick: () => pagarDeuda(d, saldos) }, `Anotar pago a ${d.a_quien}`) : null,
          !d.pagado && !d.inversion_id ? botonAnular(`deuda a ${d.a_quien}`, anularEn(`/admin/deudas/${d.id}`, 'tienda')) : null))
          : vacio('Anota aquí si le deben a alguien. Cada pago baja la deuda.'),
        h('button', { class: 'boton claro', onclick: nuevaDeuda }, deudas.length ? 'Agregar otra deuda' : 'Agregar deuda')),
      movimientos.length ? h('section', { class: 'tarjeta' }, h('h2', {}, 'Qué puso cada uno y por qué'), lista, error, mas) : null];
  }

  function nuevoCierre(abierto, fondoAnterior) {
    const id = uuid();
    const inicio = inicioHoy();
    let c = abierto;
    const campo = (valor = '') => h('input', { inputmode: 'decimal', autocomplete: 'off', placeholder: '0', value: valor, oninput: () => pintar() });
    const fondo = campo(fondoAnterior ? aTexto(fondoAnterior) : ''), efectivo = campo(), tarjeta = campo(), transferencia = campo(), salidas = campo();
    const nota = h('input', { maxlength: 300, autocomplete: 'off', placeholder: 'Opcional' });
    const vendido = h('p', { class: 'suave' });
    const resultado = h('div', { class: 'cuadre', role: 'status' });
    const leer = (el) => (el.value.trim() ? aCentavos(el.value) : 0);
    const datos = () => ({ fondo: leer(fondo), efectivo: leer(efectivo), tarjeta: leer(tarjeta), transferencia: leer(transferencia), salidas: leer(salidas) });
    function pintar() {
      vendido.textContent = `Desde ${fechaHora(c.desde)} el sistema tiene ${plata(c.ventas)} en ventas.`;
      const d = datos();
      if (Object.values(d).includes(null)) return resultado.replaceChildren(h('strong', { class: 'pierde' }, 'Revisa los montos.'));
      const recibido = d.efectivo - d.fondo + d.salidas + d.tarjeta + d.transferencia;
      const dif = recibido - c.ventas;
      resultado.replaceChildren(h('span', {}, `Recibido: ${signo(recibido)}. Vendido: ${plata(c.ventas)}.`), h('strong', { class: dif < 0 ? 'pierde' : 'gana' }, cuadre(dif)));
    }
    pintar();
    formulario('Cerrar caja', 'Guardar cierre', [vendido,
      h('label', {}, 'Con cuánto empezó la caja', fondo), h('label', {}, 'Efectivo que hay ahora', efectivo, h('small', { class: 'suave' }, 'Cuéntalo todo, con lo que había al empezar.')),
      h('label', {}, 'Tarjeta', tarjeta), h('label', {}, 'Transferencias (Yappy, banco)', transferencia),
      h('label', {}, 'Se sacó de la caja', salidas, h('small', { class: 'suave' }, 'Para pagar algo o guardarlo. Si fue un gasto, anótalo también en Gastos.')),
      h('label', {}, 'Nota', nota), resultado], 'cierres', async () => {
      const d = datos();
      if (Object.values(d).includes(null)) throw new Error('Revisa los montos.');
      try {
        await api('POST', '/admin/cierres', { uuid: id, inicio, desde: c.desde, ventas: c.ventas, ...d, nota: nota.value });
      } catch (e) {
        // Si entró una venta mientras contaba, se actualiza el total y puede revisar.
        try { c = (await leerCierres()).abierto; pintar(); } catch { /* se queda el total anterior */ }
        throw e;
      }
    }, 'Caja cerrada');
  }

  async function verCierres() {
    const { abierto, ultimo, lista } = await leerCierres();
    const anterior = lista.find((c) => c.id === ultimo);
    return [h('h1', {}, 'Cierres de caja'),
      h('section', { class: 'tarjeta' }, h('p', { class: 'suave' }, `Ventas sin cerrar desde ${fechaHora(abierto.desde)}`), h('p', { class: 'grande total' }, plata(abierto.ventas)),
        h('button', { class: 'boton', onclick: () => nuevoCierre(abierto, anterior?.fondo) }, 'Cerrar caja')),
      lista.length ? lista.map((c) => h('section', { class: `tarjeta ${c.anulado_en ? 'anulado' : ''}` }, h('div', { class: 'titulo' }, h('h2', {}, mayuscula(new Date(c.hasta).toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' }))),
        h('span', { class: `chapa ${c.anulado_en ? 'entrada' : c.diferencia < 0 ? 'perdida' : ''}` }, c.anulado_en ? 'Anulado' : cuadre(c.diferencia))),
      h('dl', { class: 'leyenda' }, fila('Vendido', plata(c.ventas)), fila('Efectivo contado', plata(c.efectivo)), c.fondo ? fila('Con cuánto empezó', plata(c.fondo)) : null,
        c.tarjeta ? fila('Tarjeta', plata(c.tarjeta)) : null, c.transferencia ? fila('Transferencias', plata(c.transferencia)) : null, c.salidas ? fila('Se sacó de la caja', plata(c.salidas)) : null),
      h('p', { class: 'nota suave' }, `Del ${fechaHora(c.desde)} al ${fechaHora(c.hasta)}${c.creado_por ? `. Cerró ${c.creado_por}` : ''}${c.nota ? `. ${c.nota}` : ''}`),
      c.id === ultimo && botonAnular('último cierre', anularEn(`/admin/cierres/${c.id}`, 'cierres')))) : h('section', { class: 'tarjeta' }, vacio('Aquí quedará cada cierre, con lo que sobró o faltó.'))].flat();
  }

  return { secciones: {
    resumen: { nombre: 'Resumen', icono: ICONOS.ganancias, ver: verResumen },
    ventas: { nombre: 'Ventas', icono: DIBUJO.ventas, ver: verVentas },
    gastos: { nombre: 'Gastos', icono: DIBUJO.gastos, ver: verGastos },
    tienda: { nombre: 'Tienda', icono: DIBUJO.tienda, ver: verTienda },
    cierres: { nombre: 'Cierres', icono: DIBUJO.cierres, ver: verCierres },
  } };
}
