import React, { useEffect, useMemo, useState } from 'react';
import { api, KIND, parseDecimal, sumLines } from './api.js';
import { eur } from '../finanzas/format.js';
import { ErrorBox } from '../finanzas/ui.jsx';
import BaseMatch from './BaseMatch.jsx';
import EleccionPartida from './EleccionPartida.jsx';
import AgentePartida from './AgentePartida.jsx';
import { useAuth } from '../../../context/AuthContext.jsx';
import ProjectPicker from '../finanzas/ProjectPicker.jsx';
import AgenteForm from './AgenteForm.jsx';
import { CapituloInput, PartidaInput } from './Selectores.jsx';
import { DiscountFields, TotalsRows, discountFromForm, formOf } from './Descuento.jsx';

const blankItem = () => ({ code: '', name: '', description: '', unit: 'ud', quantity: '', unitPrice: '', kind: 'confirmada' });
const fromVersion = (v) => (v?.chapters || []).map((c) => ({
  name: c.name,
  items: c.items.map((i) => ({ code: i.code || '', name: i.name, description: i.description || '', unit: i.unit, quantity: String(Number(i.quantity)).replace('.', ','), unitPrice: String(Number(i.unitPrice)).replace('.', ','), kind: i.kind, check: !!i.check,
    // Match with the base de partidas (PDF import), kept through edits.
    baseCode: i.baseCode || null, baseName: i.baseName || null, annotations: i.annotations || [], proposal: i.proposal || null, translation: i.translation || null,
    // Model chosen for the generic materials of the partida (made from «Materiales y herramientas necesarios»), kept through edits.
    materialChoices: i.materialChoices || {},
    // A line the agent could not match for sure: waiting for the person's choice.
    pendingChoice: !!i.pendingChoice, candidates: i.candidates || [],
    // A line of a PDF without a clear partida: its own name, kept when one is chosen.
    docName: i.docName || null })),
}));

// What a handler of `onSaved` adds to its message when «Guardar y descargar PDF» could not make the PDF
// (the draft is saved anyway: the editor reports it through `pdfError`).
export const pdfNote = (pdfError) => (pdfError ? `. No se pudo generar el PDF: ${pdfError}` : '');

/* Budget editor: chapters with coded lines (unit, quantity, net unit price,
 * kind), one VAT rate, an optional discount on the total, conditions/exclusions. mode: 'new' (admin picks client
 * and jefe), 'ampliacion' (of `parent`) or 'edit' (the presupuesto `doc`). The
 * server validates everything again. */
