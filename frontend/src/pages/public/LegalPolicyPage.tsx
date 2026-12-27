import { Link, Navigate, useParams } from 'react-router-dom'
import './LegalPolicyPage.css'

const EFFECTIVE_DATE = '26 December 2026'
const VERSION = '2026-12-26'

type PolicyKey = 'terms' | 'privacy' | 'acceptable-use'

const policies: Record<PolicyKey, { title: string; introduction: string }> = {
  terms: {
    title: 'Terms & Conditions',
    introduction: 'These Terms & Conditions govern access to and use of the Kids Tech Global website, learning services and computer-based testing platform.',
  },
  privacy: {
    title: 'Privacy Policy',
    introduction: 'This Privacy Policy explains how Kids Tech Global collects, uses, stores and protects personal information when people use our website and digital learning services.',
  },
  'acceptable-use': {
    title: 'Acceptable Use Policy',
    introduction: 'This policy sets the standards of responsible, lawful and respectful behaviour expected from everyone using Kids Tech Global services.',
  },
}

const LegalPolicyPage = () => {
  const { document } = useParams<{ document: string }>()
  if (!document || !Object.hasOwn(policies, document)) return <Navigate to="/" replace />
  const policy = policies[document as PolicyKey]

  return (
    <main className="legal-page">
      <header className="legal-header">
        <Link to="/" className="legal-brand" aria-label="Kids Tech Global home">
          <span className="legal-brand__mark">KT</span>
          <span><strong>Kids Tech Global</strong><small>Policies &amp; legal information</small></span>
        </Link>
        <Link className="legal-home-link" to="/">Back to website</Link>
      </header>

      <div className="legal-layout">
        <aside className="legal-sidebar" aria-label="Legal documents">
          <p className="legal-sidebar__eyebrow">LEGAL CENTRE</p>
          <Link className={document === 'terms' ? 'is-active' : ''} to="/legal/terms">Terms &amp; Conditions</Link>
          <Link className={document === 'privacy' ? 'is-active' : ''} to="/legal/privacy">Privacy Policy</Link>
          <Link className={document === 'acceptable-use' ? 'is-active' : ''} to="/legal/acceptable-use">Acceptable Use Policy</Link>
        </aside>

        <article className="legal-document">
          <div className="legal-document__eyebrow">KIDS TECH GLOBAL · OFFICIAL POLICY</div>
          <h1>{policy.title}</h1>
          <p className="legal-document__intro">{policy.introduction}</p>
          <div className="legal-document__meta">
            <span>Effective date: {EFFECTIVE_DATE}</span>
            <span>Document version: {VERSION}</span>
          </div>

          {document === 'terms' && <TermsContent />}
          {document === 'privacy' && <PrivacyContent />}
          {document === 'acceptable-use' && <AcceptableUseContent />}

          <div className="legal-document__notice">
            <strong>Questions about this document?</strong>
            <p>Contact Kids Tech Global through the contact details published on our website. These documents are provided for platform governance and transparency and should be reviewed by qualified legal counsel for advice on their application to a particular organisation or jurisdiction.</p>
          </div>
          <nav className="legal-document__related" aria-label="Related policies">
            <span>Related documents</span>
            <Link to="/legal/terms">Terms &amp; Conditions</Link>
            <Link to="/legal/privacy">Privacy Policy</Link>
            <Link to="/legal/acceptable-use">Acceptable Use Policy</Link>
          </nav>
        </article>
      </div>
      <footer className="legal-footer">© {new Date().getFullYear()} Kids Tech Global. All rights reserved.</footer>
    </main>
  )
}

