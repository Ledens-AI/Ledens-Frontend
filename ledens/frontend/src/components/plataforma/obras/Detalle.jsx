import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, archivos, parseDecimal, withDiscount, sumLines, storedFigures, countedLines } from './api.js';
import { Badge, Dialog, Empty, ErrorBox, Kpi } from '../finanzas/ui.jsx';
import Editor, { pdfNote } from './Editor.jsx';
import PdfImport from './PdfImport.jsx';
import BaseMatch from './BaseMatch.jsx';
import Archivos from './Archivos.jsx';
import Clientes from './Clientes.jsx';
import Necesidades from './Necesidades.jsx';
import { DiscountDialog, TotalsRows } from './Descuento.jsx';
import ProjectPicker from '../finanzas/ProjectPicker.jsx';
import { useObrasI18n } from './i18n.js';
const ObraHerramientas = React.lazy(() => import('../herramientas/ObraHerramientas.jsx'));

export const PhaseBadge = ({ phase }) => { const { PHASE } = useObrasI18n(); const p = PHASE[phase] || PHASE.borrador; return <Badge bg={p.bg} fg={p.fg} icon={p.icon}>{p.label}</Badge>; };
// 0–100 bar with the current value on it; values over 100 fill the bar and say so.
export function Progress({ value, color = '#5567AE', compact }) {
  const { pct } = useObrasI18n();
  const w = Math.max(0, Math.min(100, Number(value) || 0));
  return (
    <span className={'obr-progress' + (compact ? ' is-compact' : '')} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Number(value) || 0} aria-label={pct(value)}>
      <span className="obr-progress-value"><strong style={{ left: w + '%', color, transform: `translateX(-${w}%)` }}>{pct(value)}</strong></span>
      <span className="obr-progress-track"><span className="obr-progress-fill" style={{ width: w + '%', background: color }}></span></span>
      <span className="obr-progress-scale"><span>0</span><span>100</span></span>
    </span>
  );
}

/* One presupuesto: its versions, chapters and lines, the conversation and, once
 * approved, the obra (execution and consumed budget). What the user may do
 * comes from the server (`can`); readOnly is «Ver como». What the client sees
 * follows the ES / EN switch (./i18n.js); team-only actions stay in Spanish. */
