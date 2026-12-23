import React, { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n/I18nContext.jsx';

import Foto from './Foto.jsx';
import { PRINCIPALES } from '../lib/fotos.js';

// Tilos 57-19 is the hero image — it goes first (idx = 0).
const SLIDES = [
  { img: 'tilos19', size: '24 m²' },
  { img: 'tilos05', size: '9 m²' },
  { img: 'img1478', size: '22 m²' },
  { img: 'tilos02', size: '7 m²' },
  { img: 'tilos17', size: '22 m²' },
  { img: 'img1641', size: '14 m²' },
];

// One [room, location, meta[]] per slide, in SLIDES order.
const TXT = {
  es: {
    aria: 'Galería de reformas Ledens', prev: 'Anterior', next: 'Siguiente', goTo: (n) => `Ir a slide ${n}`,
    slides: [
      ['Cocina', 'Cocina con isla · Tilos 57', ['8 semanas', 'Llave en mano']],
      ['Baño', 'Baño doble · Tilos 57', ['3 semanas', 'Ducha de obra']],
      ['Terraza', 'Terraza · Málaga Centro', ['5 semanas', 'Suelo de roble']],
      ['Baño', 'Baño principal · Tilos 57', ['3 semanas', 'Microcemento']],
      ['Cocina', 'Cocina con isla · Tilos 57', ['6 semanas', 'Mármol Calacatta']],
      ['Dormitorio', 'Dormitorio principal · Málaga Centro', ['4 semanas', 'Tarima de roble']],
    ],
  },
  en: {
    aria: 'Ledens renovation gallery', prev: 'Previous', next: 'Next', goTo: (n) => `Go to slide ${n}`,
    slides: [
      ['Kitchen', 'Kitchen with island · Tilos 57', ['8 weeks', 'Turnkey']],
      ['Bathroom', 'Double bathroom · Tilos 57', ['3 weeks', 'Walk-in shower']],
      ['Terrace', 'Terrace · Málaga Centro', ['5 weeks', 'Oak flooring']],
      ['Bathroom', 'Main bathroom · Tilos 57', ['3 weeks', 'Microcement']],
      ['Kitchen', 'Kitchen with island · Tilos 57', ['6 weeks', 'Calacatta marble']],
      ['Bedroom', 'Main bedroom · Málaga Centro', ['4 weeks', 'Oak floorboards']],
    ],
  },
};

export default function Carousel() {
  const t = useT(TXT);
  const [idx, setIdx] = useState(0);
  const timerRef = useRef(null);
  const total = SLIDES.length;
  // Al entrar solo se descarga la primera foto; cada una de las demás, poco antes de enseñarla.
  const [cargadas, setCargadas] = useState(() => new Set([0]));
  const [primeraLista, setPrimeraLista] = useState(false);
  const cargar = (...fotos) => setCargadas((c) => {
    const nuevas = fotos.map((i) => (i + total) % total).filter((i) => !c.has(i));
    return nuevas.length ? new Set([...c, ...nuevas]) : c;
  });
  const cargarVecinas = () => cargar(idx - 1, idx + 1);

  useEffect(() => {
    cargar(idx);
    if (!primeraLista) return undefined;
    const antes = setTimeout(() => cargar(idx + 1), 3500);
    return () => clearTimeout(antes);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx, primeraLista]);

  const restart = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => setIdx(i => (i + 1) % total), 5000);
  };

  useEffect(() => {
    if (!primeraLista) return undefined;
    restart();
    return () => timerRef.current && clearInterval(timerRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [primeraLista]);

  const go = (i) => { setIdx((i + total) % total); restart(); };
  const next = () => go(idx + 1);
  const prev = () => go(idx - 1);

  const onEnter = () => timerRef.current && clearInterval(timerRef.current);
  const onLeave = () => restart();

  return (
    <div
      className="carousel"
      onMouseEnter={() => { onEnter(); cargarVecinas(); }}
      onPointerDown={cargarVecinas}
      onFocus={cargarVecinas}
      onMouseLeave={onLeave}
      aria-label={t.aria}
    >
      <div className="carousel-track" style={{ transform: `translateX(-${idx * 100}%)` }}>
        {SLIDES.map((s, i) => {
          const [room, loc, meta] = t.slides[i];
          return (
            <div key={i} className="slide">
              {cargadas.has(i) && (
                <Foto clave={s.img} uso={PRINCIPALES.portada} prioridad={i === 0 ? 'alta' : 'normal'} onLoad={i === 0 ? () => setPrimeraLista(true) : undefined} />
              )}
              <div className="slide-caption">
                <div>
                  <div className="room">{room}</div>
                  <div className="loc">{loc} <span>· {s.size}</span></div>
                </div>
                <div className="slide-meta">
                  {meta.map((m, j) => <span key={j}>{m}</span>)}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <button className="carousel-ctrl carousel-prev" aria-label={t.prev} onClick={prev}>
        <i className="ri-arrow-left-s-line"></i>
      </button>
      <button className="carousel-ctrl carousel-next" aria-label={t.next} onClick={next}>
        <i className="ri-arrow-right-s-line"></i>
      </button>
      <div className="carousel-dots">
        {SLIDES.map((_, i) => (
          <button
            key={i}
            type="button"
            className={i === idx ? 'active' : ''}
            aria-label={t.goTo(i + 1)}
            onClick={() => go(i)}
          />
        ))}
      </div>
    </div>
  );
}
