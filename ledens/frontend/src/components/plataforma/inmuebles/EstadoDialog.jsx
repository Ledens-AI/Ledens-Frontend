import React, { useState } from 'react';
import { api } from './api.js';
import { STATUS_IDS, statusInfo } from './format.js';
import { Dialog } from '../finanzas/ui.jsx';

/* Cambio rápido del estado comercial desde la tabla. Solo etiqueta el seguimiento: no crea,
 * cancela ni confirma ninguna visita (eso es de Cal.com). Manda la versión que se leyó
 * (`updatedAt`): si otra persona —o una reserva de Cal.com— cambió la consulta, el servidor lo
 * rechaza y se recarga la lista en vez de pisar el cambio. */
export default function EstadoDialog({ row, onClose, onDone }) {
  const [status, setStatus] = useState(row.status);
  // Versión que se leyó (estado y `updated_at`): tras un 409 se vuelve a leer, para que
  // «revisa y vuelve a guardar» pueda funcionar sin cerrar el diálogo.
  const [base, setBase] = useState({ status: row.status, updatedAt: row.updated_at });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setSaving(true); setError('');
    try {
      const r = await api.update(row.id, { status, updatedAt: base.updatedAt });
      onDone(r, `${row.full_name}: ${statusInfo(status).label}.`);
    } catch (e) {
      setSaving(false); setError(e.message);
      if (e.status === 409) {
        onDone(null, null); // refresca la lista de fondo; el aviso se queda aquí
        try {
          const d = await api.detail(row.id);
          setBase({ status: d.status, updatedAt: d.updated_at });
          setError(`${e.message} Ahora está en «${statusInfo(d.status).label}»: elige el estado y guarda de nuevo.`);
        } catch { /* el aviso del servidor ya explica qué hacer; sin la versión nueva hay que reabrir */ }
      }
    }
  };
  return (
    <Dialog title="Cambiar estado comercial" onClose={saving ? undefined : onClose}
      actions={<>
        <button type="button" className="fin-btn" onClick={onClose} disabled={saving}>Cancelar</button>
        <button type="button" className="fin-btn is-primary" onClick={save} disabled={saving || status === base.status}>{saving ? 'Guardando…' : 'Guardar'}</button>
      </>}>
      <p><strong>{row.full_name}</strong><span className="fin-muted"> · {row.property_title}</span></p>
      <label className="fin-field"><span>Estado comercial</span>
        <select value={status} onChange={(e) => { setStatus(e.target.value); setError(''); }} autoFocus>
          {STATUS_IDS.map((id) => <option key={id} value={id}>{statusInfo(id).label}</option>)}
        </select></label>
      {status === 'visita_confirmada' && !row.next_visit_at
        ? <p className="fin-warn"><i className="ri-error-warning-line"></i><span>Esta persona no tiene ninguna visita confirmada en Cal.com. Puedes dejarlo así, pero la etiqueta no crea la reserva.</span></p> : null}
      <p className="imb-notice"><i className="ri-information-line"></i><span>El estado comercial es una etiqueta de seguimiento: no crea, cancela ni confirma visitas. Las reservas se gestionan en Cal.com.</span></p>
      {error ? <div className="fin-error-inline" role="alert">{error}</div> : null}
    </Dialog>
  );
}
