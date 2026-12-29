import './SharedProfilePage.css'
import { formatDisplayName } from '../../utils/formatDisplayName'

export type SharedProfileField = {
  label: string
  value: string | null | undefined
}

type SharedProfilePageProps = {
  role: string
  name: string
  initials: string
  description: string
  fields: SharedProfileField[]
}

const SharedProfilePage = ({ role, name, initials, description, fields }: SharedProfilePageProps) => (
  <section className="ktg-profile" aria-labelledby="ktg-profile-title">
    <header className="ktg-profile__heading">
      <div>
        <p className="ktg-profile__eyebrow">ACCOUNT</p>
        <h1 id="ktg-profile-title">My Profile</h1>
        <p>Review the account information associated with your signed-in identity.</p>
      </div>
      <span className="ktg-profile__role">{role}</span>
    </header>

    <div className="ktg-profile__layout">
      <article className="ktg-profile__identity">
        <span className="ktg-profile__avatar" aria-hidden="true">{initials}</span>
        <h2>{formatDisplayName(name) || 'Account holder'}</h2>
        <p>{role}</p>
        <span className="ktg-profile__read-only">Verified account details</span>
      </article>

      <article className="ktg-profile__details">
        <div className="ktg-profile__details-heading">
          <div><h2>Personal information</h2><p>{description}</p></div>
          <span aria-hidden="true">◎</span>
        </div>
        <dl>
          {fields.map((field) => (
            <div key={field.label}>
              <dt>{field.label}</dt>
              <dd>{field.value?.trim() || 'Not provided'}</dd>
            </div>
          ))}
        </dl>
        <p className="ktg-profile__notice">This profile is read-only. Contact your school administrator or Kids Tech Global support to request a correction to account details.</p>
      </article>
    </div>
  </section>
)

export default SharedProfilePage
