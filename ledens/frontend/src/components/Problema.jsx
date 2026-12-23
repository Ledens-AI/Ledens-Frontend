import React from 'react';
import { useT } from '../i18n/I18nContext.jsx';

const EMOJIS = ['💸', '📅', '🤷', '⏳'];

const TXT = {
  es: {
    eyebrow: 'ANTES DE EMPEZAR',
    title: <>Lo que preocupa antes de<br />una <em>reforma integral.</em></>,
    sub: 'Cuatro dudas habituales antes de contratar una reforma. Conviene resolverlas por escrito antes de empezar.',
    closingA: 'Si te preocupa algo de esto, ', closingB: 'hablémoslo antes de tocar una sola pared.',
    problems: [
      ['El precio final', '¿Y si la obra acaba costando mucho más de lo presupuestado?'],
      ['Los plazos', '¿Y si la reforma se alarga y no puedo volver a casa?'],
      ['La responsabilidad', '¿Quién responde si hay un problema entre distintos oficios?'],
      ['El arranque', '¿Cuándo empieza realmente la obra y qué hace falta antes?'],
    ],
  },
  en: {
    eyebrow: 'BEFORE YOU START',
    title: <>What worries people before<br />a <em>full renovation.</em></>,
    sub: 'Four common questions before hiring a renovation. They are best settled in writing before work starts.',
    closingA: 'If any of this worries you, ', closingB: 'let’s talk about it before touching a single wall.',
    problems: [
      ['The final price', 'What if the works end up costing far more than quoted?'],
      ['Deadlines', 'What if the renovation drags on and I can’t move back in?'],
      ['Responsibility', 'Who answers if there is a problem between different trades?'],
      ['Getting started', 'When do the works really start, and what is needed first?'],
    ],
  },
};

export default function Problema() {
  const t = useT(TXT);
  return (
    <section className="band problema-band" id="problema">
      <div className="band-inner">
        <div className="eyebrow-row">{t.eyebrow}</div>
        <h2 className="section-title">{t.title}</h2>
        <p className="section-sub">{t.sub}</p>

        <div className="problema-grid">
          {t.problems.map(([title, quote], i) => (
            <article key={i} className="problema-card">
              <div className="problema-emoji" aria-hidden="true">{EMOJIS[i]}</div>
              <h3>{title}</h3>
              <blockquote>{quote}</blockquote>
              <div className="problema-num" aria-hidden="true">
                {String(i + 1).padStart(2, '0')}
              </div>
            </article>
          ))}
        </div>

        <div className="problema-closing">
          {t.closingA}<strong>{t.closingB}</strong>
        </div>
      </div>
    </section>
  );
}
