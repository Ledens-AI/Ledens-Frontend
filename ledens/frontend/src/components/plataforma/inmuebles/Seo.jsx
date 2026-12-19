import React, { useMemo, useState } from 'react';
import { Field, Grid, Section, Text } from './ui.jsx';

// Plataformas del generador de enlaces. utm_source / utm_medium en minúsculas simples: la
// web conserva source, medium, campaign y content (lib/attribution.js) con cada consulta.
export const PLATFORMS = [
  { id: 'idealista', name: 'Idealista', source: 'idealista', medium: 'portal', icon: 'ri-home-smile-line' },
  { id: 'fotocasa', name: 'Fotocasa', source: 'fotocasa', medium: 'portal', icon: 'ri-home-4-line' },
  { id: 'habitaclia', name: 'Habitaclia', source: 'habitaclia', medium: 'portal', icon: 'ri-community-line' },
  { id: 'pisos', name: 'Pisos.com', source: 'pisos_com', medium: 'portal', icon: 'ri-building-line' },
  { id: 'facebook', name: 'Facebook', source: 'facebook', medium: 'social', icon: 'ri-facebook-circle-line' },
  { id: 'instagram', name: 'Instagram', source: 'instagram', medium: 'social', icon: 'ri-instagram-line' },
  { id: 'google', name: 'Google', source: 'google', medium: 'cpc', icon: 'ri-google-line' },
  { id: 'whatsapp', name: 'WhatsApp', source: 'whatsapp', medium: 'messaging', icon: 'ri-whatsapp-line' },
];
const clean = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);

export function utmUrl(origin, slug, platform, { campaign, content }) {
  const u = new URL(`/inmuebles/${slug}`, origin);
  u.searchParams.set('utm_source', platform.source);
  u.searchParams.set('utm_medium', platform.medium);
  u.searchParams.set('utm_campaign', clean(campaign) || clean(slug).replace(/-/g, '_'));
  if (clean(content)) u.searchParams.set('utm_content', clean(content));
  return u.toString();
}

const clipText = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

function recommendations({ title, description, hasImage, photosCount, lang }) {
  const out = [];
  const L = title.length; const D = description.length;
  out.push([L >= 30 && L <= 60, L < 30 ? `El título (${lang}) es corto (${L}). Apunta a 30–60 caracteres.` : L > 60 ? `El título (${lang}) mide ${L}: Google lo cortará a ~60.` : `Título (${lang}) con buena longitud (${L}).`]);
  out.push([D >= 70 && D <= 155, D < 70 ? `La descripción (${lang}) es corta (${D}). Apunta a 70–155 caracteres.` : D > 155 ? `La descripción (${lang}) mide ${D}: se cortará a ~155.` : `Descripción (${lang}) con buena longitud (${D}).`]);
  if (lang === 'ES') {
    out.push([hasImage, hasImage ? 'Hay imagen para compartir en redes.' : 'Sin fotografías no hay imagen al compartir en WhatsApp, Facebook o Google.']);
    out.push([photosCount >= 5, photosCount >= 5 ? `${photosCount} fotografías: buena cobertura.` : 'Recomendado: al menos 5 fotografías reales.']);
  }
  return out;
}

