/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        display: ['Orbitron', 'sans-serif'],
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'monospace'],
      },
      colors: {
        pm: { bg: '#212121', panel: '#2c2c2c', border: '#3d3d3d', orange: '#FF6C37', text: '#e6e6e6', mute: '#9b9b9b' },
        neon: { cyan: '#22d3ee', violet: '#a78bfa' },
      },
    },
  },
  plugins: [],
};
