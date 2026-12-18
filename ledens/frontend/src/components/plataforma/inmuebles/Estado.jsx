import React, { useEffect, useState } from 'react';
import { api } from './apiPropiedades.js';
import { ACTION, STATUS } from './schema.js';
import { Badge, Dialog, ErrorBox } from '../finanzas/ui.jsx';

const EXPLAIN = {
  published: 'La ficha pasa a ser pública en la web, en el listado y en los buscadores, y se abre la reserva de visitas si está activada.',
  withdrawn: 'La ficha deja de ser pública y de aceptar consultas nuevas. Se conservan los datos, las fotografías, los interesados y las visitas ya reservadas. Los enlaces de reserva de Cal.com que ya se hayan compartido seguirán funcionando hasta que canceles las visitas desde Cal.com.',
  reserved: 'La ficha sigue visible con la etiqueta «Reservado» y deja de aceptar consultas y visitas nuevas.',
  sold: 'La ficha sigue visible con la etiqueta «Vendido» (sin precio de oferta activo) y deja de aceptar consultas y visitas nuevas.',
  archived: 'La ficha sale de la web y del listado de trabajo. No se borra nada: puedes recuperarla como borrador.',
  draft: 'La ficha vuelve a ser un borrador privado.',
};

/**
 * Cambio de estado con su confirmación. Publicar desde borrador/retirado comprueba en el
 * servidor los requisitos y pide confirmar que las fotografías son reales; el servidor es
 * quien decide, este diálogo solo lo explica.
 */
export default function Estado({ id, title, from, to, version, onClose, onDone, toast }) {
  const publishing = to === 'published' && ['draft', 'withdrawn'].includes(from);
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [missing, setMissing] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (publishing) api.get(id).then(setInfo, (e) => setError(e.message)); }, [id, publishing]);
  const act = ACTION[to] || { label: to };
  const run = async () => {
    setBusy(true); setError(''); setMissing(null);
    try {
      const r = await api.setStatus(id, to, { ...(Number.isInteger(version) ? { version } : {}), ...(publishing ? { confirmPhotos: true } : {}) });
      const n = r.upcomingVisits;
      toast?.(`«${title}»: ${STATUS[to].label.toLowerCase()}${n && !['published', 'draft'].includes(to) ? `. Hay ${n} visita${n === 1 ? '' : 's'} futura${n === 1 ? '' : 's'} confirmada${n === 1 ? '' : 's'}: revísalas en Visitas.` : ''}`);
      onDone(r);
    } catch (e) {
      if (e.code === 'not_ready') setMissing(e.data?.missing || []);
      setError(e.message);
    } finally { setBusy(false); }
  };
  const photos = info?.photos || [];
  const blocked = publishing && (!info || !info.readiness.canPublish);
  const reqs = info?.readiness?.missing?.filter((m) => m.required !== false) || [];
  return (
    <Dialog title={`${act.label}: ${title}`} onClose={onClose} wide={publishing}
      actions={<><button type="button" className="fin-btn" onClick={onClose}>Cancelar</button>
        <button type="button" className={'fin-btn ' + (to === 'archived' || to === 'withdrawn' ? 'is-danger' : 'is-primary')} disabled={busy || blocked || (publishing && !confirm)} onClick={run}>{busy ? 'Un momento…' : act.label}</button></>}>
      <p>{EXPLAIN[to]}</p>
      <p className="fin-muted">Estado actual: <Badge bg={STATUS[from].bg} fg={STATUS[from].fg}>{STATUS[from].label}</Badge> → <Badge bg={STATUS[to].bg} fg={STATUS[to].fg}>{STATUS[to].label}</Badge></p>
      {publishing && !info && !error && <p className="fin-muted">Comprobando requisitos…</p>}
      {publishing && info && (
        <>
          <h3>Requisitos para publicar ({info.readiness.percent}% completado)</h3>
          {reqs.length === 0
            ? <p className="fin-ok"><i className="ri-check-double-line" aria-hidden="true"></i> Todos los requisitos obligatorios están cumplidos.</p>
            : <ul className="inma-reqs">{reqs.map((m) => <li key={m.key}><i className="ri-close-circle-line" aria-hidden="true"></i><span><strong>{m.label}</strong>{m.hint ? <small>{m.hint}</small> : null}</span></li>)}</ul>}
          {info.readiness.canPublish && (
            <>
              <div className="inma-confirm-photos">{photos.slice(0, 6).map((ph) => <img key={ph.id} src={ph.thumbUrl} alt={ph.altEs || ''} />)}{photos.length > 6 ? <span>+{photos.length - 6}</span> : null}</div>
              <label className="inma-confirm"><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> Confirmo que las fotografías son reales de este inmueble y que los datos publicados son correctos.</label>
            </>
          )}
        </>
      )}
      {error && !missing ? <ErrorBox message={error} /> : null}
      {missing ? <ErrorBox message={`${error}`} /> : null}
    </Dialog>
  );
}
