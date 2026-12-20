import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './apiPropiedades.js';
import { OPTIONS, label } from './schema.js';
import { Field, Section, fmtSize } from './ui.jsx';
import { Dialog } from '../finanzas/ui.jsx';

const ACCEPT = 'image/jpeg,image/png,image/webp';
const MAX_MB = 15; // el servidor aplica su propio límite (INMUEBLES_MAX_PHOTO_MB)
const CONCURRENCY = 2;

function precheck(file) {
  if (/\.(heic|heif)$/i.test(file.name) || /heic|heif/.test(file.type)) return 'HEIC no está admitido: expórtala a JPG o PNG.';
  if (file.type && !ACCEPT.split(',').includes(file.type)) return 'Formato no admitido (solo JPG, PNG o WebP).';
  if (file.size > MAX_MB * 1024 * 1024) return `Supera ${MAX_MB} MB.`;
  if (file.size === 0) return 'El archivo está vacío.';
  return null;
}

/**
 * Gestor de fotografías. Sube varias a la vez (arrastrando o eligiendo), con progreso y
 * reintento por archivo; reordena arrastrando (o con los botones, para teclado); marca la
 * portada; edita título, textos alternativos y habitación. Nada recarga el formulario: cada
 * operación actualiza solo la lista de fotos (`onChange`).
 */
