// Idioma de la web (ES / EN). Puro (sin React): lo usan I18nProvider y los tests.
import { isPrivatePath } from './pageSeo.js';

export const LANGS = ['es', 'en'];

/** `saved`: la elección del selector (o null). Sin ella, las páginas públicas salen en español
 * sea cual sea el navegador; las privadas (PRIVATE_PATHS) siguen el idioma del navegador. */
export function resolveLang({ saved, pathname, browserLang }) {
  if (LANGS.includes(saved)) return saved;
  if (!isPrivatePath(pathname)) return 'es';
  return String(browserLang || '').toLowerCase().startsWith('en') ? 'en' : 'es';
}
