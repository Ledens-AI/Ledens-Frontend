import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../../i18n/I18nContext.jsx';
import Icon from './Icons.jsx';

const TXT = {
  es: {
    soon: 'Fotografías reales próximamente', soonSub: 'Estamos preparando el reportaje fotográfico de la vivienda.',
    open: 'Ampliar fotografía', close: 'Cerrar', prev: 'Foto anterior', next: 'Foto siguiente', of: (i, n) => `Foto ${i} de ${n}`,
    gallery: 'Galería de fotografías', thumb: (i) => `Ver foto ${i}`,
  },
  en: {
    soon: 'Real photographs coming soon', soonSub: 'We are preparing the photo shoot of the property.',
    open: 'Enlarge photo', close: 'Close', prev: 'Previous photo', next: 'Next photo', of: (i, n) => `Photo ${i} of ${n}`,
    gallery: 'Photo gallery', thumb: (i) => `Show photo ${i}`,
  },
};

/** Galería con vista ampliada. Sin fotografías reales muestra un aviso: nunca imágenes de relleno. */
export default function Gallery({ photos, lang }) {
  const t = useT(TXT);
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const closeRef = useRef(null);
  const opener = useRef(null);
  const touchX = useRef(null);
  const n = photos.length;

  const go = useCallback((d) => setIndex((i) => (i + d + n) % n), [n]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
      opener.current?.focus?.();
    };
  }, [open, go]);

  if (!n) {
    return (
      <div className="inm-gallery inm-gallery-empty" role="img" aria-label={t.soon}>
        <Icon name="photo" size={44} />
        <strong>{t.soon}</strong>
        <span>{t.soonSub}</span>
      </div>
    );
  }
  const alt = (p) => p.alt?.[lang] || '';
  const cur = photos[index];
  return (
    <div className="inm-gallery" role="group" aria-label={t.gallery}>
      <button type="button" className="inm-gallery-main" aria-label={`${t.open}. ${t.of(index + 1, n)}`}
        onClick={(e) => { opener.current = e.currentTarget; setOpen(true); }}>
        <img src={cur.src} alt={alt(cur)} width={cur.width} height={cur.height} fetchpriority="high" />
        {n > 1 && <span className="inm-gallery-count">{index + 1} / {n}</span>}
      </button>
      {n > 1 && (
        <div className="inm-gallery-thumbs">
          {photos.map((p, i) => (
            <button key={p.id || p.src} type="button" className={i === index ? 'active' : ''} aria-label={t.thumb(i + 1)} aria-current={i === index}
              onClick={() => setIndex(i)}>
              <img src={p.thumb || p.src} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {open && (
        <div className="inm-lightbox" role="dialog" aria-modal="true" aria-label={t.of(index + 1, n)}
          onClick={() => setOpen(false)}
          onTouchStart={(e) => { touchX.current = e.touches[0].clientX; }}
          onTouchEnd={(e) => {
            if (touchX.current == null || n < 2) return;
            const dx = e.changedTouches[0].clientX - touchX.current;
            touchX.current = null;
            if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
          }}>
          <button ref={closeRef} type="button" className="inm-lightbox-close" aria-label={t.close} onClick={() => setOpen(false)}><Icon name="close" /></button>
          {n > 1 && <button type="button" className="inm-lightbox-nav prev" aria-label={t.prev} onClick={(e) => { e.stopPropagation(); go(-1); }}><Icon name="left" size={28} /></button>}
          <img src={cur.src} alt={alt(cur)} onClick={(e) => e.stopPropagation()} />
          {n > 1 && <button type="button" className="inm-lightbox-nav next" aria-label={t.next} onClick={(e) => { e.stopPropagation(); go(1); }}><Icon name="right" size={28} /></button>}
        </div>
      )}
    </div>
  );
}
