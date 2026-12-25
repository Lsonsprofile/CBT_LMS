import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import Header from '../../components/Header'
import Footer from '../../components/Footer'
import './ExploreResourcesPage.css'

type Resource = {
  id: string
  title: string
  description: string
  topic: string
  type: string
  label: string
  tone: string
  featured?: boolean
}

const resources: Resource[] = [
  {
    id: 'revision-timetable',
    title: 'Build a revision timetable that works',
    description: 'A practical starting point for planning study sessions and tracking the topics you need to review.',
    topic: 'Study resources',
    type: 'Guide',
    label: 'Study planning',
    tone: 'study',
    featured: true,
  },
  {
    id: 'scholarship-opportunities',
    title: 'Finding scholarship opportunities',
    description: 'Understand what to look for in funding opportunities, eligibility requirements and application guidance.',
    topic: 'Scholarships',
    type: 'Guide',
    label: 'Student opportunities',
    tone: 'scholarship',
  },
  {
    id: 'cbt-preparation',
    title: 'Prepare for your next computer-based exam',
    description: 'Review useful preparation reminders to help you approach your next computer-based assessment with confidence.',
    topic: 'CBT preparation',
    type: 'Exam preparation',
    label: 'Exam readiness',
    tone: 'cbt',
  },
  {
    id: 'digital-learning',
    title: 'Make the most of digital learning',
    description: 'Explore practical ways to organise learning, build digital confidence and stay engaged with your studies.',
    topic: 'Academic resources',
    type: 'Learning guide',
    label: 'Digital skills',
    tone: 'academic',
  },
  {
    id: 'study-habits',
    title: 'Develop consistent study habits',
    description: 'Simple approaches to setting learning goals, managing distractions and reviewing progress over time.',
    topic: 'Study resources',
    type: 'Learning guide',
    label: 'Learning habits',
    tone: 'habits',
  },
  {
    id: 'exam-checklist',
    title: 'Your exam-day preparation checklist',
    description: 'A concise checklist of the things to prepare before an examination day.',
    topic: 'CBT preparation',
    type: 'Checklist',
    label: 'Exam checklist',
    tone: 'checklist',
  },
]

const topics = ['All topics', 'Study resources', 'Scholarships', 'Academic resources', 'CBT preparation']
const contentTypes = ['All types', 'Guide', 'Learning guide', 'Exam preparation', 'Checklist']

