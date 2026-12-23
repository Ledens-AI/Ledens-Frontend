import React from 'react';
import { useT } from '../i18n/I18nContext.jsx';

const TXT = {
  es: {
    eyebrow: 'PREGUNTAS FRECUENTES',
    title: <>Lo que <em>siempre</em> nos preguntan.</>,
    sub: 'Si no encuentras tu respuesta aquí, escríbenos por WhatsApp.',
    faqs: [
      ['¿Cuánto cuesta una reforma integral en Málaga?',
        'Depende de la superficie, el estado de la vivienda, las instalaciones y las calidades. Por eso preparamos un presupuesto detallado para cada proyecto después de visitarlo.'],
      ['¿Hacéis reformas integrales en Marbella?',
        'Sí. Reformamos pisos, chalets y viviendas unifamiliares en Marbella y en el resto de la provincia de Málaga.'],
      ['¿Cómo comparar empresas de reformas en Málaga?',
        'Pide el presupuesto desglosado por partidas y comprueba qué incluye, qué queda fuera, cuál es el plazo, cómo se paga, cómo se aprueban los cambios y quién será tu responsable en la obra.'],
      ['¿Qué pasa si aparecen imprevistos durante la obra?',
        'El precio acordado es cerrado salvo cambios que solicites o causas técnicas justificadas que no pudieran detectarse en la visita. Cualquier modificación se documenta por escrito, con su precio y plazo, antes de ejecutarse.'],
      ['¿También hacéis obras de construcción?',
        'Sí, como servicio complementario a las reformas. Cuéntanos tu proyecto y valoramos si podemos asumirlo.'],
    ],
  },
  en: {
    eyebrow: 'FREQUENTLY ASKED QUESTIONS',
    title: <>What people <em>always</em> ask us.</>,
    sub: 'If you can’t find your answer here, message us on WhatsApp.',
    faqs: [
      ['How much does a full home renovation in Málaga cost?',
        'It depends on the size, the condition of the property, the installations and the finishes. That is why we prepare an itemised quote for each project after visiting it.'],
      ['Do you carry out full renovations in Marbella?',
        'Yes. We renovate apartments, villas and family homes in Marbella and across Málaga province.'],
      ['How should I compare renovation companies in Málaga?',
        'Ask for an itemised quote and check what is included and excluded, the deadline, the payment terms, how changes are approved and who will be in charge of your works.'],
      ['What happens if something unexpected comes up during the works?',
        'The agreed price is fixed unless you request changes or there are justified technical reasons that could not be detected on the visit. Any change is documented in writing, with its price and timing, before it is carried out.'],
      ['Do you also do construction work?',
        'Yes, as a service complementary to our renovations. Tell us about your project and we will assess whether we can take it on.'],
    ],
  },
};

export default function Faq() {
  const t = useT(TXT);
  return (
    <section className="band faq-band" id="faq">
      <div className="band-inner">
        <div className="faq-grid">
          <div>
            <div className="eyebrow-row">{t.eyebrow}</div>
            <h2 className="section-title">{t.title}</h2>
            <p className="section-sub">{t.sub}</p>
          </div>
          <div className="faq-list">
            {t.faqs.map(([q, a], i) => (
              <details key={i} className="q" open={i === 0 || undefined}>
                <summary>{q}</summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
