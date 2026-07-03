/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './client/**/*.{html,js,ts}'
  ],
  theme: {
    extend: {
      colors: {
        quibble: {
          bg: '#202128',
          sidebar: '#1a1b21',
          serverbar: '#131318',
          members: '#1a1b21',
          input: '#14151a',
          hover: '#292b34',
          active: '#292b34',
          blurple: '#5865f2',
          'blurple-h': '#4752c4',
          green: '#23a559',
          yellow: '#f0b232',
          red: '#da373c',
          text: '#f2f3f5',
          'text-s': '#b5bac1',
          'text-m': '#949ba4',
          divider: '#31333d',
          mention: 'rgba(88,101,242,0.3)',
          modal: '#1a1b21',
          overlay: 'rgba(0,0,0,0.7)'
        }
      }
    }
  },
  plugins: []
}
