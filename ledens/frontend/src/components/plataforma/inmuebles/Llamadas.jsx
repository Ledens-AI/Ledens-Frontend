import React, { useState } from 'react';
import { api } from './api.js';
import { ContactLinks } from './parts.jsx';
import { CALL_OUTCOME_ACTIONS, LANGUAGE, callStateInfo, fmtDateTime } from './format.js';
import { Badge } from '../finanzas/ui.jsx';

const NOTE_MAX = 2000;

/** Resultado y nota de UNA llamada. El resultado lo apunta el equipo tras la hora; nunca toca la reserva de Cal.com. */
function CallItem({ a, phone, readOnly, toast, onChanged }) {
  const [note, setNote] = useState(a.internal_note || '');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const state = callStateInfo(a.call_state);
  const started = new Date(a.starts_at).getTime() <= Date.now();
  const confirmed = a.status === 'confirmed';
  const noteDirty = note !== (a.internal_note || '');

  const run = async (body, ok) => {
    setBusy(true); setError('');
    try {
      const r = await api.setAppointment(a.id, { ...body, updatedAt: a.updated_at });
      toast?.(r.changed ? ok : 'Sin cambios que guardar.');
      await onChanged();
    } catch (e) {
      setError(e.message);
      if (e.status === 409) await onChanged();
    } finally { setBusy(false); }
  };

  return (
    <li className="imb-call">
      <span className="imb-when">Registrada el {fmtDateTime(a.created_at)}{a.updated_at && a.updated_at !== a.created_at ? ` · última novedad ${fmtDateTime(a.updated_at)}` : ''}</span>
      <span><strong>{fmtDateTime(a.starts_at)}</strong> <Badge bg={state.bg} fg={state.fg} icon={state.icon}>{state.label}</Badge>{a.outcome_at ? <span className="fin-muted"> · resultado apuntado el {fmtDateTime(a.outcome_at)}</span> : null}</span>
      {!readOnly && confirmed ? (
        <div className="imb-call-actions" role="group" aria-label="Resultado de la llamada">
          {CALL_OUTCOME_ACTIONS.map(([id, label, icon]) => {
            const needsStart = id !== 'cancelled' && !started;
            return (
              <button key={id} type="button" className={'fin-btn' + (a.outcome === id ? ' is-primary' : '')} aria-pressed={a.outcome === id}
                disabled={busy || needsStart || a.outcome === id} title={needsStart ? 'La llamada todavía no ha empezado' : undefined}
                onClick={() => run({ outcome: id }, `Llamada marcada como «${label.toLowerCase()}».`)}><i className={icon}></i>{label}</button>
            );
          })}
          {a.outcome ? <button type="button" className="fin-btn is-ghost" disabled={busy} onClick={() => run({ outcome: null }, 'Resultado quitado.')}>Quitar resultado</button> : null}
        </div>
      ) : null}
      <label className="fin-field"><span>Nota de la llamada (solo la ve el equipo)</span>
        <textarea rows={2} maxLength={NOTE_MAX} value={note} disabled={readOnly || busy} onChange={(e) => setNote(e.target.value)} placeholder="Qué se habló, qué quedó pendiente…" /></label>
      {!readOnly ? (
        <div className="imb-savebar">
          <button type="button" className="fin-btn" disabled={!noteDirty || busy} onClick={() => run({ note }, 'Nota de la llamada guardada.')}>{busy ? 'Guardando…' : 'Guardar nota'}</button>
          {noteDirty && !busy ? <button type="button" className="fin-btn is-ghost" onClick={() => setNote(a.internal_note || '')}>Descartar</button> : null}
          <span className="imb-counter">{note.length}/{NOTE_MAX}</span>
        </div>
      ) : null}
      {error ? <div className="fin-error-inline" role="alert">{error}</div> : null}
      {confirmed && phone ? <div className="imb-call-links"><ContactLinks phone={phone} variant="buttons" /></div> : null}
    </li>
  );
}