const TermsContent = () => (
  <div className="legal-content">
    <section><h2>1. About these terms</h2><p>“Kids Tech Global”, “we”, “us” and “our” refer to the organisation operating the Kids Tech Global digital platform. “You” means a person or organisation accessing or using the services. By accessing the platform, creating an account or using a service, you agree to these Terms and the related Privacy and Acceptable Use Policies.</p></section>
    <section><h2>2. Platform services</h2><p>The platform supports digital learning, school administration, educational resources and computer-based assessments. Features may vary by account role, school configuration, subscription or authorisation. We may add, modify, suspend or discontinue features where reasonably necessary for security, maintenance, legal compliance or service improvement.</p></section>
    <section><h2>3. Accounts and eligibility</h2><p>You must provide accurate information and keep your account credentials confidential. You are responsible for activity carried out through your account and must notify the relevant school administrator or Kids Tech Global if you suspect unauthorised access. Students may use the platform under the supervision and authorisation arrangements established by their school, parent or guardian.</p><p>School Administrator applications are subject to review and approval by Kids Tech Global. Submitting an application does not establish a school, grant administrative privileges or guarantee approval. Access to school information and administrative functions is limited to the school and permissions assigned to an approved account.</p></section>
    <section><h2>4. Schools, administrators and educational records</h2><p>Schools and authorised administrators are responsible for ensuring that they have an appropriate basis and authority to submit learner information and manage accounts. Administrators must use their access only for legitimate school purposes and within the permissions assigned to them. Users must not attempt to access another school’s records or restricted functions.</p></section>
    <section><h2>5. Assessments and learning content</h2><p>Assessment schedules, eligibility, time limits, permitted materials and examination rules may be set by the relevant school or authorised examination administrator. Users must follow the instructions displayed for each assessment. Results and learning records are educational information and should be interpreted in their relevant school context.</p></section>
    <section><h2>6. Intellectual property</h2><p>Unless stated otherwise, the platform software, branding, design and materials supplied by Kids Tech Global are owned by or licensed to Kids Tech Global and are protected by applicable intellectual property laws. You may use them only as permitted for the intended educational or administrative purpose. You retain rights in materials you lawfully upload, while granting the permissions reasonably needed to host and display those materials within the services.</p></section>
    <section><h2>7. Security and prohibited conduct</h2><p>You must not misuse the services, interfere with their operation, circumvent security controls, introduce malicious code, scrape restricted information or attempt to gain unauthorised access. Further rules are set out in the <Link to="/legal/acceptable-use">Acceptable Use Policy</Link>.</p></section>
    <section><h2>8. Availability and third-party services</h2><p>We take reasonable steps to maintain service availability and protect platform integrity, but uninterrupted or error-free operation cannot be guaranteed. Some features may depend on third-party services, including identity providers or hosting infrastructure, which may be subject to their own terms and availability.</p></section>
    <section><h2>9. Suspension and termination</h2><p>We or an authorised school may restrict, suspend or terminate access where reasonably necessary to protect users, enforce these terms, respond to suspected misuse, comply with law or manage an account or school relationship. Where appropriate, we will provide information about the reason and any available review process.</p></section>
    <section><h2>10. Disclaimers and limitation</h2><p>The services are provided for educational and administrative purposes. To the extent permitted by applicable law, Kids Tech Global does not warrant that the platform will always be uninterrupted, error-free or suitable for every particular purpose. Nothing in these terms excludes a right or liability that cannot lawfully be excluded.</p></section>
    <section><h2>11. Changes to these terms</h2><p>We may update these terms as the platform, our practices or legal requirements change. The current version and effective date will be published on this page. Where a material change requires renewed agreement, we will request acceptance before the affected account continues with the relevant activity.</p></section>
    <section><h2>12. Governing law and contact</h2><p>These terms are governed by applicable laws and regulations. Any dispute will be handled by a court or other competent forum with jurisdiction, subject to mandatory consumer or data-protection rights. Please use the contact details published on the Kids Tech Global website for questions about these terms.</p></section>
  </div>
)

const PrivacyContent = () => (
  <div className="legal-content">
    <section><h2>1. Who this policy applies to</h2><p>This policy applies to visitors, students, teachers, school administrators and other authorised users of Kids Tech Global websites and digital services. It should be read with the Terms &amp; Conditions and Acceptable Use Policy.</p></section>
    <section><h2>2. Information we may collect</h2><ul><li><strong>Identity and contact information:</strong> names, email address, telephone number and information supplied in an account or application.</li><li><strong>School and role information:</strong> school association, role, assigned permissions and account status.</li><li><strong>Learning and assessment information:</strong> course activity, submissions, examination responses, scores and results where those features are used.</li><li><strong>Authentication and security information:</strong> Google account identity details where Google sign-in is used, password hashes, session and device-security records, and relevant technical logs.</li><li><strong>Communications:</strong> information you provide when contacting support or submitting a request.</li></ul></section>
    <section><h2>3. How information is used</h2><p>We use information to create and administer accounts, verify identity, provide learning and assessment services, associate users with authorised schools, protect accounts and platform security, respond to requests, maintain service quality and meet applicable legal obligations. We do not ask users to provide their Google password; Google authentication is handled through Google's sign-in process.</p></section>
    <section><h2>4. Legal basis and children’s information</h2><p>Where data-protection law requires a legal basis, processing may rely on consent, contractual necessity, legitimate interests, legal obligations or another basis recognised by applicable law. Schools, parents and guardians should ensure they have the necessary authority and permissions before submitting information about learners, particularly children. We aim to handle learner information with appropriate care and access restrictions.</p></section>
    <section><h2>5. Sharing and disclosure</h2><p>Information may be made available to the school and authorised personnel responsible for the relevant learner or account, and to service providers where needed to operate, secure or support the platform. We may also disclose information where required by law or necessary to protect users, rights or platform security. We do not describe this as a sale of personal information.</p></section>
    <section><h2>6. Storage, security and retention</h2><p>We use technical and organisational safeguards designed to protect information against unauthorised access, loss, alteration or disclosure. No online system can be guaranteed completely secure. Information is retained for as long as reasonably necessary for the purposes described in this policy, account administration, educational recordkeeping, dispute resolution and legal obligations, after which it may be deleted or securely de-identified in accordance with applicable requirements.</p></section>
    <section><h2>7. International processing</h2><p>Some infrastructure or service providers may process information in locations outside your country. Where cross-border processing occurs, we will take steps required by applicable data-protection law to provide appropriate safeguards.</p></section>
    <section><h2>8. Your privacy rights</h2><p>Depending on applicable law, you may have rights to request access to, correction of, deletion of or restriction of certain personal information, to object to certain processing, or to withdraw consent where consent is the basis. Requests may be subject to identity verification, legal exceptions and school-record obligations. In Nigeria, relevant rights and obligations may arise under the Nigeria Data Protection Act 2023 and applicable regulations.</p></section>
    <section id="cookies"><h2>9. Cookies and technical data</h2><p>Kids Tech Global uses strictly necessary browser storage and similar technologies where required for authentication, security and core platform functionality. These technologies are needed to provide the service and cannot be disabled through the cookie preference controls.</p><p>Where optional analytics or marketing cookies or similar technologies are made available, they will be used only in accordance with your choices. You can accept all optional categories, reject optional categories, or choose them individually through Cookie Settings. You can reopen Cookie Settings using the control displayed on the website. Your preference is stored in your browser so that we can remember your choice.</p><p>Blocking essential browser storage through your browser settings may prevent parts of the platform from working. For more information about your privacy rights, see the applicable sections of this policy.</p></section>
    <section><h2>10. Updates and contact</h2><p>We may revise this policy when our services or legal obligations change. The current version and effective date appear above. For privacy requests or questions, contact Kids Tech Global using the contact details published on our website.</p></section>
  </div>
)

