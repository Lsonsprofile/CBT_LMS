import type { ReactNode } from 'react'

type DashboardWelcomeProps = {
  className?: string
  eyebrow?: ReactNode
  eyebrowClassName?: string
  title: ReactNode
  titleId?: string
  description: ReactNode
  aside?: ReactNode
  id?: string
}

const DashboardWelcome = ({
  className = '',
  eyebrow,
  eyebrowClassName = '',
  title,
  titleId,
  description,
  aside,
  id,
}: DashboardWelcomeProps) => (
  <section className={`ktg-dashboard-welcome ${className}`.trim()} id={id} aria-labelledby={titleId}>
    <div className="ktg-dashboard-welcome__copy">
      {eyebrow && <p className={`ktg-dashboard-welcome__eyebrow ${eyebrowClassName}`.trim()}>{eyebrow}</p>}
      <h1 id={titleId}>{title}</h1>
      <p>{description}</p>
    </div>
    {aside && <div className="ktg-dashboard-welcome__aside">{aside}</div>}
  </section>
)

export default DashboardWelcome
