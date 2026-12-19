-- Gestión de inmuebles desde el panel de administración (esquema `marketing`).
-- Mueve la ficha completa de un inmueble (textos ES/EN, ubicación, características,
-- fotografías, documentos, certificado energético, SEO, reservas) de los ficheros
-- estáticos del frontend a la base de datos y al almacenamiento de objetos, de modo que
-- un administrador pueda crear, editar y publicar sin desplegar.
-- Ver ledens/backend/INMUEBLES.md.
--
-- Es ADITIVA: no recrea `marketing.properties` (los interesados, consentimientos y citas
-- de la 060 cuelgan de su `id`) ni modifica datos de contactos. El inmueble existente
-- `mijas-diamante-44` conserva su id, slug, precio, estado y enlace de reserva; solo se
-- rellenan con lo que ya constaba en la ficha estática. Lo que no constaba queda NULL.
--
-- Separación público / privado:
--   · `marketing.properties` solo contiene datos que PUEDEN ser públicos. El backend los
--     publica siempre a través de una lista blanca (src/marketing/publicView.js), nunca
--     con `SELECT *` hacia la API pública; la dirección exacta se recorta según
--     `location_precision`.
--   · Todo lo de la sección «Información administrativa privada» vive en otra tabla,
--     `marketing.property_private`, que ninguna ruta pública lee.
--   · Los archivos privados se guardan en otro contenedor de almacenamiento y solo salen
--     por una ruta autenticada (ver storage.js).

