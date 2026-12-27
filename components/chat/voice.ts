'use client';

import { useCallback, useRef, useState, useSyncExternalStore } from 'react';

type Recognition = {
  lang: string; interimResults: boolean; start(): void; stop(): void; abort(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null;
};
type SpeechWindow = Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
export type VoiceLang = 'en-IN' | 'hi-IN';

const never = () => () => undefined;
const recogniser = () => { const w = window as SpeechWindow; return w.SpeechRecognition ?? w.webkitSpeechRecognition; };

const PROBLEMS: Record<string, string> = {
  'not-allowed': 'The microphone is blocked. Allow it in your browser, or type instead.', 'no-speech': 'I did not hear anything. Try again, or type instead.',
  network: 'Voice needs an internet connection. Type instead.', 'audio-capture': 'No microphone was found. Type instead.',
};

/** Speech to text. What was heard goes through the same send function, and so through the same turn gate, as typed text. */
export function useVoice(onHeard: (text: string) => void) {
  const supported = useSyncExternalStore(never, () => Boolean(recogniser()), () => false);
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const current = useRef<Recognition | null>(null);

  const toggle = useCallback((lang: VoiceLang) => {
    if (current.current) { current.current.stop(); return; }
    const Recogniser = recogniser();
    if (!Recogniser) return;
    window.speechSynthesis?.cancel();
    const r = new Recogniser();
    r.lang = lang;
    r.interimResults = true;
    let final = '';
    r.onresult = (e) => {
      const all = Array.from(e.results);
      setHeard(all.map((x) => x[0]?.transcript ?? '').join(' '));
      final = all.filter((x) => x.isFinal).map((x) => x[0]?.transcript ?? '').join(' ');
    };
    r.onerror = (e) => { if (e.error !== 'aborted') setProblem(PROBLEMS[e.error] ?? 'Voice did not work. Type instead.'); };
    r.onend = () => { current.current = null; setListening(false); setHeard(''); if (final.trim()) onHeard(final.trim()); };
    current.current = r;
    setProblem(null);
    setListening(true);
    r.start();
  }, [onHeard]);

  return { supported, listening, heard, problem, toggle };
}

export function speak(text: string) {
  if (!('speechSynthesis' in window)) return;
  const utterance = new SpeechSynthesisUtterance(text.replace(/[*#_]/g, '').replace(/₹\s?/g, 'rupees '));
  utterance.lang = /[\u0900-\u097F]/.test(text) ? 'hi-IN' : 'en-IN';
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
}