export default function Editor({ mode, doc, parent, initial, sourceFile, project: initialProject, onFromPdf, onSaved, onCancel }) {
  const [title, setTitle] = useState(doc?.title || initial?.title || (mode === 'ampliacion' ? `Ampliación de ${parent.title}` : ''));
  const [address, setAddress] = useState(doc?.address || initial?.address || '');
  // An ampliación starts with the VAT rate of the obra it extends.
  // A PDF's own VAT rate wins over the obra's.
  const rateOf = doc || (mode === 'ampliacion' && !initial ? parent : null);
  const [vatRate, setVatRate] = useState(rateOf ? String(Number(rateOf.version.vatRate)).replace('.', ',') : initial ? String(initial.vatRate).replace('.', ',') : '21');
  const [notes, setNotes] = useState(doc?.version.notes || initial?.notes || '');
  // Discount on the total (percentage or fixed amount without VAT), kept with the version.
  const [discount, setDiscount] = useState(() => formOf(doc?.version.discount));
  const [chapters, setChapters] = useState(() => (doc ? fromVersion(doc.version) : initial ? fromVersion(initial) : [{ name: '', items: [blankItem()] }]));
  const [opts, setOpts] = useState(null);
  const [clientId, setClientId] = useState('');
  const [jefeId, setJefeId] = useState('');
  // '' = a new obra; otherwise the obra (approved main presupuesto) it joins.
  const [obraId, setObraId] = useState('');
  // Project of Gestión financiera for a new obra (an ampliación follows its obra).
  const [project, setProject] = useState(initialProject ? { id: initialProject.id, label: initialProject.name, code: initialProject.code } : null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // The reviewer can ask the agent again (more files, or just a second pass
  // if the first one came back thin): it only ever appends new chapters to
  // compare against what is already here, never replaces anything by itself.
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentNotice, setAgentNotice] = useState(null);

  useEffect(() => { if (mode === 'new') api.options().then(setOpts, (e) => setError(e.message)); }, [mode]);
  // Drop-downs: the chapters the obra already has (an ampliación, or a new presupuesto that
  // joins an obra) and the base's categories as names for new ones. Only a shortcut: if
  // either cannot be read, the fields stay plain text.
  const rootId = mode === 'ampliacion' ? parent.id : mode === 'edit' ? doc?.parent?.id : mode === 'new' ? obraId : null;
  const [obraDocs, setObraDocs] = useState(() => (mode === 'ampliacion' ? { [parent.id]: parent } : {}));
  const [categories, setCategories] = useState([]);
  useEffect(() => { api.partidasCategorias().then((d) => setCategories(d.categories), () => {}); }, []);
  useEffect(() => {
    if (!rootId || obraDocs[rootId]) return undefined;
    let off = false;
    api.get(rootId).then((d) => { if (!off) setObraDocs((m) => ({ ...m, [rootId]: d })); }, () => {});
    return () => { off = true; };
  }, [rootId]); // eslint-disable-line react-hooks/exhaustive-deps
  const obraDoc = rootId ? obraDocs[rootId] : null;
  const obraChapters = useMemo(() => {
    // Root + approved ampliaciones when the obra is approved, else the root's own chapters.
    const src = obraDoc?.obra?.chapters?.length ? obraDoc.obra.chapters : (obraDoc?.version?.chapters || []).map((c) => ({ ...c, presupuesto: { ref: obraDoc.ref, title: obraDoc.title } }));
    const byName = new Map();
    for (const c of src) {
      const k = c.name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
      if (!k) continue;
      const e = byName.get(k) || { name: c.name, refs: [] };
      const ref = c.presupuesto?.ref;
      if (ref && !e.refs.includes(ref)) e.refs.push(ref);
      byName.set(k, e);
    }
    return [...byName.values()];
  }, [obraDoc]);
  // A second presupuesto of a project whose client already has an approved obra
  // there joins that obra by default (an ampliación), not a new obra.
  const obraOfProject = (cid) => (project?.id && (opts?.obras || []).find((o) => o.clientId === cid && o.projectId === project.id)?.id) || '';

  const mergeAgentDraft = (draft) => {
    setChapters((cs) => [...cs, ...fromVersion(draft)]);
    setAgentNotice({ notes: draft.notes, warnings: draft.warnings });
    setAgentOpen(false);
  };
  const setChapter = (ci, patch) => setChapters((cs) => cs.map((c, i) => (i === ci ? { ...c, ...patch } : c)));
  // `patch`: the fields to change, or a function of the line that returns them.
  const setItem = (ci, ii, patch) => setChapters((cs) => cs.map((c, i) => (i === ci ? { ...c, items: c.items.map((it, j) => (j === ii ? { ...it, ...(typeof patch === 'function' ? patch(it) : patch) } : it)) } : c)));
  // A partida picked from the base fills the line with the base's values and links it (base_code).
  // Typing a different name afterwards cuts that link: the line is no longer that partida.
  // A line of a PDF keeps what was presented to the client (text, unit, price): choosing only links it.
  const linkPartida = (it, p) => {
    const price = parseDecimal(it.unitPrice, 6);
    const notes = [...it.annotations];
    if (p.priceExcl != null && price !== null && Math.abs(Number(price) - p.priceExcl) > 0.005) notes.push({ type: 'precio', text: `Precio del PDF ${eur(Number(price))} y de la base ${eur(p.priceExcl)} sin IVA. Se usa el del PDF.` });
    if (p.unit && p.unit !== it.unit) notes.push({ type: 'codigo', text: `La partida ${p.code} se mide en ${p.unit} en la base y esta línea en ${it.unit}.` });
    return { name: it.docName, code: it.code || p.code, baseCode: p.code, baseName: p.name, annotations: notes, check: it.check, pendingChoice: false, candidates: [], docName: null };
  };
  const pickPartida = (ci, ii, p) => setItem(ci, ii, (it) => (it.docName ? linkPartida(it, p) : {
    code: p.code, name: p.name, unit: p.unit || it.unit,
    unitPrice: p.priceExcl == null ? it.unitPrice : String(Math.round(p.priceExcl * 1e6) / 1e6).replace('.', ','),
    description: it.description.trim() ? it.description : (p.definition || '').slice(0, 4000),
    baseCode: p.code, baseName: p.name, pickedName: p.name, annotations: [], proposal: null, translation: null, check: false, pendingChoice: false, candidates: [],
  }));
  const typePartida = (ci, ii, text) => setItem(ci, ii, (it) => (it.pickedName && text !== it.pickedName
    ? { name: text, code: it.code === it.baseCode ? '' : it.code, baseCode: null, baseName: null, pickedName: null, annotations: [] }
    : { name: text }));
  // «Crear nueva» goes through the partida agent (AgentePartida, admins only), the same
  // as «Crear con el agente» in Partidas. The line then takes the partida it ends with.
  const isAdmin = useAuth().user?.role === 'admin';
  const [creatingFor, setCreatingFor] = useState(null); // { ci, ii, texto, unidad }
  const openCreate = (ci, ii, it) => setCreatingFor({ ci, ii, texto: [it.name, it.description].filter((x) => x.trim()).join('. ').slice(0, 4000), unidad: it.unit });
  const useCreated = (code, d) => {
    const { ci, ii } = creatingFor;
    setCreatingFor(null);
    // An inactive partida (created without price, or one of the similar ones) cannot be budgeted: the line stays pending.
    if (d.active === false) return setError(`La partida ${code} está inactiva en la base: ponle precio y actívala en «Partidas», o elige otra para esta línea.`);
    setError('');
    pickPartida(ci, ii, { code, name: d.name, unit: d.unit, definition: d.definition, priceExcl: d.priceIncl == null ? null : d.priceIncl / 1.21 });
  };
  const pending = chapters.reduce((a, c) => a + c.items.filter((it) => it.pendingChoice).length, 0);
  const lineAmount = (it) => { const q = parseDecimal(it.quantity, 3), p = parseDecimal(it.unitPrice, 6); return q && p ? Number(q) * Number(p) : 0; };
  const counted = (it) => it.kind === 'confirmada' || it.kind === 'condicionada';
  // Summed exactly, rounded once (as the server does).
  const gross = sumLines(chapters.flatMap((c) => c.items).filter(counted).map((it) => ({ quantity: parseDecimal(it.quantity, 3), unitPrice: parseDecimal(it.unitPrice, 6) })));
  const rate = Number(parseDecimal(vatRate, 2) ?? 0);

  // pdf: after saving, download the saved version as a PDF in Ledens' format (to send the client).
  const save = async (send, { pdf = false } = {}) => {
    setError('');
    const r = parseDecimal(vatRate, 2);
    if (r === null || Number(r) >= 100) return setError('Tipo de IVA no válido');
    const d = discountFromForm(discount);
    if (d.error) return setError(d.error);
    if (d.discount?.type === 'importe' && Math.round(Number(d.discount.value) * 100) > Math.round(Number(gross) * 100)) return setError('El descuento supera la base imponible del presupuesto');
    const body = { title, address, vatRate: r, notes, discount: d.discount, chapters: [] };
    for (const [ci, c] of chapters.entries()) {
      const items = [];
      for (const [ii, it] of c.items.entries()) {
        const where = `partida ${ci + 1}.${ii + 1}`;
        const quantity = parseDecimal(it.quantity, 3), unitPrice = parseDecimal(it.unitPrice, 6);
        if (!it.name.trim()) return setError(`Falta el nombre de la ${where}`);
        if (it.pendingChoice) return setError(`Elige la partida de la ${where}: una de la base o crea una nueva`);
        if (!quantity || Number(quantity) === 0) return setError(`Cantidad no válida en la ${where}`);
        if (unitPrice === null) return setError(`Precio no válido en la ${where}`);
        const { check, pickedName, pendingChoice, candidates, docName, ...line } = it;
        items.push({ ...line, quantity, unitPrice });
      }
      body.chapters.push({ name: c.name, items });
    }
    if (mode === 'new' && obraId) body.parentId = obraId; // client and jefe come from the obra
    else if (mode === 'new') { body.clientId = clientId; body.jefeId = jefeId || undefined; body.projectId = project?.id || undefined; }
    if (mode === 'ampliacion') body.parentId = parent.id;
    if (mode === 'edit') body.version = doc.versions[0]?.number;
    if (sourceFile) body.sourceFile = sourceFile;
    setSaving(true);
    let saved;
    try {
      saved = mode === 'edit' ? await api.save(doc.id, body) : await api.create(body);
    } catch (e) { setError(e.message); setSaving(false); return; }
    // The draft is saved: a failed PDF must not leave the editor open (saving again would duplicate it).
    let pdfError = null;
    if (pdf) { try { await api.descargarPresupuesto(saved.id); } catch (e) { pdfError = e.message; } }
    onSaved(saved, { send: send === true, pdfError });
  };

  return (
    <div className="fin-stack obr-editor">
      <div className="fin-page-head">
        <h1>{initial && mode === 'ampliacion' ? 'Revisar ampliación leída del PDF' : initial ? 'Revisar presupuesto leído del PDF' : mode === 'new' ? 'Nuevo presupuesto' : mode === 'ampliacion' ? 'Nueva ampliación' : `Editar ${doc.ref}`}</h1>
        <p>{mode === 'edit' && doc.versions[0]?.status !== 'draft'
          ? `El cliente ya tiene la versión ${doc.versions[0].number}. Al guardar se prepara la versión ${doc.versions[0].number + 1} como borrador; no la verá hasta que la envíes.`
          : initial && mode === 'ampliacion' ? `Comprueba capítulos, partidas, mediciones y precios y envíasela al cliente: cuando la apruebe, se suma al total y al avance de ${parent.ref}. Los precios se guardan sin IVA.`
          : initial ? 'Comprueba capítulos, partidas, mediciones y precios, elige el cliente y envíaselo: quedará pendiente de su aprobación. Los precios se guardan sin IVA.'
          : 'Se guarda como borrador. El cliente no lo verá hasta que lo envíes. Los precios son sin IVA.'}</p>
      </div>
      {mode === 'ampliacion' && !initial && onFromPdf ? (
        <div className="fin-card obr-decide">
          <div>
            <h2>¿Tienes el presupuesto de la ampliación en PDF?</h2>
            <p className="fin-muted">Súbelo y se rellenan capítulos, partidas, mediciones y precios. Lo revisas, se lo envías al cliente y, cuando lo apruebe, se suma al total de la obra.</p>
          </div>
          <div className="obr-actions"><button type="button" className="fin-btn is-primary" onClick={onFromPdf}><i className="ri-file-upload-line"></i>Subir PDF de la ampliación</button></div>
        </div>
      ) : null}
      {initial ? <PdfSummary initial={initial} all={Math.round(chapters.reduce((a, c) => a + c.items.reduce((b, it) => b + lineAmount(it), 0), 0) * 100) / 100} rate={rate} /> : null}
      {error ? <ErrorBox message={error} /> : null}
      {pending ? <p className="fin-warn"><i className="ri-question-line"></i><span>{`${pending === 1 ? 'Hay 1 partida' : `Hay ${pending} partidas`} sin una coincidencia clara en la base. Elige en cada una antes de guardar.`}</span></p> : null}
      <div className="fin-stack">
        {!agentOpen ? (
          <div><button type="button" className="fin-btn" onClick={() => setAgentOpen(true)}><i className="ri-magic-line"></i>Usar el agente</button></div>
        ) : (
          <div className="fin-stack">
            <p className="fin-muted fin-small">Sube más documentación de la visita, o la misma otra vez para una segunda pasada. Lo que proponga se añade como capítulos nuevos al final, sin tocar lo que ya hay — revisa y borra lo que no necesites.</p>
            <AgenteForm onDraft={mergeAgentDraft} onCancel={() => setAgentOpen(false)} submitLabel="Añadir lo que proponga" />
          </div>
        )}
        {agentNotice ? (
          <div className="fin-warn">
            <i className="ri-robot-line"></i>
            <div>
              {agentNotice.notes ? <p>{agentNotice.notes}</p> : null}
              {agentNotice.warnings?.length ? <ul>{agentNotice.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul> : null}
              <button type="button" className="fin-btn is-small is-ghost" onClick={() => setAgentNotice(null)}>Ocultar</button>
            </div>
          </div>
        ) : null}
      </div>
      <div className="fin-card fin-form">
        <div className="obr-grid">
          <label className="fin-field obr-span2"><span>Título</span><input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="Reforma de baño principal" /></label>
          <label className="fin-field obr-span2"><span>Dirección de la obra</span><input value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} /></label>
          {mode === 'new' ? (<>
            <label className="fin-field"><span>Cliente</span>
              <select value={clientId} onChange={(e) => { setClientId(e.target.value); setObraId(obraOfProject(e.target.value)); }}>
                <option value="">{opts ? 'Selecciona el cliente' : 'Cargando…'}</option>
                {(opts?.clients || []).map((c) => <option key={c.id} value={c.id}>{`${c.name} · ${c.email}${c.registered === false ? ' · pendiente de registro' : ''}`}</option>)}
              </select>
            </label>
            <label className="fin-field"><span>Obra</span>
              <select value={obraId} disabled={!clientId} onChange={(e) => setObraId(e.target.value)}>
                <option value="">Obra nueva</option>
                {(opts?.obras || []).filter((o) => o.clientId === clientId).map((o) => <option key={o.id} value={o.id}>{`${o.ref} · ${o.title}`}</option>)}
              </select>
            </label>
            {obraId ? null : (
              <label className="fin-field"><span>Jefe de obra</span>
                <select value={jefeId} onChange={(e) => setJefeId(e.target.value)}>
                  <option value="">Sin asignar</option>
                  {(opts?.jefes || []).map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
                </select>
              </label>
            )}
            {obraId ? null : (
              <div className="fin-field obr-span2"><span>Proyecto (Gestión financiera)</span>
                <ProjectPicker value={project} onChange={setProject} label="Proyecto de la obra" placeholder="Busca por código, nombre o dirección…" />
              </div>
            )}
            {!obraId && clientId && obraOfProject(clientId) ? <p className="fin-warn obr-span2"><i className="ri-information-line"></i><span>Este cliente ya tiene una obra aprobada en este proyecto. Si es la misma obra, elígela en «Obra» para que este presupuesto sea una ampliación.</span></p> : null}
            {obraId ? <p className="fin-muted fin-small obr-span2">Se añade a esa obra como un presupuesto más: el cliente lo aprueba por separado y, al aprobarlo, suma al total y al avance de la obra. El jefe de obra es el de la obra.</p> : null}
          </>) : null}
          <label className="fin-field"><span>IVA (%)</span><input className="fin-w-num" inputMode="decimal" value={vatRate} onChange={(e) => setVatRate(e.target.value)} /></label>
        </div>
      </div>

      {chapters.map((c, ci) => (
        <div className="fin-card" key={ci}>
          <div className="fin-card-head">
            <div className="fin-field fin-grow"><span>{`Capítulo ${ci + 1}`}</span>
              <CapituloInput ariaLabel={`Capítulo ${ci + 1}`} value={c.name} onChange={(name) => setChapter(ci, { name })} existing={obraChapters} categories={categories} placeholder="Elige un capítulo o escribe uno nuevo" />
            </div>
            <button type="button" className="fin-btn is-ghost fin-self-end" onClick={() => setChapters((cs) => cs.filter((_, i) => i !== ci))} aria-label={`Quitar capítulo ${ci + 1}`}><i className="ri-delete-bin-line"></i></button>
          </div>
          <div className="fin-table-wrap">
            <table className="fin-table obr-edit-table">
              <thead><tr><th>Código</th><th>Partida y descripción</th><th>Tipo</th><th>Unidad</th><th className="fin-num">Cantidad</th><th className="fin-num">Precio (sin IVA)</th><th className="fin-num">Importe</th><th></th></tr></thead>
              <tbody>
                {c.items.map((it, ii) => (
                  <tr key={ii} className={it.check || it.pendingChoice ? 'obr-check' : undefined} title={it.check ? 'Cantidad × precio no coincide con el importe del PDF: revísala' : undefined}>
                    <td><input aria-label="Código" value={it.code} maxLength={40} onChange={(e) => setItem(ci, ii, { code: e.target.value })} className="obr-in obr-in-code" /></td>
                    <td>
                      <PartidaInput ariaLabel="Partida" value={it.name} onText={(t) => typePartida(ci, ii, t)} onPick={(p) => pickPartida(ci, ii, p)} placeholder="Buscar partida o escribir nombre" />
                      <textarea aria-label="Descripción" value={it.description} maxLength={4000} rows={2} onChange={(e) => setItem(ci, ii, { description: e.target.value })} className="obr-in obr-in-desc" placeholder="Descripción (opcional)" />
                      {it.pendingChoice
                        ? <EleccionPartida item={it} onPick={(p) => pickPartida(ci, ii, p)} onCreate={isAdmin ? () => openCreate(ci, ii, it) : undefined} />
                        : <BaseMatch item={it} onDiscardProposal={it.proposal ? () => setItem(ci, ii, { proposal: null }) : undefined} />}
                    </td>
                    <td><select aria-label="Tipo" value={it.kind} onChange={(e) => setItem(ci, ii, { kind: e.target.value })}>{Object.entries(KIND).map(([k, d]) => <option key={k} value={k}>{d.label}</option>)}</select></td>
                    <td><input aria-label="Unidad" value={it.unit} maxLength={20} onChange={(e) => setItem(ci, ii, { unit: e.target.value })} className="obr-in obr-in-unit" /></td>
                    <td className="fin-num"><input aria-label="Cantidad" inputMode="decimal" value={it.quantity} onChange={(e) => setItem(ci, ii, { quantity: e.target.value })} className={'obr-in obr-in-num' + (it.quantity && !parseDecimal(it.quantity, 3) ? ' is-invalid' : '')} /></td>
                    <td className="fin-num"><input aria-label="Precio unitario" inputMode="decimal" value={it.unitPrice} onChange={(e) => setItem(ci, ii, { unitPrice: e.target.value })} className={'obr-in obr-in-num' + (it.unitPrice && parseDecimal(it.unitPrice, 6) === null ? ' is-invalid' : '')} /></td>
                    <td className="fin-num fin-nowrap">{eur(lineAmount(it))}{counted(it) ? null : <div className="fin-muted fin-small">no suma</div>}</td>
                    <td><button type="button" className="fin-btn is-ghost is-small" aria-label="Quitar partida" onClick={() => setChapter(ci, { items: c.items.filter((_, j) => j !== ii) })}><i className="ri-close-line"></i></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" className="fin-btn is-small obr-mt" onClick={() => setChapter(ci, { items: [...c.items, blankItem()] })}><i className="ri-add-line"></i>Añadir partida</button>
        </div>
      ))}
      {creatingFor ? <AgentePartida categories={categories} units={['ud', 'm²', 'ml', 'm³', 'kg', 'h', 'día']} initialTexto={creatingFor.texto} initialUnidad={creatingFor.unidad}
        onClose={() => setCreatingFor(null)} onCreated={(r, d) => useCreated(r.code, { ...d, active: r.active })} onUseExisting={useCreated} /> : null}
      <div><button type="button" className="fin-btn" onClick={() => setChapters((cs) => [...cs, { name: '', items: [blankItem()] }])}><i className="ri-add-line"></i>Añadir capítulo</button></div>

      <div className="fin-card fin-form">
        <label className="fin-field"><span>Condiciones y exclusiones</span><textarea rows={4} maxLength={5000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="No incluye permisos ni tasas…" /></label>
        <DiscountFields form={discount} onChange={setDiscount} />
        <TotalsRows gross={gross} discount={discountFromForm(discount).discount || null} vatRate={rate} />
        <p className="fin-muted fin-small">{`Las partidas pendientes de decisión y las opciones solo suman si el cliente las elige al aprobar.${discount.type ? ' El descuento se aplica a la suma de las partidas que cuentan (también a las opciones que elija el cliente) y el IVA se calcula después.' : ''}`}</p>
      </div>
      <div className="obr-actions">
        <button type="button" className="fin-btn" onClick={onCancel} disabled={saving}>Cancelar</button>
        <button type="button" className="fin-btn" onClick={() => save(false, { pdf: true })} disabled={saving} title="Guarda el borrador y descarga el presupuesto en PDF con el formato de Ledens, para enviárselo al cliente"><i className="ri-file-pdf-2-line"></i>{saving ? 'Guardando…' : 'Guardar y descargar PDF'}</button>
        <button type="button" className={'fin-btn' + (initial ? '' : ' is-primary')} onClick={() => save(false)} disabled={saving}><i className="ri-save-line"></i>{saving ? 'Guardando…' : 'Guardar borrador'}</button>
        {initial ? <button type="button" className="fin-btn is-primary" onClick={() => save(true)} disabled={saving}><i className="ri-send-plane-line"></i>{saving ? 'Guardando…' : 'Guardar y enviar al cliente'}</button> : null}
      </div>
    </div>
  );
}

// What was read from the PDF, to compare before sending.
// `all`: every line, options included, as the PDF adds them up.
function PdfSummary({ initial, all, rate }) {
  const total = Math.round((all + all * rate / 100) * 100) / 100;
  const doc = Number(initial.totalDocument);
  const shown = initial.pricesIncludeVat ? total : all;
  // After «Analizar existentes» only the missing lines are left: the PDF's total no longer applies.
  const differs = !initial.onlyMissing && Math.abs(shown - doc) > 0.05;
  return (
    <div className="fin-stack">
      <p className={differs ? 'fin-warn' : 'fin-muted'}>
        <i className={initial.source === 'ocr' ? 'ri-scan-2-line' : 'ri-file-text-line'}></i>
        {` Leído ${initial.source === 'ocr' ? 'con OCR' : 'del texto del PDF'}: suma de importes del PDF ${eur(doc)} ${initial.pricesIncludeVat ? 'con IVA (los precios se han pasado a base imponible)' : 'sin IVA'}; ahora ${eur(shown)}.`}
        {differs ? ' No coinciden: revisa las partidas marcadas o las que falten.' : ''}
        {initial.onlyMissing ? ` Solo quedan las partidas que la obra no tiene aprobadas (${initial.onlyMissing}).` : ''}
      </p>
      {initial.warnings?.length ? <div className="fin-warn"><i className="ri-error-warning-line"></i><span>{initial.warnings.join(' ')}</span></div> : null}
    </div>
  );
}
