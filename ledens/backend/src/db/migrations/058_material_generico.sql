-- Material genérico de la receta de una partida (src/presupuestos/recetas.js).
-- Una fila de partida_materiales puede ser «genérica»: en vez de un único material del
-- catálogo (054), lista los modelos entre los que el equipo elegirá al presupuestar
-- (p. ej. la puerta de PA-332: Menorca, Toledo o Sevilla de Obramat). Mientras no se
-- elige, la receta cuenta el material con el precio más alto de sus opciones (el
-- «precio genérico»: el margen de la partida se calcula con el caso más caro).
ALTER TABLE partida_materiales ADD COLUMN generic boolean NOT NULL DEFAULT false;
-- Una fila genérica no tiene un único material enlazado: tiene opciones.
ALTER TABLE partida_materiales ADD CONSTRAINT partida_materiales_generico_chk CHECK (NOT generic OR material_id IS NULL);

CREATE TABLE partida_material_opciones (
  partida_material_id uuid NOT NULL REFERENCES partida_materiales (id) ON DELETE CASCADE,
  material_id         uuid NOT NULL REFERENCES materiales (id) ON DELETE CASCADE,
  position            integer NOT NULL DEFAULT 0,
  PRIMARY KEY (partida_material_id, material_id)
);
