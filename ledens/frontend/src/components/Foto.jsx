import React, { useEffect, useRef, useState } from 'react';
import { respaldo, srcSet } from '../data/fotos.js';
import { MOVIL } from '../lib/fotos.js';
import '../styles/fotos.css';

/**
 * Foto que llena su hueco (como un background cover/center), en AVIF o WebP al tamaño que toca.
 * `prioridad`: «alta» para la foto que puede ser el elemento LCP (nunca en diferido); «normal» para
 * las que se van a ver enseguida aunque ahora estén fuera de la vista; «diferida» para el resto.
 * `uso` (PRINCIPALES de lib/fotos.js): tamaños y recorte para móvil.
 */
// Con loading="lazy" a secas, el navegador pide fotos a más de dos pantallas de distancia.
const MARGEN = '300px';

/** false hasta que el hueco de la foto (el padre del <picture>) se acerca a la pantalla. */
function useCerca(yaCerca) {
  const ref = useRef(null);
  const [cerca, setCerca] = useState(yaCerca || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (cerca) return undefined;
    const obs = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) setCerca(true); }, { rootMargin: MARGEN });
    obs.observe(ref.current.parentElement);
    return () => obs.disconnect();
  }, [cerca]);
  return [ref, cerca];
}

export default function Foto({ clave, sizes, uso, prioridad = 'diferida', onLoad }) {
  const tam = uso?.sizes || sizes;
  const [ref, cerca] = useCerca(prioridad !== 'diferida');
  if (!cerca) return <picture ref={ref} className="foto" />;
  return (
    <picture ref={ref} className="foto">
      {uso && ['avif', 'webp'].map((f) => (
        <source key={f} media={MOVIL} type={`image/${f}`} srcSet={srcSet(clave, f, uso.recorte)} sizes={uso.sizesMovil} />
      ))}
      <source type="image/avif" srcSet={srcSet(clave, 'avif')} sizes={tam} />
      {/* srcSet antes que src: así ningún navegador pide el respaldo de más. */}
      <img
        alt="" decoding="async" {...(prioridad === 'alta' ? { fetchpriority: 'high' } : {})}
        sizes={tam} srcSet={srcSet(clave, 'webp')} src={respaldo(clave)}
        onLoad={onLoad} onError={onLoad}
      />
    </picture>
  );
}
