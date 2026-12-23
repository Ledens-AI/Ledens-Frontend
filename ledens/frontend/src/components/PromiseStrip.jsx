import React from 'react';
import { useT } from '../i18n/I18nContext.jsx';

const TXT = {
  es: [
    { num: '0€',            label: <>Valoración inicial<br />sin compromiso</> },
    { num: <em>100%</em>,   label: <>Cambios acordados<br />por escrito</> },
    { num: '1',             label: <>Jefe de obra<br />responsable</> },
    { num: <em>Online</em>, label: <>Avance y fotos en tu<br />área de cliente</> },
  ],
  en: [
    { num: '€0',            label: <>Initial assessment,<br />no commitment</> },
    { num: <em>100%</em>,   label: <>Changes agreed<br />in writing</> },
    { num: '1',             label: <>Site manager<br />in charge</> },
    { num: <em>Online</em>, label: <>Progress and photos in<br />your client area</> },
  ],
};

export default function PromiseStrip() {
  const items = useT(TXT);
  return (
    <div className="promise">
      <div className="promise-inner">
        {items.map((it, i) => (
          <div key={i} className="promise-item">
            <div>
              <div className="promise-num">{it.num}</div>
              <div className="promise-label">{it.label}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
