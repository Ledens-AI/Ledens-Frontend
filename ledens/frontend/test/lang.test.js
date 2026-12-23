import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveLang } from '../src/lib/lang.js';
import { PRIVATE_PATHS, SITEMAP_PATHS } from '../src/lib/pageSeo.js';

test('without a saved choice public pages are Spanish whatever the browser says', () => {
  for (const pathname of [...SITEMAP_PATHS, '/inmuebles/x', '/no-existe']) {
    assert.equal(resolveLang({ saved: null, pathname, browserLang: 'en-US' }), 'es', pathname);
  }
});

test('private pages still follow the browser', () => {
  for (const pathname of PRIVATE_PATHS) {
    assert.equal(resolveLang({ saved: null, pathname, browserLang: 'en-US' }), 'en', pathname);
    assert.equal(resolveLang({ saved: null, pathname, browserLang: 'fr-FR' }), 'es', pathname);
  }
});

test('the choice made with the switch wins everywhere', () => {
  for (const pathname of ['/', '/plataforma']) {
    assert.equal(resolveLang({ saved: 'en', pathname, browserLang: 'es-ES' }), 'en');
    assert.equal(resolveLang({ saved: 'es', pathname, browserLang: 'en-US' }), 'es');
  }
});
