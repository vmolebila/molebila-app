/** @type {import('tailwindcss').Config} */
const v = (name) => `rgb(var(--c-${name}) / <alpha-value>)`;
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        // PulseNode design system: Red Hat Text (headlines), Instrument Sans (UI), Source Code Pro (data)
        display: ['"Red Hat Text"', 'system-ui', 'sans-serif'],
        sans: ['"Instrument Sans"', 'system-ui', 'sans-serif'],
        mono: ['"Source Code Pro"', 'ui-monospace', 'monospace'],
      },
      borderRadius: { sm: '4px', DEFAULT: '10px', md: '10px', lg: '14px', xl: '20px' },
      colors: {
        // Semantic tokens (values switch with the .dark class, see src/index.css)
        primary: v('primary'),
        'on-primary': v('on-primary'),
        'primary-container': v('primary-container'),
        'on-primary-container': v('on-primary-container'),
        'secondary-container': v('secondary-container'),
        'on-secondary-container': v('on-secondary-container'),
        accent: v('accent'),
        surface: v('surface'),
        'surface-lowest': v('surface-lowest'),
        'surface-low': v('surface-low'),
        'surface-container': v('surface-container'),
        'surface-high': v('surface-high'),
        'on-surface': v('on-surface'),
        'on-surface-variant': v('on-surface-variant'),
        muted: v('muted'),
        control: v('control'),
        outline: v('outline'),
        'outline-variant': v('outline-variant'),
        success: v('success'),
        warning: v('warning'),
        error: v('error'),
        'error-container': v('error-container'),
        // Legacy names used across the existing apps, now pointing at the same tokens
        pm: { bg: v('surface'), panel: v('surface-low'), border: v('outline-variant'), orange: v('accent'), text: v('on-surface'), mute: v('on-surface-variant') },
        neon: { cyan: v('accent'), violet: v('primary') },
      },
    },
  },
  plugins: [],
};