/** SEO, vistas previas al compartir y generador de enlaces con UTM. */
export default function Seo({ f, set, errors, p, photos, seoDefaults, dirty, siteOrigin }) {
  const [lang, setLang] = useState('es');
  const [campaign, setCampaign] = useState('');
  const [content, setContent] = useState('');
  const [copied, setCopied] = useState('');
  const L = lang.toUpperCase();
  const def = seoDefaults?.[lang] || { title: '', description: '' };
  const title = (lang === 'es' ? f.seoTitleEs : f.seoTitleEn) || def.title;
  const description = (lang === 'es' ? f.seoDescriptionEs : f.seoDescriptionEn) || def.description;
  const og = photos.find((x) => x.id === f.ogMediaId) || photos.find((x) => x.isCover) || photos[0] || null;
  const url = `${siteOrigin}/inmuebles/${f.slug || p.slug}`;
  const host = new URL(siteOrigin).host;
  const recs = useMemo(() => recommendations({ title, description, hasImage: !!og, photosCount: photos.length, lang: L }), [title, description, og, photos.length, L]);
  const camp = campaign || f.campaignId || '';
  const copy = async (key, text) => {
    try { await navigator.clipboard.writeText(text); setCopied(key); setTimeout(() => setCopied((c) => (c === key ? '' : c)), 1800); } catch { window.prompt('Copia el enlace:', text); }
  };
  const unpublished = !['published', 'reserved', 'sold'].includes(p.status);

  return (
    <>
      <Section title="SEO y compartición" hint="Si dejas un campo vacío se usa el texto recomendado, generado con los datos guardados de la ficha. Los cambios se ven en cuanto guardas, sin desplegar la web.">
        <Grid>
          <Text f={f} k="seoTitleEs" set={set} errors={errors} label="Título SEO (ES)" max={120} placeholder={seoDefaults?.es?.title} wide />
          <Text f={f} k="seoDescriptionEs" set={set} errors={errors} label="Descripción SEO (ES)" max={320} multiline rows={3} placeholder={seoDefaults?.es?.description} />
          <Text f={f} k="seoTitleEn" set={set} errors={errors} label="Título SEO (EN)" max={120} placeholder={seoDefaults?.en?.title} wide />
          <Text f={f} k="seoDescriptionEn" set={set} errors={errors} label="Descripción SEO (EN)" max={320} multiline rows={3} placeholder={seoDefaults?.en?.description} />
          <Field label="Imagen para compartir" id="seo-og" hint="Por defecto, la portada.">
            <select id="seo-og" value={f.ogMediaId || ''} onChange={(e) => set('ogMediaId', e.target.value)} aria-invalid={errors?.ogMediaId ? true : undefined}>
              <option value="">Portada del inmueble</option>
              {photos.map((x, i) => <option key={x.id} value={x.id}>{x.title || x.filename || `Fotografía ${i + 1}`}{x.isCover ? ' (portada)' : ''}</option>)}
            </select>
            {errors?.ogMediaId ? <small className="inma-err" role="alert">{errors.ogMediaId}</small> : null}
          </Field>
          <Text f={f} k="campaignId" set={set} errors={errors} label="Identificador de campaña" hint="Minúsculas, números y guiones bajos. Se usa en los enlaces UTM." />
        </Grid>
      </Section>

      <Section title="Vista previa" hint={dirty ? 'Refleja lo escrito en el formulario; los datos del inmueble (precio, habitaciones…) son los últimos guardados.' : 'Así lo verán buscadores y redes sociales.'}
        actions={<div className="fin-segmented" role="group" aria-label="Idioma de la vista previa">{['es', 'en'].map((l) => <button key={l} type="button" className={lang === l ? 'is-on' : ''} aria-pressed={lang === l} onClick={() => setLang(l)}>{l.toUpperCase()}</button>)}</div>}>
        <div className="inma-previews">
          <div>
            <h3>Resultado en Google</h3>
            <div className="inma-serp">
              <span className="inma-serp-url">{host} › inmuebles › {f.slug || p.slug}</span>
              <span className="inma-serp-title">{clipText(title || 'Sin título', 60)}</span>
              <span className="inma-serp-desc">{clipText(description || 'Sin descripción', 155)}</span>
            </div>
          </div>
          <div>
            <h3>Al compartir (WhatsApp, Facebook)</h3>
            <div className="inma-share">
              {og ? <img src={og.url} alt="" /> : <div className="inma-share-empty"><i className="ri-image-line" aria-hidden="true"></i>Sin imagen</div>}
              <div><span className="inma-share-host">{host.toUpperCase()}</span><strong>{clipText(title || 'Sin título', 70)}</strong><span>{clipText(description || '', 110)}</span></div>
            </div>
          </div>
        </div>
        <ul className="inma-recs">
          {recs.map(([ok, text]) => <li key={text} className={ok ? 'is-ok' : 'is-warn'}><i className={ok ? 'ri-check-line' : 'ri-error-warning-line'} aria-hidden="true"></i>{text}</li>)}
        </ul>
      </Section>

      <Section title="Enlaces con seguimiento (UTM)" hint="Un enlace por canal: cada consulta guarda de dónde llegó la persona, y lo verás en Interesados.">
        {unpublished ? <p className="inma-warnline"><i className="ri-information-line" aria-hidden="true"></i> La ficha no está publicada: estos enlaces mostrarán «no disponible» hasta que la publiques.</p> : null}
        <Grid>
          <Field label="Campaña" id="utm-c" hint={`Por defecto: ${clean(f.campaignId) || clean(f.slug || p.slug).replace(/-/g, '_')}`}><input id="utm-c" value={campaign} placeholder={f.campaignId} onChange={(e) => setCampaign(e.target.value)} maxLength={60} /></Field>
          <Field label="Contenido (opcional)" id="utm-k" hint="Para distinguir anuncios o versiones."><input id="utm-k" value={content} onChange={(e) => setContent(e.target.value)} maxLength={60} /></Field>
        </Grid>
        <ul className="inma-utm">
          {PLATFORMS.map((pl) => {
            const link = utmUrl(siteOrigin, f.slug || p.slug, pl, { campaign: camp, content });
            return (
              <li key={pl.id}>
                <span className="inma-utm-name"><i className={pl.icon} aria-hidden="true"></i> {pl.name}</span>
                <input readOnly value={link} aria-label={`Enlace para ${pl.name}`} onFocus={(e) => e.target.select()} />
                <button type="button" className="fin-btn is-small" onClick={() => copy(pl.id, link)}><i className={copied === pl.id ? 'ri-check-line' : 'ri-file-copy-line'} aria-hidden="true"></i> {copied === pl.id ? 'Copiado' : 'Copiar'}</button>
              </li>
            );
          })}
        </ul>
      </Section>
    </>
  );
}
