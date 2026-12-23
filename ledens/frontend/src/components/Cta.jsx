import React from 'react';
import { useT } from '../i18n/I18nContext.jsx';

const TXT = {
  es: {
    title: <>¿Planeas una <em>reforma integral?</em></>,
    body: 'Cuéntanos cómo es tu vivienda y qué quieres cambiar. Valoramos tu proyecto sin compromiso.',
    wa: 'Solicitar valoración de mi proyecto', call: 'Llámanos', callTail: ' al 655 638 219',
    note: 'Valoración sin compromiso · Provincia de Málaga',
  },
  en: {
    title: <>Planning a <em>full renovation?</em></>,
    body: 'Tell us about your home and what you would like to change. We assess your project with no commitment.',
    wa: 'Request an assessment of my project', call: 'Call us', callTail: ' on +34 655 638 219',
    note: 'No-commitment assessment · Málaga province',
  },
};

export default function Cta({ onOpenLead }) {
  const t = useT(TXT);
  return (
    <section className="cta-band" id="contacto">
      <div className="cta-inner">
        <h2>{t.title}</h2>
        <p>{t.body}</p>
        <div className="cta-row">
          <button className="btn btn-lg btn-pink" onClick={onOpenLead}>
            <i className="ri-calendar-check-line"></i> {t.wa}
          </button>
          <a href="tel:+34655638219" className="btn btn-lg btn-outline-light">
            <i className="ri-phone-line"></i> {t.call}<span className="long-label">{t.callTail}</span>
          </a>
        </div>
        <div className="cta-note">{t.note}</div>
      </div>
    </section>
  );
}
