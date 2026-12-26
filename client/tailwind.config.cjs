/** @type {import('tailwindcss').Config} */

// Die moon-Palette ist als CSS-Variablen gekoppelt: jeder Ton verweist auf
// --c-moon-<Ton> (RGB-Kanalwerte, siehe src/index.css). Ein Skin überschreibt
// nur diese Variablen über [data-skin="…"] auf <html> – Komponenten und
// Klassen (bg-moon-800 usw.) bleiben unverändert. `<alpha-value>` erhält
// Tailwinds Deckungs-Modifier (bg-moon-600/50) als Fallback für die Zukunft.
const moonShade = (shade) => `rgb(var(--c-moon-${shade}) / <alpha-value>)`;

module.exports = {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}", "./public/**/*.html"],
  darkMode: "class", // we will toggle class "dark" for moon theme
  theme: {
    extend: {
      colors: {
        moon: {
          50: moonShade(50),
          100: moonShade(100),
          200: moonShade(200),
          300: moonShade(300),
          400: moonShade(400),
          500: moonShade(500),
          600: moonShade(600),
          700: moonShade(700),
          800: moonShade(800),
          900: moonShade(900),
        },
      },
    },
  },
  plugins: [],
};
