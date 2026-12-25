import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { sfx } from '../services/sfx';
import { api, getLobbySession, clearLobbySession } from '../services/api-client';
import type { Player } from '../types';

interface FinalState {
  players: Player[];
  round: number;
  totalRounds: number;
  gameCode?: string;
}

const CONFETTI_COLORS = ['#d6f545', '#ff4fa3', '#45e3ff', '#ffd60a', '#8b5cf6'];

interface RecapHighlight {
  emoji: string;
  title: string;
  playerName: string;
  detail: string;
}

/**
 * Wrapped-Recap: kleine Auszeichnungen aus den platzierten Karten.
 * Rein clientseitig berechnet — braucht keine Backend-Änderung.
 */
function computeHighlights(players: Player[]): RecapHighlight[] {
  const stats = players.map((p) => {
    const cards = (p.placedCards ?? []).filter((pc: any) => pc?.song?.year);
    const hits = cards.filter((pc) => pc.isCorrect).length;
    const diffs = cards.map((pc: any) => Math.abs(pc.placedYear - pc.song.year));
    const avgDiff = diffs.length ? diffs.reduce((a, b) => a + b, 0) / diffs.length : Infinity;
    let best: { title: string; diff: number } | null = null;
    for (const pc of cards as any[]) {
      const diff = Math.abs(pc.placedYear - pc.song.year);
      if (!best || diff < best.diff) best = { title: pc.song.title, diff };
    }
    return { p, total: cards.length, hits, avgDiff, best };
  }).filter((s) => s.total > 0);

  if (stats.length === 0) return [];
  const highlights: RecapHighlight[] = [];

  const timelineBoss = [...stats].sort((a, b) => b.hits / b.total - a.hits / a.total)[0];
  if (timelineBoss.hits > 0) {
    highlights.push({
      emoji: '🎼',
      title: 'Timeline-Boss',
      playerName: timelineBoss.p.name,
      detail: `${timelineBoss.hits}/${timelineBoss.total} Karten richtig einsortiert`,
    });
  }

  const finestEar = [...stats].sort((a, b) => a.avgDiff - b.avgDiff)[0];
  if (finestEar.avgDiff !== Infinity) {
    highlights.push({
      emoji: '📏',
      title: 'Feinstes Gehör',
      playerName: finestEar.p.name,
      detail: `im Schnitt nur ±${Math.round(finestEar.avgDiff)} Jahre daneben`,
    });
  }

  const sniper = [...stats]
    .filter((s) => s.best)
    .sort((a, b) => a.best!.diff - b.best!.diff)[0];
  if (sniper?.best) {
    highlights.push({
      emoji: '🎯',
      title: sniper.best.diff === 0 ? 'Volltreffer' : 'Bester Schuss',
      playerName: sniper.p.name,
      detail: sniper.best.diff === 0
        ? `„${sniper.best.title}" aufs Jahr genau!`
        : `„${sniper.best.title}" nur ±${sniper.best.diff} Jahre daneben`,
    });
  }

  return highlights;
}

