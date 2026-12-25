import { Link } from 'react-router-dom'
import Header from '../../components/Header'
import Footer from '../../components/Footer'
import './AboutKidsTechGlobalPage.css'

const programmes = [
  {
    number: '01',
    title: 'Mobile ICT Program',
    description:
      'Practical technology education delivered closer to learners. The mobile programme helps schools bring hands-on digital learning into their learning environment.',
    detail: 'Mobile, practical and school-focused',
  },
  {
    number: '02',
    title: 'Coding & Graphics Design',
    description:
      'Learners develop computational thinking and visual creativity by exploring code, digital tools and graphic design projects.',
    detail: 'Creative thinking and digital skills',
  },
  {
    number: '03',
    title: 'Scratch Programming',
    description:
      'An accessible introduction to programming through visual, block-based coding. Learners can explore logic, sequencing and interactive projects.',
    detail: 'A practical introduction to coding',
  },
  {
    number: '04',
    title: 'AI & Automation',
    description:
      'An introduction to artificial intelligence and automation, helping learners understand emerging technologies and how they can be applied.',
    detail: 'Exploring emerging technologies',
  },
]

const platformFeatures = [
  {
    number: '01',
    title: 'School management',
    description:
      'A connected place for school administration, including student and teacher records, classes, subjects and academic sessions.',
    items: ['Student records', 'Teacher records', 'Classes and subjects', 'Academic sessions'],
  },
  {
    number: '02',
    title: 'Learning management',
    description:
      'Tools to organise digital learning activities and make learning materials easier to manage and access.',
    items: ['Courses and lessons', 'Learning resources', 'Student progress'],
  },
  {
    number: '03',
    title: 'Computer-based testing',
    description:
      'A digital assessment environment for setting examinations, managing timed tests and reviewing submitted work.',
    items: ['Online examinations', 'Timed assessments', 'Answer submission', 'Results'],
  },
  {
    number: '04',
    title: 'Educational portal',
    description:
      'An information and resource space for learners to discover useful educational content and updates.',
    items: ['Study resources', 'Scholarship information', 'Educational articles', 'Announcements'],
  },
]

