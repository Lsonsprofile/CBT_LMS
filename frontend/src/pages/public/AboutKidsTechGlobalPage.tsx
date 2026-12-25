import { useState } from 'react'
import { Link } from 'react-router-dom'
import Header from '../../components/Header'
import Footer from '../../components/Footer'
import './AboutKidsTechGlobalPage.css'

const activities = [
  {
    image: '/images/classroom.png',
    alt: 'Learners taking part in a classroom learning session',
    label: 'Practical learning',
    title: 'Technology learning in the classroom',
    description: 'Bring digital skills into the learning environment through practical ICT education.',
  },
  {
    image: '/images/Computer-Classroom.png',
    alt: 'A computer classroom set up for digital learning',
    label: 'Digital skills',
    title: 'Explore computers and digital tools',
    description: 'Give learners opportunities to become familiar with computers and useful digital tools.',
  },
  {
    image: '/images/classroom.png',
    alt: 'Students learning together in a classroom',
    label: 'Connected learning',
    title: 'Learning with technology',
    description: 'Connect practical learning with resources and digital learning experiences.',
  },
]

const learningStories = [
  {
    category: 'ICT programme',
    title: 'Mobile ICT learning for schools',
    description: 'Discover the Mobile ICT Program and its practical, school-focused approach.',
    number: '01',
  },
  {
    category: 'Creative technology',
    title: 'Coding and graphics design',
    description: 'Explore creative problem-solving through coding and digital design.',
    number: '02',
  },
  {
    category: 'Programming',
    title: 'An introduction to Scratch',
    description: 'Learn about visual, block-based programming and interactive projects.',
    number: '03',
  },
  {
    category: 'Emerging technology',
    title: 'AI and automation',
    description: 'Discover the programme area introducing artificial intelligence and automation.',
    number: '04',
  },
  {
    category: 'School platform',
    title: 'Tools for school administration',
    description: 'See how student, teacher, class and academic records are brought together.',
    number: '05',
  },
  {
    category: 'Digital assessment',
    title: 'Computer-based testing',
    description: 'Explore digital examinations, timed assessments and results.',
    number: '06',
  },
]

const supportAreas = [
  'Practical ICT programmes for schools and learners',
  'School management and academic records',
  'Digital learning resources and lessons',
  'Computer-based examinations and assessments',
  'Educational articles, scholarships and announcements',
]

