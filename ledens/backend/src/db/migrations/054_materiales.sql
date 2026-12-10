-- Catálogo de materiales (src/presupuestos/materiales.js, «Materiales» de Operaciones).
-- Cada producto que Ledens ha comprado y segregado de una factura (líneas de
-- ledens.invoice_lines clasificadas como materiales) es un material del catálogo,
-- identificado por el código único de su proveedor (SKU de Obramat, referencia de
-- Leroy Merlin…) y, sin código, por el texto de su descripción. Conserva todo lo
-- que la factura dice: descripción, medidas, lo que trae una unidad de compra y
-- cada compra con su precio. Las recetas de las partidas (046) se enlazan a estos
-- materiales para predecir el coste de materiales por unidad de partida.
--
-- Nada hace clave foránea a ledens.* (lo mantiene la importación contable): las
-- compras guardan los uuid de la línea y del documento como datos, como 025 y 033.
CREATE TABLE materiales (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Proveedor: su NIF normalizado ('B12345678') o, sin NIF, 'nombre:<texto normalizado>'.
  supplier_key    text NOT NULL,
  supplier_name   text NOT NULL,
  supplier_tax_id text,
  -- Código único del proveedor; NULL si la factura no lo trae.
  supplier_code   text,
  -- 'codigo:<código>' o 'texto:<descripción normalizada>': lo que hace único al material.
  identity        text NOT NULL,
  -- Descripción tal como la imprime el proveedor (la de la compra más reciente).
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 1000),
  display_name    text CHECK (length(display_name) <= 200),
  -- Unidad en la que se compra (ud, caja, saco…) y lo que trae cada una (1,44 m²).
  purchase_unit   text NOT NULL DEFAULT 'ud' CHECK (length(btrim(purchase_unit)) BETWEEN 1 AND 20),
  content_qty     numeric(14,4) CHECK (content_qty > 0),
  content_unit    text CHECK (length(btrim(content_unit)) BETWEEN 1 AND 20),
  CHECK ((content_qty IS NULL) = (content_unit IS NULL)),
  -- Medidas leídas de la descripción: medidas_mm, largo_mm, ancho_mm, diametro_mm, espesor_mm…
  dims            jsonb NOT NULL DEFAULT '{}',
  -- Campos corregidos a mano ('content', 'purchase_unit', 'dims'): la sincronización no los toca.
  manual          text[] NOT NULL DEFAULT '{}',
  notes           text CHECK (length(notes) <= 500),
  active          boolean NOT NULL DEFAULT true,
  -- Resumen de sus compras (se recalcula desde material_compras). Precios netos (sin IVA)
  -- por unidad de compra.
  purchases       integer NOT NULL DEFAULT 0,
  total_qty       numeric(14,4) NOT NULL DEFAULT 0,
  first_purchase_on date,
  last_purchase_on  date,
  last_net        numeric(14,4),
  last_gross      numeric(14,4),
  -- La última compra solo traía el importe con IVA: su neto es un cálculo al 21 %.
  last_iva_estimado boolean NOT NULL DEFAULT false,
  avg_net         numeric(14,4),
  min_net         numeric(14,4),
  max_net         numeric(14,4),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (supplier_key, identity)
);
CREATE INDEX materiales_code_idx ON materiales (supplier_code) WHERE supplier_code IS NOT NULL;
CREATE INDEX materiales_supplier_idx ON materiales (supplier_key);

-- Una fila por línea de factura de la que sale el material (invoice_line_id único:
-- la sincronización es idempotente). unit_net es el precio unitario sin IVA
-- (importe neto ÷ cantidad); iva_estimado dice que la línea solo traía el importe
-- con IVA y el neto se calculó al 21 %.
CREATE TABLE material_compras (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  material_id      uuid NOT NULL REFERENCES materiales (id) ON DELETE CASCADE,
  invoice_line_id  uuid NOT NULL UNIQUE,
  document_id      uuid,
  document_number  text,
  document_on      date,
  line_number      integer,
  description      text,
  product_code     text,
  quantity         numeric(14,4),
  unit             text,
  net_amount       numeric(14,4),
  vat_amount       numeric(14,4),
  gross_amount     numeric(14,4),
  unit_net         numeric(14,4),
  unit_gross       numeric(14,4),
  iva_estimado     boolean NOT NULL DEFAULT false,
  -- La línea tal como se leyó (código, precio impreso, origen de la lectura…).
  evidence         jsonb NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX material_compras_material_idx ON material_compras (material_id, document_on DESC);

-- Las recetas de las partidas pueden enlazar con un material del catálogo: su
-- precio da el coste de la receta. Sin enlace, la fila sigue siendo texto libre.
ALTER TABLE partida_materiales ADD COLUMN material_id uuid REFERENCES materiales (id) ON DELETE SET NULL;
CREATE UNIQUE INDEX partida_materiales_material_uq ON partida_materiales (base_code, material_id) WHERE material_id IS NOT NULL;
