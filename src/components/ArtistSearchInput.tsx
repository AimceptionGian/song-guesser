import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { api } from '../services/api-client';
import type { ArtistSuggestion } from '../services/api-client';

// Interpreten-Feld mit Vorschlagsliste: tippt man mindestens zwei Zeichen,
// schlägt Deezer (über den Worker) passende Interpreten vor. Freitext bleibt
// erlaubt — die Liste hilft nur beim Schreiben, gewertet wird wie bisher.

const MIN_QUERY = 2;
const DEBOUNCE_MS = 250;

interface ArtistSearchInputProps {
  value: string;
  onChange: (value: string) => void;
  /** Enter without an open suggestion list. */
  onSubmit?: () => void;
  readOnly?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  style?: CSSProperties;
}

export default function ArtistSearchInput({
  value, onChange, onSubmit, readOnly, autoFocus, placeholder = 'Interpret / Band', style,
}: ArtistSearchInputProps) {
  const [suggestions, setSuggestions] = useState<ArtistSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  // A picked suggestion is not searched again
  const picked = useRef<string | null>(null);

  useEffect(() => {
    const q = value.trim();
    if (readOnly || q.length < MIN_QUERY || q === picked.current) {
      setSuggestions([]);
      return;
    }
    let stale = false;
    const timer = setTimeout(() => {
      api.searchArtists(q)
        .then(({ artists }) => {
          if (stale) return;
          setSuggestions(artists);
          setActive(-1);
        })
        .catch(() => { if (!stale) setSuggestions([]); });
    }, DEBOUNCE_MS);
    return () => { stale = true; clearTimeout(timer); };
  }, [value, readOnly]);

  const showList = open && !readOnly && suggestions.length > 0;

  const pick = (s: ArtistSuggestion) => {
    picked.current = s.name;
    onChange(s.name);
    setSuggestions([]);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (showList && e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (i + 1) % suggestions.length);
    } else if (showList && e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
    } else if (showList && e.key === 'Escape') {
      setOpen(false);
    } else if (e.key === 'Enter') {
      if (showList && active >= 0) {
        e.preventDefault();
        pick(suggestions[active]);
      } else {
        onSubmit?.();
      }
    }
  };

  return (
    <div style={{ position: 'relative', minWidth: 0 }}>
      <input
        className="text-input"
        autoFocus={autoFocus}
        placeholder={placeholder}
        value={value}
        readOnly={readOnly}
        autoComplete="off"
        role="combobox"
        aria-expanded={showList}
        aria-autocomplete="list"
        onChange={(e) => { picked.current = null; onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        style={{ width: '100%', ...style }}
      />
      {showList && (
        <ul role="listbox" style={{
          position: 'absolute', zIndex: 30, top: 'calc(100% + 4px)', left: 0, right: 0,
          margin: 0, padding: 4, listStyle: 'none', borderRadius: 12,
          background: 'var(--bg-2)', border: '1px solid var(--line)',
          boxShadow: '0 12px 32px rgba(0,0,0,0.45)', maxHeight: 280, overflowY: 'auto',
        }}>
          {suggestions.map((s, i) => (
            <li
              key={s.id}
              role="option"
              aria-selected={i === active}
              // mousedown, not click: the input's blur would close the list first
              onMouseDown={(e) => { e.preventDefault(); pick(s); }}
              onMouseEnter={() => setActive(i)}
              style={{
                display: 'flex', alignItems: 'center', gap: 10, padding: '7px 9px', borderRadius: 8,
                cursor: 'pointer', fontSize: '0.88rem', color: 'var(--ink)',
                background: i === active ? 'rgba(60,220,255,0.12)' : 'transparent',
              }}
            >
              {s.picture
                ? <img src={s.picture} alt="" width={28} height={28} style={{ borderRadius: '50%', flexShrink: 0 }} />
                : <span style={{ width: 28, textAlign: 'center', flexShrink: 0 }}>🎤</span>}
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
