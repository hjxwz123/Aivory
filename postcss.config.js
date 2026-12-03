import tailwindcss from '@tailwindcss/postcss'
import autoprefixer from 'autoprefixer'
import continuousCorners from './postcss/continuous-corners.js'

export default {
  // continuousCorners runs after Tailwind so it also sees generated utilities.
  plugins: [tailwindcss(), continuousCorners(), autoprefixer()],
}
