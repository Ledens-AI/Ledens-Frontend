import React, { useEffect, useState } from 'react';
import { api } from './apiPropiedades.js';
import PropertyView from '../../inmuebles/PropertyView.jsx';
import { LangOverride } from '../../../i18n/I18nContext.jsx';
import { ErrorBox } from '../finanzas/ui.jsx';
import '../../../styles/inmuebles.css';

/** Vista previa a pantalla completa: la ficha pública real, con lo GUARDADO, en ES o EN. El formulario de visita no envía nada. */
export default function Preview({ pid, dirty, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [lang, setLang] = useState('es');
  const load = () => api.preview(pid).then((r) => { setData(r.property); setError(''); }, (e) => setError(e.message));
  useEffect(() => { load(); }, [pid]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [onClose]);
  return (
    <div className="inma-preview" role="dialog" aria-modal="true" aria-label="Vista previa del inmueble">
      <div className="inma-preview-bar">
        <button type="button" className="fin-btn" onClick={onClose}><i className="ri-close-line" aria-hidden="true"></i> Cerrar vista previa</button>
        <div className="fin-segmented" role="group" aria-label="Idioma">
          {['es', 'en'].map((l) => <button key={l} type="button" className={lang === l ? 'is-on' : ''} aria-pressed={lang === l} onClick={() => setLang(l)}>{l.toUpperCase()}</button>)}
        </div>
        <span className="fin-muted">{dirty ? 'Muestra lo guardado: tienes cambios sin guardar.' : 'Muestra lo guardado.'}</span>
        <button type="button" className="fin-btn is-ghost" onClick={load}><i className="ri-refresh-line" aria-hidden="true"></i> Actualizar</button>
      </div>
      <div className="inma-preview-body">
        {error ? <ErrorBox message={error} onRetry={load} /> : !data ? <p className="fin-muted">Cargando…</p> : (
          <LangOverride lang={lang}><PropertyView property={data} preview onOpenLead={() => {}} /></LangOverride>
        )}
      </div>
    </div>
  );
}
