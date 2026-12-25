import { useCallback, useEffect, useRef, useState } from 'react'
import './HeroCarousel.css'

const SLIDE_MS = 6500
const SWIPE_THRESHOLD = 50

const SLIDES = [
  {
    id: 1,
    image:
      'https://images.unsplash.com/photo-1577896851231-70ef18881754?q=80&w=1600&auto=format&fit=crop',
    alt: 'Students collaborating in a modern classroom',
    badge: 'Practical ICT Education — Built for Every Learner',
    title: 'Learn technology.',
    highlight: 'Build skills for the future.',
    text:
      'Kids Tech Global brings practical ICT programmes to learners through school visits, mobile technology education, coding, creative design and emerging technologies.',
  },
  {
    id: 2,
    image:
      'https://images.unsplash.com/photo-1509062522246-3755977927d7?q=80&w=1600&auto=format&fit=crop',
    alt: 'Teacher guiding students through a digital lesson',
    badge: 'One Connected Education Platform',
    title: 'Every school.',
    highlight: 'One connected learning experience.',
    text:
      'Our multi-school platform connects school management, digital learning, computer-based testing and educational resources for schools, teachers and learners.',
  },
]

const HeroCarousel = () => {
  const [current, setCurrent] = useState(0)
  const [isPaused, setIsPaused] = useState(true)
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false)
  const touchStartX = useRef<number | null>(null)

  const goTo = useCallback((index: number) => {
    setCurrent(((index % SLIDES.length) + SLIDES.length) % SLIDES.length)
  }, [])

  const next = useCallback(() => {
    setCurrent((value) => (value + 1) % SLIDES.length)
  }, [])

  const prev = useCallback(() => {
    setCurrent((value) => (value - 1 + SLIDES.length) % SLIDES.length)
  }, [])

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    const updateMotionPreference = () => setPrefersReducedMotion(mediaQuery.matches)

    updateMotionPreference()
    mediaQuery.addEventListener('change', updateMotionPreference)

    return () => mediaQuery.removeEventListener('change', updateMotionPreference)
  }, [])

  useEffect(() => {
    if (prefersReducedMotion || isPaused) return

    const timer = window.setInterval(next, SLIDE_MS)
    return () => window.clearInterval(timer)
  }, [next, prefersReducedMotion, isPaused])

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement
    const isEditing =
      target.isContentEditable ||
      ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)

    if (isEditing) return

    if (event.key === 'ArrowRight') {
      event.preventDefault()
      next()
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      prev()
    }
  }

  const handleTouchStart = (event: React.TouchEvent<HTMLElement>) => {
    touchStartX.current = event.touches[0]?.clientX ?? null
  }

  const handleTouchEnd = (event: React.TouchEvent<HTMLElement>) => {
    if (touchStartX.current === null) return

    const dx = event.changedTouches[0]?.clientX - touchStartX.current

    if (dx <= -SWIPE_THRESHOLD) next()
    else if (dx >= SWIPE_THRESHOLD) prev()

    touchStartX.current = null
  }

  return (
    <section
      id="home"
      className={`hero-carousel${isPaused || prefersReducedMotion ? " paused" : ""}`}
      role="region"
      aria-roledescription="carousel"
      aria-label="Featured highlights"
      aria-live="off"
      onKeyDown={handleKeyDown}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      {SLIDES.map((slide, index) => (
        <div
          key={slide.id}
          className={`hero-slide${index === current ? ' active' : ''}`}
          role="group"
          aria-roledescription="slide"
          aria-label={`Slide ${index + 1} of ${SLIDES.length}`}
          aria-hidden={index !== current}
          inert={index !== current}
        >
          <img src={slide.image} alt={slide.alt} className="hero-slide__bg" />
          <div className="hero-slide__overlay" aria-hidden="true" />
          <div className="hero-slide__noise" aria-hidden="true" />

          <div className="hero-content">
            <div className="hero-text">
              <div className="hero-badge anim anim--badge">
                <span className="hero-badge__dot" aria-hidden="true" />
                {slide.badge}
              </div>

              <h1 className="hero-title anim anim--title">
                {slide.title}
                <span>{slide.highlight}</span>
              </h1>

              <p className="hero-subtitle anim anim--text">{slide.text}</p>

              <div className="hero-actions anim anim--actions">
                <a href="#what-we-do" className="btn btn-primary">
                  About KidsTech
                </a>

                <a href="#watch-video" className="btn btn-ghost hero-watch-video">
                  <svg
                    className="hero-watch-video__icon"
                    viewBox="0 0 24 24"
                    width="18"
                    height="18"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="9" />
                    <path d="m10 8 6 4-6 4z" fill="currentColor" stroke="none" />
                  </svg>
<span className="hero-watch-video__label">Watch Video</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      ))}

      <div className="hero-footer">
        <div className="hero-meta">
          <span className="hero-counter" aria-label={`Slide ${current + 1} of ${SLIDES.length}`}>
            <strong>{String(current + 1).padStart(2, '0')}</strong>
            {' / '}
            {String(SLIDES.length).padStart(2, '0')}
          </span>

          <div className="hero-progress" role="group" aria-label="Choose a featured slide">
            {SLIDES.map((slide, index) => (
              <button
                key={slide.id}
                type="button"
                aria-current={index === current ? 'true' : undefined}
                aria-label={`Show slide ${index + 1}`}
                className={`hero-progress__seg${index === current ? ' active' : ''}`}
                onClick={() => goTo(index)}
              >
                <span className="fill" aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>

        <div className="hero-nav">
          <button
            type="button"
            className="hero-nav__btn hero-nav__pause"
            aria-label={isPaused ? 'Play automatic slide rotation' : 'Pause automatic slide rotation'}
            aria-pressed={isPaused}
            onClick={() => setIsPaused((paused) => !paused)}
          >
            {isPaused ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M8 5v14l11-7z" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M7 5h4v14H7zM15 5h4v14h-4z" />
              </svg>
            )}
          </button>
          <button type="button" className="hero-nav__btn" aria-label="Previous slide" onClick={prev}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <button type="button" className="hero-nav__btn" aria-label="Next slide" onClick={next}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        </div>
      </div>
    </section>
  )
}

export default HeroCarousel
