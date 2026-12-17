/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        paper: '#FBF4E8',
        marigold: '#F2A516',
        berry: '#E04F5F',
        pine: '#1F6B5A',
        ink: '#2B2733',
        status: {
          open: '#F2A516', // marigold
          claimed: '#E04F5F', // berry
          delivered: '#1F6B5A', // pine
        },
      },
      fontFamily: {
        heading: ['Fraunces', 'serif'],
        body: ['Inter', 'system-ui', 'sans-serif'],
        wish: ['Caveat', 'cursive'],
      },
    },
  },
  plugins: [],
};
