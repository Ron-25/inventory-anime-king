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
      anulado_en INTEGER,
      uuid TEXT UNIQUE,
      gasto_id INTEGER UNIQUE REFERENCES gastos_generales(id), -- nació de un gasto o de un costo de la tienda que pagó el socio
      inversion_id INTEGER UNIQUE REFERENCES inversiones(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS mov_socio ON movimientos_socio(socio_id, id);
    -- Lo que costó montar la tienda. No se resta de la ganancia: se compara con ella para saber cuánto se ha recuperado.
    CREATE TABLE IF NOT EXISTS inversiones (
      id INTEGER PRIMARY KEY,
      uuid TEXT NOT NULL UNIQUE,
      concepto TEXT NOT NULL,
      monto INTEGER NOT NULL CHECK (monto > 0),
      fecha INTEGER NOT NULL,
      creado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
      creado_en INTEGER NOT NULL,
      anulado_en INTEGER
    ) STRICT;
    -- Cierres de caja. Cada uno empieza donde terminó el anterior, así ninguna venta queda por fuera.
    CREATE TABLE IF NOT EXISTS cierres (
      id INTEGER PRIMARY KEY,
      uuid TEXT NOT NULL UNIQUE,
      desde INTEGER NOT NULL,
      hasta INTEGER NOT NULL,
      ventas INTEGER NOT NULL,        -- lo que anotó el sistema en ese momento
      unidades INTEGER NOT NULL,
      fondo INTEGER NOT NULL,         -- con cuánto empezó la caja
      efectivo INTEGER NOT NULL,      -- lo contado, con el fondo adentro
      tarjeta INTEGER NOT NULL,
      transferencia INTEGER NOT NULL,
      salidas INTEGER NOT NULL,       -- lo que se sacó de la caja
      nota TEXT NOT NULL DEFAULT '',
      creado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
      anulado_en INTEGER
    ) STRICT;
    -- Lo que se le debe a alguien de afuera o a un socio que ya salió.
    CREATE TABLE IF NOT EXISTS deudas (
      id INTEGER PRIMARY KEY,
      uuid TEXT NOT NULL UNIQUE,
      a_quien TEXT NOT NULL,
      concepto TEXT NOT NULL DEFAULT '',
      monto INTEGER NOT NULL CHECK (monto > 0),
      fecha INTEGER NOT NULL,
      inversion_id INTEGER UNIQUE REFERENCES inversiones(id), -- parte del costo de la tienda que quedó debiéndose
      creado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
      anulado_en INTEGER
    ) STRICT;
    -- Un pago abona a una deuda o va de un socio a otro. Sin de_socio, lo pagó la tienda.
    CREATE TABLE IF NOT EXISTS pagos (
      id INTEGER PRIMARY KEY,
      uuid TEXT NOT NULL UNIQUE,
      deuda_id INTEGER REFERENCES deudas(id),
      de_socio INTEGER REFERENCES socios(id),
      a_socio INTEGER REFERENCES socios(id),
      monto INTEGER NOT NULL CHECK (monto > 0),
      fecha INTEGER NOT NULL,
      creado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
      anulado_en INTEGER,
      CHECK ((deuda_id IS NULL) <> (a_socio IS NULL))
    ) STRICT;
  `);
  // Columnas que llegaron después: se agregan sin tocar lo que ya hay.
  const agregar = (tabla, columna, tipo) => {
    if (!db.pragma(`table_info(${tabla})`).some((c) => c.name === columna)) db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${tipo}`);
  };
  agregar('turnos', 'almuerzo_inicio', 'INTEGER');
  agregar('turnos', 'almuerzo_fin', 'INTEGER');
  agregar('socios', 'parte', 'INTEGER'); // centésimas de 1%: 3333 es 33.33%
  agregar('movimientos_socio', 'pago_id', 'INTEGER REFERENCES pagos(id)');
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
