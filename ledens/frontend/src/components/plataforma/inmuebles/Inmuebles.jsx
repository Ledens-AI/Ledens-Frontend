import React, { useCallback, useEffect, useRef, useState } from 'react';
import Lista from './Lista.jsx';
import Editor from './Editor.jsx';
import Interesados from './Interesados.jsx';
import Visitas from './Visitas.jsx';
import '../../../styles/finanzas.css';
import '../../../styles/inmuebles-admin.css';

/* Inmuebles en /plataforma (lazy-loaded by Plataforma.jsx; admins only). Backend:
 * /api/inmuebles/admin (ledens/backend/src/routes/inmueblesAdmin.js), which enforces the
 * role, the origin and every validation; this screen only mirrors it.
 * screen: 'propiedades' | 'interesados' | 'visitas'. */
const LEAVE = 'Tienes cambios sin guardar en el inmueble. Si sales se perderán. ¿Salir de todos modos?';

export default function Inmuebles({ screen, nav, readOnly, toast }) {
  const [view, setView] = useState(null); // null (list) | { id, preview }
  const [slug, setSlug] = useState(''); // filter handed to Interesados / Visitas
  const [current, setCurrent] = useState(screen);
  const dirty = useRef(false);
  const onDirty = useCallback((d) => { dirty.current = d; }, []);

  // Plataforma asks before navigating away from the sidebar (go()), and the browser before closing the tab.
  useEffect(() => {
    window.__ledensLeaveGuard = () => dirty.current && !window.confirm(LEAVE);
    const before = (e) => { if (dirty.current) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', before);
    return () => { window.removeEventListener('beforeunload', before); delete window.__ledensLeaveGuard; };
  }, []);
  // A sidebar click (nav changes even on the same screen) returns to the section's start.
  useEffect(() => { setView(null); setSlug(''); setCurrent(screen); window.scrollTo(0, 0); }, [screen, nav]);

  const back = () => { if (dirty.current && !window.confirm(LEAVE)) return; dirty.current = false; setView(null); window.scrollTo(0, 0); };
  if (current === 'interesados') return <Interesados slug={slug} toast={toast} readOnly={readOnly} />;
  if (current === 'visitas') return <Visitas slug={slug} />;
  if (view) return <Editor key={view.id} id={view.id} initialPreview={view.preview} onBack={back} onDirty={onDirty} toast={toast} readOnly={readOnly} />;
  return <Lista toast={toast} readOnly={readOnly} onOpen={(id, o) => { setView({ id, preview: !!o?.preview }); window.scrollTo(0, 0); }}
    onLeads={(s) => { setSlug(typeof s === 'string' ? s : ''); setCurrent('interesados'); }} onVisits={(s) => { setSlug(typeof s === 'string' ? s : ''); setCurrent('visitas'); }} />;
}
