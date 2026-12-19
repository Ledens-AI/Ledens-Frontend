import React, { useCallback, useEffect, useRef, useState } from 'react';
import Lista from './Lista.jsx';
import Editor from './Editor.jsx';
import Interesados from './Interesados.jsx';
import Agenda from './Agenda.jsx';
import Captacion from './Captacion.jsx';
import '../../../styles/finanzas.css';
import '../../../styles/inmueblesAdmin.css';
import '../../../styles/inmuebles-admin.css';

/* Inmuebles en /plataforma (lazy-loaded by Plataforma.jsx; admins only). Dos mitades:
 *  · Gestión de inmuebles (propiedades): crear, editar, publicar… → /api/inmuebles/admin/propiedades|fotos|documentos
 *    (ledens/backend/src/routes/inmueblesAdmin.js, apiPropiedades.js).
 *  · Gestión comercial (interesados, agenda de visitas, captación) → /api/inmuebles/admin/consultas|visitas|…
 *    (ledens/backend/src/marketing/admin.js, api.js).
 * El servidor comprueba el rol, el origen y cada validación; estas pantallas solo lo reflejan.
 * screen: 'propiedades' | 'interesados' | 'agenda' | 'captacion'. */
const LEAVE = 'Tienes cambios sin guardar en el inmueble. Si sales se perderán. ¿Salir de todos modos?';

const HEAD = {
  interesados: ['Interesados en inmuebles', 'Personas que han consultado un inmueble en venta: estado comercial, visitas y notas internas.'],
  agenda: ['Agenda de visitas', 'Visitas reservadas en Cal.com, por día y en hora de Madrid.'],
  captacion: ['Captación', 'De dónde llegan los interesados y qué modalidad y plazo de compra declaran.'],
};

export default function Inmuebles({ screen = 'propiedades', nav, readOnly, toast, viewAs }) {
  const [view, setView] = useState(null); // null (list) | { id, preview }
  const [slug, setSlug] = useState(''); // inmueble that Interesados / Agenda open filtered by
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

  if (current !== 'propiedades') {
    const [title, text] = HEAD[current] || HEAD.interesados;
    return (
      <div className="fin-stack">
        <div className="fin-page-head">
          <h1>{title}</h1>
          <p>{text}</p>
        </div>
        {viewAs ? (
          <div className="fin-card imb-notice"><i className="ri-eye-line"></i>
            <span>Estás en «Ver como»: los datos de interesados solo se muestran con tu propia sesión de administrador.</span></div>
        ) : current === 'agenda' ? <Agenda key={slug} toast={toast} readOnly={readOnly} inmueble={slug} />
          : current === 'captacion' ? <Captacion />
          : <Interesados key={slug} toast={toast} readOnly={readOnly} inmueble={slug} />}
      </div>
    );
  }
  if (view) return <Editor key={view.id} id={view.id} initialPreview={view.preview} onBack={back} onDirty={onDirty} toast={toast} readOnly={readOnly} />;
  return <Lista toast={toast} readOnly={readOnly} onOpen={(id, o) => { setView({ id, preview: !!o?.preview }); window.scrollTo(0, 0); }}
    onLeads={(s) => { setSlug(typeof s === 'string' ? s : ''); setCurrent('interesados'); }} onVisits={(s) => { setSlug(typeof s === 'string' ? s : ''); setCurrent('agenda'); }} />;
}
