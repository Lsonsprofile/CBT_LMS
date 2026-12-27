import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const configuredSiteUrl = process.env.VITE_SITE_URL?.trim()
if (!configuredSiteUrl) {
  console.warn('VITE_SITE_URL is not set; skipping sitemap generation until the production domain is configured.')
  process.exit(0)
}

const baseUrl = configuredSiteUrl.replace(/\/$/, '')
const publicRoutes = ['/', '/about-kidstech', '/explore-resources']
const urls = publicRoutes.map((route) => {
  const loc = `${baseUrl}${route === '/' ? '/' : route}`
  return `  <url><loc>${loc}</loc></url>`
}).join('\n')

const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`

const outputDirectory = resolve(process.cwd(), 'public')
await mkdir(outputDirectory, { recursive: true })
await writeFile(resolve(outputDirectory, 'sitemap.xml'), sitemap, 'utf8')
console.log(`Generated sitemap.xml for ${baseUrl}`)