const AboutKidsTechGlobalPage = () => (
  <>
    <Header />

    <main className="kt-about">
      <section className="kt-about-hero" aria-labelledby="kt-about-title">
        <div className="kt-about-hero__grid" aria-hidden="true" />
        <div className="kt-about-container kt-about-hero__inner">
          <p className="kt-about-eyebrow">KIDSTECHGLOBAL · ABOUT US</p>
          <h1 id="kt-about-title">
            Technology education for <em>schools, homes</em> and connected learning.
          </h1>
          <p className="kt-about-hero__intro">
            Kids Tech Global brings practical ICT programmes and connected digital
            learning tools together to support schools, teachers and learners.
          </p>
          <div className="kt-about-hero__actions">
            <a className="kt-about-button kt-about-button--gold" href="#programmes">
              Explore our programmes
              <span aria-hidden="true">↗</span>
            </a>
            <a className="kt-about-button kt-about-button--outline" href="#platform">
              Discover the platform
            </a>
          </div>
          <div className="kt-about-hero__foot">
            <span>Practical ICT education</span>
            <span>Digital learning</span>
            <span>School-focused technology</span>
          </div>
        </div>
      </section>

      <section className="kt-about-intro kt-about-section" id="what-we-do">
        <div className="kt-about-container kt-about-intro__layout">
          <div>
            <p className="kt-about-eyebrow kt-about-eyebrow--green">WHAT WE DO</p>
            <h2>Building digital confidence through practical learning.</h2>
          </div>
          <div className="kt-about-intro__copy">
            <p>
              Technology is an important part of how people learn, create and solve
              problems. Kids Tech Global focuses on making technology education more
              accessible through practical programmes and connected learning experiences.
            </p>
            <p>
              Our work brings together hands-on ICT education and a digital platform
              designed to support the everyday learning and administration needs of schools.
            </p>
          </div>
        </div>
      </section>

      <section className="kt-about-programmes kt-about-section" id="programmes">
        <div className="kt-about-container">
          <div className="kt-about-section-heading">
            <div>
              <p className="kt-about-eyebrow kt-about-eyebrow--green">OUR PROGRAMMES</p>
              <h2>Technology skills learners can explore and practise.</h2>
            </div>
            <p>
              Our programme areas introduce learners to digital tools, creative
              technology and the skills needed to participate in a changing world.
            </p>
          </div>

          <div className="kt-about-programme-grid">
            {programmes.map((programme) => (
              <article className="kt-about-programme-card" key={programme.number}>
                <span className="kt-about-card-number">{programme.number}</span>
                <h3>{programme.title}</h3>
                <p>{programme.description}</p>
                <span className="kt-about-card-detail">{programme.detail}</span>
              </article>
            ))}
          </div>

          <div className="kt-about-school-visits">
            <div className="kt-about-school-visits__mark" aria-hidden="true">100</div>
            <div>
              <p className="kt-about-eyebrow">SCHOOL VISITS</p>
              <h3>Hands-on learning brought into schools.</h3>
              <p>
                Our school visit programme is designed around a laptop-based learning
                experience, with a 100-laptop school visit format highlighted in our
                programme offering.
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="kt-about-platform kt-about-section" id="platform">
        <div className="kt-about-container">
          <div className="kt-about-section-heading kt-about-section-heading--light">
            <div>
              <p className="kt-about-eyebrow">THE DIGITAL PLATFORM</p>
              <h2>One connected platform for school operations and learning.</h2>
            </div>
            <p>
              The Kids Tech Global platform brings key school, learning and assessment
              activities into one connected digital environment.
            </p>
          </div>

          <div className="kt-about-feature-grid">
            {platformFeatures.map((feature) => (
              <article className="kt-about-feature-card" key={feature.number}>
                <span className="kt-about-feature-card__number">{feature.number}</span>
                <h3>{feature.title}</h3>
                <p>{feature.description}</p>
                <ul>
                  {feature.items.map((item) => <li key={item}>{item}</li>)}
                </ul>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="kt-about-audience kt-about-section">
        <div className="kt-about-container kt-about-audience__layout">
          <div>
            <p className="kt-about-eyebrow kt-about-eyebrow--green">WHO WE SUPPORT</p>
            <h2>Designed around connected learning communities.</h2>
          </div>
          <div className="kt-about-audience__cards">
            <article>
              <span>01</span>
              <h3>Schools</h3>
              <p>Technology programmes and digital tools that support school learning and administration.</p>
            </article>
            <article>
              <span>02</span>
              <h3>Teachers</h3>
              <p>Connected learning and assessment tools that support teaching activities.</p>
            </article>
            <article>
              <span>03</span>
              <h3>Learners & homes</h3>
              <p>Access to practical technology learning and educational resources.</p>
            </article>
          </div>
        </div>
      </section>

      <section className="kt-about-contact" id="contact-kidstech">
        <div className="kt-about-container kt-about-contact__inner">
          <div>
            <p className="kt-about-eyebrow">LET’S CONNECT</p>
            <h2>Bring technology learning closer to your community.</h2>
            <p>
              Contact Kids Tech Global for school partnerships, programme enquiries
              and general information.
            </p>
          </div>
          <div className="kt-about-contact__details">
            <a href="mailto:hello@kidstechglobal.org">hello@kidstechglobal.org</a>
            <span>Lagos, Nigeria</span>
            <a className="kt-about-button kt-about-button--gold" href="mailto:hello@kidstechglobal.org?subject=Kids%20Tech%20Global%20Enquiry">
              Contact the team <span aria-hidden="true">↗</span>
            </a>
            <Link className="kt-about-back" to="/">Return to homepage</Link>
          </div>
        </div>
      </section>
    </main>

    <Footer />
  </>
)

export default AboutKidsTechGlobalPage