export default function Fotos({ pid, photos, onChange, toast, readOnly }) {
  const items = useRef([]); // cola de subida (fuente de verdad); `render` refresca la pantalla
  const [, force] = useState(0);
  const render = useCallback(() => force((n) => n + 1), []);
  const [room, setRoom] = useState('');
  const [over, setOver] = useState(false);
  const [edit, setEdit] = useState(null);
  const [del, setDel] = useState(null);
  const [order, setOrder] = useState(null); // orden optimista mientras se guarda
  const [size, setSize] = useState('m'); // tamaño de las miniaturas: s / m / l
  const [target, setTarget] = useState(null); // miniatura sobre la que se está arrastrando
  const dragId = useRef(null);
  const active = useRef(0);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // La portada es siempre la primera: mientras se guarda un orden nuevo, la marca ya se ve en la que queda primera.
  const list = order ? order.map((id) => photos.find((p) => p.id === id)).filter(Boolean).concat(photos.filter((p) => !order.includes(p.id))).map((p, i) => ({ ...p, isCover: i === 0 })) : photos;
  useEffect(() => { setOrder(null); }, [photos]);

  const run = useCallback(() => {
    while (active.current < CONCURRENCY) {
      const it = items.current.find((x) => x.status === 'queued');
      if (!it) break;
      active.current += 1;
      Object.assign(it, { status: 'uploading', progress: 0, error: null });
      const up = api.uploadPhoto(pid, it.file, { room: it.room, onProgress: (n) => { it.progress = n; render(); } });
      it.abort = up.abort;
      up.promise.then(() => { it.status = 'done'; it.progress = 100; return onChangeRef.current(); },
        (e) => { it.status = 'error'; it.error = e.code === 'aborted' ? 'Cancelada' : e.message; })
        .finally(() => { active.current -= 1; it.abort = null; render(); run(); });
    }
    render();
  }, [pid, render]);

  const add = (files) => {
    for (const [i, file] of [...files].entries()) {
      const err = precheck(file);
      items.current.push({ key: `${Date.now()}-${i}-${file.name}`, file, room, status: err ? 'error' : 'queued', progress: 0, error: err });
    }
    run();
  };
  const retry = (it) => { it.status = 'queued'; it.error = null; run(); };
  const dismiss = (key) => { items.current = items.current.filter((x) => x.key !== key); render(); };

  const persistOrder = async (ids) => {
    setOrder(ids);
    try { await api.reorderPhotos(pid, ids); await onChange(); } catch (e) { setOrder(null); toast?.(e.message); onChange(); }
  };
  const move = (id, d) => {
    const ids = list.map((p) => p.id); const i = ids.indexOf(id); const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]]; persistOrder(ids);
  };
  const drop = (targetId) => {
    const from = dragId.current; dragId.current = null; setTarget(null);
    if (!from || from === targetId) return;
    const ids = list.map((p) => p.id).filter((x) => x !== from);
    ids.splice(ids.indexOf(targetId), 0, from); persistOrder(ids);
  };
  const cover = async (p) => { try { await api.setCover(p.id); await onChange(); toast?.('Portada actualizada'); } catch (e) { toast?.(e.message); } };
  const remove = async () => { try { await api.removePhoto(del.id); setDel(null); await onChange(); toast?.('Fotografía eliminada'); } catch (e) { setDel(null); toast?.(e.message); } };
  const saveEdit = async () => {
    try { await api.updatePhoto(edit.id, { title: edit.title || null, altEs: edit.altEs || null, altEn: edit.altEn || null, room: edit.room || null }); setEdit(null); await onChange(); }
    catch (e) { setEdit({ ...edit, err: e.message }); }
  };

  const pending = items.current.filter((x) => x.status !== 'done');
  return (
    <Section title="Fotografías" hint="Solo fotografías reales del inmueble. La primera es la portada y la imagen al compartir: arrastra otra al primer puesto, o usa la ★, para cambiarla. Se convierten a WebP, se reducen y se les quitan los datos EXIF (incluida la ubicación GPS).">
      {!readOnly && (
        <>
          <div className="inma-uploadbar">
            <label className="inma-uploadroom"><span>Habitación de las nuevas fotos</span>
              <select value={room} onChange={(e) => setRoom(e.target.value)}><option value="">Sin indicar</option>{OPTIONS.room.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            </label>
          </div>
          <div className={'inma-drop' + (over ? ' is-over' : '')}
            onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => { if (e.dataTransfer.files?.length) { e.preventDefault(); setOver(false); add(e.dataTransfer.files); } }}>
            <i className="ri-image-add-line" aria-hidden="true"></i>
            <strong>Arrastra aquí las fotografías</strong>
            <span className="fin-muted">JPG, PNG o WebP · máximo {MAX_MB} MB cada una · mínimo 300 px</span>
            <label className="fin-btn is-primary">Elegir archivos
              <input type="file" accept={ACCEPT} multiple hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
            </label>
          </div>
        </>
      )}
      {pending.length > 0 && (
        <ul className="inma-queue" aria-live="polite">
          {pending.map((it) => (
            <li key={it.key} className={'is-' + it.status}>
              <span className="inma-queue-name">{it.file.name} <span className="fin-muted">{fmtSize(it.file.size)}</span></span>
              {it.status === 'uploading' || it.status === 'queued' ? (
                <>
                  <span className="inma-bar" role="progressbar" aria-valuenow={it.progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${it.progress}%` }} /></span>
                  <span className="fin-muted">{it.status === 'queued' ? 'En cola' : `${it.progress}%`}</span>
                  <button type="button" className="fin-iconbtn" aria-label={`Cancelar ${it.file.name}`} onClick={() => (it.status === 'uploading' ? it.abort?.() : dismiss(it.key))}><i className="ri-close-line" aria-hidden="true"></i></button>
                </>
              ) : (
                <>
                  <span className="inma-err">{it.error}</span>
                  {!precheck(it.file) && <button type="button" className="fin-btn is-small" onClick={() => retry(it)}><i className="ri-restart-line" aria-hidden="true"></i> Reintentar</button>}
                  <button type="button" className="fin-iconbtn" aria-label={`Descartar ${it.file.name}`} onClick={() => dismiss(it.key)}><i className="ri-close-line" aria-hidden="true"></i></button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.length === 0 ? <p className="fin-muted inma-empty">Aún no hay fotografías. Un inmueble no puede publicarse sin al menos una fotografía real.</p> : (
        <>
          <div className="inma-photobar">
            <span className="fin-muted">{list.length} {list.length === 1 ? 'fotografía' : 'fotografías'}{readOnly ? '' : ' · arrastra para ordenar; la ★ marca la portada'}</span>
            <div className="inma-seg" role="group" aria-label="Tamaño de las miniaturas">
              {[['s', 'Pequeñas'], ['m', 'Medianas'], ['l', 'Grandes']].map(([k, l]) => <button key={k} type="button" className={size === k ? 'is-on' : ''} aria-pressed={size === k} onClick={() => setSize(k)}>{l}</button>)}
            </div>
          </div>
          <ul className={'inma-photos is-' + size}>
            {list.map((p, i) => (
              <li key={p.id} className={(p.isCover ? 'is-cover ' : '') + (target === p.id ? 'is-target' : '')} draggable={!readOnly}
                onDragStart={() => { dragId.current = p.id; }} onDragEnd={() => { dragId.current = null; setTarget(null); }}
                onDragOver={(e) => { if (dragId.current) { e.preventDefault(); if (target !== p.id) setTarget(p.id); } }}
                onDrop={(e) => { if (dragId.current) { e.preventDefault(); drop(p.id); } }}>
                <div className="inma-ph-img">
                  <img src={p.thumbUrl} alt={p.altEs || p.title || `Fotografía ${i + 1}`} loading="lazy" draggable={false} />
                  <span className="inma-ph-n" title={`Posición ${i + 1}`}>{i + 1}</span>
                  {p.isCover ? <span className="inma-ph-cover"><i className="ri-star-fill" aria-hidden="true"></i> Portada</span> : null}
                  {!readOnly && (
                    <div className="inma-ph-actions">
                      <button type="button" className="inma-ph-btn" aria-label="Mover antes" title="Mover antes" disabled={i === 0} onClick={() => move(p.id, -1)}><i className="ri-arrow-left-line" aria-hidden="true"></i></button>
                      <button type="button" className="inma-ph-btn" aria-label="Mover después" title="Mover después" disabled={i === list.length - 1} onClick={() => move(p.id, 1)}><i className="ri-arrow-right-line" aria-hidden="true"></i></button>
                      <button type="button" className={'inma-ph-btn' + (p.isCover ? ' is-on' : '')} aria-label="Usar como portada" title={p.isCover ? 'Es la portada' : 'Usar como portada'} disabled={p.isCover} onClick={() => cover(p)}><i className={p.isCover ? 'ri-star-fill' : 'ri-star-line'} aria-hidden="true"></i></button>
                      <button type="button" className="inma-ph-btn" aria-label="Editar datos" title="Editar" onClick={() => setEdit({ ...p })}><i className="ri-edit-line" aria-hidden="true"></i></button>
                      <button type="button" className="inma-ph-btn is-danger" aria-label="Eliminar fotografía" title="Eliminar" onClick={() => setDel(p)}><i className="ri-delete-bin-line" aria-hidden="true"></i></button>
                    </div>
                  )}
                </div>
                <div className="inma-photo-meta" title={`${p.title || p.filename || 'Sin título'} · ${p.width}×${p.height}`}><span>{p.room ? label(OPTIONS.room, p.room) : 'Sin habitación'}</span></div>
              </li>
            ))}
          </ul>
        </>
      )}
      {edit && (
        <Dialog title="Datos de la fotografía" onClose={() => setEdit(null)}
          actions={<><button type="button" className="fin-btn" onClick={() => setEdit(null)}>Cancelar</button><button type="button" className="fin-btn is-primary" onClick={saveEdit}>Guardar</button></>}>
          <div className="inma-grid">
            <Field label="Título" id="ph-title" wide><input id="ph-title" value={edit.title || ''} maxLength={120} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field>
            <Field label="Texto alternativo (ES)" id="ph-es" hint="Describe lo que se ve, para accesibilidad y buscadores." wide><input id="ph-es" value={edit.altEs || ''} maxLength={200} onChange={(e) => setEdit({ ...edit, altEs: e.target.value })} /></Field>
            <Field label="Texto alternativo (EN)" id="ph-en" wide><input id="ph-en" value={edit.altEn || ''} maxLength={200} onChange={(e) => setEdit({ ...edit, altEn: e.target.value })} /></Field>
            <Field label="Habitación" id="ph-room"><select id="ph-room" value={edit.room || ''} onChange={(e) => setEdit({ ...edit, room: e.target.value })}><option value="">Sin indicar</option>{OPTIONS.room.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
          </div>
          {edit.err ? <small className="inma-err" role="alert">{edit.err}</small> : null}
        </Dialog>
      )}
      {del && (
        <Dialog title="Eliminar fotografía" onClose={() => setDel(null)}
          actions={<><button type="button" className="fin-btn" onClick={() => setDel(null)}>Cancelar</button><button type="button" className="fin-btn is-danger" onClick={remove}>Eliminar</button></>}>
          <p>Se borra el archivo y sus miniaturas.{del.isCover && photos.length > 1 ? ' La siguiente fotografía pasará a ser la portada.' : ''}</p>
          <img className="inma-del-thumb" src={del.thumbUrl} alt="" />
        </Dialog>
      )}
    </Section>
  );
}
