import React from 'react';
import { Badge } from '../finanzas/ui.jsx';
import { buyerTypeInfo, isAgency, mailtoUrl, modeInfo, statusInfo, telUrl, whatsappUrl } from './format.js';

// Piezas pequeñas compartidas por Interesados, Agenda y la ficha.
export function StatusBadge({ id }) {
  const s = statusInfo(id);
  return <Badge bg={s.bg} fg={s.fg} icon={s.icon}>{s.label}</Badge>;
}
export function ModeBadge({ id }) {
  if (!id) return <span className="fin-muted">—</span>;
  const m = modeInfo(id);
  return <Badge bg={m.bg} fg={m.fg} icon={m.icon}>{m.label}</Badge>;
}

/** Una inmobiliaria se marca como tal; un particular, por su modalidad de compra. */
export function BuyerBadge({ r }) {
  if (isAgency(r)) { const b = buyerTypeInfo('inmobiliaria'); return <Badge bg={b.bg} fg={b.fg} icon={b.icon}>{b.label}</Badge>; }
  return <ModeBadge id={r?.purchase_mode} />;
}

const stop = (e) => e.stopPropagation();

/**
 * WhatsApp, llamar y correo. «icons» = botones de icono con ayuda (tabla); «buttons» = botones con
 * texto (ficha y tarjetas del móvil). WhatsApp se abre fuera, sin texto precargado y sin enviar
 * el referrer; llamar y escribir los resuelve el sistema del equipo (tel: / mailto:).
 */
export function ContactLinks({ phone, email, variant = 'icons' }) {
  const wa = whatsappUrl(phone), tel = telUrl(phone), mail = mailtoUrl(email);
  if (variant === 'buttons') {
    return (
      <>
        {wa ? <a className="fin-btn is-wa" href={wa} target="_blank" rel="noopener noreferrer"><i className="ri-whatsapp-line"></i>WhatsApp</a> : null}
        {tel ? <a className="fin-btn" href={tel}><i className="ri-phone-line"></i>Llamar</a> : null}
        {mail ? <a className="fin-btn" href={mail}><i className="ri-mail-line"></i>Correo</a> : null}
      </>
    );
  }
  return (
    <span className="imb-actions" onClick={stop}>
      {wa ? <a className="fin-iconbtn is-wa" href={wa} target="_blank" rel="noopener noreferrer" title="Contactar por WhatsApp" aria-label="Contactar por WhatsApp (se abre en otra pestaña)"><i className="ri-whatsapp-line"></i></a> : null}
      {tel ? <a className="fin-iconbtn" href={tel} title="Llamar por teléfono" aria-label="Llamar por teléfono"><i className="ri-phone-line"></i></a> : null}
      {mail ? <a className="fin-iconbtn" href={mail} title="Escribir un correo" aria-label="Escribir un correo"><i className="ri-mail-line"></i></a> : null}
    </span>
  );
}
