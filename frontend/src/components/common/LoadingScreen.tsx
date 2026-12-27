import type { CSSProperties } from 'react'

type LoadingScreenProps = {
  message?: string
}

const LoadingScreen = ({ message = 'Loading KidsTech...' }: LoadingScreenProps) => (
  <main className="ktg-loading-screen" role="status" aria-live="polite" aria-label={message}>
    <style>{`
      .ktg-loading-screen {
        min-height: 100vh;
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 2rem;
        color: #f8fafc;
        background: radial-gradient(ellipse at top, #14294a 0%, #080f1f 68%);
      }
      .ktg-loading-card {
        width: min(100%, 360px);
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 1.15rem;
        padding: 2.25rem 2rem;
        border: 1px solid rgba(148, 163, 184, .16);
        border-radius: 1.25rem;
        background: rgba(16, 27, 48, .72);
        box-shadow: 0 24px 70px rgba(0, 0, 0, .24);
      }
      .ktg-loading-mark {
        position: relative;
        width: 54px;
        height: 54px;
        display: grid;
        place-items: center;
      }
      .ktg-loading-spinner {
        position: absolute;
        inset: 0;
        border: 4px solid rgba(74, 222, 128, .18);
        border-top-color: #4ade80;
        border-right-color: #38bdf8;
        border-radius: 50%;
        animation: ktg-loading-spin .85s linear infinite;
      }
      .ktg-loading-center {
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: #4ade80;
        box-shadow: 0 0 18px rgba(74, 222, 128, .55);
      }
      .ktg-loading-message {
        margin: 0;
        color: #e2e8f0;
        font-size: .95rem;
        font-weight: 600;
        text-align: center;
      }
      .ktg-loading-skeleton {
        width: 100%;
        display: grid;
        gap: .55rem;
        margin-top: .15rem;
      }
      .ktg-loading-line {
        height: 7px;
        border-radius: 999px;
        background: linear-gradient(90deg, rgba(148,163,184,.09) 25%, rgba(148,163,184,.22) 50%, rgba(148,163,184,.09) 75%);
        background-size: 200% 100%;
        animation: ktg-loading-shimmer 1.5s ease-in-out infinite;
      }
      .ktg-loading-line:first-child { width: 100%; }
      .ktg-loading-line:last-child { width: 64%; margin-inline: auto; }
      @keyframes ktg-loading-spin { to { transform: rotate(360deg); } }
      @keyframes ktg-loading-shimmer { to { background-position: -200% 0; } }
      @media (prefers-reduced-motion: reduce) {
        .ktg-loading-spinner, .ktg-loading-line { animation: none; }
      }
    `}</style>
    <section className="ktg-loading-card">
      <div className="ktg-loading-mark" aria-hidden="true">
        <span className="ktg-loading-spinner" />
        <span className="ktg-loading-center" />
      </div>
      <p className="ktg-loading-message">{message}</p>
      <div className="ktg-loading-skeleton" aria-hidden="true">
        <span className="ktg-loading-line" />
        <span className="ktg-loading-line" />
      </div>
    </section>
  </main>
)

export default LoadingScreen
