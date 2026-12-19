import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../../../i18n/I18nContext.jsx';
import Icon from '../Icons.jsx';
import { ROOM, pick } from '../labels.js';
import { TXT } from './texts.js';

const altOf = (ph, lang) => pick(ph.alt, lang) || ph.title || '';

/**
 * PropertyGallery: mosaico editorial (1 grande + 2), carrusel con deslizamiento y contador en móvil y
 * vista ampliada con filtro por estancia, miniaturas y teclado. Sin fotografías reales muestra un aviso:
 * nunca imágenes de relleno.
 */
export default function FichaGallery({ photos, lang, title }) {
  const t = useT(TXT);
  const [open, setOpen] = useState(false);
  const [room, setRoom] = useState('all');
  const [index, setIndex] = useState(0);
  const [slide, setSlide] = useState(0);
  const opener = useRef(null);
  const closeRef = useRef(null);
  const boxRef = useRef(null);
  const strip = useRef(null);

  const rooms = useMemo(() => [...new Set(photos.map((p) => p.room).filter(Boolean))], [photos]);
  const shown = useMemo(() => (room === 'all' ? photos : photos.filter((p) => p.room === room)), [photos, room]);
  const n = shown.length;
  const go = useCallback((d) => setIndex((i) => (n ? (i + d + n) % n : 0)), [n]);

  const show = (i, e) => { opener.current = e?.currentTarget || null; setRoom('all'); setIndex(i); setOpen(true); };
  const close = useCallback(() => { setOpen(false); opener.current?.focus?.(); }, []);

  useEffect(() => {
    if (!open) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'Tab' && boxRef.current) { // foco atrapado en el diálogo
        const f = [...boxRef.current.querySelectorAll('button:not([disabled]), [href]')];
        if (!f.length) return;
        const first = f[0]; const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [open, go, close]);

  if (!photos.length) {
    return (
      <div className="fch-galwrap">
        <div className="fch-gal-empty"><Icon name="photo" size={36} /><strong>{t.soon}</strong><span>{t.soonSub}</span></div>
      </div>
    );
  }
  const cur = shown[index] || shown[0];
  const onScroll = (e) => { const el = e.currentTarget; setSlide(Math.round(el.scrollLeft / (el.clientWidth || 1))); };

  return (
    <div className="fch-galwrap">
      <div className="fch-gal" ref={strip} onScroll={onScroll} aria-label={t.gallery}>
        {photos.map((ph, i) => (
          <button key={ph.id} type="button" className="gi ph-btn" onClick={(e) => show(i, e)} aria-label={`${t.expand}: ${altOf(ph, lang) || title}`}>
            <img src={ph.src} alt={altOf(ph, lang)} width={ph.width || undefined} height={ph.height || undefined} loading={i === 0 ? 'eager' : 'lazy'} decoding="async" />
          </button>
        ))}
      </div>
      <span className="fch-counter" aria-hidden="true">{t.counter(Math.min(slide + 1, photos.length), photos.length)}</span>
      <button type="button" className="btn btn-light fch-allphotos" onClick={(e) => show(0, e)}><Icon name="photo" size={18} /> {t.allPhotos}</button>

      {open && cur && (
        <div className="lb" role="dialog" aria-modal="true" aria-label={t.gallery} ref={boxRef}>
          <div className="lb-top">
            <span className="cnt" aria-live="polite">{t.counter(index + 1, n)}</span>
            <div className="lb-rooms" role="group" aria-label={t.rooms}>
              <button type="button" aria-pressed={room === 'all'} onClick={() => { setRoom('all'); setIndex(0); }}>{t.all}</button>
              {rooms.length > 1 && rooms.map((r) => <button key={r} type="button" aria-pressed={room === r} onClick={() => { setRoom(r); setIndex(0); }}>{ROOM[lang]?.[r] || r}</button>)}
            </div>
            <button type="button" className="iconbtn" ref={closeRef} onClick={close} aria-label={t.close}><Icon name="close" /></button>
          </div>
          <div className="lb-stage">
            <button type="button" className="iconbtn prev" onClick={() => go(-1)} aria-label={t.prev} disabled={n < 2}><Icon name="left" /></button>
            <div className="lb-img"><img src={cur.src} alt={altOf(cur, lang)} /></div>
            <button type="button" className="iconbtn next" onClick={() => go(1)} aria-label={t.next} disabled={n < 2}><Icon name="right" /></button>
          </div>
          <div className="lb-cap">{cur.room && <b>{ROOM[lang]?.[cur.room] || cur.room}</b>}{altOf(cur, lang) && <span>{altOf(cur, lang)}</span>}</div>
          <div className="lb-th">
            {shown.map((ph, i) => (
              <button key={ph.id} type="button" aria-current={i === index} onClick={() => setIndex(i)} aria-label={t.thumb(i + 1)}><img src={ph.thumb || ph.src} alt="" loading="lazy" /></button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