/**
 * «Llamadas» de la ficha del interesado: su próxima llamada, las solicitudes, el historial de llamadas con resultado
 * y nota de cada una y la invitación a continuar con una visita presencial. Cal.com sigue siendo la fuente de verdad
 * de horarios, cancelaciones y cambios: aquí solo se apunta el resultado de la conversación.
 */
export default function Llamadas({ rec, readOnly, toast, reload, onChanged }) {
  const [inviting, setInviting] = useState(false), [inviteError, setInviteError] = useState('');
  const calls = rec.appointments.filter((a) => a.kind === 'phone_call');
  const hasDone = calls.some((a) => a.outcome === 'done');
  const refresh = async () => { await reload(true); onChanged?.(); };

  const invite = async () => {
    if (!window.confirm('Se enviará a esta persona un correo para que concierte una visita presencial. ¿Continuar?')) return;
    setInviting(true); setInviteError('');
    try {
      await api.inviteToVisit(rec.id);
      toast?.('Invitación a la visita enviada.');
      await refresh();
    } catch (e) { setInviteError(e.message); } finally { setInviting(false); }
  };

  return (
    <section className="fin-section imb-section" id="imb-sec-llamadas">
      <h3><i className="ri-phone-line"></i>Llamadas telefónicas</h3>
      <dl className="fin-dl">
        <dt>Próxima llamada</dt>
        <dd>{rec.next_call
          ? <><strong>{fmtDateTime(rec.next_call.starts_at)}</strong> <Badge bg={callStateInfo('confirmada').bg} fg={callStateInfo('confirmada').fg} icon={callStateInfo('confirmada').icon}>Reserva confirmada</Badge></>
          : rec.call_pending
            ? <><Badge bg={callStateInfo('pendiente').bg} fg={callStateInfo('pendiente').fg} icon={callStateInfo('pendiente').icon}>Pendiente</Badge> <span className="fin-muted">Pidió una llamada y todavía no ha elegido hora en Cal.com</span></>
            : <span className="fin-muted">Ninguna llamada futura confirmada</span>}</dd>
      </dl>

      {rec.call_requests?.length ? (
        <>
          <h4 className="imb-h4">Solicitudes de llamada ({rec.call_requests.length})</h4>
          <ul className="imb-timeline">{rec.call_requests.map((c) => (
            <li key={c.id}>
              <span className="imb-when">{fmtDateTime(c.created_at)} · idioma preferido: {LANGUAGE[c.preferred_language] || c.preferred_language}</span>
              {c.reason ? <span style={{ whiteSpace: 'pre-wrap' }}>«{c.reason}»</span> : <span className="fin-muted">Sin motivo indicado</span>}
            </li>
          ))}</ul>
        </>
      ) : null}

      {calls.length ? (
        <>
          <h4 className="imb-h4">Historial de llamadas</h4>
          <ul className="imb-timeline imb-calls">{calls.map((a) => <CallItem key={`${a.id}:${a.updated_at}`} a={a} phone={rec.contact.phone} readOnly={readOnly} toast={toast} onChanged={refresh} />)}</ul>
        </>
      ) : <p className="fin-muted">{rec.call_requests?.length ? 'Todavía no hay ninguna llamada reservada.' : 'No ha pedido ninguna llamada.'}</p>}

      {!readOnly && hasDone ? (
        <div className="imb-call-next">
          <button type="button" className="fin-btn is-primary" disabled={inviting} onClick={invite}><i className="ri-home-smile-line"></i>{inviting ? 'Enviando…' : 'Invitar a una visita presencial'}</button>
          {inviteError ? <div className="fin-error-inline" role="alert">{inviteError}</div> : null}
        </div>
      ) : null}

      <p className="imb-notice" style={{ marginTop: 12 }}><i className="ri-information-line"></i><span>Las llamadas se reservan, cambian y cancelan en Cal.com y aquí solo se reflejan. Apuntar un resultado no crea, mueve ni cancela la reserva. Por seguridad no se muestra el enlace de gestión: con él cualquiera podría cancelarla. Las llamadas no cambian el estado comercial del interesado.</span></p>
    </section>
  );
}
