import React, { useEffect, useMemo, useRef, useState } from 'react';
import Combo from './Combo.jsx';
import { api } from './api.js';
import { eur } from '../finanzas/format.js';

// Drop-downs of the budget editor (Editor.jsx). Both keep what is typed as the
// value — a chapter or partida that is in no list is still allowed — and offer
// what already exists as a shortcut.

const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/* Chapter name. Two lists: the chapters the obra already has (an ampliación
 * reuses them) and, to start a new one, the categories of the base de partidas.
 * existing: [{ name, refs: ['OB-001 · Reforma…'] }]; categories: [{ code, name }]. */
export function CapituloInput({ value, onChange, existing = [], categories = [], ariaLabel, placeholder }) {
  // The list shows everything when it opens and narrows as the person types.
  const [filter, setFilter] = useState('');
  const own = new Set(existing.map((c) => fold(c.name)));
  const all = useMemo(() => [
    ...existing.map((c) => ({ key: `o:${fold(c.name)}`, label: c.name, sub: c.refs?.join(' · ') || undefined, group: 'Capítulos de esta obra' })),
    ...categories.filter((c) => !own.has(fold(c.name))).map((c) => ({ key: `c:${c.code}`, label: c.name, sub: c.code, group: existing.length ? 'Capítulos nuevos (categorías de la base de partidas)' : 'Categorías de la base de partidas' })),
  ], [existing, categories]); // eslint-disable-line react-hooks/exhaustive-deps
  const f = fold(filter);
  const options = f ? all.filter((o) => fold(o.label).includes(f)) : all;
  const typed = fold(value);
  const exact = typed && all.some((o) => fold(o.label) === typed);
  return (
    <Combo ariaLabel={ariaLabel} value={value} placeholder={placeholder} maxLength={200} options={options}
      onOpen={() => setFilter('')}
      onText={(t) => { setFilter(t); onChange(t); }}
      onPick={(o) => { onChange(o.label); setFilter(''); }}
      emptyText={all.length ? undefined : 'Aún no hay capítulos para elegir: escribe el nombre'}
      footer={typed && !exact ? `«${value.trim()}» se creará como capítulo nuevo` : undefined} />
  );
}

const money = (n) => (n == null ? 'sin precio' : `${eur(n)} sin IVA`);

/* Partida name of a line: searches the base de partidas as you type (code,
 * name, description, keywords, category; accents ignored). Picking one calls
 * onPick(partida) — the editor copies code, unit, net price and description and
 * links the line to it; typing a text that is not in the base is allowed. */
export function PartidaInput({ value, onText, onPick, placeholder, ariaLabel }) {
  const [state, setState] = useState({ items: [], hasMore: false, loading: false, error: '' });
  const [query, setQuery] = useState(null); // null = closed; the text the list is searching
  const seq = useRef(0);

  useEffect(() => {
    if (query === null) return undefined;
    const n = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: '' }));
    const t = setTimeout(() => {
      api.partidasBuscar(query).then(
        (d) => { if (n === seq.current) setState({ items: d.partidas || [], hasMore: !!d.hasMore, loading: false, error: '' }); },
        (e) => { if (n === seq.current) setState({ items: [], hasMore: false, loading: false, error: e.message }); },
      );
    }, query ? 250 : 0);
    return () => clearTimeout(t);
  }, [query]);

  const options = state.items.map((p) => ({
    key: p.code, label: p.name || p.code,
    sub: [p.code, p.unit, money(p.priceExcl), p.category].filter(Boolean).join(' · '), partida: p,
  }));
  return (
    <Combo ariaLabel={ariaLabel} value={value} placeholder={placeholder} maxLength={300} className="obr-in"
      options={options} loading={state.loading} error={state.error}
      onOpen={() => setQuery('')}
      onText={(t) => { onText(t); setQuery(t); }}
      onPick={(o) => { setQuery(null); onPick(o.partida); }}
      emptyText={value.trim() ? `Ninguna partida de la base coincide con «${value.trim()}»: se guardará tal como la escribas` : 'No hay partidas en la base'}
      footer={state.hasMore ? 'Hay más resultados: sigue escribiendo para afinar' : undefined} />
  );
}
