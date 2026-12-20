/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        paper: '#F6EFE3', // page background
        card: '#FFFDF8', // cards and postcards
        sunken: '#EFE6D6', // inputs, empty boxes, the "waiting for review" badge
        line: '#E3D6C2', // borders, dividers, ruled lines
        // Text colours, as contrast on paper (WCAG AA needs 4.5:1):
        //   ink 13.1:1, ink-soft 6.3:1, berry-700 4.8:1, berry-800 7.3:1 on white, pine 6.6:1,
        //   pine-800 9.2:1, marigold-700 6.1:1, sky-800 8.0:1 on sky-50.
        // The DEFAULT of berry, marigold and sky is decoration only and is never used for text:
        // it is 3.5:1 or less on paper.
        ink: {
          DEFAULT: '#2A2622',
          soft: '#5E564E',
          // 3.1 to 3.8:1 on paper, card and sunken, so it fails AA. Not for text a person has to
          // read: placeholders and the rejected badge use ink-soft.
          muted: '#8A8178',
        },
        berry: { DEFAULT: '#D9564A', 50: '#FBE9E6', 700: '#C0392F', 800: '#9E2E25' },
        pine: { DEFAULT: '#2F5D46', 50: '#E5EFE8', 800: '#22463A' },
        marigold: { DEFAULT: '#E9A93B', 50: '#FBF0D9', 700: '#7A5200', 800: '#7A5200' },
        sky: { DEFAULT: '#8EC5E8', 50: '#E3EEF6', 800: '#22496B' },
        stamp: '#F6D3D3', // stamp background
        status: {
          open: '#E9A93B', // marigold
          claimed: '#D9564A', // berry
          delivered: '#2F5D46', // pine
        },
      },
      fontFamily: {
        heading: ['"Fraunces Variable"', '"Noto Sans Devanagari Variable"', 'serif'],
        body: ['"Inter Variable"', '"Noto Sans Devanagari Variable"', 'system-ui', 'sans-serif'],
        // Handwriting for the wish. Kalam has Devanagari, so a Hindi wish is handwritten too.
        wish: ['Kalam', '"Noto Sans Devanagari Variable"', 'cursive'],
        // Postmarks and stamp labels: 12px, uppercase, English words and numbers only.
        post: ['"Courier Prime"', 'monospace'],
        // The "हिंदी" button on English pages: the phone's own Devanagari font, so an English
        // page doesn't download the 120 kB web font for one word.
        label: ['"Inter Variable"', 'system-ui', 'sans-serif'],
      },
      fontSize: {
        // Large by default: many NGO staff read on small phones.
        base: ['1.0625rem', { lineHeight: '1.65' }],
      },
      borderRadius: { postcard: '6px' },
      boxShadow: {
        postcard: '0 1px 2px rgba(42,38,34,0.08), 0 8px 20px rgba(42,38,34,0.06)',
      },
      minHeight: { tap: '44px' },
      minWidth: { tap: '44px' },
    },
  },
  plugins: [],
};
