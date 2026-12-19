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
    -- Huella de cada foto para reconocer productos con la cámara (se puede volver a calcular).
    CREATE TABLE IF NOT EXISTS huellas (
      foto TEXT PRIMARY KEY,
      vector BLOB NOT NULL
    ) STRICT;
    -- Socios: cada movimiento se anota a mano tal cual; el saldo solo suma.
    CREATE TABLE IF NOT EXISTS socios (
      id INTEGER PRIMARY KEY,
      nombre TEXT NOT NULL UNIQUE COLLATE NOCASE,
      activo INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE IF NOT EXISTS movimientos_socio (
      id INTEGER PRIMARY KEY,
      socio_id INTEGER NOT NULL REFERENCES socios(id),
      tipo TEXT NOT NULL CHECK (tipo IN ('aporte', 'retiro', 'gasto', 'ajuste')),
      monto INTEGER NOT NULL CHECK (monto <> 0 AND (tipo = 'ajuste' OR monto > 0)), -- ajuste: + a favor, - en contra
      fecha INTEGER NOT NULL,
      nota TEXT,
      creado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
      creado_en INTEGER NOT NULL,
      anulado_en INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS mov_socio ON movimientos_socio(socio_id, id);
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