const ExploreResourcesPage = () => {
  const [search, setSearch] = useState('')
  const [activeTopic, setActiveTopic] = useState('All topics')
  const [activeType, setActiveType] = useState('All types')

  const filteredResources = useMemo(() => {
    const query = search.trim().toLowerCase()
    return resources.filter((resource) => {
      const matchesSearch = !query || [resource.title, resource.description, resource.topic, resource.type]
        .some((value) => value.toLowerCase().includes(query))
      const matchesTopic = activeTopic === 'All topics' || resource.topic === activeTopic
      const matchesType = activeType === 'All types' || resource.type === activeType
      return matchesSearch && matchesTopic && matchesType
    })
  }, [search, activeTopic, activeType])

  const featured = filteredResources.find((resource) => resource.featured)
  const cards = filteredResources.filter((resource) => resource.id !== featured?.id)

  const clearFilters = () => {
    setSearch('')
    setActiveTopic('All topics')
    setActiveType('All types')
  }

  return (
    <>
      <Header />
      <main className="kt-resources">
        <section className="kt-resources-hero">
          <div className="kt-resources-shell">
            <p className="kt-resources-eyebrow">The Kids Tech Global learning library</p>
            <h1>Knowledge for every <em>next step.</em></h1>
            <p className="kt-resources-hero__intro">
              Discover study guidance, academic information and practical resources
              designed to support learners as they prepare, explore and grow.
            </p>
            <div className="kt-resources-hero__meta">
              <span><i /> Learn at your pace</span>
              <span><i /> Explore by topic</span>
              <span><i /> Keep moving forward</span>
            </div>
          </div>
          <div className="kt-resources-hero__ornament" aria-hidden="true"><span /><span /><span /></div>
        </section>

        <section className="kt-resources-content" aria-label="Browse learning resources">
          <div className="kt-resources-shell kt-resources-layout">
            <aside className="kt-resource-sidebar" aria-label="Filter resources">
              <div className="kt-resource-sidebar__heading">
                <span className="kt-resource-sidebar__symbol" aria-hidden="true">⌕</span>
                <div><p className="kt-resources-eyebrow">Find what you need</p><h2>Filter resources</h2></div>
              </div>

              <label className="kt-resource-label" htmlFor="resource-search">Search resources</label>
              <div className="kt-resource-search">
                <input
                  id="resource-search"
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search by title or keyword"
                />
                <span aria-hidden="true">⌕</span>
              </div>

              <fieldset className="kt-resource-filter">
                <legend>Topics</legend>
                {topics.map((topic) => (
                  <label className="kt-resource-option" key={topic}>
                    <input
                      type="radio"
                      name="resource-topic"
                      checked={activeTopic === topic}
                      onChange={() => setActiveTopic(topic)}
                    />
                    <span>{topic}</span>
                  </label>
                ))}
              </fieldset>

              <fieldset className="kt-resource-filter">
                <legend>Content types</legend>
                {contentTypes.map((type) => (
                  <label className="kt-resource-option" key={type}>
                    <input
                      type="radio"
                      name="resource-type"
                      checked={activeType === type}
                      onChange={() => setActiveType(type)}
                    />
                    <span>{type}</span>
                  </label>
                ))}
              </fieldset>

              <button className="kt-resource-clear" type="button" onClick={clearFilters}>
                Clear all filters <span aria-hidden="true">↗</span>
              </button>
              <div className="kt-resource-sidebar__note">
                <span aria-hidden="true">✳</span>
                <p>Good learning starts with curiosity. Explore a topic and take it one step at a time.</p>
              </div>
            </aside>

            <div className="kt-resource-results">
              <div className="kt-resource-results__top">
                <div>
                  <p className="kt-resources-eyebrow">Browse the library</p>
                  <h2>Explore resources</h2>
                </div>
                <p className="kt-resource-count" aria-live="polite">
                  <strong>{filteredResources.length}</strong> {filteredResources.length === 1 ? 'resource' : 'resources'} found
                </p>
              </div>

              {featured && (
                <article className={`kt-resource-feature kt-resource-art--${featured.tone}`}>
                  <div className="kt-resource-feature__visual" aria-hidden="true">
                    <span className="kt-resource-feature__seal">KTG</span>
                    <span className="kt-resource-feature__visual-title">LEARN<br />WITH<br />PURPOSE</span>
                    <span className="kt-resource-feature__visual-caption">A KIDS TECH GLOBAL GUIDE</span>
                  </div>
                  <div className="kt-resource-feature__copy">
                    <span className="kt-resource-feature__badge">Featured resource</span>
                    <p className="kt-resource-card__category">{featured.topic} <span>·</span> {featured.type}</p>
                    <h3>{featured.title}</h3>
                    <p>{featured.description}</p>
                    <span className="kt-resource-feature__foot">{featured.label}<span aria-hidden="true">✳</span></span>
                  </div>
                </article>
              )}

              {cards.length > 0 ? (
                <div className="kt-resource-grid">
                  {cards.map((resource, index) => (
                    <article className={`kt-resource-card kt-resource-art--${resource.tone}`} key={resource.id}>
                      <div className="kt-resource-card__visual" aria-hidden="true">
                        <span className="kt-resource-card__index">{String(index + 1).padStart(2, '0')}</span>
                        <span className="kt-resource-card__visual-mark">
                          {resource.tone === 'scholarship' ? '✳' : resource.tone === 'cbt' || resource.tone === 'checklist' ? '✓' : '✧'}
                        </span>
                        <span className="kt-resource-card__visual-title">{resource.label}</span>
                      </div>
                      <div className="kt-resource-card__body">
                        <p className="kt-resource-card__category">{resource.topic}</p>
                        <h3>{resource.title}</h3>
                        <p className="kt-resource-card__description">{resource.description}</p>
                        <div className="kt-resource-card__footer"><span>{resource.type}</span><span aria-hidden="true">↗</span></div>
                      </div>
                    </article>
                  ))}
                </div>
              ) : !featured ? (
                <div className="kt-resource-empty">
                  <span aria-hidden="true">⌕</span>
                  <h3>No matching resources</h3>
                  <p>Try another search term or remove one of your filters.</p>
                  <button type="button" onClick={clearFilters}>Clear filters</button>
                </div>
              ) : null}

              <div className="kt-resource-library-note">
                <span aria-hidden="true">✳</span>
                <p><strong>More to discover.</strong> The resource library will grow as new learning materials and opportunities are added.</p>
              </div>
            </div>
          </div>
        </section>

        <section className="kt-resources-cta">
          <div className="kt-resources-shell kt-resources-cta__inner">
            <div><p className="kt-resources-eyebrow">Keep learning with us</p><h2>Your next step starts here.</h2><p>Create an account to access your Kids Tech Global learning experience.</p></div>
            <div className="kt-resources-cta__actions">
              <Link to="/register" className="kt-resources-button kt-resources-button--gold">Create an account</Link>
              <Link to="/login" className="kt-resources-button kt-resources-button--outline">Log in to your account</Link>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </>
  )
}

export default ExploreResourcesPage
