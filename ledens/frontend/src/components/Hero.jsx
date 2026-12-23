import React from 'react';
import Carousel from './Carousel.jsx';
import { useT } from '../i18n/I18nContext.jsx';

const TXT = {
  es: {
    eyebrow: 'Empresa de reformas · Provincia de Málaga',
    h1a: 'Reformas integrales en ', h1b: 'Málaga y Marbella',
    sub: 'Reformamos pisos, chalets y viviendas unifamiliares de principio a fin: un presupuesto detallado, un calendario por escrito y un jefe de obra responsable.',
    cta: 'Solicitar valoración de mi proyecto', how: 'Ver reformas',
    trust: ['Presupuesto por partidas', 'Plazos por contrato', 'Jefe de obra asignado'],
  },
  en: {
    eyebrow: 'Renovation company · Málaga province',
    h1a: 'Full home renovations in ', h1b: 'Málaga and Marbella',
    sub: 'We renovate apartments, villas and family homes from start to finish: an itemised quote, a written schedule and a site manager in charge.',
    cta: 'Request an assessment of my project', how: 'See projects',
    trust: ['Itemised quote', 'Deadlines by contract', 'An assigned site manager'],
  },
};

export default function Hero({ onOpenLead }) {
  const t = useT(TXT);
  return (
    <section className="hero">
      <div className="hero-inner">
        <div className="hero-copy">
          <span className="hero-eyebrow">
            <span className="dot"></span>{t.eyebrow}
          </span>
          <h1>
            {t.h1a}<em className="hl-pink">{t.h1b}</em>
          </h1>
          <p className="hero-sub">{t.sub}</p>
          <div className="hero-cta-row">
            <button className="btn btn-lg btn-pink" onClick={onOpenLead}>
              <i className="ri-calendar-check-line"></i> {t.cta}
            </button>
            <a href="#galeria" className="btn btn-lg btn-outline-light">
              {t.how} <i className="ri-arrow-down-line"></i>
            </a>
          </div>
          <div className="hero-trust">
            <span className="hero-trust-item"><i className="ri-shield-check-line"></i> {t.trust[0]}</span>
            <span className="hero-trust-item"><i className="ri-calendar-check-line"></i> {t.trust[1]}</span>
            <span className="hero-trust-item"><i className="ri-user-star-line"></i> {t.trust[2]}</span>
          </div>
        </div>
        <Carousel />
      </div>
    </section>
  );
}