const AcceptableUseContent = () => (
  <div className="legal-content">
    <section><h2>1. Purpose and scope</h2><p>This policy applies to all people and organisations using Kids Tech Global websites, accounts, learning tools, school administration features and computer-based testing services. It supports a safe, fair and reliable educational environment.</p></section>
    <section><h2>2. Account responsibility</h2><ul><li>Use only the account assigned or authorised for you.</li><li>Keep passwords, verification codes, PINs and session access confidential.</li><li>Do not share accounts or impersonate another person.</li><li>Provide accurate information and promptly report suspected account compromise.</li></ul></section>
    <section><h2>3. Respectful and lawful behaviour</h2><p>Users must communicate respectfully and must not bully, harass, threaten, discriminate against, exploit or intimidate others. Do not upload unlawful, abusive, defamatory, deceptive or infringing material, or content that exposes another person’s private information without proper authority.</p></section>
    <section><h2>4. Academic and examination integrity</h2><p>Students must follow the instructions and rules for each assessment. Unless expressly permitted, users must not obtain unauthorised assistance, share examination questions or answers, impersonate a candidate, interfere with another candidate’s attempt, or manipulate assessment records or results. Teachers and administrators must protect question banks, examination materials and learner results from unauthorised disclosure.</p></section>
    <section><h2>5. System and data security</h2><ul><li>Do not attempt to bypass authentication, role permissions, school boundaries or other access controls.</li><li>Do not probe, scan, disrupt or overload systems without written authorisation.</li><li>Do not introduce malware, phishing content, harmful scripts or unauthorised automation.</li><li>Do not access, copy, alter, disclose or delete records unless your role expressly permits it.</li><li>Do not reverse engineer or interfere with platform security except where applicable law expressly permits it.</li></ul></section>
    <section><h2>6. Content and intellectual property</h2><p>Upload only content you own or are authorised to use. Do not distribute copyrighted materials, personal data, photographs or recordings without the permissions required by law and school policy. Content must not compromise the safety or privacy of learners.</p></section>
    <section><h2>7. School administrator responsibilities</h2><p>Administrators must use assigned privileges only for legitimate school operations, apply appropriate care when handling student and staff records, protect examination integrity and promptly report suspected misuse or security incidents. Administrative access must not be used to view or manage information outside the assigned school or permission scope.</p></section>
    <section><h2>8. Reporting and enforcement</h2><p>Report suspected security weaknesses, harmful content, privacy incidents or examination misconduct through the contact details published on the Kids Tech Global website. We may investigate reports and take proportionate action, including removing content, restricting access, suspending accounts or referring matters to a school or relevant authority where appropriate.</p></section>
    <section><h2>9. Policy updates</h2><p>This policy may be updated to address new services, risks or legal requirements. The version and effective date displayed above identify the current published policy.</p></section>
  </div>
)

export default LegalPolicyPage
