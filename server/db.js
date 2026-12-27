import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { EMPLEADO, TODOS } from './permisos.js';

// El dinero se guarda siempre en centavos enteros para no perder precisión.
export function abrirDb(dirDatos) {
  fs.mkdirSync(path.join(dirDatos, 'fotos'), { recursive: true });
  const db = new Database(path.join(dirDatos, 'inventario.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  if (db.pragma('user_version', { simple: true }) < 1) crearRoles(db, dirDatos);
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY,
      nombre TEXT NOT NULL UNIQUE COLLATE NOCASE,
      clave TEXT NOT NULL,
      rol_id INTEGER REFERENCES roles(id),
      activo INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sesiones (
      token TEXT PRIMARY KEY,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      vence_en INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS productos (
      id INTEGER PRIMARY KEY,
      uuid TEXT NOT NULL UNIQUE,
      nombre TEXT NOT NULL,
      foto TEXT,
      costo INTEGER NOT NULL CHECK (costo >= 0),
      precio INTEGER NOT NULL CHECK (precio >= 0),
      stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
      archivado_en INTEGER,
      creado_en INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS movimientos (
      id INTEGER PRIMARY KEY,
      uuid TEXT NOT NULL UNIQUE,
      producto_id INTEGER NOT NULL REFERENCES productos(id),
      usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
      tipo TEXT NOT NULL CHECK (tipo IN ('entrada', 'venta', 'perdida')),
      cantidad INTEGER NOT NULL CHECK (cantidad > 0),
      precio INTEGER NOT NULL CHECK (precio >= 0), -- venta: lo cobrado por unidad
      costo INTEGER NOT NULL CHECK (costo >= 0),   -- costo por unidad en ese momento
      costo_antes INTEGER NOT NULL,                -- costo promedio antes y después,
      costo_despues INTEGER NOT NULL,              -- para poder anular una entrada
      creado_en INTEGER NOT NULL,
      anulado_en INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS mov_fecha ON movimientos(creado_en);
    CREATE INDEX IF NOT EXISTS mov_producto ON movimientos(producto_id, id);
    -- Gastos del negocio que no son de un producto (alquiler, envíos, servicios...). Se anulan, nunca se borran.
    CREATE TABLE IF NOT EXISTS gastos_generales (
      id INTEGER PRIMARY KEY,
      uuid TEXT NOT NULL UNIQUE,
      fecha INTEGER NOT NULL,                      -- cuándo se pagó (ms), la elige quien lo anota
      categoria TEXT NOT NULL CHECK (categoria IN ('alquiler', 'envios', 'servicios', 'otro')),
      monto INTEGER NOT NULL CHECK (monto > 0),
      nota TEXT NOT NULL DEFAULT '',
      creado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
      creado_en INTEGER NOT NULL,
      anulado INTEGER NOT NULL DEFAULT 0 CHECK (anulado IN (0, 1)),
      anulado_en INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS gasto_fecha ON gastos_generales(fecha);
    -- Huella de cada foto para reconocer productos con la cámara (se puede volver a calcular).
    CREATE TABLE IF NOT EXISTS huellas (
      foto TEXT PRIMARY KEY,
      vector BLOB NOT NULL
    ) STRICT;
    -- Asistencia: cada fila es un turno. Sin salida, sigue trabajando o se le olvidó marcarla.
    CREATE TABLE IF NOT EXISTS turnos (
      id INTEGER PRIMARY KEY,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
      entrada INTEGER NOT NULL,
      salida INTEGER CHECK (salida >= entrada),
      anotado_por INTEGER REFERENCES usuarios(id) -- quién lo marcó o corrigió, si no fue la propia persona
    ) STRICT;
    -- Horario de la semana y pago por hora de cada quien. Un cambio agrega una fila: lo ya trabajado no se altera.
    CREATE TABLE IF NOT EXISTS condiciones (
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
      desde INTEGER NOT NULL,
      pago_hora INTEGER CHECK (pago_hora > 0), -- centavos; vacío si no se ha puesto
      semana TEXT NOT NULL,                    -- 7 días desde el domingo: null o [entra, sale] en minutos
      PRIMARY KEY (usuario_id, desde)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS turnos_fecha ON turnos(entrada);
    CREATE INDEX IF NOT EXISTS turnos_usuario ON turnos(usuario_id, entrada);
  `);
  return db;
}

// Versión 1: los roles pasan a ser una tabla. Si la base ya tenía usuarios, los convierte sin perder nada.
function crearRoles(db, dirDatos) {
  const vieja = db.pragma('table_info(usuarios)').some((c) => c.name === 'rol');
  if (vieja) {
    const dir = path.join(dirDatos, 'respaldos');
    fs.mkdirSync(dir, { recursive: true });
    db.prepare('VACUUM INTO ?').run(path.join(dir, `antes-de-roles-${Date.now()}.db`));
  }
  db.pragma('foreign_keys = OFF');
  db.transaction(() => {
    db.exec(`CREATE TABLE roles (
      id INTEGER PRIMARY KEY,
      nombre TEXT NOT NULL UNIQUE COLLATE NOCASE,
      permisos TEXT NOT NULL,
      dueno INTEGER NOT NULL DEFAULT 0
    ) STRICT`);
    const rol = db.prepare('INSERT INTO roles (nombre, permisos, dueno) VALUES (?, ?, ?)');
    rol.run('Dueño', JSON.stringify(TODOS), 1);
    rol.run('Empleado', JSON.stringify(EMPLEADO), 0);
    if (vieja) {
      db.exec(`
        CREATE TABLE usuarios_nueva (
          id INTEGER PRIMARY KEY,
          nombre TEXT NOT NULL UNIQUE COLLATE NOCASE,
          clave TEXT NOT NULL,
          rol_id INTEGER REFERENCES roles(id),
          activo INTEGER NOT NULL DEFAULT 1
        ) STRICT;
        INSERT INTO usuarios_nueva SELECT id, nombre, clave, CASE rol WHEN 'dueño' THEN 1 ELSE 2 END, activo FROM usuarios;
        DROP TABLE usuarios;
        ALTER TABLE usuarios_nueva RENAME TO usuarios;`);
      if (db.pragma('foreign_key_check').length) throw new Error('La conversión de usuarios dejó datos sueltos; no se cambió nada.');
    }
    db.pragma('user_version = 1');
  })();
}
