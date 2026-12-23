import React from 'react';
import { useT } from '../i18n/I18nContext.jsx';

const PILARES = [
  { color: 'blue', icon: 'ri-file-list-3-line', tagIcon: 'ri-check-line' },
  { color: 'pink', icon: 'ri-tools-line',       tagIcon: 'ri-flashlight-line' },
  { color: 'teal', icon: 'ri-smartphone-line',  tagIcon: 'ri-eye-line' },
];

const TXT = {
  es: {
    eyebrow: 'CÓMO NOS COMPROMETEMOS',
    title: <>Reformas de pisos, chalets y casas<br />con todo <em>por escrito.</em></>,
    sub: 'Precio, plazos y cambios quedan documentados, para que sepas qué has contratado.',
    items: [
      ['Presupuesto detallado y cerrado', 'Recibes el presupuesto por escrito antes de empezar. Solo cambia si pides modificaciones o por causas técnicas justificadas que no pudieran detectarse en la visita.', 'Por escrito'],
      ['Plazos en el contrato', 'El calendario de la obra se acuerda antes de empezar y el plazo final queda recogido en el contrato.', 'Por contrato'],
      ['Seguimiento de la obra', 'Un jefe de obra asignado y un área de cliente donde consultar el presupuesto, el avance y las fotos.', 'Área de cliente'],
    ],
  },
  en: {
    eyebrow: 'OUR COMMITMENT',
    title: <>Apartment, villa and house renovations<br />with everything <em>in writing.</em></>,
    sub: 'Price, schedule and changes are documented, so you know what you have hired.',
    items: [
      ['Itemised, fixed-price quote', 'You get the quote in writing before work starts. It only changes if you ask for changes, or for justified technical reasons that could not be detected on the visit.', 'In writing'],
      ['Deadlines in the contract', 'The schedule is agreed before work starts and the final deadline is written into the contract.', 'By contract'],
      ['Follow-up on your works', 'An assigned site manager and a client area where you can check the budget, progress and photos.', 'Client area'],
    ],
  },
};

export default function Compromisos() {
  const t = useT(TXT);
  return (
    <section className="band pilares-band" id="compromisos">
      <div className="band-inner">
        <div className="eyebrow-row">{t.eyebrow}</div>
        <h2 className="section-title">{t.title}</h2>
        <p className="section-sub">{t.sub}</p>
        <div className="pilares">
          {PILARES.map((p, i) => {
            const [title, body, tag] = t.items[i];
            return (
              <article key={i} className="pilar">
                <div className={`pilar-ico ${p.color}`}><i className={p.icon}></i></div>
                <h3>{title}</h3>
                <p>{body}</p>
                <span className={`pilar-tag ${p.color}`}><i className={p.tagIcon}></i> {tag}</span>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
