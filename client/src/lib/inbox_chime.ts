// **صوتُ الإشعار** (قرارُ المالك ٢٠٢٦-١١-٣٠: «مع صوت طبعاً مثل إشعار أيّ تطبيق»): نغمتان قصيرتان تُولَّدان في المتصفّح بلا ملفّ.
// والمتصفّحاتُ لا تُخرج صوتاً قبل أوّل لمسةٍ من المستخدم في الصفحة — فالمحرّكُ يُهيّأ ويُستأنف عند أوّل ضغطة (`armInboxChime`)،
// وقبلها يُعرض الإشعارُ بلا صوت. ولا يُسقط شيئاً إن فشل.
let ctx: AudioContext | null = null;
let armed = false;

function audio(): AudioContext | null {
  if (ctx) return ctx;
  try {
    const C = (window as any).AudioContext ?? (window as any).webkitAudioContext;
    ctx = C ? new C() : null;
  } catch { ctx = null; }
  return ctx;
}

/** يُنادى مرّةً عند التركيب: أوّلُ ضغطةٍ في الصفحة تفتح الصوت. */
export function armInboxChime(): () => void {
  if (armed || typeof window === "undefined") return () => {};
  armed = true;
  const unlock = () => { try { void audio()?.resume(); } catch { /* */ } };
  const opts = { capture: true, passive: true } as const;
  window.addEventListener("pointerdown", unlock, opts);
  window.addEventListener("keydown", unlock, opts);
  return () => {
    armed = false;
    window.removeEventListener("pointerdown", unlock, opts);
    window.removeEventListener("keydown", unlock, opts);
  };
}

export function playInboxChime(): void {
  const a = audio();
  if (!a) return;
  try {
    //  `suspended` وفي سفاري `interrupted` بعد العودة إلى التطبيق — كلُّ ما ليس «يعمل» يُستأنف.
    if (a.state !== "running") void a.resume();
    const t0 = a.currentTime + 0.02;
    [880, 1318.5].forEach((f, i) => {
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = "sine";
      o.frequency.value = f;
      const s = t0 + i * 0.16;
      g.gain.setValueAtTime(0.0001, s);
      g.gain.exponentialRampToValueAtTime(0.25, s + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, s + 0.35);
      o.connect(g).connect(a.destination);
      o.start(s);
      o.stop(s + 0.4);
    });
  } catch { /* بلا صوت */ }
}
