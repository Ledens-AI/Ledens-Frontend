import React, { useCallback, useEffect, useState } from 'react';
import { api, archivos } from './api.js';
import { Empty, ErrorBox, Kpi } from '../finanzas/ui.jsx';
import Detalle, { PhaseBadge, Progress } from './Detalle.jsx';
import Editor, { pdfNote } from './Editor.jsx';
import PdfImport from './PdfImport.jsx';
import Propuestas from './Propuestas.jsx';
import Partidas from './Partidas.jsx';
import Materiales from './Materiales.jsx';
import Recursos from './Recursos.jsx';
import { AvanceProyectos, ObraCard, PresupuestosTable, ProjectsGrid, Proyecto } from './Proyectos.jsx';
import AgenteForm from './AgenteForm.jsx';
import AgenteChat from './AgenteChat.jsx';
import { useObrasI18n } from './i18n.js';
import '../../../styles/finanzas.css';
import '../../../styles/obras.css';

/* Presupuestos y obras in /plataforma, with real data from /api/presupuestos.
 * panel: 'client' | 'worker' (jefe de obra) | 'admin'; screen: 'home' |
 * 'presupuestos' | 'obras'. The server decides what each user sees.
 * The client screens follow the ES / EN switch (./i18n.js); the team table
 * is Spanish-only. */
