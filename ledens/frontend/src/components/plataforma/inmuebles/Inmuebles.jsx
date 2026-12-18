import React from 'react';
import Interesados from './Interesados.jsx';
import Agenda from './Agenda.jsx';
import Captacion from './Captacion.jsx';
import '../../../styles/finanzas.css';
import '../../../styles/inmueblesAdmin.css';

const HEAD = {
  interesados: ['Interesados en inmuebles', 'Personas que han consultado un inmueble en venta: estado comercial, visitas y notas internas.'],
  agenda: ['Agenda de visitas', 'Visitas reservadas en Cal.com, por día y en hora de Madrid.'],
  captacion: ['Captación', 'De dónde llegan los interesados y qué modalidad y plazo de compra declaran.'],
};

// Inmuebles en venta (solo administradores): Interesados, Agenda de visitas y Captación.
// El servidor comprueba el rol en cada petición; esta pantalla solo lo refleja.
export default function Inmuebles({ screen = 'interesados', toast, viewAs }) {
  const [title, text] = HEAD[screen] || HEAD.interesados;
  return (
    <div className="fin-stack">
      <div className="fin-page-head">
        <h1>{title}</h1>
        <p>{text}</p>
      </div>
      {viewAs ? (
        <div className="fin-card imb-notice"><i className="ri-eye-line"></i>
          <span>Estás en «Ver como»: los datos de interesados solo se muestran con tu propia sesión de administrador.</span></div>
      ) : screen === 'agenda' ? <Agenda toast={toast} readOnly={false} />
        : screen === 'captacion' ? <Captacion />
        : <Interesados toast={toast} readOnly={false} />}
    </div>
  );
}
