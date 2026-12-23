import { eur } from '../finanzas/format.js';

const PARECIDO = { igual: 'Igual', muy_parecida: 'Muy parecida', parecida: 'Parecida' };

// A line of the agent without a clear partida in the base: use one of the closest
// ones or create a new one with the partida agent (onCreate: admins only). Any other
// partida can be searched in the name field.
export default function EleccionPartida({ item, onPick, onCreate }) {
  return (
    <div className="obr-choice">
      <strong>¿Qué partida es?</strong>
      {item.candidates.length ? item.candidates.map((c) => (
        <button type="button" key={c.code} className="fin-btn is-small" onClick={() => onPick(c)} title={c.definition || undefined}>
          {`${c.parecido ? `${PARECIDO[c.parecido]}: usar` : 'Usar'} ${c.code} · ${c.name} (${c.unit}, ${c.priceExcl == null ? 'sin precio' : `${eur(c.priceExcl)} sin IVA`})`}
          {c.sameUnit ? null : <em>{' · otra unidad: revisa la cantidad'}</em>}
          {c.motivo ? <em>{` · ${c.motivo}`}</em> : null}
        </button>
      )) : <span className="fin-muted fin-small">No hay partidas parecidas en la base. Puedes buscar en el nombre de la partida.</span>}
      {onCreate
        ? <button type="button" className="fin-btn is-small is-ghost" onClick={onCreate}><i className="ri-magic-line"></i>Crear una partida nueva con el agente</button>
        : <span className="fin-muted fin-small">Si ninguna sirve, pide a un administrador que cree la partida.</span>}
    </div>
  );
}
