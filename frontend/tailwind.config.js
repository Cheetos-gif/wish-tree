/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        paper: '#FBF4E8',
        card: '#FFFDF8',
        // Brand berry (#E04F5F) is decorative only: 3.5:1 on paper. Text and buttons use the
        // 700/800 shades, which pass WCAG AA (5.4:1 and 6.3:1 on paper).
        berry: { DEFAULT: '#E04F5F', 50: '#FDECEE', 700: '#B8303F', 800: '#A62B39' },
        marigold: { DEFAULT: '#F2A516', 50: '#FEF4DD', 700: '#8A5A00' },
        pine: { DEFAULT: '#1F6B5A', 50: '#E6F2EF', 800: '#17503F' },
        // Secondary text: 6.4:1 on paper.
        ink: { DEFAULT: '#2B2733', soft: '#5C5766' },
        status: {
          open: '#F2A516', // marigold
          claimed: '#E04F5F', // berry
          delivered: '#1F6B5A', // pine
        },
      },
      fontFamily: {
        heading: ['"Fraunces Variable"', '"Noto Sans Devanagari Variable"', 'serif'],
        body: ['"Inter Variable"', '"Noto Sans Devanagari Variable"', 'system-ui', 'sans-serif'],
        wish: ['Caveat', '"Noto Sans Devanagari Variable"', 'cursive'],
        // The "हिंदी" button on English pages: the phone's own Devanagari font, so an English
        // page doesn't download the 120 kB web font for one word.
        label: ['"Inter Variable"', 'system-ui', 'sans-serif'],
      },
      fontSize: {
        // Large by default: many NGO staff read on small phones.
        base: ['1.0625rem', { lineHeight: '1.65' }],
      },
      minHeight: { tap: '44px' },
      minWidth: { tap: '44px' },
    },
  },
  plugins: [],
};
