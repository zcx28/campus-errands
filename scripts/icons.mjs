import sharp from 'sharp'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'

const source = new URL('../assets/icons/', import.meta.url)
const target = new URL('../src/static/icons/', import.meta.url)
await mkdir(target, { recursive: true })
for (const file of (await readdir(source)).filter(name => name.endsWith('.svg'))) {
  const svg = await readFile(new URL(file, source), 'utf8')
  for (const [tone, color] of Object.entries({ ink: '#434343', brand: '#B8203C', white: '#FFFFFF' })) {
    const image = svg.replaceAll('currentColor', color)
    const name = file.replace('.svg', '-' + tone)
    await writeFile(new URL(name + '.svg', target), image)
    await sharp(Buffer.from(image), { density: 288 }).resize(72, 72).png().toFile(
      new URL(name + '.png', target).pathname.split('/').map(decodeURIComponent).join('/')
    )
  }
}
