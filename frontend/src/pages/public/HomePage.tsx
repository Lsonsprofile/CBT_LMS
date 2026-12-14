import Header from '../../components/Header'
import Footer from '../../components/Footer'
import HeroCarousel from '../../components/HeroCarousel'
import './HomePage.css'

const schoolNames = [
  { initials: 'GA', name: 'Greenfield Academy', level: 'Secondary · Years 7–12', tone: 'green' },
  { initials: 'HH', name: 'Harbour Heights College', level: 'College · Years 7–13', tone: 'blue' },
  { initials: 'SA', name: "St. Anselm's School", level: 'Primary and secondary', tone: 'gold' },
  { initials: 'RB', name: 'Riverbend Secondary', level: 'Secondary · Years 7–12', tone: 'purple' },
  { initials: 'MP', name: 'Maple Park Primary', level: 'Primary · Years 1–6', tone: 'green' },
  { initials: 'CV', name: 'Cedar Vale Institute', level: 'Sixth form and vocational', tone: 'orange' },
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

        <section className="kt-home-section kt-home-workspaces" id="about" aria-labelledby="workspaces-heading">
          <div className="kt-home-container kt-home-split">
            <div className="kt-home-split__copy">
              <p className="kt-home-eyebrow">One login, four workspaces</p>
              <h2 className="kt-home-section__title" id="workspaces-heading">
                Everyone starts at the same sign-in page.
              </h2>
              <p>
                Students, teachers and school teams use one account. After sign-in,
                each person sees the classes, learning tools and school information
                relevant to their role.
              </p>
              <a className="kt-home-button kt-home-button--green" href="#login">Go to login</a>
            </div>

            <div className="kt-role-list" aria-label="Account workspaces">
              <article className="kt-role-row">
                <span className="kt-role-avatar">St</span>
                <div><h3>Students</h3><p>Classes, courses, assignments, exams and results</p></div>
                <span className="kt-role-tag">/student</span>
              </article>
              <article className="kt-role-row">
                <span className="kt-role-avatar">Te</span>
                <div><h3>Teachers</h3><p>Courses, lessons, question bank and grading</p></div>
                <span className="kt-role-tag">/teacher</span>
              </article>
              <article className="kt-role-row">
                <span className="kt-role-avatar">Sc</span>
                <div><h3>School administrators</h3><p>People, classes, sessions and reports</p></div>
                <span className="kt-role-tag">/school</span>
              </article>
              <article className="kt-role-row">
                <span className="kt-role-avatar kt-role-avatar--gold">Pl</span>
                <div><h3>Platform administrators</h3><p>Schools, subscriptions, analytics and support</p></div>
                <span className="kt-role-tag">/admin</span>
              </article>
            </div>
          </div>
        </section>

        <section className="kt-home-section kt-home-schools" id="schools" aria-labelledby="schools-heading">
          <div className="kt-home-container">
            <div className="kt-home-section__heading-row">
              <div>
                <p className="kt-home-eyebrow">Participating schools</p>
                <h2 className="kt-home-section__title" id="schools-heading">Schools on the platform</h2>
              </div>
              <a className="kt-home-button kt-home-button--light" href="#register-school">Register your school</a>
            </div>
            <div className="kt-school-grid">
              {schoolNames.map((school) => (
                <article className="kt-school-card" key={school.initials}>
                  <span className={`kt-school-card__mark kt-tone-${school.tone}`} aria-hidden="true">{school.initials}</span>
                  <div><h3>{school.name}</h3><p>{school.level}</p></div>
                </article>
              ))}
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
