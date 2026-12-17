import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

// El dinero se guarda siempre en centavos enteros para no perder precisión.
export function abrirDb(dirDatos) {
  fs.mkdirSync(path.join(dirDatos, 'fotos'), { recursive: true });
  const db = new Database(path.join(dirDatos, 'inventario.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY,
      nombre TEXT NOT NULL UNIQUE COLLATE NOCASE,
      clave TEXT NOT NULL,
      rol TEXT NOT NULL CHECK (rol IN ('dueño', 'empleado')),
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
  `);
  return db;
}
