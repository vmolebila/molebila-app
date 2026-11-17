import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ParticleCanvas from '../components/ParticleCanvas';
import { greetingText, pickSubline } from '../lib/greeting';
import { menus } from '../menus';

const prefersReduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export default function Landing() {
  // Computed fresh on every mount => every page load / refresh. Never read from storage.
  const [full] = useState(() => greetingText(new Date()));
  const [sub] = useState(() => pickSubline());
  const [typed, setTyped] = useState(() => (prefersReduced() ? full : ''));

  useEffect(() => {
    if (prefersReduced()) {
      setTyped(full);
      return;
    }
    let i = 0;
    const id = window.setInterval(() => {
      i++;
      setTyped(full.slice(0, i));
      if (i >= full.length) window.clearInterval(id);
    }, 45);
    return () => window.clearInterval(id);
  }, [full]);

  const done = typed.length >= full.length;

  return (
    <div className="relative min-h-screen overflow-x-hidden bg-[#04050b] text-slate-200">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(60%_50%_at_20%_10%,rgba(34,211,238,0.14),transparent),radial-gradient(50%_45%_at_85%_20%,rgba(167,139,250,0.18),transparent),radial-gradient(60%_50%_at_50%_110%,rgba(99,102,241,0.15),transparent)]" />
      <ParticleCanvas />

      <main className="relative z-10 mx-auto flex min-h-screen max-w-5xl flex-col px-5 pb-10 pt-16 sm:pt-24">
        <header className="text-center">
          <p className="mb-4 font-mono text-xs uppercase tracking-[0.4em] text-neon-cyan/70">// control center</p>
          <h1 className="wordmark font-display text-5xl font-black lowercase tracking-[0.12em] sm:text-7xl md:text-8xl" data-testid="wordmark">
            molebila
          </h1>

          <div className="mt-10 min-h-[4.5rem]" aria-live="polite">
            <p
              data-testid="greeting"
              aria-label={full}
              className="font-display text-xl font-semibold text-white sm:text-3xl"
            >
              <span aria-hidden="true">{typed}</span>
              <span aria-hidden="true" className={`cursor ml-0.5 inline-block h-[1em] w-[2px] translate-y-[0.15em] bg-neon-cyan ${done ? 'cursor-blink' : ''}`} />
            </p>
            <p
              data-testid="subline"
              className={`mt-3 text-sm text-slate-400 transition-opacity duration-700 sm:text-base ${done ? 'opacity-100' : 'opacity-0'}`}
            >
              {sub}
            </p>
          </div>
        </header>

        <section aria-labelledby="menu-title" className="mt-16 sm:mt-20">
          <h2 id="menu-title" className="mb-5 font-mono text-xs uppercase tracking-[0.3em] text-slate-500">
            Menu
          </h2>
          <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3" data-testid="menu-grid">
            {menus.map((m) => (
              <li key={m.id}>
                <Link
                  to={m.route}
                  data-testid={`menu-${m.id}`}
                  className="menu-card group relative block h-full rounded-2xl border border-white/10 bg-white/[0.04] p-6 backdrop-blur-xl transition duration-300 hover:-translate-y-1 hover:border-neon-cyan/60 hover:shadow-[0_0_35px_-5px_rgba(34,211,238,0.55)] focus-visible:-translate-y-1 focus-visible:border-neon-cyan focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neon-cyan"
                >
                  <span className="mb-5 flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-neon-cyan/25 to-neon-violet/25 text-neon-cyan shadow-[0_0_20px_rgba(34,211,238,0.25)] transition group-hover:text-white">
                    <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      {m.icon.map((d) => (
                        <path key={d} d={d} />
                      ))}
                    </svg>
                  </span>
                  <span className="block font-display text-lg font-bold tracking-wider text-white">{m.title}</span>
                  <span className="mt-2 block text-sm leading-relaxed text-slate-400">{m.description}</span>
                  <span className="mt-5 inline-flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-neon-cyan/80 transition group-hover:gap-3 group-hover:text-neon-cyan">
                    Buka <span aria-hidden="true">→</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <footer className="mt-auto pt-16 text-center font-mono text-[11px] uppercase tracking-[0.3em] text-slate-600">
          molebila · local tools · 127.0.0.1
        </footer>
      </main>
    </div>
  );
}
