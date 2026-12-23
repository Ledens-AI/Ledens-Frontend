import React from 'react';
import { useT } from '../i18n/I18nContext.jsx';

const TXT = {
  es: {
    eyebrow: 'CÓMO FUNCIONA',
    title: <>Tu reforma integral, <em>paso a paso.</em></>,
    sub: 'Cuatro pasos, desde la primera conversación hasta la entrega.',
    steps: [
      ['Paso 1', 'Cuéntanos tu proyecto',
        'Indícanos el tipo de inmueble, el municipio, la superficie, el presupuesto orientativo y cuándo quieres empezar.'],
      ['Paso 2', 'Visita y presupuesto detallado',
        'Vemos el espacio, medimos, definimos contigo el alcance y preparamos un presupuesto por escrito.'],
      ['Paso 3', 'Contrato y calendario',
        'Antes de empezar acordamos precio, plazos y forma de pago.'],
      ['Paso 4', 'Obra y entrega',
        'Un jefe de obra coordina los trabajos y puedes seguir el avance desde tu área de cliente.'],
    ],
    card: [
      ['Valoración sin compromiso', 'Solicitarla no te obliga a contratar'],
      ['Provincia de Málaga', 'Málaga capital, Marbella, Costa del Sol y Axarquía'],
      ['Área de cliente', 'Presupuesto, avance y fotos de tu obra'],
    ],
    big: '4 pasos',
    ctaSm: 'de la primera conversación a la entrega',
  },
  en: {
    eyebrow: 'HOW IT WORKS',
    title: <>Your full renovation, <em>step by step.</em></>,
    sub: 'Four steps, from the first conversation to handover.',
    steps: [
      ['Step 1', 'Tell us about your project',
        'Tell us the property type, town, size, indicative budget and when you would like to start.'],
      ['Step 2', 'Visit and itemised quote',
        'We see the space, take measurements, define the scope with you and prepare a written quote.'],
      ['Step 3', 'Contract and schedule',
        'Before work starts we agree the price, deadlines and payment terms.'],
      ['Step 4', 'Works and handover',
        'A site manager coordinates the works and you can follow progress in your client area.'],
    ],
    card: [
      ['No-commitment assessment', 'Asking for it does not oblige you to hire us'],
      ['Málaga province', 'Málaga city, Marbella, Costa del Sol and Axarquía'],
      ['Client area', 'Budget, progress and photos of your works'],
    ],
    big: '4 steps',
    ctaSm: 'from the first conversation to handover',
  },
};

const CARD_ICONS = ['ri-check-line', 'ri-map-pin-line', 'ri-smartphone-line'];

export default function Proceso() {
  const t = useT(TXT);
  return (
    <section className="band proc-band" id="proceso">
      <div className="band-inner">
        <div className="eyebrow-row">{t.eyebrow}</div>
        <h2 className="section-title">{t.title}</h2>
        <p className="section-sub">{t.sub}</p>

        <div className="proc-grid">
          <div className="steps">
            {t.steps.map(([tag, title, body], i) => (
              <div key={i} className="step">
                <div className={`step-dot d${i + 1}`}>{i + 1}</div>
                <div className="step-body">
                  <div className="tag">{tag}</div>
                  <h4>{title}</h4>
                  <p>{body}</p>
                </div>
              </div>
            ))}
          </div>

          <aside className="proc-card">
            {t.card.map(([title, sub], i) => (
              <div key={i} className="proc-card-row">
                <i className={CARD_ICONS[i]}></i>
                <div>
                  <div className="t">{title}</div>
                  <div className="s">{sub}</div>
                </div>
              </div>
            ))}
            <div className="proc-card-cta">
              <div>
                <div className="big">{t.big}</div>
                <div className="sm">{t.ctaSm}</div>
              </div>
              <i className="ri-arrow-right-line" style={{ fontSize: 28 }}></i>
            </div>
          </aside>
        </div>
      </div>
    </section>
  );
}
