import React, { useEffect, useRef, useState } from 'react';

// «Descargar PDF» of a presupuesto (team, Spanish screens): opens the choice of
// language, since the PDF goes to the client. `onPick('es' | 'en')`.
export default function BotonPdf({ label, title, disabled, onPick }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const escape = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  const pick = (lang) => { setOpen(false); onPick(lang); };
  return (
    <div className="obr-pdfmenu" ref={ref}>
      <button type="button" className="fin-btn" onClick={() => setOpen((o) => !o)} disabled={disabled} title={title} aria-expanded={open}>
        <i className="ri-file-pdf-2-line"></i>{label}<i className="ri-arrow-down-s-line"></i>
      </button>
      {open && !disabled ? (
        <div className="obr-pdfmenu-list">
          <button type="button" className="fin-btn is-ghost" onClick={() => pick('es')}>En español</button>
          <button type="button" className="fin-btn is-ghost" onClick={() => pick('en')}>En inglés</button>
        </div>
      ) : null}
    </div>
  );
}
