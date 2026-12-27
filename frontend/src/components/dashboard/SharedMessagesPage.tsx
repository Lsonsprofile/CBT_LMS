import './SharedMessagesPage.css'

type SharedMessagesPageProps = {
  role: string
}

const SharedMessagesPage = ({ role }: SharedMessagesPageProps) => (
  <section className="ktg-messages" aria-labelledby="ktg-messages-title">
    <header className="ktg-messages__heading">
      <div>
        <p className="ktg-messages__eyebrow">COMMUNICATION</p>
        <h1 id="ktg-messages-title">Messages</h1>
        <p>Messages and conversations for your {role.toLowerCase()} account.</p>
      </div>
      <span className="ktg-messages__role">{role}</span>
    </header>

    <div className="ktg-messages__workspace">
      <aside className="ktg-messages__sidebar" aria-label="Message folders">
        <div className="ktg-messages__folder is-active"><span aria-hidden="true">✉</span><span>Inbox</span><strong>0</strong></div>
        <div className="ktg-messages__folder"><span aria-hidden="true">↗</span><span>Sent</span></div>
        <div className="ktg-messages__folder"><span aria-hidden="true">☆</span><span>Starred</span></div>
        <div className="ktg-messages__folder"><span aria-hidden="true">▤</span><span>Archived</span></div>
      </aside>

      <div className="ktg-messages__empty" role="status">
        <span className="ktg-messages__empty-icon" aria-hidden="true">✉</span>
        <h2>Messaging is not connected yet</h2>
        <p>Your inbox will appear here after the secure messaging service is implemented. No sample or fabricated conversations are shown.</p>
        <span className="ktg-messages__status">Messaging service · Not connected</span>
      </div>
    </div>
  </section>
)

export default SharedMessagesPage
