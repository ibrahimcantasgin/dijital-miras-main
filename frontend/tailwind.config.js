/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        // Şekil 3.1 - Şekil 3.6 koyu zümrüt/teal paleti (WCAG 2.1 AA >= 4.5:1 kontrast)
        brand: {
          50: '#eef7f6',
          100: '#d4ece9',
          200: '#abd9d3',
          500: '#0f766e',
          600: '#0d6861',
          700: '#0b5751',
          800: '#0d4440',
          900: '#0b3532',
          950: '#072422',
        },
      },
    },
  },
  plugins: [],
};
