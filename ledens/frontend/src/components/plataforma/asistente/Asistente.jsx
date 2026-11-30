import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { ErrorBox } from '../finanzas/ui.jsx';
import '../../../styles/finanzas.css';
import '../../../styles/asistente.css';

// Asistente IA (admins and jefes de obra): a chat that answers questions from
// the platform's data — proyectos, presupuestos y avance, Gestión financiera,
// Ledens Tools, Recursos — through the read-only tools of the backend
// (ledens/backend/src/asistente/). The conversation is stored server-side;
// this screen only sends the question and shows what comes back. A long
// answer may outlive the HTTP request (a proxy timeout): the server still
// finishes it, so on a dropped connection the screen keeps reading the
// conversation until the answer is there.
const SUGERENCIAS = [
  '¿Hemos comprado el aire acondicionado para Casa Marbella?',
  '¿Cuánto dinero en costes llevamos gastados en el proyecto Concepción Vélez?',
  '¿En qué obra está la rozadora?',
  '¿Qué obras tenemos en curso y cómo van de avance?',
];
const ICONO = {
  buscar_proyectos: 'ri-search-line', resumen_proyecto: 'ri-building-2-line', listar_obras: 'ri-list-check',
  partidas_obra: 'ri-bar-chart-horizontal-line', buscar_movimientos: 'ri-bill-line', costes_proyecto: 'ri-money-euro-circle-line',
  resultados_proyectos: 'ri-line-chart-line', buscar_herramientas: 'ri-hammer-line', recursos_trabajadores: 'ri-team-line',
};
const MAX = 2000;
const fmtWhen = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
};

// What a step looked for, in words (ids are left out).
function stepSummary(p) {
  const e = p.entrada || {};
  const parts = [];
  if (e.texto) parts.push(`«${e.texto}»`);
  if (Array.isArray(e.terminos)) parts.push(e.terminos.map((t) => `«${t}»`).join(', '));
  if (e.fase) parts.push(`fase ${e.fase.replace('_', ' ')}`);
  if (e.proyectoId && !e.texto && !e.terminos) parts.push('del proyecto');
  else if (e.proyectoId) parts.push('en el proyecto');
  if (e.desde || e.hasta) parts.push(`${e.desde || '…'} → ${e.hasta || '…'}`);
  return parts.join(' · ');
}

// The few Markdown marks the assistant uses: paragraphs, lists and **bold**.
// Rendered as React elements, never as HTML.
function Inline({ text }) {
  return String(text).split(/(\*\*[^*\n]+\*\*)/g).map((part, i) => (part.length > 4 && part.startsWith('**') && part.endsWith('**')
    ? <strong key={i}>{part.slice(2, -2)}</strong> : <React.Fragment key={i}>{part}</React.Fragment>));
}
function Rich({ text }) {
  const blocks = [];
  let list = null;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trimEnd();
    const item = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      const ordered = !!item[1];
      if (!list || list.ordered !== ordered) { list = { type: 'list', ordered, items: [] }; blocks.push(list); }
      list.items.push(item[2]);
      continue;
    }
    list = null;
    if (!line.trim()) { blocks.push({ type: 'gap' }); continue; }
    const clean = line.replace(/^#{1,6}\s+/, '');
    const last = blocks[blocks.length - 1];
    if (last?.type === 'p') last.lines.push(clean); else blocks.push({ type: 'p', lines: [clean] });
  }
  return blocks.filter((b) => b.type !== 'gap').map((b, i) => {
    if (b.type === 'list') {
      const Tag = b.ordered ? 'ol' : 'ul';
      return <Tag key={i}>{b.items.map((it, j) => <li key={j}><Inline text={it} /></li>)}</Tag>;
    }
    return <p key={i}>{b.lines.map((l, j) => <React.Fragment key={j}>{j ? <br /> : null}<Inline text={l} /></React.Fragment>)}</p>;
  });
}