const AboutKidsTechGlobalPage = () => {
  const [currentPage, setCurrentPage] = useState(1)
  const pageSize = 3
  const pageCount = Math.ceil(learningStories.length / pageSize)
  const visibleStories = learningStories.slice((currentPage - 1) * pageSize, currentPage * pageSize)

  return (
    <>
      <Header />

      <main className="kt-about">
        <section className="kt-about-profile" aria-labelledby="kt-about-title">
          <div className="kt-about-profile__photo">
            <img src="/images/classroom.png" alt="Students learning in a classroom" />
            <div className="kt-about-profile__photo-shade" />
            <div className="kt-about-profile__identity">
              <span className="kt-about-profile__identity-mark">KT</span>
              <span><strong>Kids Tech Global</strong><small>Technology education</small></span>
            </div>
          </div>
          <div className="kt-about-profile__copy">
            <p className="kt-about-eyebrow">KIDSTECHGLOBAL · ABOUT US</p>
            <h1 id="kt-about-title">A connected future begins with <em>practical learning.</em></h1>
            <p>
              Technology education for schools, homes and connected learning.
              Kids Tech Global brings practical ICT programmes and digital learning
              tools together to support schools, teachers and learners.
            </p>
            <p>
              From mobile ICT education, coding and creative design to AI and
              automation, our programme areas introduce learners to technology
              through accessible, skills-focused learning.
            </p>
            <p>
              Our digital platform also connects school management, learning
              resources and computer-based testing in one education environment.
            </p>
            <div className="kt-about-profile__actions">
              <Link className="kt-about-button kt-about-button--gold" to="/register">Get started <span aria-hidden="true">↗</span></Link>
              <Link className="kt-about-button kt-about-button--outline" to="/explore-resources">Explore resources</Link>
            </div>
          </div>
        </section>

        <section className="kt-about-activities kt-about-section" aria-labelledby="kt-about-activities-title">
          <div className="kt-about-container">
            <div className="kt-about-centered-heading">
              <p className="kt-about-eyebrow kt-about-eyebrow--green">LEARNING IN ACTION</p>
              <h2 id="kt-about-activities-title">Technology learning, made practical.</h2>
              <p>Explore the learning experiences and digital skills at the heart of our work.</p>
            </div>
            <div className="kt-about-activity-grid">
              {activities.map((activity) => (
                <article className="kt-about-activity-card" key={activity.title}>
                  <div className="kt-about-activity-card__image">
                    <img src={activity.image} alt={activity.alt} loading="lazy" />
                  </div>
                  <div className="kt-about-activity-card__body">
                    <span>{activity.label}</span>
                    <h3>{activity.title}</h3>
                    <p>{activity.description}</p>
                    <Link to="/explore-resources">Explore resources <span aria-hidden="true">→</span></Link>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="kt-about-support kt-about-section" aria-labelledby="kt-about-support-title">
          <div className="kt-about-container kt-about-support__layout">
            <div className="kt-about-support__visual">
              <img src="/images/Computer-Classroom.png" alt="Computer classroom for digital learning" loading="lazy" />
              <div className="kt-about-support__visual-shade" />
              <span className="kt-about-support__tag">Connected education</span>
              <Link className="kt-about-support__visual-link" to="/explore-resources">Explore the portal <span aria-hidden="true">↗</span></Link>
            </div>
            <div className="kt-about-support__copy">
              <p className="kt-about-eyebrow kt-about-eyebrow--green">CAREER &amp; LEARNING SUPPORT</p>
              <h2 id="kt-about-support-title">Tools and opportunities to keep learning moving.</h2>
              <p>
                Kids Tech Global combines practical technology programmes with a
                connected platform designed to support school operations, teaching
                and student learning.
              </p>
              <ul>
                {supportAreas.map((area) => <li key={area}>{area}</li>)}
              </ul>
              <Link className="kt-about-button kt-about-button--dark-outline" to="/explore-resources">Explore resources <span aria-hidden="true">→</span></Link>
            </div>
          </div>
        </section>

        <section className="kt-about-stories kt-about-section" id="programmes" aria-labelledby="kt-about-stories-title">
          <div className="kt-about-container">
            <div className="kt-about-stories__heading">
              <span />
              <div>
                <p className="kt-about-eyebrow kt-about-eyebrow--green">DISCOVER KIDSTECH</p>
                <h2 id="kt-about-stories-title">Explore our programmes and platform</h2>
              </div>
              <span />
            </div>
            <div className="kt-about-story-grid">
              {visibleStories.map((story) => (
                <article className="kt-about-story-card" key={story.number}>
                  <div className="kt-about-story-card__art" aria-hidden="true">
                    <span>{story.number}</span>
                    <i />
                  </div>
                  <div className="kt-about-story-card__body">
                    <span className="kt-about-story-card__category">{story.category}</span>
                    <h3>{story.title}</h3>
                    <p>{story.description}</p>
                    <Link to="/explore-resources">Read more <span aria-hidden="true">→</span></Link>
                  </div>
                </article>
              ))}
            </div>
            <nav className="kt-about-pagination" aria-label="About page content pagination">
              <button type="button" onClick={() => setCurrentPage((value) => Math.max(1, value - 1))} disabled={currentPage === 1}>Previous</button>
              {Array.from({ length: pageCount }, (_, index) => index + 1).map((pageNumber) => (
                <button
                  type="button"
                  key={pageNumber}
                  className={currentPage === pageNumber ? 'is-active' : ''}
                  aria-current={currentPage === pageNumber ? 'page' : undefined}
                  onClick={() => setCurrentPage(pageNumber)}
                >
                  {pageNumber}
                </button>
              ))}
              <button type="button" onClick={() => setCurrentPage((value) => Math.min(pageCount, value + 1))} disabled={currentPage === pageCount}>Next <span aria-hidden="true">→</span></button>
            </nav>
          </div>
        </section>

        <section className="kt-about-contact" id="contact-kidstech">
          <div className="kt-about-container kt-about-contact__inner">
            <div>
              <p className="kt-about-eyebrow">LET’S CONNECT</p>
              <h2>Bring technology learning closer to your community.</h2>
              <p>For school partnerships, programme enquiries and general information, contact Kids Tech Global.</p>
            </div>
            <div className="kt-about-contact__details">
              <a href="mailto:kidstechgobal@gmail.com">kidstechgobal@gmail.com</a>
              <span>Lagos, Nigeria</span>
              <a className="kt-about-button kt-about-button--gold" href="https://chat.whatsapp.com/ED98t4NynoQH52YuD427HE" target="_blank" rel="noopener noreferrer">Message our team <span aria-hidden="true">↗</span></a>
              <Link className="kt-about-back" to="/">Return to homepage</Link>
            </div>
          </div>
        </section>
      </main>

      <Footer />
    </>
  )
}

export default AboutKidsTechGlobalPage
