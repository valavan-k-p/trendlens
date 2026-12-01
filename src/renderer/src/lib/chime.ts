/**
 * Alert sound, synthesised with Web Audio (no audio file): three rising notes for a breakout,
 * three falling notes for a breakdown, played twice. Plays even while the window is minimised.
 */
let ctx: AudioContext | undefined;

export function playAlertChime(side: 'above' | 'below'): void {
  try {
    ctx ??= new AudioContext();
    void ctx.resume();
    const notes = side === 'above' ? [660, 880, 1100] : [1100, 880, 660];
    const start = ctx.currentTime + 0.05;
    for (let rep = 0; rep < 2; rep++)
      notes.forEach((f, i) => {
        const t = start + rep * 0.9 + i * 0.18;
        const osc = ctx!.createOscillator();
        const gain = ctx!.createGain();
        osc.type = 'sine';
        osc.frequency.value = f;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.35, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
        osc.connect(gain).connect(ctx!.destination);
        osc.start(t);
        osc.stop(t + 0.17);
      });
  } catch {
    /* no audio device: the Windows notification still sounds */
  }
}
