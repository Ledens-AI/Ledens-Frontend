import React, { useRef, useState } from 'react';
import { api } from './apiPropiedades.js';
import { LINK_TYPES, OPTIONS, PRIVATE_ONLY, label } from './schema.js';
import { Field, Section, fmtSize } from './ui.jsx';
import { Badge, Dialog } from '../finanzas/ui.jsx';

const FILE_TYPES = OPTIONS.docType.filter(([v]) => !LINK_TYPES.includes(v));
const LINK_OPTS = OPTIONS.docType.filter(([v]) => LINK_TYPES.includes(v));
const blank = { mode: 'file', type: 'floor_plan', title: '', titleEn: '', description: '', descriptionEn: '', visibility: 'private', url: '', file: null };

/** Planos, vídeos, visitas virtuales, informes, dossier y documentación interna. Lo privado nunca tiene URL pública. */
export default function Documentos({ pid, documents, onChange, toast, readOnly }) {
  const [dlg, setDlg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [del, setDel] = useState(null);
  const abort = useRef(null);

  const forcedPrivate = dlg && PRIVATE_ONLY.includes(dlg.type);
  const setType = (type) => setDlg((d) => ({ ...d, type, visibility: PRIVATE_ONLY.includes(type) ? 'private' : d.visibility, err: '' }));

  const submit = async () => {
    setBusy(true); setProgress(0);
    try {
      const meta = { type: dlg.type, title: dlg.title, titleEn: dlg.titleEn || undefined, description: dlg.description || undefined, descriptionEn: dlg.descriptionEn || undefined, visibility: forcedPrivate ? 'private' : dlg.visibility };
      if (dlg.mode === 'link') await api.addLink(pid, { ...meta, url: dlg.url.trim() });
      else {
        const up = api.uploadDocument(pid, dlg.file, meta, setProgress);
        abort.current = up.abort; await up.promise;
      }
      setDlg(null); await onChange(); toast?.('Documento añadido');
    } catch (e) { if (e.code !== 'aborted') setDlg((d) => ({ ...d, err: e.message })); } finally { setBusy(false); abort.current = null; }
  };
  const save = async () => {
    try {
      await api.updateDocument(dlg.id, { title: dlg.title, titleEn: dlg.titleEn || null, description: dlg.description || null, descriptionEn: dlg.descriptionEn || null, visibility: forcedPrivate ? 'private' : dlg.visibility });
      setDlg(null); await onChange(); toast?.('Documento actualizado');
    } catch (e) { setDlg((d) => ({ ...d, err: e.message })); }
  };
  const move = async (id, d) => {
    const ids = documents.map((x) => x.id); const i = ids.indexOf(id); const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    try { await api.reorderDocuments(pid, ids); await onChange(); } catch (e) { toast?.(e.message); }
  };
  const remove = async () => { try { await api.removeDocument(del.id); setDel(null); await onChange(); toast?.('Documento eliminado'); } catch (e) { setDel(null); toast?.(e.message); } };

  const canSend = dlg && dlg.title.trim() && !busy && (dlg.id || (dlg.mode === 'link' ? /^https:\/\//i.test(dlg.url.trim()) : !!dlg.file));
  return (
    <Section title="Documentos, planos y enlaces"
      hint="Los documentos públicos se ofrecen en la ficha cuando está publicada. Los privados solo los descarga un administrador con sesión, nunca por una dirección pública. Escrituras y documentación interna son siempre privadas."
      actions={!readOnly && <button type="button" className="fin-btn is-primary" onClick={() => setDlg({ ...blank })}><i className="ri-add-line" aria-hidden="true"></i> Añadir documento</button>}>
      {documents.length === 0 ? <p className="fin-muted inma-empty">Sin documentos todavía.</p> : (
        <div className="fin-table-wrap"><table className="fin-table inma-docs">
          <thead><tr><th>Título</th><th>Tipo</th><th>Visibilidad</th><th>Origen</th><th className="fin-num">Tamaño</th><th><span className="fin-sr">Acciones</span></th></tr></thead>
          <tbody>
            {documents.map((d, i) => (
              <tr key={d.id}>
                <td><strong>{d.title}</strong>{d.titleEn ? <div className="fin-muted">{d.titleEn}</div> : null}</td>
                <td>{label(OPTIONS.docType, d.type)}</td>
                <td>{d.visibility === 'public' ? <Badge bg="#DCF1E6" fg="#1F7A4D" icon="ri-global-line">Pública</Badge> : <Badge bg="#EDEDEA" fg="#3A3A38" icon="ri-lock-2-line">Privada</Badge>}</td>
                <td>{d.external ? <a href={d.url} target="_blank" rel="noopener noreferrer">Enlace externo <i className="ri-external-link-line" aria-hidden="true"></i></a> : <a href={d.url} target="_blank" rel="noopener noreferrer">{d.filename || 'Archivo'} <i className="ri-download-2-line" aria-hidden="true"></i></a>}</td>
                <td className="fin-num">{fmtSize(d.sizeBytes)}</td>
                <td className="inma-actions-cell">
                  {!readOnly && <>
                    <button type="button" className="fin-iconbtn" aria-label="Subir en el orden" disabled={i === 0} onClick={() => move(d.id, -1)}><i className="ri-arrow-up-line" aria-hidden="true"></i></button>
                    <button type="button" className="fin-iconbtn" aria-label="Bajar en el orden" disabled={i === documents.length - 1} onClick={() => move(d.id, 1)}><i className="ri-arrow-down-line" aria-hidden="true"></i></button>
                    <button type="button" className="fin-iconbtn" aria-label={`Editar ${d.title}`} onClick={() => setDlg({ ...d, mode: d.external ? 'link' : 'file', titleEn: d.titleEn || '', description: d.description || '', descriptionEn: d.descriptionEn || '' })}><i className="ri-edit-line" aria-hidden="true"></i></button>
                    <button type="button" className="fin-iconbtn" aria-label={`Eliminar ${d.title}`} onClick={() => setDel(d)}><i className="ri-delete-bin-line" aria-hidden="true"></i></button>
                  </>}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {dlg && (
        <Dialog title={dlg.id ? 'Editar documento' : 'Añadir documento'} onClose={() => !busy && setDlg(null)}
          actions={<><button type="button" className="fin-btn" onClick={() => (busy ? abort.current?.() : setDlg(null))}>{busy ? 'Cancelar subida' : 'Cancelar'}</button>
            <button type="button" className="fin-btn is-primary" disabled={!canSend} onClick={dlg.id ? save : submit}>{busy ? `Subiendo ${progress}%` : dlg.id ? 'Guardar' : 'Añadir'}</button></>}>
          <div className="inma-grid">
            {!dlg.id && (
              <Field label="Qué quieres añadir" id="dc-mode" wide>
                <select id="dc-mode" value={dlg.mode} onChange={(e) => setDlg({ ...dlg, mode: e.target.value, type: e.target.value === 'link' ? 'video' : 'floor_plan', visibility: 'private', file: null, err: '' })}>
                  <option value="file">Un archivo (PDF o imagen)</option><option value="link">Un enlace (vídeo o visita virtual)</option>
                </select>
              </Field>
            )}
            {!dlg.id && (
              <Field label="Tipo" id="dc-type"><select id="dc-type" value={dlg.type} onChange={(e) => setType(e.target.value)}>{(dlg.mode === 'link' ? LINK_OPTS : FILE_TYPES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
            )}
            <Field label="Visibilidad" id="dc-vis" hint={forcedPrivate ? 'Este tipo es siempre privado.' : 'Pública: se ofrece en la ficha publicada.'}>
              <select id="dc-vis" value={forcedPrivate ? 'private' : dlg.visibility} disabled={forcedPrivate} onChange={(e) => setDlg({ ...dlg, visibility: e.target.value })}><option value="private">Privada (solo administradores)</option><option value="public">Pública</option></select>
            </Field>
            <Field label="Título (ES)" id="dc-t" wide><input id="dc-t" value={dlg.title} maxLength={150} onChange={(e) => setDlg({ ...dlg, title: e.target.value, err: '' })} autoFocus /></Field>
            <Field label="Título (EN)" id="dc-te" wide><input id="dc-te" value={dlg.titleEn} maxLength={150} onChange={(e) => setDlg({ ...dlg, titleEn: e.target.value })} /></Field>
            <Field label="Descripción (ES)" id="dc-d" wide><input id="dc-d" value={dlg.description} maxLength={400} onChange={(e) => setDlg({ ...dlg, description: e.target.value })} /></Field>
            <Field label="Descripción (EN)" id="dc-de" wide><input id="dc-de" value={dlg.descriptionEn} maxLength={400} onChange={(e) => setDlg({ ...dlg, descriptionEn: e.target.value })} /></Field>
            {!dlg.id && dlg.mode === 'link' && <Field label="Enlace (https://)" id="dc-url" wide hint="Solo plataformas autorizadas (YouTube, Vimeo, Matterport, Kuula…)."><input id="dc-url" type="url" value={dlg.url} onChange={(e) => setDlg({ ...dlg, url: e.target.value, err: '' })} placeholder="https://" /></Field>}
            {!dlg.id && dlg.mode === 'file' && (
              <Field label="Archivo" id="dc-file" wide hint="PDF sin contenido activo, o imagen JPG/PNG/WebP (se convierte a WebP). Máx. 20 MB.">
                <input id="dc-file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setDlg({ ...dlg, file: e.target.files?.[0] || null, err: '' })} />
              </Field>
            )}
          </div>
          {busy && <span className="inma-bar" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${progress}%` }} /></span>}
          {dlg.err ? <small className="inma-err" role="alert">{dlg.err}</small> : null}
        </Dialog>
      )}
      {del && (
        <Dialog title="Eliminar documento" onClose={() => setDel(null)}
          actions={<><button type="button" className="fin-btn" onClick={() => setDel(null)}>Cancelar</button><button type="button" className="fin-btn is-danger" onClick={remove}>Eliminar</button></>}>
          <p>Se eliminará «{del.title}»{del.external ? '' : ' y su archivo'}. Esta acción no se puede deshacer.</p>
        </Dialog>
      )}
    </Section>
  );
}