export default function Obras({ panel, screen, readOnly, toast, firstName, onCount, materialId, onOpenMaterial }) {
  const { t } = useObrasI18n();
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null); // { id, tab }
  const [creating, setCreating] = useState(false); // true, or the project it starts in
  const [importing, setImporting] = useState(null); // the project the budget PDF is uploaded to
  const [agentando, setAgentando] = useState(null); // the project the visit documentation is generated for
  const [chatting, setChatting] = useState(false); // admin-only agent chat, not tied to one project
  const [filter, setFilter] = useState('todos');
  // Team «Presupuestos y obras»: by project (default) or every presupuesto; the project open.
  const [view, setView] = useState('proyectos');
  const [project, setProject] = useState(null);
  const [unlinked, setUnlinked] = useState(false);
  // Every project the team member may see (each one has its page, with or without presupuestos).
  const [projects, setProjects] = useState(null);
  useEffect(() => {
    if (panel === 'client' || !['presupuestos', 'avance'].includes(screen)) return;
    api.projects().then((d) => setProjects(d.proyectos), () => setProjects(null));
  }, [panel, screen]);

  const countRef = React.useRef(onCount);
  countRef.current = onCount;
  const load = useCallback(() => api.list().then((d) => {
    setList(d.presupuestos); setError('');
    countRef.current?.(d.presupuestos.filter((p) => (panel === 'client' ? p.phase === 'pendiente' && p.decides !== false : p.phase === 'cambios')).length);
  }, (e) => setError(e.message)), [panel]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setOpen(null); setCreating(false); setImporting(null); setAgentando(null); setChatting(false); setProject(null); }, [screen]);

  if (creating) return <div className="fin obr"><Editor mode="new" project={creating?.id ? creating : undefined} onCancel={() => setCreating(false)} onSaved={(d, { pdfError } = {}) => { setCreating(false); load(); toast?.(`Borrador guardado${pdfNote(pdfError)}`); setOpen({ id: d.id }); }} /></div>;
  if (importing) return <div className="fin obr"><PdfImport project={importing} toast={toast} onCancel={() => setImporting(null)} onDone={(id) => { setImporting(null); load(); setOpen({ id }); }} /></div>;
  if (agentando) return <div className="fin obr"><AgenteImport project={agentando} toast={toast} onCancel={() => setAgentando(null)} onDone={(id) => { setAgentando(null); load(); setOpen({ id }); }} /></div>;
  if (chatting) return <div className="fin obr"><AgenteChat toast={toast} onCancel={() => setChatting(false)} onDone={(id) => { setChatting(false); load(); setOpen({ id }); }} /></div>;
  if (screen === 'partidas') return <Partidas toast={toast} readOnly={readOnly} onOpenMaterial={onOpenMaterial} />;
  if (screen === 'materiales') return <Materiales key={materialId || 'lista'} toast={toast} readOnly={readOnly} initialId={materialId} />;
  if (screen === 'recursos') return <Recursos />;
  if (screen === 'propuestas') return <Propuestas toast={toast} readOnly={readOnly} onCount={() => countRef.current?.()} />;
  if (open) {
    return (
      <div className="fin obr">
        <Detalle key={open.id} id={open.id} initialTab={open.tab} initialEdit={open.edit && !readOnly} readOnly={readOnly} toast={toast}
          onBack={() => setOpen(null)} onChanged={load} onOpen={(id) => setOpen({ id })} onOpenProject={(id) => { setOpen(null); setProject(id); }} />
      </div>
    );
  }
  if (project) {
    return <div className="fin obr"><Proyecto key={project} projectId={project} readOnly={readOnly} canInvoice={panel === 'admin'} toast={toast} onNew={(pr) => setCreating(pr)} onImport={(pr) => setImporting(pr)} onAgente={(pr) => setAgentando(pr)} onBack={() => setProject(null)} onOpen={(p, tab) => setOpen({ id: p.id, tab })} /></div>;
  }
  if (error) return <div className="fin"><ErrorBox message={error} onRetry={load} retryLabel={t.retry} /></div>;
  if (!list) return <div className="fin fin-loading fin-muted">{t.loading}</div>;

  const by = (...phases) => list.filter((p) => phases.includes(p.phase));
  // Waiting for this client's decision: only the titular decides (invited clients follow).
  const mine = list.filter((p) => p.phase === 'pendiente' && p.decides !== false);
  const othersPending = list.filter((p) => p.phase === 'pendiente' && p.decides === false);
  const obras = list.filter((p) => p.phase === 'en_curso');
  const openP = (p, tab) => () => setOpen({ id: p.id, tab });

  if (panel === 'client') {
    if (screen === 'obras') {
      return (
        <div className="fin obr">
          <Head title={t.obrasTitle} text={t.obrasText} />
          {obras.length ? <div className="obr-cards">{obras.map((p) => <ObraCard key={p.id} p={p} onClick={openP(p, 'obra')} />)}</div>
            : <Empty icon="ri-building-2-line" title={t.noObras} text={t.noObrasText} />}
        </div>
      );
    }
    if (screen === 'home') {
      const pend = mine;
      return (
        <div className="fin obr">
          <Head title={t.hello(firstName)} text={t.homeText} />
          <div className="fin-kpis">
            <Kpi label={t.kWaiting} value={String(pend.length)} icon="ri-time-line" tone={pend.length ? 'warn' : undefined} />
            <Kpi label={t.kApproved} value={String(by('aprobado', 'en_curso').length)} icon="ri-checkbox-circle-line" />
            <Kpi label={t.kObras} value={String(obras.length)} icon="ri-building-2-line" />
          </div>
          {pend.length ? <Section title={t.secPending} rows={pend} onOpen={openP} client /> : null}
          <Section title={t.secPendingOther} hint={t.secPendingOtherHint} rows={othersPending} onOpen={openP} client />
          {obras.length ? <div className="obr-cards">{obras.map((p) => <ObraCard key={p.id} p={p} onClick={openP(p, 'obra')} />)}</div> : null}
          {!list.length ? <Empty icon="ri-file-list-3-line" title={t.noBudgets} text={t.noBudgetsHome} /> : null}
        </div>
      );
    }
    return (
      <div className="fin obr">
        <Head title={t.presuTitle} text={t.presuText} />
        {!list.length ? <Empty icon="ri-file-list-3-line" title={t.noBudgets} text={t.noBudgetsList} /> : null}
        <Section title={t.secPending} rows={mine} onOpen={openP} client />
        <Section title={t.secPendingOther} hint={t.secPendingOtherHint} rows={othersPending} onOpen={openP} client />
        <Section title={t.secReview} hint={t.secReviewHint} rows={by('cambios')} onOpen={openP} client />
        <Section title={t.secApproved} rows={by('aprobado', 'en_curso')} onOpen={openP} client />
        <Section title={t.secRejected} rows={by('rechazado')} onOpen={openP} client />
      </div>
    );
  }

  // Team: every open project (with or without presupuestos) and its obras en
  // curso, straight into updating the progress of each line.
  if (screen === 'avance') {
    return (
      <div className="fin obr">
        <Head title="Actualizar avance" text="Todos los proyectos abiertos, tengan o no presupuesto. Elige la obra y actualiza el avance de cada partida en %. El cliente lo ve al momento." />
        <AvanceProyectos obras={obras} projects={projects} readOnly={readOnly} panel={panel}
          onUpdate={(p) => setOpen({ id: p.id, tab: 'obra', edit: true })} onOpenProject={setProject} />
      </div>
    );
  }

  // Team (jefe de obra / admin): by project, or one table of everything they may act on.
  const FILTERS = [['todos', 'Todos', list], ['accion', 'Por hacer', by('borrador', 'cambios')], ['pendiente', 'Esperando al cliente', by('pendiente')], ['aprobado', 'Aprobados sin fecha', by('aprobado')], ['en_curso', 'Obras en curso', obras], ['rechazado', 'Rechazados', by('rechazado')]];
  const base = unlinked ? list.filter((p) => !p.project) : list;
  const filtered = FILTERS.map(([k, l, r]) => [k, l, unlinked ? r.filter((p) => !p.project) : r]);
  const rows = (filtered.find((f) => f[0] === filter) || filtered[0])[2];
  const byProject = screen !== 'home' && view === 'proyectos' && !unlinked;
  return (
    <div className="fin obr">
      <div className="obr-head">
        <Head title={panel === 'admin' ? 'Presupuestos y obras' : screen === 'home' ? 'Hoy' : 'Obras asignadas'} text={panel === 'admin'
          ? 'Cada obra va vinculada a un proyecto de Gestión financiera. Entra en un proyecto para ver sus presupuestos, el avance de obra, lo cobrado y los costes.'
          : 'Presupuestos y obras de los que eres responsable, por proyecto. Declara aquí la producción de cada partida.'} />
        {!readOnly ? (
          <div className="obr-actions">
            <button type="button" className="fin-btn" onClick={() => setCreating(true)}><i className="ri-add-line"></i>Nuevo presupuesto</button>
            {panel === 'admin' ? <button type="button" className="fin-btn" onClick={() => setChatting(true)}><i className="ri-robot-line"></i>Agente (chat)</button> : null}
          </div>
        ) : null}
      </div>
      {screen === 'home' && obras.length ? <div className="obr-cards">{obras.map((p) => <ObraCard key={p.id} p={p} onClick={openP(p, 'obra')} team />)}</div> : null}
      {screen !== 'home' ? (
        <div className="fin-segmented" role="tablist" aria-label="Vista">
          <button type="button" role="tab" aria-selected={byProject} className={byProject ? 'is-on' : ''} onClick={() => { setView('proyectos'); setUnlinked(false); }}><i className="ri-building-4-line"></i> Por proyecto</button>
          <button type="button" role="tab" aria-selected={!byProject} className={!byProject ? 'is-on' : ''} onClick={() => { setView('lista'); setUnlinked(false); }}><i className="ri-list-unordered"></i> Todos los presupuestos</button>
        </div>
      ) : null}
      {byProject ? (
        list.length || projects?.length ? <ProjectsGrid list={list} projects={projects} onOpenProject={setProject} onUnlinked={() => { setUnlinked(true); setFilter('todos'); }} />
          : <Empty icon="ri-building-4-line" title="Nada por aquí" text={panel === 'admin' ? 'Crea un presupuesto con «Nuevo presupuesto» y elige su proyecto.' : 'Cuando un administrador te asigne un presupuesto u obra, aparecerá aquí.'} />
      ) : (
        <>
          {unlinked ? <p className="fin-warn"><i className="ri-links-line"></i><span>{`${base.length} ${base.length === 1 ? 'presupuesto sin proyecto' : 'presupuestos sin proyecto'}. Abre la obra y usa «Vincular a un proyecto».`}</span></p> : null}
          <div className="fin-segmented">
            {filtered.map(([k, l, r]) => <button key={k} type="button" className={filter === k ? 'is-on' : ''} onClick={() => setFilter(k)}>{`${l} · ${r.length}`}</button>)}
          </div>
          {rows.length ? <PresupuestosTable rows={rows} onOpen={(p, tab) => setOpen({ id: p.id, tab })} />
            : <Empty icon="ri-file-list-3-line" title="Nada por aquí" text={panel === 'admin' ? 'Crea un presupuesto con «Nuevo presupuesto».' : 'Cuando un administrador te asigne un presupuesto u obra, aparecerá aquí.'} />}
        </>
      )}
    </div>
  );
}

