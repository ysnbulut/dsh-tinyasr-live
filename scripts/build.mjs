import { build } from 'esbuild'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const outfile = join(root, 'lib', 'voice-ui.client.js')
await mkdir(dirname(outfile), { recursive: true })
await build({
  entryPoints: [join(root, 'src', 'voice-ui.client.js')],
  outfile,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome130'],
  packages: 'external',
  minify: false,
  legalComments: 'inline',
  charset: 'utf8',
})
console.log(`Built ${outfile}`)
