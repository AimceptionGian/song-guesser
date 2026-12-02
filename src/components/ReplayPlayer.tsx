import { useEffect, useRef, useState } from 'react';
import VolumeControl, { useStoredVolume } from './VolumeControl';

// Nach der Auflösung (Snippet, Buzzer) läuft der Song nochmal zum Geniessen:
// die Punkte sind schon verteilt, also spielt jedes Gerät die Vorschau lokal
// ab, mit kurzem Einblenden. Pausieren geht jederzeit; beim nächsten Song
// (Unmount) verstummt er.

const FADE_IN_MS = 1500;

interface ReplayPlayerProps {
  previewUrl?: string;
}

export default function ReplayPlayer({ previewUrl }: ReplayPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const { volume, setVolume, toggleMute } = useStoredVolume();
  const volumeRef = useRef(volume);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    volumeRef.current = volume;
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  useEffect(() => {
    if (!previewUrl) {
      setFailed(true);
      return;
    }
    const audio = new Audio(previewUrl);
    audioRef.current = audio;
    audio.volume = 0;
    const onTime = () => setProgress(audio.duration ? audio.currentTime / audio.duration : 0);
    const onEnd = () => setPlaying(false);
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('ended', onEnd);

    let fade: number | null = null;
    audio.play()
      .then(() => {
        setPlaying(true);
        const start = performance.now();
        const step = () => {
          const t = Math.min(1, (performance.now() - start) / FADE_IN_MS);
          audio.volume = volumeRef.current * t;
          fade = t < 1 ? requestAnimationFrame(step) : null;
        };
        fade = requestAnimationFrame(step);
      })
      // Autoplay blocked or URL dead: the button can still start it by hand
      .catch(() => { audio.volume = volumeRef.current; });

    return () => {
      if (fade !== null) cancelAnimationFrame(fade);
      audio.pause();
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('ended', onEnd);
      audio.src = '';
      audioRef.current = null;
    };
  }, [previewUrl]);

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) {
      audio.pause();
      setPlaying(false);
    } else {
      if (audio.ended) audio.currentTime = 0;
      audio.volume = volumeRef.current;
      audio.play().then(() => setPlaying(true)).catch(() => setFailed(true));
    }
  };

  if (failed) return null;

  return (
    <div className="panel-inset" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 12px' }}>
      <button
        onClick={toggle}
        className="btn-ghost"
        aria-label={playing ? 'Pause' : 'Abspielen'}
        style={{ padding: '6px 12px', flexShrink: 0 }}
      >
        {playing ? '❚❚' : '▶'}
      </button>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.66rem', color: 'var(--dim)', marginBottom: 5 }}>
          ♪ nochmal zum Anhören
        </div>
        <div style={{ height: 4, borderRadius: 2, background: 'rgba(244,241,255,0.08)', overflow: 'hidden' }}>
          <div style={{ height: '100%', width: `${progress * 100}%`, background: 'var(--lime)' }} />
        </div>
      </div>
      <VolumeControl volume={volume} onChange={setVolume} onToggleMute={toggleMute} accent="var(--lime)" />
    </div>
  );
}
