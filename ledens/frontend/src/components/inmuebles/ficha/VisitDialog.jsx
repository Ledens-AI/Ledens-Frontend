import React, { useEffect, useRef } from 'react';
import { useI18n, useT } from '../../../i18n/I18nContext.jsx';
import Icon from '../Icons.jsx';
import VisitFlow from '../VisitFlow.jsx';
import { pick } from '../labels.js';
import { TXT } from './texts.js';
import { LanguageSelector } from './FichaParts.jsx';

/**
 * PropertyVisitFlow: el flujo de visita (datos → código por correo → calendario) dentro de un diálogo:
 * panel lateral con el inmueble y hoja completa en móvil. Foco atrapado, Esc cierra y el foco vuelve al
 * botón que lo abrió. El flujo en sí (verificación del correo, Cal.com) es VisitFlow: visita presencial o llamada
 * telefónica según `mode`; cambiar de uno a otro remonta el flujo (`key`).
 * Se queda montado tras abrirse por primera vez para no perder lo escrito si se cierra por error.
 */
export default function VisitDialog({ mode, onSwitch, onClose, property: p, preview, priceText, thumb }) {
  // `mode`: null (cerrado) | 'visit' | 'call'. Al cerrarse se recuerda el último para no perder lo escrito.
  const open = !!mode;
  const [last, setLast] = React.useState(mode || 'visit');
  useEffect(() => { if (mode) setLast(mode); }, [mode]);
  const flowMode = mode || last;
  const t = useT(TXT);
  const { lang } = useI18n();
  const box = useRef(null);
  const closeBtn = useRef(null);
  const [ever, setEver] = React.useState(open);
  useEffect(() => { if (open) setEver(true); }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeBtn.current?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key !== 'Tab' || !box.current) return;
      const f = [...box.current.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]):not(.inm-trap), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
        .filter((el) => el.offsetParent !== null);
      if (!f.length) return;
      const first = f[0]; const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [open, onClose]);

  if (!ever) return null;
  const title = pick(p.title, lang);
  return (
    <div className="fch-ov" hidden={!open} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fch-dlg" role="dialog" aria-modal="true" aria-label={flowMode === 'call' ? t.callTitle : t.visitTitle} ref={box}>
        <aside className="fch-dlg-side">
          <div className="dlg-prop">
            {thumb ? <img className="dlg-th" src={thumb} alt="" /> : <span className="dlg-th dlg-th-empty"><Icon name="home" size={26} /></span>}
            <div><div className="dlg-pt">{title}</div>{p.location?.label && <div className="dlg-pl">{p.location.label}</div>}{priceText && <div className="dlg-pp num">{priceText}</div>}</div>
          </div>
          <p className="fine">{flowMode === 'call' ? t.callNoReserve : t.noReserve}</p>
        </aside>
        <div className="fch-dlg-main">
          <div className="fch-dlg-hd">
            <LanguageSelector />
            <button type="button" className="iconbtn" ref={closeBtn} onClick={onClose} aria-label={t.visitClose}><Icon name="close" /></button>
          </div>
          <div className="fch-dlg-body"><VisitFlow key={flowMode} property={p} preview={preview} mode={flowMode} onSwitch={onSwitch} /></div>
        </div>
      </div>
    </div>
  );
}
