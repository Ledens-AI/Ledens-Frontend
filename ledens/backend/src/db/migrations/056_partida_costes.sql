-- Estimación de precio de las partidas (src/presupuestos/costes.js, «Partidas» → ficha →
-- «Estimación de precio»). El precio por unidad de una partida se estima como
--   coste de materiales (receta enlazada al catálogo de Materiales, 054)
-- + coste de uso de herramientas (amortización del inventario de Ledens Tools)
-- + coste de mano de obra (cuadrilla base × coste de mercado ÷ rendimiento diario)
-- y el margen de beneficio sobre el precio de venta: precio = coste ÷ (1 − margen).
-- Solo administradores. Nada aquí toca ledens.* (lo mantiene la importación contable):
-- el precio de la base solo cambia cuando un administrador pulsa «Aplicar» (queda en Auditoría).

-- Ajustes generales (una sola fila).
CREATE TABLE costes_ajustes (
  id             boolean PRIMARY KEY DEFAULT true CHECK (id),
  -- Coste de mercado por hora de cada rol, sin IVA. Valores por defecto: referencia
  -- orientativa de Málaga (portales de presupuestos), NO la tabla del convenio.
  oficial_hora   numeric(8,2) NOT NULL DEFAULT 22 CHECK (oficial_hora >= 0 AND oficial_hora <= 500),
  peon_hora      numeric(8,2) NOT NULL DEFAULT 17.5 CHECK (peon_hora >= 0 AND peon_hora <= 500),
  -- Horas de una jornada cuando la partida no indica las suyas.
  horas_jornada  numeric(4,1) NOT NULL DEFAULT 8 CHECK (horas_jornada > 0 AND horas_jornada <= 24),
  -- Margen de beneficio sobre el precio de venta (20 % → el 20 % del precio es beneficio).
  margen_pct     numeric(5,2) NOT NULL DEFAULT 20 CHECK (margen_pct >= 0 AND margen_pct < 100),
  -- Días de uso en los que se amortiza una herramienta del inventario.
  vida_util_dias integer NOT NULL DEFAULT 1000 CHECK (vida_util_dias BETWEEN 1 AND 100000),
  mano_obra_nota text CHECK (length(mano_obra_nota) <= 1000),
  updated_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
INSERT INTO costes_ajustes (id, mano_obra_nota) VALUES (true,
  'Referencia de mercado en Málaga (reformas, sin IVA): oficial 18–26 €/h y peón 15–20 €/h según portales de presupuestos (Cronoshare, Habitissimo). Son cifras orientativas, no la tabla salarial del convenio provincial: ajústalas a tus costes reales.');

-- Margen propio de una partida (sin fila o NULL: el general).
CREATE TABLE partida_costes (
  base_code   text PRIMARY KEY CHECK (base_code ~ '^PA-\d+$'),
  margin_pct  numeric(5,2) CHECK (margin_pct IS NULL OR (margin_pct >= 0 AND margin_pct < 100)),
  updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Tarifa diaria fijada a mano para un tipo de herramienta (sin fila: se amortiza el
-- coste medio de sus herramientas del inventario).
CREATE TABLE herramienta_tarifas (
  tool_type_id uuid PRIMARY KEY REFERENCES inventory.tool_types (id) ON DELETE CASCADE,
  daily_cost   numeric(10,2) NOT NULL CHECK (daily_cost >= 0),
  updated_by   uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
