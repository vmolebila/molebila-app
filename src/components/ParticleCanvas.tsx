import { useEffect, useRef } from 'react';

interface P {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  hue: number;
}

/** Animated perspective-less grid + drifting neon particles. Static when prefers-reduced-motion. */
export default function ParticleCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reduced = mq.matches;
    let w = 0;
    let h = 0;
    let raf = 0;
    let t = 0;
    let particles: P[] = [];
    const mouse = { x: -9999, y: -9999 };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.min(90, Math.floor((w * h) / 16000));
      particles = Array.from({ length: count }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        vx: (Math.random() - 0.5) * 0.35,
        vy: (Math.random() - 0.5) * 0.35,
        r: Math.random() * 1.6 + 0.6,
        hue: Math.random() < 0.5 ? 187 : 262,
      }));
      draw();
    };

    const draw = () => {
      ctx.clearRect(0, 0, w, h);
      // grid
      const size = 56;
      const off = reduced ? 0 : (t * 0.3) % size;
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(34,211,238,0.07)';
      ctx.beginPath();
      for (let x = -size + off; x < w + size; x += size) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      for (let y = -size + off; y < h + size; y += size) {
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();

      // particles + links
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (!reduced) {
          p.x += p.vx;
          p.y += p.vy;
          if (p.x < 0 || p.x > w) p.vx *= -1;
          if (p.y < 0 || p.y > h) p.vy *= -1;
        }
        ctx.fillStyle = `hsla(${p.hue},95%,65%,0.85)`;
        ctx.shadowColor = `hsla(${p.hue},95%,60%,0.9)`;
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
        for (let j = i + 1; j < particles.length; j++) {
          const q = particles[j];
          const d = Math.hypot(p.x - q.x, p.y - q.y);
          if (d < 110) {
            ctx.strokeStyle = `hsla(${p.hue},90%,60%,${(1 - d / 110) * 0.22})`;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.stroke();
          }
        }
        const md = Math.hypot(p.x - mouse.x, p.y - mouse.y);
        if (md < 140) {
          ctx.strokeStyle = `rgba(167,139,250,${(1 - md / 140) * 0.5})`;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(mouse.x, mouse.y);
          ctx.stroke();
        }
      }
    };

    const loop = () => {
      t++;
      draw();
      raf = requestAnimationFrame(loop);
    };
    const start = () => {
      cancelAnimationFrame(raf);
      if (!reduced) raf = requestAnimationFrame(loop);
      else draw();
    };
    const onMove = (e: MouseEvent) => {
      mouse.x = e.clientX;
      mouse.y = e.clientY;
    };
    const onMq = () => {
      reduced = mq.matches;
      start();
    };

    resize();
    start();
    window.addEventListener('resize', resize);
    window.addEventListener('mousemove', onMove);
    mq.addEventListener('change', onMq);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      window.removeEventListener('mousemove', onMove);
      mq.removeEventListener('change', onMq);
    };
  }, []);

  return <canvas ref={ref} aria-hidden="true" data-testid="bg-canvas" className="fixed inset-0 -z-0 pointer-events-none" />;
}
