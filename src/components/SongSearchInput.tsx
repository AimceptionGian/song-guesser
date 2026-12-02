import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../services/api-client';
import type { TrackSuggestion } from '../services/api-client';

// Ein Suchfeld für den ganzen Tipp: ab zwei Zeichen schlägt Deezer (über den
// Worker) Songs vor — tippt man einen Interpreten, sieht man gleich ein paar
// seiner Songs. Wählt man einen, werden Interpret und Titel getrennt gewertet.
// Die Liste hängt per Portal am <body>, damit kein Panel darunter sie verdeckt.

const MIN_QUERY = 2;
const DEBOUNCE_MS = 250;

export interface SongPick {
  artist: string;
  title: string;
}

interface SongSearchInputProps {
  value: string;
  onChange: (value: string) => void;
  /** The song picked from the list; null when the text was edited afterwards. */
  onPick: (pick: SongPick | null) => void;
  /** Enter without an open suggestion list. */
  onSubmit?: () => void;
  autoFocus?: boolean;
  placeholder?: string;
  style?: CSSProperties;
}

export default function SongSearchInput({
  value, onChange, onPick, onSubmit, autoFocus, placeholder = 'Interpret oder Song suchen…', style,
}: SongSearchInputProps) {
  const [suggestions, setSuggestions] = useState<TrackSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // A picked suggestion is not searched again
  const picked = useRef<string | null>(null);

  useEffect(() => {
    const q = value.trim();
    if (q.length < MIN_QUERY || q === picked.current) {
      setSuggestions([]);
      return;
    }
    let stale = false;
    const timer = setTimeout(() => {
      api.searchTracks(q)
        .then(({ tracks }) => {
          if (stale) return;
          setSuggestions(tracks);
          setActive(-1);
        })
        .catch(() => { if (!stale) setSuggestions([]); });
    }, DEBOUNCE_MS);
    return () => { stale = true; clearTimeout(timer); };
  }, [value]);

  const showList = open && suggestions.length > 0;

  // Keep the fixed-position list glued to the input while the page scrolls
  useLayoutEffect(() => {
    if (!showList) return;
    const update = () => setRect(inputRef.current?.getBoundingClientRect() ?? null);
    update();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [showList]);

  const pick = (s: TrackSuggestion) => {
    const label = `${s.artist} – ${s.title}`;
    picked.current = label;
    onChange(label);
    onPick({ artist: s.artist, title: s.title });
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
    <>
      <input
        ref={inputRef}
        className="text-input"
        autoFocus={autoFocus}
        placeholder={placeholder}
        value={value}
        autoComplete="off"
        role="combobox"
        aria-expanded={showList}
        aria-autocomplete="list"
        onChange={(e) => { picked.current = null; onPick(null); onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        style={{ width: '100%', ...style }}
      />
      {showList && rect && createPortal(
        <ul role="listbox" style={{
          position: 'fixed', zIndex: 1000, top: rect.bottom + 4, left: rect.left, width: rect.width,
          margin: 0, padding: 4, listStyle: 'none', borderRadius: 12,
          background: 'var(--bg-2)', border: '1px solid var(--line)',
          boxShadow: '0 12px 32px rgba(0,0,0,0.55)',
          maxHeight: Math.max(160, Math.min(340, window.innerHeight - rect.bottom - 16)), overflowY: 'auto',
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
                cursor: 'pointer', color: 'var(--ink)',
                background: i === active ? 'rgba(60,220,255,0.12)' : 'transparent',
              }}
            >
              {s.cover
                ? <img src={s.cover} alt="" width={34} height={34} style={{ borderRadius: 6, flexShrink: 0 }} />
                : <span style={{ width: 34, textAlign: 'center', flexShrink: 0 }}>🎵</span>}
              <span style={{ minWidth: 0, display: 'grid' }}>
                <span style={{ fontSize: '0.88rem', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.title}</span>
                <span style={{ fontSize: '0.74rem', color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.artist}</span>
              </span>
            </li>
          ))}
        </ul>,
        document.body,
      )}
    </>
  );
}