export default function Detalle({ id, initialTab, initialEdit, readOnly, toast, onBack, onChanged, onOpen, onOpenProject }) {
  const { t, eur, num, fecha, fechaHora, VSTATUS, KIND, tr, lang, pct } = useObrasI18n();
  const [doc, setDoc] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState(initialTab || 'presupuesto');
  const [versionId, setVersionId] = useState(null);
  const [editing, setEditing] = useState(null); // 'edit' | 'ampliacion' | 'ampliacion-pdf'
  const [dialog, setDialog] = useState(null); // 'approve' | 'changes' | 'reject' | 'send' | 'behalf' | 'discount'
  const [selected, setSelected] = useState([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const [removing, setRemoving] = useState(null); // the line being removed

  // Reloaded when the language changes: the budget texts come translated (X-Ledens-Lang).
  const load = useCallback((v) => api.get(id, v).then((d) => { setDoc(d); setError(''); }, (e) => setError(e.message)), [id, lang]);
  useEffect(() => { load(versionId); }, [load, versionId]);

  const act = async (fn, message) => {
    setBusy(true); setDialogError('');
    try {
      const d = await fn();
      setDoc(d); setVersionId(null); setDialog(null); setText(''); setSelected([]);
      toast?.(message); onChanged?.();
    } catch (e) { setDialogError(e.message); }
    setBusy(false);
  };

  if (error) return <div className="fin-stack"><BackLink onBack={onBack} /><ErrorBox message={error} onRetry={() => load(versionId)} retryLabel={t.retry} /></div>;
  if (!doc) return <div className="fin-loading fin-muted">{t.loadingDoc}</div>;
  if (editing === 'ampliacion-pdf') {
    return <PdfImport parent={doc} toast={toast} onCancel={() => setEditing('ampliacion')}
      onDone={(id) => { setEditing(null); onChanged?.(); onOpen?.(id); }} />;
  }
  if (editing) {
    return <Editor mode={editing} onFromPdf={editing === 'ampliacion' ? () => setEditing('ampliacion-pdf') : undefined} doc={editing === 'edit' ? doc : null} parent={doc}
      onCancel={() => setEditing(null)}
      onSaved={(d, { pdfError } = {}) => { setEditing(null); onChanged?.(); toast?.(`Borrador guardado${pdfNote(pdfError)}`); if (d.id !== doc.id) onOpen?.(d.id); else { setDoc(d); setVersionId(null); } }} />;
  }

  const v = doc.version;
  const can = readOnly ? {} : doc.can;
  // The presupuesto (the version on screen) as a PDF in Ledens' format, to send the client.
  const downloadPdf = async () => {
    setBusy(true);
    try { await api.descargarPresupuesto(doc.id, doc.version.id); toast?.('PDF del presupuesto generado'); } catch (e) { toast?.(e.message); }
    setBusy(false);
  };
  // The editor always starts from the latest version, even when an older one is on screen.
  const editLatest = async () => {
    if (v.id !== doc.versions[0]?.id) {
      try { setDoc(await api.get(doc.id)); setVersionId(null); } catch (e) { setError(e.message); return; }
    }
    setEditing('edit');
  };
  const options = v.chapters.flatMap((c) => c.items).filter((i) => i.kind === 'decision' || i.kind === 'opcion');
  // What the client approves: the lines that count plus the options chosen, less the discount, plus VAT
  // (summed exactly, as the server will once they are selected).
  const approving = withDiscount(sumLines(countedLines(v, selected)), v.discount, v.vatRate);
  const discountRate = v.discount?.type === 'porcentaje' ? pct(Number(v.discount.value)) : null;
  // Photos and documents belong to the obra: an approved root presupuesto.
  // «Clientes» is the team's (jefe asignado or admin) on the root presupuesto; «Ver como» keeps it to read.
  const tabs = [['presupuesto', t.tabBudget], ...(doc.obra ? [['obra', t.tabObra], ['archivos', t.tabFiles]] : []), ['conversacion', t.tabChat(doc.comments.length)],
    ...(doc.can?.invite ? [['clientes', 'Clientes']] : []),
    // Ledens Tools: the team's (clients never get `project`), on the obra's project.
    ...(doc.project?.id && !doc.parent ? [['herramientas', 'Herramientas']] : [])];

  return (
    <div className="fin-stack obr">
      <BackLink onBack={onBack} />
      <div className="obr-head">
        <div className="fin-project-head">
          <span className="fin-muted">{`${doc.ref} · ${t.version} ${v.number}${doc.parent ? ` · ${t.extensionOf(doc.parent.ref)}` : ''}`}</span>
          {can.rename ? <TitleEditor doc={doc} onSave={async (title) => { const d = await api.rename(doc.id, { title }); setDoc(d); setVersionId(null); toast?.('Nombre de la obra actualizado'); onChanged?.(); }} />
            : <h2>{doc.title}</h2>}
          <span className="fin-muted">{[doc.address, t.client(doc.client?.name || '—'), t.jefeOf(doc.jefe?.name)].filter(Boolean).join(' · ')}</span>
        </div>
        <PhaseBadge phase={doc.phase} />
      </div>
      {doc.can?.linkProject || doc.project ? <ProjectLink doc={doc} canEdit={!!can.linkProject} busy={busy} onOpenProject={onOpenProject}
        onSave={(projectId) => act(() => api.setProject(doc.id, { projectId }), projectId ? 'Obra vinculada al proyecto' : 'Obra desvinculada del proyecto')} error={dialog === null ? dialogError : ''} /> : null}
      {can.joinObra ? <JoinObra doc={doc} busy={busy} onSave={(obraId) => act(() => api.joinObra(doc.id, { obraId }), 'Presupuesto unido a la obra como ampliación')} error={dialog === null ? dialogError : ''} /> : null}
      {can.assignJefe ? <JefePicker doc={doc} busy={busy} onSave={(jefeId) => act(() => api.assignJefe(doc.id, { jefeId }), 'Jefe de obra actualizado')} /> : null}

      {doc.parent ? <p className="fin-warn"><i className="ri-information-line"></i><span>{t.extensionNoteA}<button type="button" className="fin-link" onClick={() => onOpen?.(doc.parent.id)}>{`${doc.parent.ref} · ${doc.parent.title}`}</button>{t.extensionNoteB}</span></p> : null}

      {/* The team (admin or jefe on the client panel in English) is told when the budget could not be translated, and why. */}
      {doc.translation?.error ? <p className="fin-warn"><i className="ri-translate-2"></i>{`Las partidas no se han podido traducir al inglés: ${doc.translation.error}`}</p> : null}
      <div className="fin-segmented" role="tablist">
        {tabs.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>

      {tab === 'presupuesto' ? (
        <>
          <TeamActions doc={doc} can={can} busy={busy} onEdit={editLatest} onSend={() => { setDialogError(''); setDialog('send'); }} onAmpliar={() => setEditing('ampliacion')}
            onPdf={downloadPdf} onApproveOnBehalf={() => { setDialogError(''); setDialog('behalf'); }} onDiscount={() => { setDialogError(''); setDialog('discount'); }} />
          {can.decide && v.status === 'sent' ? (
            <div className="fin-card obr-decide">
              <div>
                <h2>{t.decideTitle}</h2>
                <p className="fin-muted">{options.length ? t.decideOptions : t.decideNoOptions}</p>
              </div>
              <div className="obr-actions">
                <button type="button" className="fin-btn is-danger" onClick={() => { setDialogError(''); setDialog('reject'); }}>{t.reject}</button>
                <button type="button" className="fin-btn" onClick={() => { setDialogError(''); setDialog('changes'); }}><i className="ri-chat-3-line"></i>{t.askChanges}</button>
                <button type="button" className="fin-btn is-primary" onClick={() => { setDialogError(''); setDialog('approve'); }}><i className="ri-check-line"></i>{t.approve}</button>
              </div>
            </div>
          ) : null}
          {v.status === 'changes_requested' && !can.edit ? <p className="fin-warn"><i className="ri-chat-3-line"></i>{t.changesPending}</p> : null}
          {can.schedule ? <Schedule doc={doc} busy={busy} onSave={(body) => act(() => api.schedule(doc.id, body), 'Fechas de obra guardadas')} error={dialog === null ? dialogError : ''} /> : null}

          <div className="fin-kpis">
            {v.discount ? <Kpi label={tr(v.discount, 'concept') || t.discount} value={`−${eur(v.discount.amount)}`} icon="ri-discount-percent-line" hint={t.discountHint(discountRate, eur(v.subtotal))} /> : null}
            <Kpi label={t.base} value={eur(v.base)} icon="ri-file-list-3-line" hint={v.discount ? t.baseAfterDiscount(eur(v.subtotal)) : undefined} />
            <Kpi label={t.vat(v.vatRate)} value={eur(v.vat)} icon="ri-percent-line" />
            <Kpi label={t.total} value={eur(v.total)} icon="ri-money-euro-circle-line" />
            {Number(v.optionalBase) > 0 ? <Kpi label={v.status === 'approved' ? t.optNotChosen : t.optExVat} value={eur(v.optionalBase)} icon="ri-list-check-3" hint={t.optHint} /> : null}
          </div>

          {doc.versions.length > 1 ? (
            <div className="fin-filters">
              <label className="fin-field"><span>{t.versionLabel}</span>
                <select value={v.id} onChange={(e) => setVersionId(e.target.value)}>
                  {doc.versions.map((x) => <option key={x.id} value={x.id}>{`v${x.number} · ${VSTATUS[x.status]}${x.sentAt ? ` · ${fecha(x.sentAt)}` : ''} · ${eur(x.total)}`}</option>)}
                </select>
              </label>
            </div>
          ) : null}

          {v.chapters.length ? v.chapters.map((c, ci) => (
            <div className="fin-card is-flush" key={c.id}>
              <div className="obr-chapter-head"><h2>{`${ci + 1}. ${tr(c, 'name')}`}</h2><span className="fin-strong">{eur(c.base)}</span></div>
              <div className="fin-table-wrap">
                <table className="fin-table obr-linecards">
                  <thead><tr><th>{t.hCode}</th><th>{t.hItem}</th><th>{t.hUnit}</th><th className="fin-num">{t.hQty}</th><th className="fin-num">{t.hPrice}</th><th className="fin-num">{t.hAmount}</th>{can.removeLine ? <th aria-label="Eliminar"></th> : null}</tr></thead>
                  <tbody>
                    {c.items.map((i) => {
                      const optional = i.kind === 'decision' || i.kind === 'opcion';
                      return (
                        <tr key={i.id} className={(i.removed ? 'obr-removed ' : '') + (!i.counted && !(can.decide && selected.includes(i.id)) ? 'obr-optional' : '')}>
                          <td className="fin-nowrap obr-c-code">{i.code || '—'}</td>
                          <td className="obr-c-full">
                            <div className="obr-line-name">
                              {can.decide && optional ? <input type="checkbox" aria-label={t.include(tr(i, 'name'))} checked={selected.includes(i.id)} onChange={(e) => setSelected((s) => (e.target.checked ? [...s, i.id] : s.filter((x) => x !== i.id)))} /> : null}
                              <strong>{tr(i, 'name')}</strong>
                              {i.removed ? <Badge bg="#F8E1E1" fg="#9E2F2F" icon="ri-delete-bin-line">{t.removedLine}</Badge> : null}
                              {i.kind !== 'confirmada' ? <Badge bg={KIND[i.kind].bg} fg={KIND[i.kind].fg}>{i.selected ? `${KIND[i.kind].label} · ${t.chosen}` : KIND[i.kind].label}</Badge> : null}
                            </div>
                            {i.description ? <div className="fin-muted obr-desc">{tr(i, 'description')}</div> : null}
                            {i.removed?.reason ? <div className="fin-small obr-removed-why">{`Eliminada por ${i.removed.by || '—'} el ${fecha(i.removed.at)}: ${i.removed.reason}`}</div> : null}
                            <BaseMatch item={i} />
                          </td>
                          <td data-label={t.hUnit}>{i.unit}</td>
                          <td className="fin-num" data-label={t.hQty}>{num(i.quantity)}</td>
                          <td className="fin-num fin-nowrap" data-label={t.hPrice}>{eur(i.unitPrice)}</td>
                          <td className="fin-num fin-nowrap" data-label={t.hAmount}>{eur(i.amount)}</td>
                          {can.removeLine ? (
                            <td className="obr-c-actions">{i.removed ? null : <button type="button" className="fin-btn is-ghost is-small" aria-label={`Eliminar ${i.name}`} title="Eliminar partida" disabled={busy}
                              onClick={() => { setDialogError(''); setText(''); setRemoving(i); }}><i className="ri-delete-bin-line"></i></button>}</td>
                          ) : null}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )) : <Empty icon="ri-file-list-3-line" title={t.noItems} text={t.noItemsText} />}
          {/* With a discount, the summary under the chapters: their sum, the discount and what is left. */}
          {v.discount && v.chapters.length ? <div className="fin-card"><TotalsRows figures={storedFigures(v)} discount={v.discount} vatRate={v.vatRate} /></div> : null}
          {/* Team only (clients never get `project`): materials and tools from the recetas of the partidas. */}
          {'project' in doc && v.chapters.length ? <Necesidades key={v.id} id={doc.id} versionId={v.id} /> : null}
          <BudgetDocs id={doc.parent?.id || doc.id} />
          {v.notes ? <div className="fin-card"><h3>{t.notes}</h3><p className="obr-pre">{tr(v, 'notes')}</p></div> : null}
          {doc.ampliaciones.length ? (
            <div className="fin-card">
              <div className="fin-card-head"><h2>{t.extensions}</h2></div>
              <ul className="obr-list">
                {doc.ampliaciones.map((a) => (
                  <li key={a.id}><button type="button" className="obr-row" onClick={() => onOpen?.(a.id)}>
                    <span><strong>{a.title}</strong><span className="fin-muted">{` · ${a.ref} v${a.version.number}`}</span></span>
                    <span className="obr-row-end"><PhaseBadge phase={a.phase} /><span className="fin-strong">{eur(a.total)}</span></span>
                  </button></li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}

      {tab === 'obra' && doc.obra ? <ObraTab doc={doc} can={can} busy={busy} autoEdit={initialEdit} onDeclare={(items) => act(() => api.declare(doc.id, { items }), 'Avance guardado')} error={dialogError} /> : null}

      {tab === 'archivos' && doc.obra ? <Archivos obraId={doc.id} readOnly={readOnly} toast={toast} /> : null}

      {tab === 'clientes' && doc.can?.invite ? <Clientes obraId={doc.id} readOnly={readOnly} toast={toast} /> : null}
      {tab === 'herramientas' && doc.project?.id ? <React.Suspense fallback={<div className="fin-loading fin-muted">Cargando herramientas…</div>}><ObraHerramientas projectId={doc.project.id} obraId={doc.obra ? doc.id : null} readOnly={readOnly} toast={toast} /></React.Suspense> : null}

      {tab === 'conversacion' ? (
        <div className="fin-card">
          {doc.comments.length ? (
            <ol className="obr-thread">
              {doc.comments.map((k) => (
                <li key={k.id} className={k.team ? 'is-team' : 'is-client'}>
                  <div className="fin-muted fin-small">{`${k.author || '—'} · ${fechaHora(k.at)}${k.versionNumber ? ` · v${k.versionNumber}` : ''}`}{k.kind === 'cambios' ? t.askedChanges : k.kind === 'rechazo' ? t.rejected : ''}</div>
                  <p className="obr-pre">{k.body}</p>
                </li>
              ))}
            </ol>
          ) : <Empty icon="ri-chat-3-line" title={t.noMessages} text={t.noMessagesText} />}
          {can.comment ? (
            <div className="fin-form obr-mt">
              <label className="fin-field"><span>{t.writeMessage}</span><textarea rows={3} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} /></label>
              {dialogError && !dialog ? <span className="fin-error-inline">{dialogError}</span> : null}
              <div><button type="button" className="fin-btn is-primary" disabled={busy || !text.trim()} onClick={() => act(() => api.comment(doc.id, { body: text }), t.messageSent)}><i className="ri-send-plane-line"></i>{t.send}</button></div>
            </div>
          ) : null}
        </div>
      ) : null}

      {removing ? (
        <RemoveLineDialog line={removing} version={v} obra={doc.obra} busy={busy} error={dialogError} text={text} setText={setText} onClose={() => setRemoving(null)}
          onConfirm={() => act(async () => { const d = await api.removeLine(doc.id, removing.id, { reason: text.trim() || undefined }); setRemoving(null); return d; },
            v.status === 'draft' ? 'Partida eliminada del borrador' : v.status === 'approved' ? 'Partida eliminada: deja de contar en la obra' : `Preparada la versión ${v.number + 1} sin la partida: revísala y envíasela al cliente`)} />
      ) : null}
      {dialog === 'discount' ? (
        <DiscountDialog version={v} busy={busy} error={dialogError} onClose={() => setDialog(null)}
          onConfirm={(body) => act(() => api.setDiscount(doc.id, body), v.status === 'draft' ? 'Descuento guardado en el borrador'
            : v.status === 'approved' ? 'Descuento aplicado: el total de la obra se ha actualizado' : `Preparada la versión ${v.number + 1} con el descuento: revísala y envíasela al cliente`)} />
      ) : null}
      {dialog === 'behalf' ? (
        <BehalfDialog doc={doc} version={v} options={options} busy={busy} error={dialogError} onClose={() => setDialog(null)}
          onConfirm={(body) => act(() => api.approveOnBehalf(doc.id, body), 'Presupuesto aprobado en nombre del cliente')} />
      ) : null}
      {dialog === 'approve' ? (
        <Dialog title={t.approveTitle} onClose={() => setDialog(null)} actions={<>
          <button type="button" className="fin-btn" onClick={() => setDialog(null)}>{t.cancel}</button>
          <button type="button" className="fin-btn is-primary" disabled={busy} onClick={() => act(() => api.approve(doc.id, { versionId: v.id, selected }), t.approvedToast)}>{t.approve}</button></>}>
          <p>{t.approveIntro(v.number, doc.ref)}</p>
          <dl className="fin-dl">
            {v.discount ? <><dt>{t.subtotal}</dt><dd>{eur(approving.subtotal)}</dd>
              <dt>{`${tr(v.discount, 'concept') || t.discount}${discountRate ? ` (${discountRate})` : ''}`}</dt><dd>{`−${eur(approving.discount)}`}</dd></> : null}
            <dt>{t.base}</dt><dd>{eur(approving.base)}</dd>
            <dt>{t.vat(v.vatRate)}</dt><dd>{eur(approving.vat)}</dd>
            <dt>{t.total}</dt><dd className="fin-strong">{eur(approving.total)}</dd>
            {options.length ? <><dt>{t.chosenOptions}</dt><dd>{selected.length ? options.filter((o) => selected.includes(o.id)).map((o) => tr(o, 'name')).join(', ') : t.none}</dd></> : null}
          </dl>
          <p className="fin-muted">{t.approveNote}</p>
          {dialogError ? <span className="fin-error-inline">{dialogError}</span> : null}
        </Dialog>
      ) : null}
      {dialog === 'changes' || dialog === 'reject' ? (
        <Dialog title={dialog === 'changes' ? t.changesTitle : t.rejectTitle} onClose={() => setDialog(null)} actions={<>
          <button type="button" className="fin-btn" onClick={() => setDialog(null)}>{t.cancel}</button>
          <button type="button" className={'fin-btn ' + (dialog === 'reject' ? 'is-danger' : 'is-primary')} disabled={busy || (dialog === 'changes' && !text.trim())}
            onClick={() => act(() => (dialog === 'changes' ? api.requestChanges : api.reject)(doc.id, { versionId: v.id, body: text }), dialog === 'changes' ? t.changesSent : t.rejectedToast)}>
            {dialog === 'changes' ? t.sendComments : t.reject}</button></>}>
          <p>{dialog === 'changes' ? t.changesIntro : t.rejectIntro}</p>
          <label className="fin-field"><span>{dialog === 'changes' ? t.comments : t.reasonOpt}</span><textarea rows={4} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} /></label>
          {dialogError ? <span className="fin-error-inline">{dialogError}</span> : null}
        </Dialog>
      ) : null}
      {dialog === 'send' ? (
        <Dialog title="Enviar al cliente" onClose={() => setDialog(null)} actions={<>
          <button type="button" className="fin-btn" onClick={() => setDialog(null)}>Cancelar</button>
          <button type="button" className="fin-btn is-primary" disabled={busy} onClick={() => act(() => api.send(doc.id), 'Presupuesto enviado al cliente')}><i className="ri-send-plane-line"></i>Enviar</button></>}>
          <p>{`${doc.client?.name || 'El cliente'} verá la versión ${doc.versions[0]?.number} en su área de cliente y podrá aprobarla, pedir cambios o rechazarla.`}</p>
          {doc.versions.length > 1 ? <p className="fin-muted">La versión anterior quedará como sustituida.</p> : null}
          {dialogError ? <span className="fin-error-inline">{dialogError}</span> : null}
        </Dialog>
      ) : null}
    </div>
  );
}

// The obra's name, editable in place by the team (jefe asignado or admin) at
// any stage; team-only, so in Spanish like the other team actions.
function TitleEditor({ doc, onSave }) {
  const [editing, setEditing] = useState(false), [value, setValue] = useState(doc.title);
  const [saving, setSaving] = useState(false), [error, setError] = useState('');
  const start = () => { setValue(doc.title); setError(''); setEditing(true); };
  const save = async () => {
    if (!value.trim() || value.trim() === doc.title) { setEditing(false); return; }
    setSaving(true); setError('');
    try { await onSave(value.trim()); setEditing(false); } catch (e) { setError(e.message); }
    setSaving(false);
  };
  if (!editing) {
    return (
      <div className="obr-title">
        <h2>{doc.title}</h2>
        <button type="button" className="fin-iconbtn" title="Cambiar el nombre de la obra" aria-label="Cambiar el nombre de la obra" onClick={start}><i className="ri-pencil-line"></i></button>
      </div>
    );
  }
  return (
    <div className="obr-title is-editing">
      <input aria-label="Nombre de la obra" value={value} maxLength={200} autoFocus disabled={saving}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEditing(false); }} />
      <button type="button" className="fin-btn is-primary" disabled={saving || !value.trim()} onClick={save}>{saving ? 'Guardando…' : 'Guardar'}</button>
      <button type="button" className="fin-btn is-ghost" disabled={saving} onClick={() => setEditing(false)}>Cancelar</button>
      {error ? <span className="fin-error-inline" role="alert">{error}</span> : null}
    </div>
  );
}

function BackLink({ onBack }) {
  const { t } = useObrasI18n();
  return <div><button type="button" className="fin-btn is-ghost is-small" onClick={onBack}><i className="ri-arrow-left-line"></i>{t.back}</button></div>;
}

// Team only (edit, send, extend): Spanish.
function TeamActions({ doc, can, busy, onEdit, onSend, onAmpliar, onApproveOnBehalf, onDiscount, onPdf }) {
  if (!can.edit && !can.send && !can.ampliar && !can.approveOnBehalf && !can.discount && !can.pdf) return null;
  const last = doc.versions[0];
  return (
    <div className="fin-card obr-decide">
      <div>
        <h2>{last.status === 'draft' ? `Borrador de la versión ${last.number}` : last.status === 'changes_requested' ? 'El cliente ha pedido cambios' : last.status === 'sent' ? 'Enviado: esperando al cliente' : 'Presupuesto aprobado'}</h2>
        <p className="fin-muted">{last.status === 'draft' ? 'El cliente no lo ve hasta que lo envíes.' : last.status === 'changes_requested' ? 'Lee sus comentarios en «Conversación», edita el presupuesto y envía la versión nueva.' : last.status === 'sent' ? 'Si lo editas, preparas una versión nueva que sustituirá a esta al enviarla.' : doc.parent ? 'Suma al total y al avance de su obra.' : 'Si el cliente pide trabajos nuevos, prepárale una ampliación.'}</p>
      </div>
      <div className="obr-actions">
        {can.ampliar ? <button type="button" className="fin-btn" onClick={onAmpliar} disabled={busy}><i className="ri-add-line"></i>Nueva ampliación</button> : null}
        {can.edit ? <button type="button" className="fin-btn" onClick={onEdit} disabled={busy}><i className="ri-edit-2-line"></i>{last.status === 'draft' ? 'Editar borrador' : 'Preparar nueva versión'}</button> : null}
        {can.discount ? <button type="button" className="fin-btn" onClick={onDiscount} disabled={busy}><i className="ri-discount-percent-line"></i>{last.discount ? 'Cambiar descuento' : 'Aplicar descuento'}</button> : null}
        {can.pdf ? <button type="button" className="fin-btn" onClick={onPdf} disabled={busy} title="Descarga este presupuesto en PDF con el formato de Ledens, para enviárselo al cliente"><i className="ri-file-pdf-2-line"></i>Descargar PDF</button> : null}
        {can.send ? <button type="button" className="fin-btn is-primary" onClick={onSend} disabled={busy}><i className="ri-send-plane-line"></i>Enviar al cliente</button> : null}
        {can.approveOnBehalf ? <button type="button" className="fin-btn" onClick={onApproveOnBehalf} disabled={busy}><i className="ri-user-received-2-line"></i>Aprobar en nombre del cliente</button> : null}
      </div>
    </div>
  );
}

// Admins: record an approval the client gave outside the platform (team-only, in Spanish).
function BehalfDialog({ doc, version, options, busy, error, onClose, onConfirm }) {
  const { tr } = useObrasI18n();
  const [reason, setReason] = useState(''), [chosen, setChosen] = useState([]);
  const draft = version.status === 'draft';
  return (
    <Dialog title="Aprobar en nombre del cliente" onClose={onClose} actions={<>
      <button type="button" className="fin-btn" onClick={onClose}>Cancelar</button>
      <button type="button" className="fin-btn is-primary" disabled={busy || reason.trim().length < 5} onClick={() => onConfirm({ versionId: version.id, reason: reason.trim(), selected: chosen })}>
        {busy ? 'Aprobando…' : 'Aprobar'}</button></>}>
      <p>{`Registras que ${doc.client?.name || 'el cliente'} ha aprobado la versión ${version.number} de ${doc.ref} fuera de la plataforma.`}
        {draft ? ' Como todavía es un borrador, se enviará y aprobará a la vez.' : ''}</p>
      {options.length ? (
        <fieldset className="fin-choices">
          <legend>Partidas opcionales que ha elegido</legend>
          {options.map((o) => (
            <label key={o.id} className="fin-choice">
              <input type="checkbox" checked={chosen.includes(o.id)} onChange={(e) => setChosen((s) => (e.target.checked ? [...s, o.id] : s.filter((x) => x !== o.id)))} />
              <span>{tr(o, 'name')}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <label className="fin-field"><span>Cómo lo aprobó</span>
        <textarea rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej. aprobado por correo el 20/10, firmado en la visita…" /></label>
      <p className="fin-muted fin-small">El cliente verá esta nota en la conversación y queda registrado en la auditoría con tu nombre.</p>
      {error ? <span className="fin-error-inline" role="alert">{error}</span> : null}
    </Dialog>
  );
}

// Team only (set the dates): Spanish.
function Schedule({ doc, busy, onSave, error }) {
  const [start, setStart] = useState(doc.startDate || '');
  const [end, setEnd] = useState(doc.endDate || '');
  return (
    <div className="fin-card">
      <div className="fin-card-head"><h2>{doc.startDate ? 'Fechas de la obra' : 'Asignar fecha de inicio'}</h2></div>
      <p className="fin-muted obr-mb">{doc.startDate ? 'El cliente ve la obra en «Obra en curso».' : 'Al guardar la fecha de inicio, el cliente verá la obra en «Obra en curso» y el jefe de obra podrá declarar la producción.'}</p>
      <div className="fin-filters">
        <label className="fin-field"><span>Inicio</span><input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
        <label className="fin-field"><span>Fin previsto (opcional)</span><input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
        <button type="button" className="fin-btn is-primary" disabled={busy || !start} onClick={() => onSave({ startDate: start, endDate: end || null })}>Guardar fechas</button>
      </div>
      {error ? <span className="fin-error-inline">{error}</span> : null}
    </div>
  );
}

// Admins: who is in charge of the obra (team-only, in Spanish).
// The project of Gestión financiera the obra belongs to (team only). An
// ampliación shows the project of its obra and changes with it.
function ProjectLink({ doc, canEdit, busy, onSave, onOpenProject, error }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(null);
  const pr = doc.project;
  const label = pr ? [pr.code, pr.name].filter(Boolean).join(' · ') : null;
  if (editing) {
    return (
      <div className="fin-filters">
        <div className="fin-field fin-w-picker"><span>Proyecto</span>
          <ProjectPicker value={value} onChange={setValue} autoFocus label="Proyecto de la obra" placeholder="Busca por código, nombre o dirección…" />
        </div>
        <button type="button" className="fin-btn" onClick={() => setEditing(false)} disabled={busy}>Cancelar</button>
        <button type="button" className="fin-btn is-primary" disabled={busy || !value} onClick={() => { setEditing(false); onSave(value.id); }}>Guardar</button>
      </div>
    );
  }
  return (
    <div className="obr-project-line">
      <i className="ri-building-4-line" aria-hidden="true"></i>
      {pr ? (
        <span>{'Proyecto '}
          {onOpenProject && !pr.missing ? <button type="button" className="fin-link" onClick={() => onOpenProject(pr.id)}>{label}</button> : <strong>{label}</strong>}
          {doc.parent ? <span className="fin-muted"> (el de su obra)</span> : null}
        </span>
      ) : <span className="fin-muted">Sin proyecto: vincula la obra a su proyecto de Gestión financiera.</span>}
      {canEdit ? <button type="button" className="fin-btn is-small" disabled={busy} onClick={() => { setValue(pr && !pr.missing ? { id: pr.id, label: pr.name, code: pr.code } : null); setEditing(true); }}>
        <i className="ri-links-line"></i>{pr ? 'Cambiar proyecto' : 'Vincular a un proyecto'}</button> : null}
      {canEdit && pr ? <button type="button" className="fin-btn is-small is-ghost" disabled={busy} onClick={() => onSave(null)}>Desvincular</button> : null}
      {error ? <span className="fin-error-inline">{error}</span> : null}
    </div>
  );
}

// Team: an obra created on its own (a second presupuesto of the same work)
// joins another obra of the client as an ampliación, so the work is one obra:
// one progress, one set of photos and documents (team-only, in Spanish).
function JoinObra({ doc, busy, onSave, error }) {
  const [open, setOpen] = useState(false);
  const [obras, setObras] = useState(null);
  const [value, setValue] = useState('');
  const [loadError, setLoadError] = useState('');
  const projectId = doc.project && !doc.project.missing ? doc.project.id : null;
  const show = () => {
    setOpen(true); setValue(''); setLoadError('');
    api.options().then((o) => {
      // Same client; never one in another project. Those of this project first.
      const list = (o.obras || []).filter((x) => x.id !== doc.id && x.clientId === doc.client?.id && (!projectId || !x.projectId || x.projectId === projectId));
      list.sort((a, b) => (b.projectId === projectId) - (a.projectId === projectId));
      setObras(list);
      if (list.length === 1) setValue(list[0].id);
    }, (e) => setLoadError(e.message));
  };
  if (!open) return <div><button type="button" className="fin-btn is-small" onClick={show} disabled={busy}><i className="ri-git-merge-line"></i>Unir a otra obra como ampliación</button>{error ? <span className="fin-error-inline">{error}</span> : null}</div>;
  return (
    <div className="fin-card">
      <div className="fin-card-head"><h2>Unir a otra obra</h2></div>
      <p className="fin-muted obr-mb">{`${doc.ref} pasa a ser una ampliación de la obra que elijas: su avance, fotos, documentos y clientes invitados se suman a esa obra, que conserva su jefe de obra, sus fechas y su proyecto (si no tiene, toma los de este). Las versiones y aprobaciones no cambian.`}</p>
      {loadError ? <p className="fin-error-inline">{loadError}</p> : null}
      {obras && !obras.length ? <p className="fin-muted">{`No hay otra obra aprobada de ${doc.client?.name || 'este cliente'}${projectId ? ' en este proyecto' : ''} a la que unirlo.`}</p> : null}
      <div className="fin-filters">
        {obras?.length ? (
          <label className="fin-field"><span>Obra</span>
            <select value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="">Elige la obra</option>
              {obras.map((o) => <option key={o.id} value={o.id}>{`${o.ref} · ${o.title}${o.projectId && o.projectId === projectId ? ' · este proyecto' : ''}`}</option>)}
            </select>
          </label>
        ) : !obras && !loadError ? <span className="fin-muted">Cargando…</span> : null}
        <button type="button" className="fin-btn" onClick={() => setOpen(false)} disabled={busy}>Cancelar</button>
        <button type="button" className="fin-btn is-primary" disabled={busy || !value} onClick={() => { setOpen(false); onSave(value); }}><i className="ri-git-merge-line"></i>Unir como ampliación</button>
      </div>
    </div>
  );
}

function JefePicker({ doc, busy, onSave }) {
  const [open, setOpen] = useState(false);
  const [opts, setOpts] = useState(null);
  const [value, setValue] = useState(doc.jefe?.id || '');
  const [error, setError] = useState('');
  const show = () => { setOpen(true); setValue(doc.jefe?.id || ''); if (!opts) api.options().then((o) => setOpts(o.jefes), (e) => setError(e.message)); };
  if (!open) return <div><button type="button" className="fin-btn is-small" onClick={show}><i className="ri-user-settings-line"></i>{doc.jefe ? 'Cambiar jefe de obra' : 'Asignar jefe de obra'}</button></div>;
  return (
    <div className="fin-filters">
      <label className="fin-field"><span>Jefe de obra</span>
        <select value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="">{opts ? 'Sin asignar' : 'Cargando…'}</option>
          {(opts || []).map((j) => <option key={j.id} value={j.id}>{`${j.name} · ${j.email}`}</option>)}
        </select>
      </label>
      <button type="button" className="fin-btn" onClick={() => setOpen(false)} disabled={busy}>Cancelar</button>
      <button type="button" className="fin-btn is-primary" disabled={busy || !opts} onClick={() => { setOpen(false); onSave(value || null); }}>Guardar</button>
      {error ? <span className="fin-error-inline">{error}</span> : null}
    </div>
  );
}

// Progress of a line as an editable percentage; a declared excess (over 100 %) is kept.
const pctOf = (i) => Math.round(Number(i.executed) / Number(i.quantity) * 10000) / 100;
const pctText = (n) => String(n).replace('.', ',');

function ObraTab({ doc, can, busy, onDeclare, error, autoEdit }) {
  const { t, eur, num, fecha, fechaHora, tr, pct } = useObrasI18n();
  const o = doc.obra;
  const items = o.chapters.flatMap((c) => c.items);
  const initial = () => Object.fromEntries(items.map((i) => [i.id, pctText(pctOf(i))]));
  const [editing, setEditing] = useState(!!(autoEdit && can.declare));
  const [values, setValues] = useState(initial);
  const [localError, setLocalError] = useState('');
  const startEdit = () => { setValues(initial()); setLocalError(''); setEditing(true); };
  // A save changes the executed quantities: leave editing then (a reload with the same figures keeps it).
  const signature = items.map((i) => `${i.id}:${i.executed}`).join('|');
  const shown = useRef(signature);
  useEffect(() => { if (shown.current !== signature) { shown.current = signature; setEditing(false); } }, [signature]);
  const setPct = (id, v) => setValues((s) => ({ ...s, [id]: v }));
  const save = () => {
    const out = [];
    const before = initial();
    for (const i of items) {
      if (values[i.id] === before[i.id]) continue;
      const p = parseDecimal(values[i.id], 2);
      if (p === null || Number(p) > 1000) return setLocalError(`Avance no válido en «${i.name}» (de 0 a 100 %)`);
      out.push({ partidaId: i.id, executed: (Math.round(Number(i.quantity) * Number(p) / 100 * 10000) / 10000).toFixed(4) });
    }
    if (!out.length) { setEditing(false); return; }
    onDeclare(out);
  };
  // While editing, the progress figures follow the sliders exactly as the server will compute them
  // (presupuestos/service.js obra(): executed caps each line at its quantity, consumed does not;
  // the obra's amounts carry each presupuesto's discount factor; the lines' own do not).
  const live = (() => {
    if (!editing) return null;
    const before = initial();
    const cents = (v) => Math.round(Number(v) * 100);
    const pc = (part, whole) => (whole > 0 ? Math.round(part / whole * 1000) / 10 : 0);
    const gross = {};
    for (const c of o.chapters) gross[c.presupuesto.id] = (gross[c.presupuesto.id] || 0) + cents(c.base);
    let ex = 0, co = 0;
    const chapters = {};
    for (const c of o.chapters) {
      const g = gross[c.presupuesto.id], d = (o.discounts || []).find((x) => x.presupuesto.id === c.presupuesto.id);
      const k = d && g > 0 ? (g - cents(d.amount)) / g : 1;
      let ce = 0, cc = 0;
      for (const i of c.items) {
        const p = values[i.id] === before[i.id] ? null : parseDecimal(values[i.id], 2);
        const done = p === null ? Number(i.executed) : Math.round(Number(i.quantity) * Number(p) / 100 * 10000) / 10000;
        const price = Number(i.unitPrice);
        ce += Math.min(done, Number(i.quantity)) * price * 100; cc += done * price * 100;
      }
      ex += ce * k; co += cc * k;
      chapters[c.id] = { executionPct: pc(ce, cents(c.base)), consumed: cc / 100, consumedPct: pc(cc, cents(c.base)) };
    }
    const base = cents(o.base);
    return { obra: { executedAmount: ex / 100, consumed: co / 100, executionPct: pc(ex, base), consumedPct: pc(co, base) }, chapters };
  })();
  const ob = live ? { ...o, ...live.obra } : o;
  if (!o.startDate) {
    return <Empty icon="ri-calendar-line" title={t.noStart} text={t.noStartText} />;
  }
  // Updating the progress is a team action (Spanish only, like the other team actions).
  const actions = can.declare ? (
    <div className="obr-actions obr-start">
      {editing ? (<>
        <button type="button" className="fin-btn" onClick={() => setEditing(false)} disabled={busy}>Cancelar</button>
        <button type="button" className="fin-btn is-primary" onClick={save} disabled={busy}><i className="ri-save-line"></i>{busy ? 'Guardando…' : 'Guardar avance'}</button>
      </>) : <button type="button" className="fin-btn is-primary" onClick={startEdit}><i className="ri-edit-2-line"></i>Actualizar avance</button>}
      {localError || error ? <span className="fin-error-inline">{localError || error}</span> : null}
    </div>
  ) : null;
  return (
    <div className="fin-stack">
      {/* What a client sees of the obra: total aprobado, ejecución, consumido and, when the
          backend can tell it for this obra alone, cobrado (only to clients: the team has it on
          the project page, with pendiente de cobro, costes and resultado). */}
      <div className="fin-kpis">
        <Kpi label={t.current} value={eur(o.total)} icon="ri-money-euro-circle-line" hint={t.currentHint(eur(o.base), eur(o.vat), doc.ampliaciones.some((a) => a.phase === 'aprobado'), o.discount ? eur(o.discount) : null)} />
        <div className="fin-kpi"><span className="fin-kpi-label"><i className="ri-hammer-line"></i>{t.executionObra}</span><Progress value={ob.executionPct} color="#5567AE" /><span className="fin-kpi-hint">{t.executed(eur(ob.executedAmount))}</span></div>
        <div className="fin-kpi"><span className="fin-kpi-label"><i className="ri-pie-chart-line"></i>{t.consumed}</span><Progress value={ob.consumedPct} color={ob.consumedPct > 100 ? '#D14A4A' : '#55A89D'} /><span className="fin-kpi-hint">{t.ofExVat(eur(ob.consumed), eur(o.base))}</span></div>
        {o.cobrado != null ? <Kpi label={t.paid} value={eur(o.cobrado)} icon="ri-hand-coin-line" hint={t.paidHint(Number(o.total) > 0 ? pct(Math.round(Number(o.cobrado) / Number(o.total) * 1000) / 10) : null)} /> : null}
        <Kpi label={t.dates} value={fecha(o.startDate)} icon="ri-calendar-line" hint={o.endDate ? t.plannedEnd(fecha(o.endDate)) : t.noEnd} />
      </div>
      <p className="fin-muted fin-small">{t.obraExplain}{o.discount ? ` ${t.obraDiscountNote}` : ''}</p>
      {actions}
      {editing ? <p className="fin-warn"><i className="ri-information-line"></i>Indica el avance de cada partida de 0 a 100 %. Solo se guardan las que cambies, y el cliente lo verá al momento.</p> : null}
      {o.chapters.map((c0) => {
        const c = live ? { ...c0, ...live.chapters[c0.id] } : c0;
        return (
        <div className="fin-card is-flush" key={c.id}>
          <div className="obr-chapter-head">
            <div><h2>{tr(c, 'name')}</h2>{c.presupuesto.ampliacion ? <span className="fin-muted fin-small">{t.extension(c.presupuesto.ref)}</span> : null}</div>
            <div className="obr-chapter-figs">
              <span>{t.execution}<Progress value={c.executionPct} color="#5567AE" compact /></span>
              <span>{t.chConsumedOf(eur(c.consumed), eur(c.base))}<Progress value={c.consumedPct} color={c.consumedPct > 100 ? '#D14A4A' : '#55A89D'} compact /></span>
            </div>
          </div>
          <div className="fin-table-wrap">
            <table className="fin-table obr-linecards">
              <thead><tr><th>{t.hCode}</th><th>{t.hItem}</th><th className="fin-num">{t.hBudgeted}</th><th className="fin-num">{t.hExecuted}</th><th className="obr-col-avance">{t.hProgress}</th><th className="fin-num">{t.hPrice}</th><th className="fin-num">{t.hConsumed}</th></tr></thead>
              <tbody>
                {c.items.map((i) => {
                  const p = parseDecimal(values[i.id], 2);
                  return (
                    <tr key={i.id}>
                      <td className="fin-nowrap obr-c-code">{i.code || '—'}</td>
                      <td className="obr-c-full"><strong>{tr(i, 'name')}</strong>{i.lastDeclared ? <div className="fin-muted fin-small">{i.lastDeclared.by ? `${t.declaredBy(i.lastDeclared.by, fechaHora(i.lastDeclared.at))}${i.lastDeclared.note ? ` · ${tr(i.lastDeclared, 'note')}` : ''}` : (tr(i.lastDeclared, 'note') || t.imported)}</div> : null}</td>
                      <td className="fin-num fin-nowrap" data-label={t.hBudgeted}>{`${num(i.quantity)} ${i.unit}`}</td>
                      <td className="fin-num fin-nowrap" data-label={t.hExecuted}>
                        {editing ? (p === null ? '—' : `${num(Number(i.quantity) * Number(p) / 100)} ${i.unit}`) : `${num(i.executed)} ${i.unit}`}
                        {i.excess && !editing ? <div className="fin-danger fin-small">{t.excess}</div> : null}
                      </td>
                      <td className="obr-col-avance obr-c-full" data-label={t.hProgress}>
                        {editing ? (
                          <span className="obr-pct-edit">
                            <input type="range" min="0" max="100" step="1" aria-label={`Avance de ${i.name}`} value={Math.min(100, Number(p ?? 0))} onChange={(e) => setPct(i.id, e.target.value)} />
                            <span className="obr-pct-input"><input aria-label={`Avance de ${i.name} en %`} inputMode="decimal" className={'obr-in obr-in-pct' + (p === null ? ' is-invalid' : '')} value={values[i.id] ?? ''} onChange={(e) => setPct(i.id, e.target.value)} />%</span>
                          </span>
                        ) : <Progress value={i.executionPct} color={i.executionPct >= 100 ? '#55A89D' : '#5567AE'} compact />}
                      </td>
                      <td className="fin-num fin-nowrap" data-label={t.hPrice}>{eur(i.unitPrice)}</td>
                      <td className="fin-num fin-nowrap" data-label={t.hConsumed}>{editing && p !== null ? eur((Math.round(Number(i.quantity) * Number(p) / 100 * 10000) / 10000) * Number(i.unitPrice)) : eur(i.consumed)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        );
      })}
      {editing ? actions : null}
    </div>
  );
}

// Documents kept with the presupuesto (e.g. the PDF presented to the client).
function BudgetDocs({ id }) {
  const { t } = useObrasI18n();
  const [docs, setDocs] = useState([]);
  useEffect(() => { archivos.list(id).then((d) => setDocs(d.documentos || []), () => setDocs([])); }, [id]);
  if (!docs.length) return null;
  return (
    <div className="fin-card">
      <h3>{t.budgetDocs}</h3>
      <ul className="obr-list">
        {docs.map((f) => <li key={f.id}><a className="fin-link" href={f.downloadUrl}><i className="ri-file-pdf-2-line"></i> {f.title || f.name}</a></li>)}
      </ul>
    </div>
  );
}

// Removing a line of the latest version (team): what happens depends on where the presupuesto is.
function RemoveLineDialog({ line, version, obra, busy, error, text, setText, onClose, onConfirm }) {
  const approved = version.status === 'approved', draft = version.status === 'draft';
  const done = obra?.chapters?.flatMap((c) => c.items).find((x) => x.id === line.id);
  const executed = done && Number(done.executed) > 0 ? done : null;
  const reason = text.trim();
  const ok = draft || (approved ? reason.length >= 5 : reason.length > 0);
  return (
    <Dialog title="Eliminar partida" onClose={onClose} actions={<>
      <button type="button" className="fin-btn" onClick={onClose}>Cancelar</button>
      <button type="button" className="fin-btn is-danger" disabled={busy || !ok} onClick={onConfirm}><i className="ri-delete-bin-line"></i>Eliminar</button></>}>
      <p><strong>{line.name}</strong>{` · ${String(Number(line.quantity)).replace('.', ',')} ${line.unit} · ${line.amount.replace('.', ',')} € sin IVA`}</p>
      <p>{draft ? 'Se quita del borrador. El cliente todavía no lo ha visto.'
        : approved ? 'El presupuesto está aprobado: la partida queda tachada y deja de contar en el total, el avance y la planificación de la obra. El cliente verá que se ha retirado (sin el motivo) y se le avisa en la conversación.'
        : `El cliente tiene la versión ${version.number}. Se prepara la versión ${version.number + 1} sin esta partida como borrador; el cliente la verá cuando se la envíes.`}</p>
      {executed ? <p className="fin-warn"><i className="ri-error-warning-line"></i><span>{`Tiene avance declarado (${String(Number(executed.executed)).replace('.', ',')} ${line.unit}): dejará de contar en el avance de la obra.`}</span></p> : null}
      {draft ? null : (
        <label className="fin-field"><span>{approved ? 'Motivo (obligatorio, solo lo ve el equipo)' : 'Motivo (obligatorio)'}</span>
          <textarea rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ej.: el cliente compra el material por su cuenta" /></label>
      )}
      {error ? <span className="fin-error-inline">{error}</span> : null}
    </Dialog>
  );
}
