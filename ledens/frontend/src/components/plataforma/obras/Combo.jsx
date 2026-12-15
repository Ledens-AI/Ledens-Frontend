import React, { useId, useLayoutEffect, useRef, useState } from 'react';

/* Text field with a drop-down list of suggestions, for the budget editor.
 * What is typed stays the value (a chapter or a partida that is not in any
 * list is still allowed); the list is only a shortcut: arrows + Enter or a
 * click pick an option, Escape closes it. The list is position:fixed (like
 * ProjectPicker), so the table's scroll box does not clip it.
 *
 * options: [{ key, label, sub?, group? }] already filtered by the caller (a
 * group header is drawn whenever `group` changes); onPick(option) receives the
 * chosen one; `footer` is a note shown at the end of the list. */
export default function Combo({ value, onText, options, onPick, onOpen, loading, error, emptyText, footer, placeholder, maxLength, ariaLabel, className, multiline }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState(null);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const listId = useId();

  useLayoutEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const r = inputRef.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(Math.max(r.width, 360), window.innerWidth - 16);
      const below = window.innerHeight - r.bottom;
      setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)), width, ...(below < 280 && r.top > below ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }) });
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, [open]);

  // Keep the option reached with the arrows in view.
  useLayoutEffect(() => {
    if (active >= 0) listRef.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const show = () => { if (!open) { setOpen(true); setActive(-1); onOpen?.(); } };
  const pick = (o) => { setOpen(false); setActive(-1); onPick(o); };
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); show(); setActive((a) => Math.min(a + 1, options.length - 1)); }
    else if (e.key === 'ArrowUp' && open) { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter' && open && options[active]) { e.preventDefault(); pick(options[active]); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); }
    else if (e.key === 'Tab') setOpen(false);
  };
  const props = {
    ref: inputRef, role: 'combobox', 'aria-label': ariaLabel, 'aria-expanded': open, 'aria-controls': listId, 'aria-autocomplete': 'list', autoComplete: 'off',
    value, placeholder, maxLength, className,
    onFocus: show,
    onClick: show,
    onBlur: () => setTimeout(() => setOpen(false), 150),
    // Opening first: onOpen resets the list's filter, and what was typed must win.
    onChange: (e) => { if (!open) show(); else setActive(-1); onText(e.target.value); },
    onKeyDown: onKey,
  };

  let lastGroup;
  return (
    <>
      {multiline ? <textarea rows={1} {...props} /> : <input type="text" {...props} />}
      {open && pos ? (
        <ul id={listId} ref={listRef} role="listbox" className="fin-picker-list obr-combo-list" style={pos}>
          {loading && !options.length ? <li className="fin-picker-empty">Buscando…</li> : null}
          {error ? <li className="fin-picker-empty is-error">{error}</li> : null}
          {!loading && !error && !options.length && emptyText ? <li className="fin-picker-empty">{emptyText}</li> : null}
          {options.map((o, i) => {
            const header = o.group && o.group !== lastGroup ? <li role="presentation" className="fin-picker-group">{o.group}</li> : null;
            lastGroup = o.group;
            return (
              <React.Fragment key={o.key}>
                {header}
                <li role="option" data-i={i} aria-selected={i === active} className={'fin-picker-item' + (i === active ? ' is-active' : '')}
                  onMouseDown={(e) => { e.preventDefault(); pick(o); }} onMouseEnter={() => setActive(i)}>
                  <span className="fin-picker-label">{o.label}</span>
                  {o.sub ? <span className="fin-picker-sub">{o.sub}</span> : null}
                </li>
              </React.Fragment>
            );
          })}
          {footer ? <li role="presentation" className="fin-picker-empty fin-small">{footer}</li> : null}
        </ul>
      ) : null}
    </>
  );
}
