import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { PRIVATE_PATHS, routeKind } from '../src/lib/pageSeo.js';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const config = JSON.parse(read('public/staticwebapp.config.json'));
// Como Static Web Apps: gana la primera regla que encaja; el comodín solo va al final.
const ruleFor = (path) => config.routes.find((r) => (r.route.endsWith('*') ? path.startsWith(r.route.slice(0, -1)) : path === r.route));

test('every route of App.jsx is classified for search engines', () => {
  const routes = [...read('src/App.jsx').matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]).filter((p) => p !== '*');
  assert.ok(routes.length > 8);
  for (const r of routes) {
    const sample = r.replace(':slug', r.startsWith('/servicios') ? 'pladur' : 'un-slug').replace(':token', 'abc12345');
    assert.notEqual(routeKind(sample), 'unknown', `${r} is neither public nor private in lib/pageSeo.js`);
  }
});

test('private routes answer noindex and still serve the application', () => {
  for (const p of PRIVATE_PATHS) {
    for (const path of p === '/h' ? ['/h/abc12345'] : [p, `${p}/`]) {
      const rule = ruleFor(path);
      assert.equal(rule?.headers?.['X-Robots-Tag'], 'noindex', path);
      assert.equal(rule.rewrite, '/index.html', path);
    }
  }
});

test('no route is covered by an earlier wildcard', () => {
  // Azure rechaza el despliegue entero («A route is covered up by a wildcard route»): «/auth*» ya cubre
  // «/auth/». El emulador local no lo valida ni resuelve el comodín igual que la nube.
  config.routes.forEach((r, i) => {
    const cover = config.routes.slice(0, i).find((w) => w.route.endsWith('*') && r.route.startsWith(w.route.slice(0, -1)));
    assert.ok(!cover, `${r.route} queda tapada por ${cover?.route}`);
  });
});

test('noindex does not restrict who gets in', () => {
  for (const r of config.routes) assert.equal(r.allowedRoles, undefined, r.route);
});

test('public pages and crawler files are never noindex', () => {
  for (const p of ['/', '/servicios/pladur', '/inmuebles', '/inmuebles/x', '/privacidad', '/terminos', '/cookies', '/robots.txt', '/sitemap.xml']) {
    assert.equal(ruleFor(p)?.headers?.['X-Robots-Tag'], undefined, p);
  }
});

test('the web version of the app is noindex and keeps its rewrites', () => {
  for (const p of ['/movil/', '/movil/index.html', '/movil/acceso', '/movil/admin', '/movil/jefe', '/movil/cliente']) {
    assert.equal(ruleFor(p)?.headers?.['X-Robots-Tag'], 'noindex', p);
  }
  assert.equal(ruleFor('/movil/acceso').rewrite, '/movil/index.html');
});

test('robots.txt blocks nothing and names both sitemaps', () => {
  const txt = read('public/robots.txt');
  assert.doesNotMatch(txt, /^Disallow:\s*\S/m);
  assert.match(txt, /^Sitemap: https:\/\/ledens\.es\/sitemap\.xml$/m);
  assert.match(txt, /^Sitemap: https:\/\/ledens\.es\/api\/inmuebles\/sitemap\.xml$/m);
});

test('www goes to the canonical host keeping path, query and fragment', () => {
  const script = read('index.html').match(/<script>([\s\S]*?)<\/script>/)[1];
  const run = (hostname) => {
    let to = null;
    vm.runInNewContext(script, { location: { hostname, pathname: '/invitacion', search: '?error=a%20b', hash: '#tok_123', replace: (u) => { to = u; } } });
    return to;
  };
  assert.equal(run('www.ledens.es'), 'https://ledens.es/invitacion?error=a%20b#tok_123');
  for (const h of ['ledens.es', 'localhost', 'ambitious-island-05d1d8a03.2.azurestaticapps.net']) assert.equal(run(h), null, h);
});

test('the deploy workflow sets the canonical PUBLIC_APP_URL', () => {
  const wf = read('../../.github/workflows/deploy-backend.yml');
  assert.match(wf, /^\s*PUBLIC_APP_URL:\s+https:\/\/ledens\.es$/m);
  assert.match(wf, /--set-env-vars "PUBLIC_APP_URL=\$\{\{ env\.PUBLIC_APP_URL \}\}"/);
});