function BotMessage({ m }) {
  return (
    <div className="asi-msg is-bot">
      <div className="asi-avatar" aria-hidden="true"><i className="ri-sparkling-2-line"></i></div>
      <div className={`asi-bubble${m.error ? ' is-warn' : ''}`}>
        {m.error ? <div className="asi-warn-head"><i className="ri-error-warning-line" aria-hidden="true"></i>No se ha podido completar la respuesta</div> : null}
        <div className="asi-rich"><Rich text={m.texto} /></div>
        {m.pasos?.length ? (
          <details className="asi-steps">
            <summary><i className="ri-search-eye-line" aria-hidden="true"></i>{m.pasos.length === 1 ? 'Una consulta a los datos' : `${m.pasos.length} consultas a los datos`}</summary>
            <ul>
              {m.pasos.map((p, i) => (
                <li key={p.id || i} className={p.error ? 'is-error' : ''}>
                  <i className={ICONO[p.herramienta] || 'ri-database-2-line'} aria-hidden="true"></i>
                  <span><b>{p.titulo}</b>{stepSummary(p) ? <> {stepSummary(p)}</> : null}{p.error ? <em> — sin acceso o no válida</em> : null}</span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </div>
  );
}

export default function Asistente({ viewAs, firstName }) {
  const [home, setHome] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [activeId, setActiveId] = useState(null);
  const [conv, setConv] = useState(null);
  const [pending, setPending] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const [input, setInput] = useState('');
  const [listOpen, setListOpen] = useState(false);
  const logRef = useRef(null);
  const inputRef = useRef(null);
  const alive = useRef(true);
  const activeRef = useRef(null);
  activeRef.current = activeId;

  const loadHome = useCallback(async () => {
    try { const h = await api.home(); if (alive.current) { setHome(h); setLoadError(''); } return h; } catch (e) { if (alive.current) setLoadError(e.message); return null; }
  }, []);
  useEffect(() => { alive.current = true; if (!viewAs) loadHome(); return () => { alive.current = false; }; }, [viewAs, loadHome]);
  useEffect(() => { const el = logRef.current; if (el) el.scrollTop = el.scrollHeight; }, [conv, pending]);
  useEffect(() => {
    if (!pending) return undefined;
    const t = setInterval(() => setElapsed(Math.round((Date.now() - pending.since) / 1000)), 1000);
    return () => clearInterval(t);
  }, [pending]);
  // A conversation opened while it is still answering (another tab, a reload): read it again until it is done.
  useEffect(() => {
    if (!conv || conv.estado !== 'respondiendo' || pending) return undefined;
    const t = setTimeout(async () => {
      try { const c = await api.get(conv.id); if (alive.current && activeRef.current === c.id) setConv(c); } catch { /* next time */ }
    }, 4000);
    return () => clearTimeout(t);
  }, [conv, pending]);

  const resize = () => { const el = inputRef.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 180)}px`; } };
  useEffect(resize, [input]);

  const nueva = () => { if (pending) return; setActiveId(null); setConv(null); setError(''); setListOpen(false); inputRef.current?.focus(); };
  const open = async (id) => {
    if (pending) return;
    setListOpen(false); setError(''); setActiveId(id); setConv(null);
    try { const c = await api.get(id); if (alive.current && activeRef.current === id) setConv(c); } catch (e) { setError(e.message); }
  };
  const borrar = async (id) => {
    if (!window.confirm('¿Borrar esta conversación? No se puede deshacer.')) return;
    try { await api.remove(id); if (id === activeRef.current) { setActiveId(null); setConv(null); } loadHome(); } catch (e) { setError(e.message); }
  };

  // The answer is stored server-side even when the request itself is cut: look for it.
  const recover = async ({ id, texto, since }) => {
    const deadline = Date.now() + 150000;
    const title = texto.replace(/\s+/g, ' ').slice(0, 80);
    let cid = id;
    while (alive.current && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 4000));
      try {
        if (!cid) {
          const h = await api.home();
          if (alive.current) setHome(h);
          cid = h.conversaciones.find((c) => c.titulo === title && new Date(c.creada).getTime() >= since - 60000)?.id || null;
          if (!cid) continue;
          setActiveId(cid);
        }
        const c = await api.get(cid);
        if (c.estado === 'lista') return c;
      } catch { /* keep trying */ }
    }
    return null;
  };

  const send = async (text) => {
    const texto = String(text ?? input).trim();
    if (!texto || pending) return;
    if (texto.length > MAX) { setError(`La pregunta es demasiado larga (máximo ${MAX} caracteres).`); return; }
    const since = Date.now();
    const id = activeId;
    setInput(''); setError(''); setElapsed(0); setPending({ texto, since });
    try {
      const c = id ? await api.reply(id, texto) : await api.ask(texto);
      if (!alive.current) return;
      setActiveId(c.id); setConv(c);
    } catch (e) {
      if (e.status === 0 || e.status >= 500) {
        const c = await recover({ id, texto, since });
        if (!alive.current) return;
        if (c) { setActiveId(c.id); setConv(c); } else { setError('La respuesta no ha llegado. Vuelve a abrir la conversación en unos minutos.'); setInput(texto); }
      } else {
        setError(e.message); setInput(texto);
      }
    } finally {
      if (alive.current) { setPending(null); loadHome(); }
    }
  };

  if (viewAs) {
    return (
      <div className="fin-stack">
        <div className="fin-page-head"><h1>Asistente IA</h1></div>
        <div className="fin-card asi-info"><i className="ri-eye-line" aria-hidden="true"></i>El asistente no está disponible mientras usas «Ver como». Sal de «Ver como» para hacerle preguntas con tu cuenta.</div>
      </div>
    );
  }

  const convs = home?.conversaciones || [];
  const mensajes = conv?.mensajes || [];
  const empty = !mensajes.length && !pending && !activeId;
  return (
    <div className="fin-stack asi-page">
      <div className="fin-page-head">
        <h1>Asistente IA</h1>
        <p>Pregunta por obras, presupuestos y su avance, costes y compras de un proyecto, herramientas o trabajadores. Consulta los datos de la plataforma con tus permisos y nunca modifica nada.</p>
      </div>
      {loadError && !home ? <ErrorBox message={loadError} onRetry={loadHome} /> : null}
      {home && !home.disponible ? (
        <div className="fin-card asi-info"><i className="ri-information-line" aria-hidden="true"></i>El asistente todavía no está configurado en el servidor (falta la clave de Anthropic). Avisa a un administrador.</div>
      ) : null}
      {!home && !loadError ? <div className="fin-card fin-muted">Cargando el asistente…</div> : null}
      {home?.disponible ? (
        <div className={`asi${listOpen ? ' is-list-open' : ''}`}>
          <aside className="asi-side" aria-label="Conversaciones">
            <button type="button" className="fin-btn is-primary asi-new" onClick={nueva} disabled={!!pending}><i className="ri-chat-new-line" aria-hidden="true"></i>Nueva conversación</button>
            <div className="asi-side-title">Conversaciones</div>
            {!convs.length ? <p className="asi-side-empty">Aún no has hecho ninguna pregunta.</p> : null}
            <ul className="asi-convs">
              {convs.map((c) => (
                <li key={c.id} className={c.id === activeId ? 'is-active' : ''}>
                  <button type="button" className="asi-conv" onClick={() => open(c.id)} disabled={!!pending}>
                    <span>{c.titulo}</span>
                    <small>{c.estado === 'respondiendo' ? 'Respondiendo…' : fmtWhen(c.actualizada)}</small>
                  </button>
                  <button type="button" className="asi-del" aria-label={`Borrar «${c.titulo}»`} title="Borrar" onClick={() => borrar(c.id)} disabled={!!pending}><i className="ri-delete-bin-line" aria-hidden="true"></i></button>
                </li>
              ))}
            </ul>
          </aside>
          <section className="asi-main">
            <div className="asi-mobilebar">
              <button type="button" className="fin-btn" onClick={() => setListOpen((o) => !o)} aria-expanded={listOpen}><i className="ri-history-line" aria-hidden="true"></i>Conversaciones{convs.length ? ` (${convs.length})` : ''}</button>
              <button type="button" className="fin-btn" onClick={nueva} disabled={!!pending}><i className="ri-chat-new-line" aria-hidden="true"></i>Nueva</button>
            </div>
            <div className="asi-log" ref={logRef} aria-live="polite">
              {empty ? (
                <div className="asi-empty">
                  <div className="asi-empty-icon" aria-hidden="true"><i className="ri-sparkling-2-line"></i></div>
                  <h2>{firstName ? `Hola, ${firstName}. ` : ''}¿Qué quieres saber?</h2>
                  <p>Busco en proyectos y obras, presupuestos, Gestión financiera, Ledens Tools y Recursos, y te digo de dónde sale cada dato.</p>
                  <div className="asi-sugs">
                    {SUGERENCIAS.map((s) => <button key={s} type="button" onClick={() => send(s)}>{s}</button>)}
                  </div>
                </div>
              ) : null}
              {activeId && !conv && !pending && !error ? <p className="fin-muted asi-loading">Cargando la conversación…</p> : null}
              {mensajes.map((m, i) => (m.rol === 'usuario'
                ? <div key={i} className="asi-msg is-user"><div className="asi-bubble">{m.texto}</div></div>
                : <BotMessage key={i} m={m} />))}
              {conv?.estado === 'respondiendo' && !pending ? <p className="fin-muted asi-loading">Todavía estoy respondiendo a la última pregunta…</p> : null}
              {pending ? (
                <>
                  <div className="asi-msg is-user"><div className="asi-bubble">{pending.texto}</div></div>
                  <div className="asi-msg is-bot">
                    <div className="asi-avatar" aria-hidden="true"><i className="ri-sparkling-2-line"></i></div>
                    <div className="asi-bubble asi-thinking"><span className="asi-dots" aria-hidden="true"><i></i><i></i><i></i></span>
                      {elapsed < 20 ? 'Consultando los datos…' : 'Sigo buscando, algunas preguntas necesitan varias consultas…'}
                      {elapsed >= 5 ? <small>{elapsed} s</small> : null}
                    </div>
                  </div>
                </>
              ) : null}
            </div>
            {error ? <ErrorBox message={error} /> : null}
            <form className="asi-composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
              <textarea ref={inputRef} rows={1} value={input} maxLength={MAX} disabled={!!pending}
                placeholder={activeId ? 'Pregunta algo más…' : 'Escribe tu pregunta…'} aria-label="Tu pregunta"
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
              <button type="submit" className="asi-send" disabled={!input.trim() || !!pending} aria-label="Enviar"><i className="ri-send-plane-2-line" aria-hidden="true"></i></button>
            </form>
            <p className="asi-foot">Respuestas generadas con IA a partir de los datos de Ledens: comprueba las cifras importantes en su pantalla.</p>
          </section>
        </div>
      ) : null}
    </div>
  );
}
