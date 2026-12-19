import React, { useCallback, useEffect, useState } from 'react';
import { api } from './apiPropiedades.js';
import { ACTION, OPTIONS, STATUS, TRANSITIONS, label } from './schema.js';
import { Field, fmtDate, fmtEur } from './ui.jsx';
import Estado from './Estado.jsx';
import { Badge, Dialog, Empty, ErrorBox, Kpi } from '../finanzas/ui.jsx';

const FILTERS = [['active', 'Activos'], ['published', 'Publicados'], ['draft', 'Borradores'], ['reserved', 'Reservados'], ['sold', 'Vendidos'], ['withdrawn', 'Retirados'], ['archived', 'Archivados'], ['all', 'Todos']];

/** Gestión de inmuebles: listado con estado, interesados y visitas, y acciones de publicación. */
export default function Lista({ onOpen, onLeads, onVisits, toast, readOnly }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [estado, setEstado] = useState('active');
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [status, setStatus] = useState(null); // { row, to }
  const [menu, setMenu] = useState(null);
  const [create, setCreate] = useState(null);

  const load = useCallback(() => api.list({ estado, q: term }).then((r) => { setRows(r.propiedades); setError(''); }, (e) => setError(e.message)), [estado, term]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { const t = setTimeout(() => setTerm(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(null);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [menu]);

  const copyLink = async (r) => {
    const url = `${window.location.origin}${r.publicUrl}`;
    try { await navigator.clipboard.writeText(url); toast?.('Enlace público copiado'); } catch { window.prompt('Enlace público:', url); }
  };
  const doCreate = async () => {
    try {
      const r = await api.create({ titleEs: create.title.trim(), operation: create.operation, ...(create.municipality.trim() ? { municipality: create.municipality.trim() } : {}) });
      setCreate(null); toast?.('Borrador creado'); onOpen(r.property.id);
    } catch (e) { setCreate({ ...create, err: e.message }); }
  };
  const del = async (r) => {
    if (!window.confirm(`¿Eliminar definitivamente el borrador «${r.titleEs || r.internalTitle}»? Solo es posible si nunca se publicó y no tiene interesados ni visitas.`)) return;
    try { await api.remove(r.id); toast?.('Borrador eliminado'); load(); } catch (e) { toast?.(e.message); }
  };

  const all = rows || [];
  const count = (s) => all.filter((r) => r.status === s).length;
  return (
    <div className="fin">
      <header className="fin-page-head">
        <h1>Gestión de inmuebles</h1>
        <p>Crea, edita y publica los inmuebles que aparecen en la web. Los cambios se ven en la web al instante, sin desplegar nada.</p>
      </header>

      <div className="fin-kpis">
        <Kpi label="Publicados" value={count('published') + count('reserved')} icon="ri-global-line" onClick={() => setEstado('published')} active={estado === 'published'} />
        <Kpi label="Borradores" value={count('draft')} icon="ri-draft-line" onClick={() => setEstado('draft')} active={estado === 'draft'} />
        <Kpi label="Interesados" value={all.reduce((s, r) => s + r.inquiries, 0)} icon="ri-user-heart-line" onClick={onLeads} hint="Ver todos" />
        <Kpi label="Visitas confirmadas" value={all.reduce((s, r) => s + r.confirmedVisits, 0)} icon="ri-calendar-check-line" onClick={onVisits} hint="Ver agenda" />
      </div>

      <div className="fin-card is-flush">
        <div className="fin-card-head fin-pad">
          <div className="fin-filters">
            <Field label="Estado" id="lf-e"><select id="lf-e" value={estado} onChange={(e) => setEstado(e.target.value)}>{FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
            <Field label="Buscar" id="lf-q"><input id="lf-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Referencia, título o municipio" /></Field>
          </div>
          <span className="fin-grow" />
          {!readOnly && <button type="button" className="fin-btn is-primary" onClick={() => setCreate({ title: '', operation: 'sale', municipality: '' })}><i className="ri-add-line" aria-hidden="true"></i> Nuevo inmueble</button>}
        </div>
        {error && !rows ? <ErrorBox message={error} onRetry={load} /> : !rows ? <p className="fin-muted inma-pad" role="status">Cargando inmuebles…</p>
          : all.length === 0 ? <Empty icon="ri-home-4-line" title="No hay inmuebles con este filtro" text={term ? 'Prueba con otra búsqueda.' : 'Crea el primero con «Nuevo inmueble».'} />
          : (
            <div className="fin-table-wrap"><table className="fin-table inma-table">
              <thead><tr><th>Inmueble</th><th>Ubicación</th><th className="fin-num">Precio</th><th className="fin-num">Sup.</th><th className="fin-num">Hab.</th><th>Estado</th><th className="fin-num">Interesados</th><th className="fin-num">Visitas</th><th>Publicado</th><th>Modificado</th><th><span className="fin-sr">Acciones</span></th></tr></thead>
              <tbody>
                {all.map((r) => {
                  const st = STATUS[r.status];
                  return (
                    <tr key={r.id} className={r.status === 'archived' ? 'is-inactive' : ''}>
                      <td>
                        <button type="button" className="inma-cell-main fin-link" onClick={() => onOpen(r.id)}>
                          {r.coverThumbUrl ? <img src={r.coverThumbUrl} alt="" loading="lazy" /> : <span className="inma-nophoto" title="Sin fotografías"><i className="ri-image-line" aria-hidden="true"></i></span>}
                          <span><strong>{r.titleEs || r.internalTitle || 'Sin título'}</strong><small className="fin-muted">{r.reference || 'Sin referencia'} · {label(OPTIONS.propertyType, r.propertyType) || 'Tipo sin indicar'}</small></span>
                        </button>
                      </td>
                      <td>{[r.municipality, r.province].filter(Boolean).join(', ') || <span className="fin-muted">—</span>}</td>
                      <td className="fin-num fin-nowrap">{fmtEur(r.price)}{r.operation === 'rent' && r.price != null ? '/mes' : ''}</td>
                      <td className="fin-num">{r.areaM2 != null ? `${r.areaM2} m²` : '—'}</td>
                      <td className="fin-num">{r.bedrooms ?? '—'}</td>
                      <td><Badge bg={st.bg} fg={st.fg} icon={st.icon}>{st.label}</Badge></td>
                      <td className="fin-num">{r.inquiries ? <button type="button" className="fin-link" onClick={() => onLeads(r.slug)}>{r.inquiries}</button> : 0}</td>
                      <td className="fin-num">{r.confirmedVisits ? <button type="button" className="fin-link" onClick={() => onVisits(r.slug)}>{r.confirmedVisits}</button> : 0}</td>
                      <td className="fin-nowrap">{fmtDate(r.publishedAt)}</td>
                      <td className="fin-nowrap">{fmtDate(r.updatedAt)}</td>
                      <td className="inma-actions-cell">
                        <button type="button" className="fin-iconbtn" aria-label={`Editar ${r.titleEs || r.reference}`} title="Editar" onClick={() => onOpen(r.id)}><i className="ri-edit-line" aria-hidden="true"></i></button>
                        <button type="button" className="fin-iconbtn" aria-label="Vista previa" title="Vista previa" onClick={() => onOpen(r.id, { preview: true })}><i className="ri-eye-line" aria-hidden="true"></i></button>
                        <button type="button" className="fin-iconbtn" aria-label="Copiar enlace público" title="Copiar enlace público" onClick={() => copyLink(r)}><i className="ri-link" aria-hidden="true"></i></button>
                        {!readOnly && (
                          <span className="inma-menu">
                            <button type="button" className="fin-iconbtn" aria-label="Cambiar estado" aria-haspopup="menu" aria-expanded={menu === r.id} title="Cambiar estado" onClick={(e) => { e.stopPropagation(); setMenu(menu === r.id ? null : r.id); }}><i className="ri-more-2-fill" aria-hidden="true"></i></button>
                            {menu === r.id && (
                              <ul role="menu" className="inma-menu-list">
                                {(TRANSITIONS[r.status] || []).map((to) => <li key={to} role="none"><button type="button" role="menuitem" onClick={() => { setMenu(null); setStatus({ row: r, to }); }}><i className={ACTION[to].icon} aria-hidden="true"></i> {ACTION[to].label}</button></li>)}
                                {r.status === 'draft' && !r.publishedAt && r.inquiries === 0 && <li role="none"><button type="button" role="menuitem" className="is-danger" onClick={() => { setMenu(null); del(r); }}><i className="ri-delete-bin-line" aria-hidden="true"></i> Eliminar borrador</button></li>}
                              </ul>
                            )}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
          )}
      </div>

      {status && <Estado id={status.row.id} title={status.row.titleEs || status.row.internalTitle || status.row.reference} from={status.row.status} to={status.to} toast={toast}
        onClose={() => setStatus(null)} onDone={() => { setStatus(null); load(); }} />}
      {create && (
        <Dialog title="Nuevo inmueble" onClose={() => setCreate(null)}
          actions={<><button type="button" className="fin-btn" onClick={() => setCreate(null)}>Cancelar</button><button type="button" className="fin-btn is-primary" disabled={!create.title.trim()} onClick={doCreate}>Crear borrador</button></>}>
          <p className="fin-muted">Se crea como borrador privado: no se publica hasta que cumpla los requisitos y lo publiques tú.</p>
          <div className="inma-grid">
            <Field label="Título comercial (ES)" id="nw-t" wide><input id="nw-t" value={create.title} maxLength={200} onChange={(e) => setCreate({ ...create, title: e.target.value, err: '' })} autoFocus /></Field>
            <Field label="Operación" id="nw-o"><select id="nw-o" value={create.operation} onChange={(e) => setCreate({ ...create, operation: e.target.value })}>{OPTIONS.operation.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
            <Field label="Municipio" id="nw-m"><input id="nw-m" value={create.municipality} maxLength={100} onChange={(e) => setCreate({ ...create, municipality: e.target.value })} /></Field>
          </div>
          {create.err ? <small className="inma-err" role="alert">{create.err}</small> : null}
        </Dialog>
      )}
    </div>
  );
}
