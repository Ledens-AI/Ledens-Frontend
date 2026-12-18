-- Contenido editorial de la ficha pública de un inmueble (diseño «Ficha de inmueble»):
-- destacados, entorno cercano y bloque de reforma. Todo es OPCIONAL: NULL = no facilitado,
-- y la web no pinta el módulo (nunca un texto de relleno). Se escribe desde el panel de
-- administración («Gestión de inmuebles»); no hay datos iniciales inventados.
--
-- Es ADITIVA sobre `marketing.properties` (migraciones 060 y 063): no toca ninguna columna
-- existente ni los interesados, consentimientos o citas que cuelgan de ella.
--
--   highlights_*       destacados breves, uno por línea (máx. 6)
--   nearby_*           entorno, una línea por lugar con el formato «Lugar | distancia» (máx. 8)
--   renovation_showcase  si la ficha muestra el módulo de reforma. Solo debe activarse cuando
--                      la reforma la ha realizado Ledens; NULL/false = oculto.
--   renovation_works_* / renovation_materials_*  trabajos y materiales, uno por línea
--
-- El antes/después sale de las fotografías de la ficha con estancia «antes de la reforma» /
-- «después de la reforma» (ya existentes en `property_media.room`).

ALTER TABLE marketing.properties
  ADD COLUMN IF NOT EXISTS highlights_es text,
  ADD COLUMN IF NOT EXISTS highlights_en text,
  ADD COLUMN IF NOT EXISTS nearby_es text,
  ADD COLUMN IF NOT EXISTS nearby_en text,
  ADD COLUMN IF NOT EXISTS renovation_showcase boolean,
  ADD COLUMN IF NOT EXISTS renovation_works_es text,
  ADD COLUMN IF NOT EXISTS renovation_works_en text,
  ADD COLUMN IF NOT EXISTS renovation_materials_es text,
  ADD COLUMN IF NOT EXISTS renovation_materials_en text;