export default function FinalScreen() {
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state as FinalState | null;

  // Deterministisch pro Mount, damit das Konfetti nicht bei jedem Render springt
  const confetti = useMemo(
    () =>
      Array.from({ length: 40 }, (_, i) => ({
        left: (i * 37 + 13) % 100,
        delay: ((i * 53) % 70) / 10,
        duration: 4.5 + ((i * 29) % 40) / 10,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
        rotate: (i * 47) % 360,
      })),
    []
  );

  const highlights = useMemo(
    () => (state ? computeHighlights(state.players) : []),
    [state]
  );

  // Direkter Aufruf ohne State (z.B. Reload auf /final): zurück zum Start.
  // Navigation gehört in einen Effect, nicht in die Render-Phase.
  useEffect(() => {
    if (!state) navigate('/', { replace: true });
  }, [state, navigate]);

  // Sieger-Fanfare — einmal pro Finale
  const fanfarePlayedRef = useRef(false);
  useEffect(() => {
    if (state && !fanfarePlayedRef.current) {
      fanfarePlayedRef.current = true;
      sfx.fanfare();
    }
  }, [state]);

  // The host may still correct scores here, so every device follows them
  const [scores, setScores] = useState<Record<string, number>>({});
  const [adminMode, setAdminMode] = useState(false);
  const [adjustError, setAdjustError] = useState('');
  const applyScores = (list: Array<{ id: string; score: number }>) =>
    setScores(Object.fromEntries(list.map((p) => [p.id, p.score])));
  const gameCode = state?.gameCode;
  useEffect(() => {
    if (!gameCode) return;
    const id = setInterval(() => {
      api.getGameState(gameCode).then((s) => {
        // A new match in the same lobby must not overwrite this result
        if ((s.phase as string) === 'finished') applyScores(s.players);
      }).catch(() => {});
    }, 3000);
    return () => clearInterval(id);
  }, [gameCode]);

  if (!state) {
    return null;
  }

  const players = state.players.map((p) => ({ ...p, score: scores[p.id] ?? p.score }));
  const sorted = [...players].sort((a, b) => b.score - a.score);
  // Equal points, equal place (1, 1, 3): a tie at the top is a shared win,
  // not decided by who happened to come first in the lobby.
  const rankOf = (score: number) => 1 + players.filter((p) => p.score > score).length;
  const winners = sorted.filter((p) => p.score === sorted[0]?.score);
  const isTie = winners.length > 1;

  // The lobby of this match, if this device is in it (not in the solo flow)
  const session = getLobbySession();
  const lobbySession = session && (!state.gameCode || session.code === state.gameCode) ? session : null;

  const canAdjust = !!gameCode && !!lobbySession?.isHost && !!lobbySession.token;
  const handleAdjustScore = async (playerId: string, delta: number) => {
    if (!gameCode || !lobbySession?.token) return;
    try {
      const res = await api.adjustScore(gameCode, {
        hostId: lobbySession.playerId, token: lobbySession.token, playerId, delta,
      });
      applyScores(res.state.players);
      setAdjustError('');
    } catch (err) {
      setAdjustError(err instanceof Error ? err.message : 'Punkte konnten nicht geändert werden.');
    }
  };

  // Back into the same lobby: same players, same settings, next match
  const handlePlayAgain = async () => {
    sfx.click();
    if (!lobbySession) {
      navigate('/');
      return;
    }
    // Best effort: if it fails, the lobby still shows up and can be left
    await api.reopenLobby(lobbySession.code).catch(() => {});
    navigate('/', { state: { resume: true } });
  };

  const handleLeave = () => {
    sfx.click();
    if (lobbySession) api.leaveLobby(lobbySession.code, lobbySession.playerId).catch(() => {});
    clearLobbySession();
    navigate('/');
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        minHeight: '100vh',
        padding: '24px 16px 44px',
        gap: 0,
        justifyContent: 'center',
        position: 'relative',
        zIndex: 1,
        overflow: 'hidden',
      }}
    >
      {/* Konfetti */}
      {confetti.map((c, i) => (
        <span
          key={i}
          className="confetti-piece"
          style={{
            left: `${c.left}%`,
            background: c.color,
            animationDelay: `${c.delay}s`,
            animationDuration: `${c.duration}s`,
            transform: `rotate(${c.rotate}deg)`,
          }}
        />
      ))}

      {/* Sieger-Moment */}
      <div className="slam-in" style={{ textAlign: 'center', marginBottom: 'clamp(20px, 5vw, 32px)', position: 'relative' }}>
        <div style={{ fontSize: 'clamp(50px, 13vw, 72px)', marginBottom: 4 }}>🏆</div>
        <div
          className="heading-xl outline-text"
          style={{ WebkitTextStroke: '2px var(--gold)' }}
        >
          {isTie ? 'Gleichstand' : 'Gewinner'}
        </div>
        <div
          className="display"
          style={{
            fontSize: 'clamp(1.6rem, 7vw, 2.4rem)',
            color: 'var(--ink)',
            marginTop: 10,
            textShadow: '4px 4px 0 rgba(255,79,163,0.45)',
          }}
        >
          {winners.map((w) => `${w.avatar} ${w.name}`).join(' & ')}
        </div>
        <div className="serif-note" style={{ fontSize: 'clamp(1.1rem, 4vw, 1.4rem)', color: 'var(--lime)', marginTop: 6 }}>
          {winners[0]?.score} Punkte — {isTie ? 'ihr teilt euch den Sieg!' : 'was für ein Ohr!'}
        </div>
      </div>

      {/* Endstand als Charts */}
      <div style={{ width: '100%', maxWidth: 400 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 10 }}>
          <span className="display" style={{ fontSize: '0.85rem', color: 'var(--pink)' }}>
            Endstand
          </span>
          <span style={{ flex: 1, height: 1, background: 'var(--line)', alignSelf: 'center' }} />
        </div>
        {sorted.map((p, i) => {
          const rank = rankOf(p.score);
          const isGold = rank === 1;
          return (
            <div
              key={p.id}
              className="pop-in"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 'clamp(8px, 2.5vw, 12px)',
                padding: 'clamp(11px, 3vw, 16px)',
                borderRadius: 16,
                marginBottom: 8,
                background: isGold
                  ? 'linear-gradient(140deg, rgba(255,214,10,0.12), var(--bg-2) 70%)'
                  : 'var(--bg-2)',
                border: isGold
                  ? '1px solid rgba(255,214,10,0.4)'
                  : '1px solid var(--line)',
                transform: isGold ? 'rotate(-0.6deg)' : 'none',
                animationDelay: `${i * 0.12}s`,
              }}
            >
              <span
                className="display"
                style={{
                  fontSize: 'clamp(1.2rem, 4vw, 1.5rem)',
                  width: 36,
                  textAlign: 'center',
                  flexShrink: 0,
                  color: isGold ? 'var(--gold)' : rank === 2 ? 'var(--muted)' : 'var(--dim)',
                }}
              >
                {String(rank).padStart(2, '0')}
              </span>
              <div
                style={{
                  width: 'clamp(30px, 7vw, 38px)',
                  height: 'clamp(30px, 7vw, 38px)',
                  borderRadius: '50%',
                  background: isGold ? 'rgba(255,214,10,0.16)' : 'rgba(139,92,246,0.18)',
                  border: '1px solid var(--line)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 'clamp(14px, 4vw, 18px)',
                  flexShrink: 0,
                }}
              >
                {p.avatar}
              </div>
              <span style={{ flex: 1, color: 'var(--ink)', fontWeight: 600, fontSize: 'clamp(0.88rem, 2.5vw, 1rem)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {p.name}
                {isGold && <span style={{ marginLeft: 6 }}>👑</span>}
              </span>
              <span
                className="display"
                style={{
                  fontSize: 'clamp(1.15rem, 3.5vw, 1.45rem)',
                  color: isGold ? 'var(--gold)' : 'var(--ink)',
                  flexShrink: 0,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {p.score}
              </span>
              {adminMode && [-1, 1].map((delta) => (
                <button
                  key={delta}
                  onClick={() => handleAdjustScore(p.id, delta)}
                  aria-label={`${p.name}: ein Punkt ${delta > 0 ? 'mehr' : 'weniger'}`}
                  className="btn-ghost"
                  style={{ width: 'auto', padding: '4px 10px', flexShrink: 0 }}
                >
                  {delta > 0 ? '+' : '−'}
                </button>
              ))}
            </div>
          );
        })}
      </div>

      {canAdjust && (
        <button
          onClick={() => setAdminMode((on) => !on)}
          aria-pressed={adminMode}
          className="btn-ghost"
          style={{ width: 'auto', marginTop: 4 }}
        >
          🛠 {adminMode ? 'Fertig' : 'Punkte korrigieren'}
        </button>
      )}
      {adjustError && <div role="alert" style={{ color: 'var(--pink)', marginTop: 6 }}>{adjustError}</div>}

      {/* Wrapped-Recap: Auszeichnungen aus dem Spielverlauf */}
      {highlights.length > 0 && (
        <div style={{ width: '100%', maxWidth: 400, marginTop: 18 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 10 }}>
            <span className="display" style={{ fontSize: '0.85rem', color: 'var(--cyan)' }}>
              Euer Recap
            </span>
            <span style={{ flex: 1, height: 1, background: 'var(--line)', alignSelf: 'center' }} />
          </div>
          {highlights.map((h, i) => (
            <div
              key={h.title}
              className="fade-up panel"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                padding: '12px 14px',
                marginBottom: 8,
                animationDelay: `${0.5 + i * 0.15}s`,
                transform: `rotate(${(i % 2 === 0 ? -1 : 1) * 0.5}deg)`,
              }}
            >
              <span style={{ fontSize: 24, flexShrink: 0 }}>{h.emoji}</span>
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                  <span className="display" style={{ fontSize: '0.72rem', color: 'var(--lime)', letterSpacing: '0.05em' }}>
                    {h.title}
                  </span>
                  <span style={{ color: 'var(--ink)', fontWeight: 700, fontSize: '0.88rem' }}>{h.playerName}</span>
                </div>
                <div style={{ color: 'var(--muted)', fontSize: '0.78rem', marginTop: 2 }}>{h.detail}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Nochmal spielen */}
      <button
        onClick={handlePlayAgain}
        className="btn-primary fade-up"
        style={{ width: 'auto', marginTop: 20, animationDelay: '0.4s' }}
      >
        ↺ Nochmal spielen
      </button>
      {lobbySession && (
        <button
          onClick={handleLeave}
          className="btn-ghost fade-up"
          style={{ width: 'auto', marginTop: 10, animationDelay: '0.5s' }}
        >
          Lobby verlassen
        </button>
      )}
    </div>
  );
}
