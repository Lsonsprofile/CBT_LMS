import { Link } from 'react-router-dom'
import Header from '../../components/Header'
import Footer from '../../components/Footer'
import HeroCarousel from '../../components/HeroCarousel'
import './HomePage.css'

const ictProgrammes = [
  {
    number: '01',
    title: 'Mobile ICT Program',
    description:
      'Bring practical technology education closer to learners through the Kids Tech Global mobile learning program.',
    tone: 'green',
  },
  {
    number: '02',
    title: 'School Visits with 100 Laptops',
    description:
      'Take hands-on ICT learning into schools with a dedicated laptop-based learning experience.',
    tone: 'blue',
  },
  {
    number: '03',
    title: 'Coding & Scratch Programming',
    description:
      'Introduce learners to programming concepts, creative problem-solving and building with code.',
    tone: 'purple',
  },
  {
    number: '04',
    title: 'Graphics Design',
    description:
      'Develop visual communication skills through creative digital design and practical projects.',
    tone: 'gold',
  },
  {
    number: '05',
    title: 'AI & Automation',
    description:
      'Explore artificial intelligence and automation through age-appropriate, practical technology learning.',
    tone: 'cyan',
  },
]

const platformServices = [
  {
    letter: 'S',
    title: 'School management',
    description: 'Manage school records, students, teachers, classes, subjects and academic sessions.',
    tone: 'green',
  },
  {
    letter: 'L',
    title: 'Learning management',
    description: 'Organise courses, lessons, learning resources and student progress.',
    tone: 'blue',
  },
  {
    letter: 'C',
    title: 'Computer-based testing',
    description: 'Create exams, manage timed assessments, submit answers and publish results.',
    tone: 'gold',
  },
  {
    letter: 'P',
    title: 'Educational portal',
    description: 'Share educational articles, study resources, scholarships and announcements.',
    tone: 'purple',
  },
]

const portalUpdates = [
  {
    category: 'Study resources',
    title: 'A revision timetable that works',
    description: 'Plan your study time and keep track of the topics you need to review.',
    tone: 'study',
  },
  {
    category: 'Scholarships',
    title: 'Scholarship opportunities for students',
    description: 'Explore funding opportunities, eligibility and application guidance.',
    tone: 'scholarship',
  },
  {
    category: 'Announcement',
    title: 'Preparing for your next computer-based exam',
    description: 'Helpful reminders to get ready and feel confident before exam day.',
    tone: 'academic',
  },
]

const HomePage = () => {
  return (
    <>
      <Header />

      <main className="kt-home">
        <HeroCarousel />

        <section
          className="kt-home-section kt-home-programmes"
          id="what-we-do"
          aria-labelledby="programmes-heading"
        >
          <div className="kt-home-container">
            <p className="kt-home-eyebrow">Technology education by Kids Tech Global</p>
            <h2 className="kt-home-section__title" id="programmes-heading">
              Practical ICT skills for the next generation
            </h2>
            <p className="kt-home-section__intro">
              We bring technology learning to schools and learners through practical
              programmes that build digital confidence, creativity and problem-solving skills.
            </p>

            <div className="kt-programme-grid">
              {ictProgrammes.map((programme) => (
                <article className="kt-programme-card" key={programme.number}>
                  <span className={`kt-programme-card__number kt-programme-card__number--${programme.tone}`}>
                    {programme.number}
                  </span>
                  <h3>{programme.title}</h3>
                  <p>{programme.description}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section
          className="kt-home-section kt-home-platform"
          id="platform"
          aria-labelledby="platform-heading"
        >
          <div className="kt-home-container">
            <p className="kt-home-eyebrow">The Kids Tech Global digital platform</p>
            <h2 className="kt-home-section__title" id="platform-heading">
              Connected tools for schools, teachers and learners
            </h2>
            <p className="kt-home-section__intro">
              Alongside our ICT education programmes, our multi-school platform brings
              school administration, digital learning, computer-based testing and educational
              resources into one connected system.
            </p>

            <div className="kt-service-grid">
              {platformServices.map((service) => (
                <article className="kt-service-card" key={service.letter}>
                  <span
                    className={`kt-service-card__icon kt-tone-${service.tone}`}
                    aria-hidden="true"
                  >
                    {service.letter}
                  </span>
                  <h3>{service.title}</h3>
                  <p>{service.description}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section
          className="kt-home-section kt-home-portal"
          id="portal"
          aria-labelledby="portal-heading"
        >
          <div className="kt-home-container">
            <div className="kt-home-section__heading-row">
              <div>
                <p className="kt-home-eyebrow">Educational portal</p>
                <h2 className="kt-home-section__title" id="portal-heading">
                  Latest from the portal
                </h2>
              </div>
              <Link className="kt-home-button kt-home-button--light" to="/explore-resources">
                Explore resources
              </Link>
            </div>
            <div className="kt-portal-grid" id="portal-updates">
              {portalUpdates.map((update) => (
                <article className="kt-portal-card" key={update.category}>
                  <div
                    className={`kt-portal-card__art kt-portal-card__art--${update.tone}`}
                    aria-hidden="true"
                  >
                    <span>{update.category}</span>
                  </div>
                  <span className={`kt-portal-card__tag kt-portal-card__tag--${update.tone}`}>
                    {update.category}
                  </span>
                  <h3>{update.title}</h3>
                  <p>{update.description}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section
          className="kt-home-register"
          id="register-school"
          aria-labelledby="register-heading"
        >
          <div className="kt-home-container kt-home-register__inner">
            <div>
              <h2 id="register-heading">Bring practical technology learning to your school.</h2>
              <p>
                Talk with Kids Tech Global about our ICT programmes or access your school
                learning account.
              </p>
            </div>
            <div className="kt-home-register__actions">
              <Link className="kt-home-button kt-home-button--yellow" to="/login">
                Log in
              </Link>
              <a
                className="kt-home-button kt-home-button--white"
                href="mailto:hello@kidstechglobal.org?subject=Register%20your%20school"
              >
                Register your school
              </a>
              <a
                className="kt-home-button kt-home-button--contact"
                href="tel:+2348000000000"
                aria-label="Call Kids Tech Global at the temporary placeholder number"
              >
                Contact Kids Tech Global
              </a>
            </div>
          </div>
        </section>
      </main>

      <Footer />
    </>
  )
}

export default HomePage
