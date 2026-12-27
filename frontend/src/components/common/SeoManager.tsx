import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

const pages: Record<string, { title: string; description: string; index: boolean }> = {
  '/': {
    title: 'KidsTech Global | ICT Education, School Management & CBT',
    description: 'KidsTech Global supports schools and learners with practical ICT education, coding, digital learning, school management and computer-based testing.',
    index: true,
  },
  '/about-kidstech': {
    title: 'About KidsTech Global | Technology Education for Schools',
    description: 'Discover KidsTech Global programmes in ICT education, coding, Scratch, graphics design, AI and automation, alongside digital tools for schools.',
    index: true,
  },
  '/explore-resources': {
    title: 'Learning Resources | KidsTech Global',
    description: 'Explore study guidance, scholarship information, academic resources and computer-based test preparation from KidsTech Global.',
    index: true,
  },
}

const upsertMeta = (attribute: 'name' | 'property', key: string, content: string) => {
  let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`)
  if (!element) {
    element = document.createElement('meta')
    element.setAttribute(attribute, key)
    document.head.appendChild(element)
  }
  element.content = content
}

const SeoManager = () => {
  const { pathname } = useLocation()

  useEffect(() => {
    const page = pages[pathname] ?? {
      title: 'KidsTech Global | Secure Account Access',
      description: 'Access the KidsTech Global education platform.',
      index: false,
    }
    const configuredBase = import.meta.env.VITE_SITE_URL?.trim()
    const baseUrl = (configuredBase || window.location.origin).replace(/\/$/, '')
    const canonicalUrl = `${baseUrl}${pathname === '/' ? '/' : pathname}`

    document.title = page.title
    upsertMeta('name', 'description', page.description)
    upsertMeta('name', 'robots', page.index ? 'index, follow' : 'noindex, nofollow')
    upsertMeta('property', 'og:type', 'website')
    upsertMeta('property', 'og:site_name', 'KidsTech Global')
    upsertMeta('property', 'og:title', page.title)
    upsertMeta('property', 'og:description', page.description)
    upsertMeta('property', 'og:url', canonicalUrl)
    upsertMeta('name', 'twitter:card', 'summary')
    upsertMeta('name', 'twitter:title', page.title)
    upsertMeta('name', 'twitter:description', page.description)

    let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')
    if (!canonical) {
      canonical = document.createElement('link')
      canonical.rel = 'canonical'
      document.head.appendChild(canonical)
    }
    canonical.href = canonicalUrl

    const schemaId = 'kidstech-global-schema'
    let schema = document.getElementById(schemaId) as HTMLScriptElement | null
    if (pathname === '/') {
      if (!schema) {
        schema = document.createElement('script')
        schema.id = schemaId
        schema.type = 'application/ld+json'
        document.head.appendChild(schema)
      }
      schema.textContent = JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'Organization',
            '@id': `${baseUrl}/#organization`,
            name: 'KidsTech Global',
            url: baseUrl,
            description: 'Technology education programmes and digital education tools for schools, teachers and learners.',
            email: 'kidstechgobal@gmail.com',
            address: { '@type': 'PostalAddress', addressLocality: 'Lagos', addressCountry: 'NG' },
          },
          {
            '@type': 'WebSite',
            '@id': `${baseUrl}/#website`,
            name: 'KidsTech Global',
            url: baseUrl,
            publisher: { '@id': `${baseUrl}/#organization` },
            inLanguage: 'en',
          },
        ],
      })
    } else {
      schema?.remove()
    }
  }, [pathname])

  return null
}

export default SeoManager
