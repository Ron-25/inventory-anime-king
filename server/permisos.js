// Lista única de permisos. "incluye" son los que necesita para tener sentido.
export const PERMISOS = [
  { id: 'ventas.crear', grupo: 'Movimientos', nombre: 'Crear salidas (ventas)' },
  { id: 'entradas.crear', grupo: 'Movimientos', nombre: 'Crear entradas' },
  { id: 'perdidas.crear', grupo: 'Movimientos', nombre: 'Anotar pérdidas', nota: 'Dañado, perdido o regalado' },
  { id: 'movimientos.anular', grupo: 'Movimientos', nombre: 'Anular movimientos', nota: 'Solo los que puede ver' },
  { id: 'movimientos.todos', grupo: 'Movimientos', nombre: 'Ver los movimientos de todos', nota: 'Sin esto, ve solo los suyos' },
  { id: 'productos.crear', grupo: 'Productos', nombre: 'Agregar productos', nota: 'Escribe el costo al agregarlo' },
  { id: 'productos.editar', grupo: 'Productos', nombre: 'Editar productos', nota: 'Nombre, foto y precio' },
  { id: 'productos.eliminar', grupo: 'Productos', nombre: 'Eliminar productos', incluye: ['productos.editar'] },
  { id: 'costos.ver', grupo: 'Dinero', nombre: 'Ver cuánto costó cada producto' },
  { id: 'ganancias.ver', grupo: 'Dinero', nombre: 'Ver las ganancias', incluye: ['costos.ver'] },
  { id: 'gastos.ver', grupo: 'Dinero', nombre: 'Ver los gastos generales', nota: 'Alquiler, envíos, servicios...' },
  { id: 'gastos.gestionar', grupo: 'Dinero', nombre: 'Anotar y anular gastos generales', incluye: ['gastos.ver'] },
  { id: 'asistencia.todos', grupo: 'Asistencia', nombre: 'Llevar la asistencia de todos', nota: 'Ver, marcar y corregir. Sin esto, cada quien marca solo la suya' },
  { id: 'pagos.gestionar', grupo: 'Asistencia', nombre: 'Turnos y pago por hora', nota: 'Ver y cambiar cuánto gana cada quien', incluye: ['asistencia.todos'] },
  { id: 'asistencia.qr', grupo: 'Asistencia', nombre: 'Mostrar el QR de la tienda', nota: 'Solo para la pantalla de la tienda: quien lo ve puede marcar desde cualquier lugar' },
  { id: 'socios.ver', grupo: 'Socios', nombre: 'Ver movimientos y saldos de socios' },
  { id: 'socios.gestionar', grupo: 'Socios', nombre: 'Anotar y anular movimientos de socios', incluye: ['socios.ver'] },
];
const IDS = PERMISOS.map((p) => p.id);
export const TODOS = IDS;
// Un rol con solo este permiso es la pantalla de la tienda, no una persona.
export const SOLO_QR = JSON.stringify(['asistencia.qr']);
export const EMPLEADO = ['ventas.crear', 'entradas.crear', 'perdidas.crear', 'movimientos.anular', 'productos.crear', 'productos.editar', 'costos.ver'];

// Deja solo permisos que existen, agrega los que hacen falta y los ordena. Devuelve null si no es una lista válida.
export function limpiarPermisos(lista) {
  if (!Array.isArray(lista) || !lista.every((x) => IDS.includes(x))) return null;
  const s = new Set(lista);
  for (const p of PERMISOS) if (s.has(p.id)) p.incluye?.forEach((x) => s.add(x));
  return IDS.filter((x) => s.has(x));
}