-- ── Estados: se añade «archivado» ─────────────────────────────────────────────
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'marketing.properties'::regclass AND contype = 'c'
              AND pg_get_constraintdef(oid) LIKE '%status%draft%' LOOP
    EXECUTE format('ALTER TABLE marketing.properties DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE marketing.properties
  ADD CONSTRAINT properties_status_check CHECK (status IN ('draft', 'published', 'reserved', 'sold', 'withdrawn', 'archived'));

-- Un borrador puede no tener aún precio ni localidad. (El CHECK price_eur > 0 de la 060
-- sigue vigente: NULL lo cumple, 0 o negativo no.)
ALTER TABLE marketing.properties ALTER COLUMN price_eur DROP NOT NULL;
ALTER TABLE marketing.properties ALTER COLUMN locality DROP NOT NULL;
ALTER TABLE marketing.properties ALTER COLUMN locality SET DEFAULT '';

-- ── A. Información general ────────────────────────────────────────────────────
ALTER TABLE marketing.properties
  -- `title` (060) pasa a ser el nombre interno que se ve en el panel y en la auditoría.
  ADD COLUMN IF NOT EXISTS reference            text,
  ADD COLUMN IF NOT EXISTS title_es             text CHECK (title_es IS NULL OR length(title_es) <= 200),
  ADD COLUMN IF NOT EXISTS title_en             text CHECK (title_en IS NULL OR length(title_en) <= 200),
  ADD COLUMN IF NOT EXISTS operation            text NOT NULL DEFAULT 'sale' CHECK (operation IN ('sale', 'rent')),
  ADD COLUMN IF NOT EXISTS property_type        text CHECK (property_type IN ('flat', 'penthouse', 'duplex', 'villa', 'townhouse', 'studio', 'commercial', 'land', 'other')),
  ADD COLUMN IF NOT EXISTS previous_price_eur   numeric(12,2) CHECK (previous_price_eur IS NULL OR previous_price_eur > 0),
  ADD COLUMN IF NOT EXISTS description_es       text CHECK (description_es IS NULL OR length(description_es) <= 8000),
  ADD COLUMN IF NOT EXISTS description_en       text CHECK (description_en IS NULL OR length(description_en) <= 8000),
  ADD COLUMN IF NOT EXISTS featured             boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deposit_months       smallint CHECK (deposit_months IS NULL OR deposit_months BETWEEN 0 AND 12),
  -- Bloqueo optimista: cada guardado incrementa la versión y exige la que se leyó.
  ADD COLUMN IF NOT EXISTS version              integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS published_at         timestamptz,
  ADD COLUMN IF NOT EXISTS status_changed_at    timestamptz,
  ADD COLUMN IF NOT EXISTS created_by           uuid,
  ADD COLUMN IF NOT EXISTS updated_by           uuid;

-- ── B. Ubicación ──────────────────────────────────────────────────────────────
ALTER TABLE marketing.properties
  ADD COLUMN IF NOT EXISTS country              text NOT NULL DEFAULT 'ES' CHECK (country ~ '^[A-Z]{2}$'),
  ADD COLUMN IF NOT EXISTS region               text CHECK (length(region) <= 100),
  ADD COLUMN IF NOT EXISTS province             text CHECK (length(province) <= 100),
  ADD COLUMN IF NOT EXISTS municipality         text CHECK (length(municipality) <= 100),
  ADD COLUMN IF NOT EXISTS area                 text CHECK (length(area) <= 100),
  ADD COLUMN IF NOT EXISTS urbanization        text CHECK (length(urbanization) <= 100),
  ADD COLUMN IF NOT EXISTS street              text CHECK (length(street) <= 150),
  ADD COLUMN IF NOT EXISTS street_number       text CHECK (length(street_number) <= 20),
  ADD COLUMN IF NOT EXISTS block               text CHECK (length(block) <= 20),
  ADD COLUMN IF NOT EXISTS portal              text CHECK (length(portal) <= 20),
  ADD COLUMN IF NOT EXISTS floor                text CHECK (length(floor) <= 20),
  ADD COLUMN IF NOT EXISTS door                 text CHECK (length(door) <= 20),
  ADD COLUMN IF NOT EXISTS postal_code          text CHECK (postal_code IS NULL OR postal_code ~ '^[0-9A-Za-z -]{3,10}$'),
  ADD COLUMN IF NOT EXISTS latitude             numeric(9,6) CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  ADD COLUMN IF NOT EXISTS longitude            numeric(9,6) CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  -- Qué parte de la dirección es pública. Por defecto solo el municipio.
  ADD COLUMN IF NOT EXISTS location_precision  text NOT NULL DEFAULT 'municipality' CHECK (location_precision IN ('municipality', 'area', 'street', 'full'));

-- ── C. Características (NULL = desconocido; 0 / false = dato confirmado) ───────
ALTER TABLE marketing.properties
  ADD COLUMN IF NOT EXISTS built_area_m2        numeric(8,2) CHECK (built_area_m2 IS NULL OR built_area_m2 > 0),
  ADD COLUMN IF NOT EXISTS usable_area_m2       numeric(8,2) CHECK (usable_area_m2 IS NULL OR usable_area_m2 > 0),
  -- Superficie facilitada sin precisar si es construida o útil (no se atribuye a ninguna).
  ADD COLUMN IF NOT EXISTS declared_area_m2     numeric(8,2) CHECK (declared_area_m2 IS NULL OR declared_area_m2 > 0),
  ADD COLUMN IF NOT EXISTS terrace_area_m2      numeric(8,2) CHECK (terrace_area_m2 IS NULL OR terrace_area_m2 >= 0),
  ADD COLUMN IF NOT EXISTS plot_area_m2         numeric(10,2) CHECK (plot_area_m2 IS NULL OR plot_area_m2 > 0),
  ADD COLUMN IF NOT EXISTS bedrooms             smallint CHECK (bedrooms IS NULL OR bedrooms BETWEEN 0 AND 50),
  ADD COLUMN IF NOT EXISTS bathrooms            smallint CHECK (bathrooms IS NULL OR bathrooms BETWEEN 0 AND 50),
  ADD COLUMN IF NOT EXISTS toilets              smallint CHECK (toilets IS NULL OR toilets BETWEEN 0 AND 50),
  ADD COLUMN IF NOT EXISTS floor_level          smallint CHECK (floor_level IS NULL OR floor_level BETWEEN -5 AND 100),
  ADD COLUMN IF NOT EXISTS building_floors      smallint CHECK (building_floors IS NULL OR building_floors BETWEEN 1 AND 150),
  ADD COLUMN IF NOT EXISTS year_built           smallint CHECK (year_built IS NULL OR year_built BETWEEN 1000 AND 2200),
  ADD COLUMN IF NOT EXISTS year_renovated       smallint CHECK (year_renovated IS NULL OR year_renovated BETWEEN 1000 AND 2200),
  ADD COLUMN IF NOT EXISTS condition            text CHECK (condition IN ('new_build', 'excellent', 'recently_renovated', 'good', 'needs_partial_reform', 'needs_full_reform')),
  ADD COLUMN IF NOT EXISTS orientation          text[] NOT NULL DEFAULT '{}' CHECK (orientation <@ ARRAY['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']::text[]),
  ADD COLUMN IF NOT EXISTS exterior             boolean,
  ADD COLUMN IF NOT EXISTS furnished            text CHECK (furnished IN ('yes', 'no', 'partial')),
  ADD COLUMN IF NOT EXISTS equipped_kitchen     boolean,
  ADD COLUMN IF NOT EXISTS accessible           boolean;

-- ── E. Gastos (NULL = no facilitado; 0 = confirmado a cero) ────────────────────
ALTER TABLE marketing.properties
  ADD COLUMN IF NOT EXISTS ibi_annual_eur                  numeric(10,2) CHECK (ibi_annual_eur IS NULL OR ibi_annual_eur >= 0),
  ADD COLUMN IF NOT EXISTS community_fee_monthly_eur       numeric(10,2) CHECK (community_fee_monthly_eur IS NULL OR community_fee_monthly_eur >= 0),
  ADD COLUMN IF NOT EXISTS waste_fee_annual_eur            numeric(10,2) CHECK (waste_fee_annual_eur IS NULL OR waste_fee_annual_eur >= 0),
  ADD COLUMN IF NOT EXISTS pending_assessments             boolean,
  ADD COLUMN IF NOT EXISTS pending_assessments_amount_eur  numeric(12,2) CHECK (pending_assessments_amount_eur IS NULL OR pending_assessments_amount_eur >= 0),
  ADD COLUMN IF NOT EXISTS additional_expenses_eur         numeric(12,2) CHECK (additional_expenses_eur IS NULL OR additional_expenses_eur >= 0),
  ADD COLUMN IF NOT EXISTS garage_included_in_price        boolean,
  ADD COLUMN IF NOT EXISTS storage_included_in_price       boolean,
  ADD COLUMN IF NOT EXISTS parking_spaces                  smallint CHECK (parking_spaces IS NULL OR parking_spaces BETWEEN 0 AND 50),
  ADD COLUMN IF NOT EXISTS economic_notes_es               text CHECK (length(economic_notes_es) <= 2000),
  ADD COLUMN IF NOT EXISTS economic_notes_en               text CHECK (length(economic_notes_en) <= 2000),
  -- Los gastos solo salen en la ficha pública si el administrador lo decide; aun así
  -- nunca se publica un importe que no se haya facilitado (NULL).
  ADD COLUMN IF NOT EXISTS expenses_public                 boolean NOT NULL DEFAULT false;

-- ── F. Certificado energético ──────────────────────────────────────────────────
ALTER TABLE marketing.properties
  ADD COLUMN IF NOT EXISTS energy_status               text CHECK (energy_status IN ('certificate', 'in_process', 'exempt')),
  ADD COLUMN IF NOT EXISTS energy_exempt_reason        text CHECK (length(energy_exempt_reason) <= 300),
  ADD COLUMN IF NOT EXISTS energy_rating               char(1) CHECK (energy_rating IS NULL OR energy_rating IN ('A', 'B', 'C', 'D', 'E', 'F', 'G')),
  ADD COLUMN IF NOT EXISTS energy_consumption_kwh_m2   numeric(8,2) CHECK (energy_consumption_kwh_m2 IS NULL OR energy_consumption_kwh_m2 >= 0),
  ADD COLUMN IF NOT EXISTS emissions_rating            char(1) CHECK (emissions_rating IS NULL OR emissions_rating IN ('A', 'B', 'C', 'D', 'E', 'F', 'G')),
  ADD COLUMN IF NOT EXISTS emissions_kg_co2_m2         numeric(8,2) CHECK (emissions_kg_co2_m2 IS NULL OR emissions_kg_co2_m2 >= 0),
  ADD COLUMN IF NOT EXISTS energy_issued_on            date,
  ADD COLUMN IF NOT EXISTS energy_expires_on           date,
  ADD COLUMN IF NOT EXISTS energy_registry_number      text CHECK (length(energy_registry_number) <= 60);

-- ── Reservas de visita (Cal.com sigue gestionando la disponibilidad real) ───────
-- `booking_url` (060) es la URL del evento de Cal.com de este inmueble.
ALTER TABLE marketing.properties
  ADD COLUMN IF NOT EXISTS cal_event_id             text CHECK (length(cal_event_id) <= 100),
  ADD COLUMN IF NOT EXISTS booking_enabled          boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS booking_mode             text NOT NULL DEFAULT 'embed' CHECK (booking_mode IN ('embed', 'link')),
  ADD COLUMN IF NOT EXISTS visit_duration_minutes   smallint CHECK (visit_duration_minutes IS NULL OR visit_duration_minutes BETWEEN 5 AND 480),
  ADD COLUMN IF NOT EXISTS visit_schedule_es        text CHECK (length(visit_schedule_es) <= 500),
  ADD COLUMN IF NOT EXISTS visit_schedule_en        text CHECK (length(visit_schedule_en) <= 500),
  -- Se muestran en la ficha pública: sin dirección exacta ni códigos de acceso.
  ADD COLUMN IF NOT EXISTS visit_instructions_es    text CHECK (length(visit_instructions_es) <= 1000),
  ADD COLUMN IF NOT EXISTS visit_instructions_en    text CHECK (length(visit_instructions_en) <= 1000),
  ADD COLUMN IF NOT EXISTS contact_phone            text CHECK (length(contact_phone) <= 30),
  ADD COLUMN IF NOT EXISTS contact_email            text CHECK (length(contact_email) <= 254);

-- ── SEO y marketing ───────────────────────────────────────────────────────────
ALTER TABLE marketing.properties
  ADD COLUMN IF NOT EXISTS seo_title_es        text CHECK (length(seo_title_es) <= 120),
  ADD COLUMN IF NOT EXISTS seo_title_en        text CHECK (length(seo_title_en) <= 120),
  ADD COLUMN IF NOT EXISTS seo_description_es  text CHECK (length(seo_description_es) <= 320),
  ADD COLUMN IF NOT EXISTS seo_description_en  text CHECK (length(seo_description_en) <= 320),
  ADD COLUMN IF NOT EXISTS og_media_id         uuid,
  ADD COLUMN IF NOT EXISTS campaign_id         text CHECK (campaign_id IS NULL OR campaign_id ~ '^[a-z0-9_]{1,100}$');

CREATE UNIQUE INDEX IF NOT EXISTS properties_reference_uq ON marketing.properties (lower(reference)) WHERE reference IS NOT NULL;
CREATE INDEX IF NOT EXISTS properties_status_idx ON marketing.properties (status, featured DESC, published_at DESC);

-- ── Información administrativa privada (sección G) ─────────────────────────────
-- Ninguna ruta pública la lee. Los documentos privados (titularidad, reforma…) están en
-- `property_documents` con visibilidad privada.
CREATE TABLE IF NOT EXISTS marketing.property_private (
  property_id      uuid PRIMARY KEY REFERENCES marketing.properties (id) ON DELETE CASCADE,
  owner_name       text CHECK (length(owner_name) <= 200),
  owner_contact    text CHECK (length(owner_contact) <= 500),
  cadastral_ref    text CHECK (length(cadastral_ref) <= 40),
  registry_number  text CHECK (length(registry_number) <= 60),
  known_charges    text CHECK (length(known_charges) <= 4000),
  mortgage_info    text CHECK (length(mortgage_info) <= 4000),
  internal_notes   text CHECK (length(internal_notes) <= 8000),
  updated_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- ── Direcciones anteriores de un inmueble publicado (redirección al cambiar el slug) ──
CREATE TABLE IF NOT EXISTS marketing.property_slug_history (
  slug         text PRIMARY KEY CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 80),
  property_id  uuid NOT NULL REFERENCES marketing.properties (id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS property_slug_history_property_idx ON marketing.property_slug_history (property_id);

-- ── Catálogo de características (ampliable desde el panel, sin tocar el código) ───
CREATE TABLE IF NOT EXISTS marketing.feature_catalog (
  key         text PRIMARY KEY CHECK (key ~ '^[a-z0-9]+(_[a-z0-9]+)*$' AND length(key) <= 60),
  label_es    text NOT NULL CHECK (length(btrim(label_es)) BETWEEN 1 AND 100),
  label_en    text NOT NULL CHECK (length(btrim(label_en)) BETWEEN 1 AND 100),
  icon        text CHECK (length(icon) <= 40),
  sort_order  integer NOT NULL DEFAULT 1000,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS marketing.property_features (
  property_id  uuid NOT NULL REFERENCES marketing.properties (id) ON DELETE CASCADE,
  feature_key  text NOT NULL REFERENCES marketing.feature_catalog (key),
  sort_order   integer NOT NULL DEFAULT 0,
  PRIMARY KEY (property_id, feature_key)
);
CREATE INDEX IF NOT EXISTS property_features_key_idx ON marketing.property_features (feature_key);

-- ── Fotografías ───────────────────────────────────────────────────────────────
-- Solo metadatos: los bytes (versión completa y miniatura, en WebP y sin EXIF) están en
-- el contenedor público de almacenamiento. Nunca se guarda una imagen en PostgreSQL.
CREATE TABLE IF NOT EXISTS marketing.property_media (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id        uuid NOT NULL REFERENCES marketing.properties (id) ON DELETE CASCADE,
  storage_key        text NOT NULL UNIQUE,
  thumb_key          text NOT NULL UNIQUE,
  mime               text NOT NULL DEFAULT 'image/webp' CHECK (mime = 'image/webp'),
  original_filename  text CHECK (length(original_filename) <= 255),
  width              integer NOT NULL CHECK (width > 0),
  height             integer NOT NULL CHECK (height > 0),
  size_bytes         integer NOT NULL CHECK (size_bytes > 0),
  sha256             text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  room               text NOT NULL DEFAULT 'other' CHECK (room IN ('living_room', 'kitchen', 'bedroom', 'bathroom', 'terrace', 'facade', 'garage', 'storage', 'common_areas', 'pool', 'before_renovation', 'after_renovation', 'other')),
  title              text CHECK (length(title) <= 150),
  alt_es             text CHECK (length(alt_es) <= 300),
  alt_en             text CHECK (length(alt_en) <= 300),
  sort_order         integer NOT NULL DEFAULT 0,
  is_cover           boolean NOT NULL DEFAULT false,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS property_media_order_idx ON marketing.property_media (property_id, sort_order, created_at);
-- Una sola portada por inmueble.
CREATE UNIQUE INDEX IF NOT EXISTS property_media_cover_uq ON marketing.property_media (property_id) WHERE is_cover;

-- ── Documentos, planos, vídeos y visitas virtuales ──────────────────────────────
-- Archivo (contenedor público o privado según `visibility`) o enlace externo autorizado.
-- Los tipos administrativos (titularidad, reforma, otros) son siempre privados.
CREATE TABLE IF NOT EXISTS marketing.property_documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id        uuid NOT NULL REFERENCES marketing.properties (id) ON DELETE CASCADE,
  doc_type           text NOT NULL CHECK (doc_type IN ('floor_plan', 'video', 'virtual_tour', 'quality_report', 'brochure', 'energy_certificate', 'energy_label', 'other_public', 'title_deed', 'renovation', 'other_admin')),
  visibility         text NOT NULL DEFAULT 'private' CHECK (visibility IN ('public', 'private')),
  title              text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 150),
  title_en           text CHECK (length(title_en) <= 150),
  description        text CHECK (length(description) <= 1000),
  description_en     text CHECK (length(description_en) <= 1000),
  storage_key        text UNIQUE,
  original_filename  text CHECK (length(original_filename) <= 255),
  mime               text CHECK (mime IN ('application/pdf', 'image/webp')),
  size_bytes         integer CHECK (size_bytes > 0),
  sha256             text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  external_url       text CHECK (external_url IS NULL OR (external_url ~ '^https://[^\s]+$' AND length(external_url) <= 500)),
  sort_order         integer NOT NULL DEFAULT 0,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK ((storage_key IS NOT NULL AND external_url IS NULL AND mime IS NOT NULL AND size_bytes IS NOT NULL) OR (storage_key IS NULL AND external_url IS NOT NULL)),
  CHECK (doc_type NOT IN ('title_deed', 'renovation', 'other_admin') OR visibility = 'private'),
  CHECK (external_url IS NULL OR doc_type IN ('video', 'virtual_tour'))
);
CREATE INDEX IF NOT EXISTS property_documents_order_idx ON marketing.property_documents (property_id, sort_order, created_at);

-- ── Catálogo inicial de características ─────────────────────────────────────────
-- Las claves elevator, garage, storage, wardrobes conservan las de la ficha estática.
-- `parking` y `pool` (genéricos) conservan lo que constaba del inmueble existente sin
-- afirmar si el aparcamiento es comunitario ni si la piscina es privada o comunitaria.
INSERT INTO marketing.feature_catalog (key, label_es, label_en, icon, sort_order) VALUES
  ('elevator',                  'Ascensor',                                 'Lift',                          'elevator',  10),
  ('garage',                    'Garaje',                                   'Garage',                        'garage',    20),
  ('community_parking',         'Aparcamiento comunitario',                 'Communal parking',              'parking',   30),
  ('storage',                   'Trastero',                                 'Storage room',                  'storage',   40),
  ('terrace',                   'Terraza',                                  'Terrace',                       NULL,        50),
  ('balcony',                   'Balcón',                                   'Balcony',                       NULL,        60),
  ('private_garden',            'Jardín privado',                           'Private garden',                NULL,        70),
  ('community_garden',          'Jardín comunitario',                       'Communal garden',               NULL,        80),
  ('private_pool',              'Piscina privada',                          'Private swimming pool',         'pool',      90),
  ('community_pool',            'Piscina comunitaria',                      'Communal swimming pool',        'pool',     100),
  ('air_conditioning',          'Aire acondicionado',                       'Air conditioning',              'ac',       110),
  ('central_air_conditioning',  'Aire acondicionado centralizado',          'Central air conditioning',      'ac',       120),
  ('heating',                   'Calefacción',                              'Heating',                       NULL,       130),
  ('wardrobes',                 'Armarios empotrados',                      'Built-in wardrobes',            'wardrobes',140),
  ('equipped_kitchen',          'Cocina equipada',                          'Fitted kitchen',                NULL,       150),
  ('appliances',                'Electrodomésticos incluidos',              'Appliances included',           NULL,       160),
  ('double_glazing',            'Ventanas con doble acristalamiento',       'Double-glazed windows',         NULL,       170),
  ('electric_shutters',         'Persianas eléctricas',                     'Electric shutters',             NULL,       180),
  ('home_automation',           'Domótica',                                 'Home automation',               NULL,       190),
  ('video_intercom',            'Videoportero',                             'Video intercom',                NULL,       200),
  ('alarm',                     'Alarma',                                   'Alarm system',                  NULL,       210),
  ('security',                  'Vigilancia',                               'Security service',              NULL,       220),
  ('gated_community',           'Urbanización cerrada',                     'Gated community',               NULL,       230),
  ('sea_views',                 'Vistas al mar',                            'Sea views',                     NULL,       240),
  ('mountain_views',            'Vistas a la montaña',                      'Mountain views',                NULL,       250),
  ('accessibility',             'Accesibilidad',                            'Accessibility',                 NULL,       260),
  ('parking',                   'Aparcamiento',                             'Parking',                       'parking',  900),
  ('pool',                      'Piscina',                                  'Swimming pool',                 'pool',     910)
ON CONFLICT (key) DO NOTHING;

-- ── Referencias internas para los inmuebles que ya existen ──────────────────────
UPDATE marketing.properties p SET reference = 'INM-' || lpad(n.rn::text, 4, '0')
  FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) AS rn FROM marketing.properties) n
 WHERE p.id = n.id AND p.reference IS NULL;

-- ── Migración de la ficha estática de `mijas-diamante-44` ───────────────────────
-- Solo lo que constaba en frontend/src/data/inmuebles.js y en la fila de la 060.
-- Se rellena UNA vez (title_es IS NULL) y nunca se pisa lo que se haya editado después.
-- No se atribuye la superficie de 130 m² a útil ni a construida, no se inventa el tipo de
-- inmueble, el certificado energético, la planta, la orientación ni los gastos.
UPDATE marketing.properties SET
  title_es = 'Vivienda recién reformada de 130 m² en Mijas',
  title_en = 'Newly renovated 130 m² home in Mijas',
  description_es = E'Vivienda recién reformada de 130 m² en Mijas, en la Costa del Sol, con 3 habitaciones y 2 baños.\n\nCuenta con aire acondicionado en todas las estancias, armarios empotrados y ascensor.\n\nDispone además de garaje, aparcamiento, trastero y piscina.',
  description_en = E'Newly renovated 130 m² home in Mijas, on the Costa del Sol, with 3 bedrooms and 2 bathrooms.\n\nIt has air conditioning in every room, built-in wardrobes and a lift.\n\nIt also comes with a garage, a parking space, a storage room and a swimming pool.',
  operation = 'sale',
  declared_area_m2 = 130,
  bedrooms = 3,
  bathrooms = 2,
  condition = 'recently_renovated',
  country = 'ES',
  province = 'Málaga',
  municipality = 'Mijas',
  street = 'Calle Diamante',
  street_number = '44',
  -- La página muestra hoy la calle sin número: se conserva ese nivel de detalle.
  location_precision = 'street',
  booking_enabled = true,
  booking_mode = 'embed',
  visit_duration_minutes = 30,
  seo_title_es = 'Vivienda reformada de 130 m² y 3 hab. en Mijas · 365.000 € | Ledens',
  seo_title_en = 'Renovated 130 m² home with 3 bedrooms in Mijas · €365,000 | Ledens',
  seo_description_es = 'Vivienda recién reformada en Mijas (Málaga): 130 m², 3 habitaciones, 2 baños, ascensor, garaje, trastero y piscina. 365.000 €. Concierta tu visita.',
  seo_description_en = 'Newly renovated home in Mijas (Málaga): 130 m², 3 bedrooms, 2 bathrooms, lift, garage, storage room and swimming pool. €365,000. Book a viewing.',
  published_at = CASE WHEN status = 'published' THEN created_at END,
  status_changed_at = created_at,
  updated_at = now()
 WHERE slug = 'mijas-diamante-44' AND title_es IS NULL;

INSERT INTO marketing.property_features (property_id, feature_key, sort_order)
SELECT p.id, f.key, f.ord
  FROM marketing.properties p,
       (VALUES ('elevator', 1), ('garage', 2), ('parking', 3), ('storage', 4), ('pool', 5), ('air_conditioning', 6), ('wardrobes', 7)) AS f(key, ord)
 WHERE p.slug = 'mijas-diamante-44'
ON CONFLICT DO NOTHING;
