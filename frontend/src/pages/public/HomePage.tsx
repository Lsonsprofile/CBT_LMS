import Header from '../../components/Header'
import Footer from '../../components/Footer'
import HeroCarousel from '../../components/HeroCarousel'
import './HomePage.css'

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

        <section className="kt-home-section kt-home-services" id="what-we-do" aria-labelledby="services-heading">
          <div className="kt-home-container">
            <p className="kt-home-eyebrow">What the platform covers</p>
            <h2 className="kt-home-section__title" id="services-heading">Four services, one sign-in</h2>
            <div className="kt-service-grid">
              <article className="kt-service-card">
                <span className="kt-service-card__icon kt-tone-green" aria-hidden="true">S</span>
                <h3>School management</h3>
                <p>Students, teachers, classes, subjects, sessions and staff for each school.</p>
              </article>
              <article className="kt-service-card">
                <span className="kt-service-card__icon kt-tone-blue" aria-hidden="true">L</span>
                <h3>Learning</h3>
                <p>Courses, lessons, assignments and progress tracking for every class.</p>
              </article>
              <article className="kt-service-card">
                <span className="kt-service-card__icon kt-tone-gold" aria-hidden="true">E</span>
                <h3>Computer-based exams</h3>
                <p>Question banks, scheduled exams, a timed exam screen and instant results.</p>
              </article>
              <article className="kt-service-card">
                <span className="kt-service-card__icon kt-tone-purple" aria-hidden="true">P</span>
                <h3>Educational portal</h3>
                <p>Articles, study resources, scholarships and announcements anyone can read.</p>
              </article>
            </div>
          </div>
        </section>

        <section className="kt-home-section kt-home-portal" id="portal" aria-labelledby="portal-heading">
          <div className="kt-home-container">
            <div className="kt-home-section__heading-row">
              <div>
                <p className="kt-home-eyebrow">Educational portal</p>
                <h2 className="kt-home-section__title" id="portal-heading">Latest from the portal</h2>
              </div>
              <a className="kt-home-button kt-home-button--light" href="#portal-updates">Open the portal</a>
            </div>
            <div className="kt-portal-grid" id="portal-updates">
              {portalUpdates.map((update) => (
                <article className="kt-portal-card" key={update.category}>
                  <div className={`kt-portal-card__art kt-portal-card__art--${update.tone}`} aria-hidden="true">
                    <span>{update.category}</span>
                  </div>
                  <span className={`kt-portal-card__tag kt-portal-card__tag--${update.tone}`}>{update.category}</span>
                  <h3>{update.title}</h3>
                  <p>{update.description}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="kt-home-register" id="register-school" aria-labelledby="register-heading">
          <div className="kt-home-container kt-home-register__inner">
            <div>
              <h2 id="register-heading">Already part of a school on Kids Tech Global?</h2>
              <p>Sign in with your school account to access your classes, lessons and exams.</p>
            </div>
            <div className="kt-home-register__actions">
              <a className="kt-home-button kt-home-button--yellow" href="#login" id="login">Log in</a>
              <a className="kt-home-button kt-home-button--white" href="mailto:hello@kidstechglobal.org?subject=Register%20your%20school">
                Register your school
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