function Head({ title, text }) {
  return <div className="fin-page-head"><h1>{title}</h1>{text ? <p>{text}</p> : null}</div>;
}

function Section({ title, hint, rows, onOpen }) {
  const { t, eur: money, fecha } = useObrasI18n();
  if (!rows.length) return null;
  return (
    <section className="fin-stack">
      <h3 className="obr-h3">{`${title} · ${rows.length}`}</h3>
      {hint ? <p className="fin-muted obr-hint">{hint}</p> : null}
      <ul className="obr-list">
        {rows.map((p) => (
          <li key={p.id}>
            <button type="button" className="fin-card obr-row" onClick={onOpen(p, p.phase === 'en_curso' ? 'obra' : undefined)}>
              <span className="obr-row-main">
                <strong>{p.title}</strong>
                <span className="fin-muted fin-small">{[`${p.ref} · ${t.version} ${p.version.number}`, p.parent ? t.extensionOf(p.parent.ref) : null, p.address, p.version.sentAt ? t.sentOn(fecha(p.version.sentAt)) : null].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="obr-row-end">
                <PhaseBadge phase={p.phase} />
                <span className="obr-amount">{money(p.total)}<span className="fin-muted fin-small">{t.vatIncl}</span></span>
                <i className="ri-arrow-right-s-line" aria-hidden="true"></i>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Notes, transcribed voice notes, photos and plans from the client visit →
// a draft (backend: presupuestos/agente.js), matched against the base de
// partidas the same way a PDF import is. Nothing is saved until the jefe
// reviews it in the same editor and sends it.
function AgenteImport({ project, onCancel, onDone, toast }) {
  const [draft, setDraft] = useState(null);
  if (draft) {
    return <Editor mode="new" initial={draft} project={project} onCancel={onCancel} onSaved={async (d, { send, pdfError }) => {
      let msg = 'Borrador guardado';
      if (send) { try { await api.send(d.id); msg = 'Presupuesto enviado: queda pendiente de que el cliente lo apruebe'; } catch (e) { msg = `Guardado como borrador; no se ha podido enviar (${e.message})`; } }
      toast?.(msg + pdfNote(pdfError));
      onDone(d.id);
    }} />;
  }
  return (
    <div className="fin-stack">
      <div className="fin-page-head">
        <h1>Generar presupuesto con la documentación de la visita</h1>
        {project ? <p className="obr-project-line"><i className="ri-building-4-line" aria-hidden="true"></i><span>{'Proyecto '}<strong>{[project.code, project.name].filter(Boolean).join(' · ')}</strong></span></p> : null}
        <p>Escribe lo que recogiste del cliente y adjunta fotos, planos o las notas de voz ya transcritas. El agente propone capítulos y partidas de la base de Ledens; lo que no pueda deducir de los archivos queda marcado para que lo resuelvas antes de enviarlo — nunca inventa medidas, precios ni decisiones del cliente.</p>
      </div>
      <AgenteForm onDraft={setDraft} onCancel={onCancel} />
    </div>
  );
}
