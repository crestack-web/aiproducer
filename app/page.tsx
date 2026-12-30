import Link from "next/link";
import { RotatingHeadline } from "@/components/rotating-headline";
import { WelcomeCreateHook } from "@/components/welcome-create-hook";
import { WelcomeMusicRail } from "@/components/welcome-music-rail";
import { WelcomeProductDemo } from "@/components/welcome-product-demo";
import { WelcomeMotionSections } from "@/components/welcome-motion-sections";
import { WelcomeAnalytics } from "@/components/product-analytics";
import { TikTokProductLink, TikTokViewProduct } from "@/components/tiktok-conversions";

const START_HREF = "/auth?mode=signup&next=/onboarding";
const planHref = (plan: string) => `${START_HREF}&plan=${plan}`;

export default function WelcomePage() {
  return (
    <>
      <WelcomeAnalytics />
      <TikTokViewProduct contentId="ap_studio" contentName="AP Studio" />
      <style>{css}</style>
      <div className="ambient" aria-hidden />
      <div className="top-chrome">
        <a className="sale-banner" href="#pricing" data-analytics="announce_sale">
          <span className="sale-pill">Now live</span>
          <span className="sale-copy sale-copy-long">
            Finish a full song for <strong>$4.99</strong>, or save with packs from <strong>$25</strong>
          </span>
          <span className="sale-copy sale-copy-short">
            Songs from <strong>$4.99</strong> &middot; packs from <strong>$25</strong>
          </span>
          <span className="sale-cta" aria-hidden>See pricing &rarr;</span>
        </a>
        <header className="header">
          <div className="header-inner">
            <Link href="/" className="logo">
              <img
                src="/logo.svg"
                alt="AP Studio"
                width={28}
                height={28}
                className="logo-img"
              />
              AP Studio
            </Link>
            <nav className="nav desktop-nav" aria-label="Main navigation">
              <a href="#listen">Listen</a>
              <a href="#how">How it works</a>
              <a href="#compare">Compare</a>
              <a href="#pricing">Pricing</a>
              <a href="#faq">FAQ</a>
              <Link href="/auth?mode=login&next=/app" className="ghost">Log in</Link>
              <Link href={START_HREF} className="primary">Start creating</Link>
            </nav>
          </div>
        </header>
      </div>
      <div className="top-chrome-spacer" aria-hidden />

<div className="wrap">
<section className="hero">
          <h1>
            <RotatingHeadline />
            <br />
            <em>With your real voice.</em>
          </h1>
          <p className="trust">Your voice stays the lead · Preview before you unlock · Songs from $4.99</p>
          <WelcomeCreateHook />
        </section>

        <WelcomeProductDemo />

        <WelcomeMotionSections />

        <WelcomeMusicRail />

        <section className="section" id="how">
          <div className="section-head">
            <p className="section-kicker">How it works</p>
            <h2>Idea in. Song out. Five steps.</h2>
            <p>You sing. AP handles the rest.</p>
          </div>
          <div className="pipeline">
            {[
              ["1", "Get a beat", "Describe it, or upload your own.", "beat"],
              ["2", "Get the plan", "Verse, hook, bridge, mapped out.", "plan"],
              ["3", "Record in the Booth", "Lead, doubles, harmonies, ad-libs.", "mic"],
              ["4", "Shape it in the Console", "Your takes, stacked and balanced.", "stack"],
              ["5", "Produce & export", "Mixed, mastered, WAV or MP3.", "master"],
            ].map(([n, title, body, viz]) => (
              <div className="pipe-row" key={n} style={{ ["--i" as string]: Number(n) - 1 } as unknown as import("react").CSSProperties}>
                <div className={`pipe-num pipe-viz pv-${viz}`} aria-hidden="true">
                  <i /><i /><i /><i />
                </div>
                <div className="pipe-body">
                  <h3>{title}</h3>
                  <p>{body}</p>
                </div>
              </div>
            ))}
          </div>
          <div className="section-action">
            <Link href={START_HREF} className="primary">Start with your idea</Link>
            <span>All you need is a phone or computer mic.</span>
          </div>
        </section>

        <section className="section" id="difference">
          <div className="section-head">
            <p className="section-kicker">Why AP Studio</p>
            <h2>A finished song that still sounds like you</h2>
            <p>AI that produces <em>your</em> performance, not a robot one.</p>
          </div>
          <div className="outcome-grid">
            <article className="outcome-card">
              <span className="outcome-number">01</span>
              <h3>Your voice leads</h3>
              <p>You sing it. AP produces around it.</p>
            </article>
            <article className="outcome-card">
              <span className="outcome-number">02</span>
              <h3>You always know what’s next</h3>
              <p>A plan for every part. No blank timeline.</p>
            </article>
            <article className="outcome-card">
              <span className="outcome-number">03</span>
              <h3>You leave with a record</h3>
              <p>Mixed, mastered, ready to release.</p>
            </article>
          </div>
          <div className="inline-cta">
            <div>
              <strong>No music theory. No studio booking.</strong>
              <span>Bring your voice and an idea — AP Studio guides the rest.</span>
            </div>
            <Link href={START_HREF} className="primary">Start creating</Link>
          </div>
        </section>

        <section className="section" id="value">
          <div className="section-head">
            <p className="section-kicker">A clearer way to pay</p>
            <h2>One finished song. One clear price.</h2>
<p>No studio clock. No production learning curve.</p>
          </div>
          <div className="cost-compare">
            <div className="cost-card">
              <div className="cost-label">Traditional studio</div>
              <h3>One song, in a room</h3>
              <p>Typical independent session for a single — before mixing is even finished.</p>
              <div className="cost-total">$400–$1,200<span>+</span></div>
              <div className="cost-sub">Common range for one focused session + basic mix</div>
              <ul className="cost-list">
                <li>Studio time (2–4 hrs) <em>$150–$400+</em></li>
                <li>Engineer / producer <em>$100–$400</em></li>
                <li>Mix pass <em>$100–$300</em></li>
                <li>Mastering <em>$50–$150</em></li>
                <li className="dim">Travel, retakes, unused hours <em>often lost</em></li>
              </ul>
            </div>
            <div className="cost-card studio-app">
              <div className="cost-badge">Best place to start</div>
              <div className="cost-label">AP Studio</div>
              <h3>One finished song</h3>
              <p>Beat → plan → guided vocals → mix & master. Clear cost per release.</p>
              <div className="cost-total">From $4.99<span> / song</span></div>
              <div className="cost-sub">Session: $4.99/song · Artist: $2.50 · Band: ~$2.27 · Label: ~$2.08</div>
              <ul className="cost-list">
                <li>AI beat + structure plan <em>included</em></li>
                <li>Guided recording (unlimited takes) <em>included</em></li>
                <li>Pro mix & master <em>included</em></li>
                <li>WAV / MP3 export <em>included</em></li>
                <li>Record from home, any time <em>$0 room fee</em></li>
              </ul>
            </div>
          </div>
          <div className="cost-bars" aria-label="Typical cost of one finished single">
            <div className="cb-row">
              <span className="cb-name">Studio session</span>
              <span className="cb-track"><span className="cb-fill cb-studio" /></span>
              <span className="cb-val">$400–$1,200+</span>
            </div>
            <div className="cb-row cb-us">
              <span className="cb-name">AP Studio</span>
              <span className="cb-track"><span className="cb-fill cb-ap" /></span>
              <span className="cb-val">$4.99</span>
            </div>
            <p className="cb-note">In a studio you pay for the clock. Here you pay for the finished song.</p>
          </div>
          <div className="section-action">
            <Link href={START_HREF} className="primary">Make my song for $4.99</Link>
            <span>Record from home, whenever you’re ready.</span>
          </div>
        </section>

        <section className="section" id="compare">
          <div className="section-head">
            <p className="section-kicker">How we compare</p>
            <h2>The only one in the middle</h2>
            
            <p className="vs-intro">
              Suno sings for you. BandLab and Voloco leave you to produce it. AP Studio keeps your voice <em>and</em> produces the song.
            </p>
            <p className="vs-intro-m">
              Suno sings for you. AP Studio keeps your voice <em>and</em> produces the song.
            </p>
          </div>
          <div className="vs-wrap">
            <table className="vs-table">
              <thead>
                <tr>
                  <th scope="col">Competitor</th>
                  <th scope="col">What it does</th>
                  <th scope="col">Price (USD)</th>
                  <th scope="col">Uses your real voice?</th>
                  <th scope="col">Full song produced for you?</th>
                </tr>
              </thead>
              <tbody>
                  <tr>
                    <th scope="row">Suno</th>
                    <td>Generates whole songs, vocals included, from a prompt</td>
                    <td>Free; Pro $10/mo; Premier $30/mo; Platinum $120/mo</td>
                    <td><span className="vs-mark vs-partial" aria-hidden="true">~</span>Partly (“Voices” feature), but it’s mostly synthetic</td>
                    <td><span className="vs-mark vs-partial" aria-hidden="true">~</span>Yes, but it’s AI singing</td>
                  </tr>
                  <tr>
                    <th scope="row">Udio</th>
                    <td>Generates songs from a prompt</td>
                    <td>Free; $10/mo; $30/mo</td>
                    <td><span className="vs-mark vs-no" aria-hidden="true">✕</span>No</td>
                    <td><span className="vs-mark vs-partial" aria-hidden="true">~</span>Yes, but downloads are disabled on every plan since the UMG settlement</td>
                  </tr>
                  <tr>
                    <th scope="row">BandLab</th>
                    <td>Free DAW with AI helpers (SongStarter, AutoMix, Voice Cleaner, mastering)</td>
                    <td>Free; Pro $14.99/mo or $99 first year</td>
                    <td><span className="vs-mark vs-yes" aria-hidden="true">✓</span>Yes</td>
                    <td><span className="vs-mark vs-no" aria-hidden="true">✕</span>No. You produce it yourself</td>
                  </tr>
                  <tr>
                    <th scope="row">Voloco</th>
                    <td>Records vocals over beats with auto-tune, effects and one-tap mastering</td>
                    <td>About $9.99–$11.99/mo</td>
                    <td><span className="vs-mark vs-yes" aria-hidden="true">✓</span>Yes</td>
                    <td><span className="vs-mark vs-no" aria-hidden="true">✕</span>No. Effects, not production</td>
                  </tr>
                  <tr>
                    <th scope="row">LANDR</th>
                    <td>AI mastering plus distribution</td>
                    <td>$9.99 per track; $11–$40/mo</td>
                    <td><span className="vs-mark vs-yes" aria-hidden="true">✓</span>Yes (you upload a mix)</td>
                    <td><span className="vs-mark vs-no" aria-hidden="true">✕</span>No. Mastering only, you bring a finished mix</td>
                  </tr>
                  <tr>
                    <th scope="row">Moises</th>
                    <td>Stem separation and practice tools</td>
                    <td>Free; about $5.99/mo</td>
                    <td><span className="vs-mark vs-no" aria-hidden="true">✕</span>Not a recording tool</td>
                    <td><span className="vs-mark vs-no" aria-hidden="true">✕</span>No</td>
                  </tr>
                  <tr>
                    <th scope="row">A real studio</th>
                    <td>Room, engineer, mix, master</td>
                    <td>$400–$1,200+ per single</td>
                    <td><span className="vs-mark vs-yes" aria-hidden="true">✓</span>Yes</td>
                    <td><span className="vs-mark vs-partial" aria-hidden="true">~</span>Yes, but expensive</td>
                  </tr>
                  <tr className="vs-us">
                    <th scope="row">AP Studio</th>
                    <td>Beat, song plan, coached vocals, mix and master</td>
                    <td>From $4.99/song</td>
                    <td><span className="vs-mark vs-yes" aria-hidden="true">✓</span>Yes, your voice leads</td>
                    <td><span className="vs-mark vs-yes" aria-hidden="true">✓</span>Yes</td>
                  </tr>
              </tbody>
            </table>
          </div>
          <ul className="vs-mobile" aria-label="Competitor comparison, compact view">
            <li className="vs-m-row">
              <span className="vs-m-name">Suno</span>
              <span className="vs-m-price">Free; $10–$120/mo</span>
              <span className="vs-m-marks">
                <span className="vs-m-mark vs-partial">Your voice ~</span>
                <span className="vs-m-mark vs-partial">Full song ~</span>
              </span>
            </li>
            <li className="vs-m-row">
              <span className="vs-m-name">Udio</span>
              <span className="vs-m-price">Free; $10–$30/mo</span>
              <span className="vs-m-marks">
                <span className="vs-m-mark vs-no">Your voice ✕</span>
                <span className="vs-m-mark vs-partial">Full song ~</span>
              </span>
            </li>
            <li className="vs-m-row">
              <span className="vs-m-name">BandLab</span>
              <span className="vs-m-price">Free; Pro $14.99/mo</span>
              <span className="vs-m-marks">
                <span className="vs-m-mark vs-yes">Your voice ✓</span>
                <span className="vs-m-mark vs-no">Full song ✕</span>
              </span>
            </li>
            <li className="vs-m-row">
              <span className="vs-m-name">Voloco</span>
              <span className="vs-m-price">$9.99–$11.99/mo</span>
              <span className="vs-m-marks">
                <span className="vs-m-mark vs-yes">Your voice ✓</span>
                <span className="vs-m-mark vs-no">Full song ✕</span>
              </span>
            </li>
            <li className="vs-m-row">
              <span className="vs-m-name">LANDR</span>
              <span className="vs-m-price">$9.99/track; $11–$40/mo</span>
              <span className="vs-m-marks">
                <span className="vs-m-mark vs-yes">Your voice ✓</span>
                <span className="vs-m-mark vs-no">Full song ✕</span>
              </span>
            </li>
            <li className="vs-m-row">
              <span className="vs-m-name">Moises</span>
              <span className="vs-m-price">Free; ≈$5.99/mo</span>
              <span className="vs-m-marks">
                <span className="vs-m-mark vs-no">Your voice ✕</span>
                <span className="vs-m-mark vs-no">Full song ✕</span>
              </span>
            </li>
            <li className="vs-m-row">
              <span className="vs-m-name">A real studio</span>
              <span className="vs-m-price">$400–$1,200+/single</span>
              <span className="vs-m-marks">
                <span className="vs-m-mark vs-yes">Your voice ✓</span>
                <span className="vs-m-mark vs-partial">Full song ~</span>
              </span>
            </li>
            <li className="vs-m-row vs-m-us">
              <span className="vs-m-name">AP Studio</span>
              <span className="vs-m-price">From $4.99/song</span>
              <span className="vs-m-marks">
                <span className="vs-m-mark vs-yes">Your voice ✓</span>
                <span className="vs-m-mark vs-yes">Full song ✓</span>
              </span>
            </li>
          </ul>
          <div className="vs-punch" aria-label="Price comparison">
            <div className="vp-card"><span className="vp-price">$9.99</span><span className="vp-what">LANDR: mastering only</span></div>
            <div className="vp-card vp-us"><span className="vp-price">$4.99</span><span className="vp-what">AP Studio: beat, coached vocals, mix and master</span></div>
          </div>
          <div className="section-action">
            <Link href={START_HREF} className="primary">Choose your voice. Start your song.</Link>
            <span>Preview the produced track before you unlock the download.</span>
          </div>
        </section>

        <section className="section" id="pricing">
          <div className="section-head">
            <p className="section-kicker">Simple pricing</p>
            <h2>Start with one song. Grow when you’re ready.</h2>
            <p>
              Try a single session or save with a one-time credit pack. Every finished song includes
              guided recording, professional mixing and mastering.
            </p>
          </div>
          <div className="pricing-assurance" aria-label="Pricing benefits">
            <span>✓ Preview before you unlock</span>
            <span>✓ Mix & master included</span>
            <span>✓ Credits never expire</span>
          </div>
          <div className="pricing">
            <div className="price-card">
              <div className="price-name">Session</div>
              <div className="price-amount">$4.99 <span>/ song</span></div>
              <p className="price-desc">Best for your first finished song.</p>
              <ul className="price-list">
                <li>1 song credit</li>
                <li>Beat + plan + guided record</li>
                <li>Mix, master &amp; export</li>
              </ul>
              <TikTokProductLink
                href={planHref("session")}
                className="secondary block"
                contentId="session"
                contentName="Session — 1 song"
                value={4.99}
              >
                Start with one song
              </TikTokProductLink>
            </div>
            <div className="price-card featured">
              <div className="price-badge">Most popular</div>
              <div className="price-name">Artist</div>
              <div className="price-amount">$25 <span>one-time</span></div>
              <p className="price-desc">Best for releasing consistently.</p>
              <ul className="price-list">
                <li>10 songs · $2.50 each</li>
                <li>Everything in Session</li>
                <li>Commercial license</li>
              </ul>
              <TikTokProductLink
                href={planHref("creator")}
                className="primary block"
                contentId="creator"
                contentName="Artist credit pack"
                value={25}
              >
                Start with Artist — $25
              </TikTokProductLink>
            </div>
            <div className="price-card">
              <div className="price-name">Band</div>
              <div className="price-amount">$59 <span>one-time</span></div>
              <p className="price-desc">Best for EPs and groups.</p>
              <ul className="price-list">
                <li>26 songs · ~$2.27 each</li>
                <li>Priority mastering</li>
                <li>Stem export</li>
              </ul>
              <TikTokProductLink
                href={planHref("band")}
                className="secondary block"
                contentId="band"
                contentName="Band credit pack"
                value={59}
              >
                Start with Band — $59
              </TikTokProductLink>
            </div>
            <div className="price-card">
              <div className="price-name">Label</div>
              <div className="price-amount">$129 <span>one-time</span></div>
              <p className="price-desc">Best for multi-artist catalogs.</p>
              <ul className="price-list">
                <li>62 songs · ~$2.08 each</li>
                <li>Everything in Band</li>
                <li>Multi-artist workflow</li>
              </ul>
              <TikTokProductLink
                href={planHref("label")}
                className="secondary block"
                contentId="pro"
                contentName="Record Label credit pack"
                value={129}
              >
                Start with Label — $129
              </TikTokProductLink>
            </div>
          </div>
          <p className="price-note">
            Finished songs include guided recording plus professional mix & master.
            Packs are one-time purchases: credits never expire, and bigger packs include bonus credits.
          </p>
          <p className="price-note">
            How credits work: 25 credits unlock one finished song, including 5 produces (extra produces 5 credits each).
            Your first 3 AP beats are free; after that, a new AP beat is 10 credits — always shown before you pay.
            Uploading your own beat is free. Free to start, preview free, download from $4.99.
          </p>
        </section>


        <section className="section" id="faq">
          <div className="section-head">
            <h2>Frequently asked questions</h2>
            <p>Straight answers before you open the booth.</p>
          </div>
          <div className="faq-layout">
          <div className="faq-list">
            <details className="faq-item" open>
              <summary>Can I hear my song before paying?</summary>
              <p>
                Yes. You can preview the produced track before you unlock the download.
              </p>
            </details>
            <details className="faq-item">
              <summary>Is this my real voice or AI singing for me?</summary>
              <p>
                Your voice stays the lead. AP is the producer — cleanup, arrangement,
                mix, and master around the performance you record on your device.
              </p>
            </details>
            <details className="faq-item">
              <summary>Do I need music theory or a studio?</summary>
              <p>
                No. You upload or pick a beat, follow a clear recording plan section by section,
                and AP handles the technical production decisions.
              </p>
            </details>
            <details className="faq-item">
              <summary>What do I need to start?</summary>
              <p>
                A phone or computer with a mic, headphones if you can, and a beat (or a short
                description of the track you want to make). You can start from the create bar on this page.
              </p>
            </details>
            <details className="faq-item">
              <summary>How does pricing work?</summary>
              <p>
                Pay per finished song with a single session, or buy a one-time credit pack for more songs.
                Credits never expire, and bigger packs cost less per song. Your first 3 AP beats are free;
                after that a new AP beat adds 10 credits, shown before checkout — uploading your own beat is free.
              </p>
            </details>
            <details className="faq-item">
              <summary>Can I record harmonies and ad-libs?</summary>
              <p>
                Yes. The plan can include lead, doubles, harmonies, and ad-libs. Record what you need;
                AP mixes layers according to their role.
              </p>
            </details>
            <details className="faq-item">
              <summary>Who owns the song?</summary>
              <p>
                You keep rights to your performance and the finished song under the terms of your plan.
                We don’t claim your voice as a generative model replacement.
              </p>
            </details>
          </div>
          <aside className="faq-cta">
            <p className="section-kicker">Still deciding?</p>
            <h3>Start with just one song.</h3>
            <p>See what AP Studio can do with your voice before choosing a credit pack.</p>
            <Link href={START_HREF} className="primary block">Start for $4.99</Link>
            <span>No production experience needed.</span>
          </aside>
          </div>
        </section>

        <section className="bottom-cta">
          <p className="section-kicker">Your next release starts here</p>
          <h2>Bring the voice. We’ll help finish the record.</h2>
          <p>Start with an idea or a beat. AP guides your vocals, then mixes and masters the song.</p>
          <div className="bottom-cta-actions">
            <Link href={START_HREF} className="primary lg">Start my song — from $4.99</Link>
            <a href="#listen" className="secondary lg">Hear what Studio can do</a>
          </div>
          <span className="bottom-cta-note">Preview the produced track before you unlock the download.</span>
        </section>

      </div>


      <section className="footer-banner" aria-label="AP Studio">
        <img
          src="/welcome/footer-banner.jpg"
          alt="AP Studio — record with your real voice"
          className="footer-banner-img"
          width={1400}
          height={789}
          loading="lazy"
        />
      </section>

      <footer className="site-footer">
        <div className="footer-card">
          <Link href="/" className="footer-logo-mark" aria-label="AP Studio home">
            <img src="/logo.svg" alt="" width={36} height={36} className="logo-img" />
          </Link>
          <p className="footer-headline">Your voice isn&apos;t going to produce itself.</p>
          <Link href={START_HREF} className="footer-cta">
            Start creating — free to start
          </Link>
          <p className="footer-join">Join artists shipping real songs with their voice</p>

          <p className="footer-company-label">Company</p>
          <nav className="footer-company" aria-label="Company">
            <Link href="/how">How it works</Link>
            <Link href="/#workspace">Workspace</Link>
            <Link href="/#pricing">Pricing</Link>
            <Link href="/#faq">FAQ</Link>
          </nav>

          <div className="footer-socials" aria-label="Social">
            <a
              href="https://www.instagram.com/Apstudio.site"
              target="_blank"
              rel="noopener noreferrer"
              className="social-link"
              aria-label="Instagram"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="2" y="2" width="20" height="20" rx="5" stroke="currentColor" strokeWidth="1.75" />
                <circle cx="12" cy="12" r="4.5" stroke="currentColor" strokeWidth="1.75" />
                <circle cx="17.5" cy="6.5" r="1.2" fill="currentColor" />
              </svg>
            </a>
            <a
              href="https://www.tiktok.com/@apstudio.site"
              target="_blank"
              rel="noopener noreferrer"
              className="social-link"
              aria-label="TikTok"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .56.04.82.12v-3.4a6.22 6.22 0 0 0-.82-.05A6.34 6.34 0 0 0 3.15 15.4 6.34 6.34 0 0 0 9.49 21.7a6.34 6.34 0 0 0 6.34-6.34V8.92a8.2 8.2 0 0 0 4.76 1.52V7.02a4.84 4.84 0 0 1-1-.33z" />
              </svg>
            </a>
          </div>
        </div>

        <div className="footer-bottom">
          <p className="footer-copy">© {new Date().getFullYear()} AP Studio</p>
          <nav className="footer-legal" aria-label="Legal">
            <Link href="/terms">Terms of Service</Link>
            <Link href="/privacy">Privacy Policy</Link>
          </nav>
        </div>
      </footer>

      <div className="mobile-start" aria-label="Start a song">
        <div>
          <strong>Your song starts here</strong>
          <span>From $4.99 · Your real voice</span>
        </div>
        <Link href={START_HREF} className="primary">Start now</Link>
      </div>
    </>
  );
}

const css = `
  :root{
    --bg:#050508;
    --surface:rgba(255,255,255,.06);
    --surface-2:rgba(255,255,255,.09);
    --border:rgba(255,255,255,.08);
    --border-hi:rgba(255,255,255,.14);
    --text:#F4F1EC;
    --muted:#9B96A3;
    --faint:#8A8494;
    --serif:Fraunces,Georgia,serif;
    --signal:#7BEBD4;
    --brass:#E7A961;
    --brass-soft:rgba(231,169,97,.15);
    --shadow:0 8px 32px rgba(0,0,0,.35);
    --header-bg:rgba(8,8,12,.55);
    --glass:rgba(18,18,24,.52);
    --glass-border:rgba(255,255,255,.1);
  }
  /* Warm paper studio — higher contrast muted text, soft ivory cards */
  html[data-theme="light"]{
    --bg:#F3EBE0;
    --surface:#FFFFFF;
    --border:rgba(48,36,22,.12);
    --border-hi:rgba(48,36,22,.2);
    --text:#14110E;
    --muted:#3F3830;
    --faint:#6E655C;
    --signal:#0A8F7A;
    --signal-soft:rgba(10,143,122,.14);
    --brass:#C47820;
    --brass-deep:#9A6218;
    --brass-soft:rgba(196,120,32,.16);
    --coral:#E85D4C;
    --violet:#7B5CDB;
    --shadow:0 2px 4px rgba(40,28,12,.05),0 12px 32px rgba(40,28,12,.08);
    --header-bg:#FFFBF6;
  }
  *{box-sizing:border-box}
  html{scroll-padding-top:104px}
  html,body{margin:0;padding:0;background:var(--bg);color:var(--text);max-width:100%}
  body{overflow-x:clip}
  body{min-width:0}

  .theme-slot{display:inline-flex;align-items:center;margin:0 4px}
  html[data-theme="light"] .ambient{
    opacity:1;
    filter:none;
    background:
      radial-gradient(ellipse at 50% -12%,rgba(10,143,122,.16),transparent 50%),
      radial-gradient(ellipse at 100% 20%,rgba(196,120,32,.14),transparent 45%),
      radial-gradient(ellipse at 0% 70%,rgba(123,92,219,.08),transparent 42%),
      radial-gradient(ellipse at 80% 100%,rgba(232,93,76,.07),transparent 40%);
  }
  /* Light sticky chrome handled under .top-chrome */

  html[data-theme="light"] .nav a:not(.primary):not(.ghost){
    color:var(--muted);
  }
  html[data-theme="light"] .nav a:not(.primary):not(.ghost):hover{
    color:var(--brass-deep, var(--brass));
    background:var(--brass-soft);
  }
  html[data-theme="light"] .nav a.primary,
  html[data-theme="light"] a.primary{
    background:linear-gradient(135deg,#E8A04A 0%,#C47820 45%,#E85D4C 100%);
    color:#1A1208;
    box-shadow:0 6px 18px rgba(196,120,32,.28);
  }
  html[data-theme="light"] .nav a.ghost,
  html[data-theme="light"] a.ghost{
    border-color:rgba(196,120,32,.35);
    color:var(--brass-deep, var(--brass));
  }

html[data-theme="light"] .chip{
    background:var(--signal-soft);
    color:var(--signal);
    border:1px solid rgba(10,143,122,.22);
    font-weight:600;
  }
  html[data-theme="light"] .chip:nth-child(2){
    background:var(--brass-soft);
    color:var(--brass-deep);
    border-color:rgba(196,120,32,.28);
  }
  html[data-theme="light"] .wave i{
    background:linear-gradient(180deg,var(--signal),rgba(196,120,32,.55));
  }
  html[data-theme="light"] .hero h1 em,
  html[data-theme="light"] .hero em{
    color:var(--brass-deep);
    font-style:italic;
  }
  html[data-theme="light"] .section-title,
  html[data-theme="light"] .section-head h2{
    color:var(--text);
  }
  html[data-theme="light"] .price-card.featured,
  html[data-theme="light"] .price-card:hover{
    border-color:rgba(196,120,32,.35);
    box-shadow:0 12px 36px rgba(196,120,32,.14),var(--shadow);
  }
  /* Welcome footer — card layout (Riffle-style), AP theme */
  .site-footer{
    display:flex;
    flex-direction:column;
    align-items:center;
    gap:20px;
    padding:28px 16px 36px;
    background:var(--bg,#050508);
    color:var(--text,#f4f1ec);
  }
  .footer-card{
    width:100%;
    max-width:420px;
    margin:0 auto;
    padding:28px 22px 26px;
    border-radius:28px;
    background:linear-gradient(180deg, rgba(24,24,30,.98), rgba(14,14,18,.98));
    border:1px solid rgba(255,255,255,.08);
    box-shadow:0 28px 56px -32px rgba(0,0,0,.75);
    text-align:center;
  }
  .footer-logo-mark{
    display:inline-flex;
    margin:0 auto 16px;
    border-radius:12px;
    overflow:hidden;
  }
  .footer-logo-mark img{display:block;border-radius:10px}
  .footer-headline{
    margin:0 0 16px;
    font-family:Fraunces,serif;
    font-weight:500;
    font-size:clamp(1.35rem,5vw,1.7rem);
    line-height:1.25;
    letter-spacing:-0.02em;
    color:var(--text,#f4f1ec);
  }
  .footer-cta{
    display:inline-flex;
    align-items:center;
    justify-content:center;
    padding:12px 22px;
    border-radius:999px;
    background:linear-gradient(135deg, var(--brass,#e7a961), #c4893f);
    color:#1a1208;
    font-weight:750;
    font-size:14.5px;
    text-decoration:none;
    box-shadow:0 10px 28px -12px rgba(231,169,97,.55);
    transition:transform .15s ease, filter .15s ease;
  }
  .footer-cta:hover{transform:translateY(-1px);filter:brightness(1.05)}
  .footer-join{
    margin:12px 0 0;
    font-size:13px;
    color:var(--muted,#9b96a3);
  }
  .footer-company-label{
    margin:28px 0 12px;
    font-size:11px;
    font-weight:700;
    letter-spacing:.14em;
    text-transform:uppercase;
    color:var(--muted,#9b96a3);
  }
  .footer-company{
    display:grid;
    grid-template-columns:1fr 1fr;
    gap:12px 20px;
    max-width:280px;
    margin:0 auto;
  }
  .footer-company a{
    font-size:14px;
    font-weight:600;
    color:rgba(244,241,236,.78);
    text-decoration:none;
  }
  .footer-company a:hover{color:var(--brass,#e7a961)}
  .footer-socials{
    display:flex;
    flex-wrap:wrap;
    justify-content:center;
    gap:10px;
    margin-top:22px;
  }
  .site-footer .social-link{
    display:inline-flex;align-items:center;justify-content:center;
    width:40px;height:40px;padding:0;border-radius:999px;
    border:1px solid rgba(255,255,255,.1);
    color:var(--muted,#9b96a3);text-decoration:none;
    background:rgba(255,255,255,.04);
    transition:color .15s,border-color .15s,background .15s;
  }
  .site-footer .social-link:hover{
    color:var(--brass,#e7a961);
    border-color:rgba(231,169,97,.45);
    background:rgba(231,169,97,.12);
  }
  .site-footer .social-link svg{flex-shrink:0;color:currentColor}
  .footer-bottom{
    display:flex;
    flex-direction:column;
    align-items:center;
    gap:10px;
    padding:4px 8px 8px;
  }
  .footer-copy{
    margin:0;
    font-size:12px;
    color:var(--muted,#9b96a3);
  }
  .footer-legal{
    display:flex;
    flex-wrap:wrap;
    justify-content:center;
    gap:8px 16px;
  }
  .footer-legal a{
    font-size:12px;
    font-weight:600;
    color:var(--muted,#9b96a3);
    text-decoration:none;
  }
  .footer-legal a:hover{color:var(--brass,#e7a961)}

  html[data-theme="light"] .site-footer{
    background:var(--bg,#f7f4ef);
  }
  html[data-theme="light"] .footer-card{
    background:linear-gradient(180deg,#fff,#faf7f2);
    border-color:rgba(0,0,0,.06);
    box-shadow:0 24px 48px -28px rgba(0,0,0,.18);
  }
  html[data-theme="light"] .footer-headline{color:var(--text)}
  html[data-theme="light"] .footer-company a{color:rgba(0,0,0,.65)}
  html[data-theme="light"] .footer-company a:hover{color:var(--brass)}
  html[data-theme="light"] .site-footer .social-link{
    background:#fff;
    border-color:rgba(0,0,0,.08);
    color:var(--muted);
    box-shadow:0 1px 3px rgba(0,0,0,.04);
  }
  html[data-theme="light"] .site-footer .social-link:hover{
    color:var(--brass);
    border-color:var(--brass);
    background:rgba(231,169,97,.1);
  }

  .create-upload-btn{
    border:none;cursor:pointer;font-family:inherit;
  }
  .create-file-chip{
    display:flex;align-items:center;gap:8px;
    padding:6px 10px;border-radius:10px;
    background:rgba(123,235,212,.1);border:1px solid rgba(123,235,212,.25);
    margin:0 2px;
  }
  .create-file-name{
    flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
    font-size:13px;color:var(--signal);font-weight:600;
  }
  .create-file-clear{
    background:none;border:none;color:var(--muted);cursor:pointer;font-size:18px;line-height:1;padding:0 4px;
  }
  html[data-theme="light"] .create-file-chip{
    background:rgba(10,143,122,.1);border-color:rgba(10,143,122,.22);
  }

.faq-list{max-width:720px;margin:0 auto;display:flex;flex-direction:column;gap:10px}
  .faq-item{
    border:1px solid var(--glass-border, var(--border));
    border-radius:16px;
    background:var(--glass, var(--surface));
    backdrop-filter:blur(12px);
    -webkit-backdrop-filter:blur(12px);
    padding:0 18px;
  }
  .faq-item summary{
    cursor:pointer;list-style:none;
    padding:16px 0;
    font-weight:600;font-size:15px;color:var(--text);
    display:flex;align-items:center;justify-content:space-between;gap:12px;
  }
  .faq-item summary::-webkit-details-marker{display:none}
  .faq-item summary::after{
    content:"+";font-weight:500;color:var(--brass);font-size:18px;line-height:1;
  }
  .faq-item[open] summary::after{content:"–"}
  .faq-item p{
    margin:0 0 16px;padding-bottom:4px;
    font-size:14.5px;line-height:1.55;color:var(--muted);
  }
  html[data-theme="light"] .faq-item{
    background:#fff;box-shadow:var(--shadow);
  }
  .footer-top{
    display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;
    gap:20px;width:100%;margin-bottom:20px;
  }
  .footer-nav{
    display:flex;flex-wrap:wrap;align-items:center;gap:8px;
  }
  .footer-btn{
    display:inline-flex;align-items:center;justify-content:center;
    padding:8px 14px;border-radius:999px;
    font-size:13px;font-weight:600;text-decoration:none;
    color:var(--muted);border:1px solid var(--border);
    background:transparent;
  }
  .footer-btn:hover{color:var(--text);border-color:var(--border-hi)}
  .footer-btn-primary{
    background:linear-gradient(135deg,#FFB089,#E7A961);
    color:#1A1208;border:none;
  }
  .footer-btn-primary:hover{filter:brightness(1.05);color:#1A1208}
  .footer-bottom{
    display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;
    gap:12px;width:100%;padding-top:16px;border-top:1px solid var(--border);
  }
  .footer-social{display:flex;gap:10px}
  .footer-social-link{
    display:grid;place-items:center;width:36px;height:36px;border-radius:999px;
    color:var(--muted);border:1px solid var(--border);text-decoration:none;
  }
  .footer-social-link:hover{color:var(--brass);border-color:var(--brass)}
  .footer-copy{margin:0;font-size:12.5px;color:var(--faint)}

  html[data-theme="light"] .showcase,
  html[data-theme="light"] .panel,
  html[data-theme="light"] .price-card,
  html[data-theme="light"] .compare-card,
  html[data-theme="light"] .cost-card,
  html[data-theme="light"] .bottom-cta,
  html[data-theme="light"] .pipeline{
    background:#fff;
    box-shadow:var(--shadow);
    border-color:var(--border);
  }
  html[data-theme="light"] .showcase{overflow:hidden;max-width:100%;border:1px solid var(--border)}
  html[data-theme="light"] .showcase-bar{
    background:linear-gradient(180deg,#FBF8F3,#F3EDE4);
    border-bottom:1px solid var(--border);
  }
  html[data-theme="light"] .showcase-title{color:var(--muted)}
  html[data-theme="light"] .dot{background:rgba(48,36,22,.18)}
  html[data-theme="light"] .task{
    background:#FBF8F3;
    border-color:var(--border);
  }
  html[data-theme="light"] .task-num,
  html[data-theme="light"] .pipe-num{
    background:var(--brass-soft);
    color:var(--brass);
    border-color:rgba(154,98,24,.28);
  }
  html[data-theme="light"] .pipe-row{background:transparent}
  html[data-theme="light"] .secondary,
  html[data-theme="light"] .ghost{
    background:#fff;
    border-color:var(--border-hi);
    color:var(--text)!important;
    box-shadow:0 1px 2px rgba(40,28,12,.04);
  }
  html[data-theme="light"] .secondary:hover,
  html[data-theme="light"] .ghost:hover{
    background:#FBF8F3;
    border-color:rgba(48,36,22,.22);
  }
  html[data-theme="light"] .primary{
    color:#1A1208!important;
    box-shadow:0 2px 8px rgba(154,98,24,.28);
  }
  html[data-theme="light"] .primary:hover{filter:brightness(1.03)}
  html[data-theme="light"] h1{color:var(--text);letter-spacing:-0.02em}
  html[data-theme="light"] h1 em{
    background:linear-gradient(120deg,var(--signal),#1a9a88 45%,var(--brass));
    -webkit-background-clip:text;background-clip:text;
    color:transparent;
  }
  html[data-theme="light"] .hero-sub{color:var(--muted)}
  html[data-theme="light"] .hero-sub strong{color:var(--text);font-weight:600}
  html[data-theme="light"] .trust{color:var(--faint)}
  html[data-theme="light"] .eyebrow{color:var(--brass)}
  html[data-theme="light"] .section-head h2{color:var(--text)}
  html[data-theme="light"] .section-head p{color:var(--muted)}
  html[data-theme="light"] .price-card.featured{
    border-color:rgba(154,98,24,.38);
    background:linear-gradient(180deg,#FFFCF8 0%,#FFFFFF 48%);
    box-shadow:0 12px 36px rgba(154,98,24,.12),var(--shadow);
  }
  html[data-theme="light"] .price-badge{
    background:var(--brass);
    color:#fff;
  }
  html[data-theme="light"] .price-amount span,
  html[data-theme="light"] .price-desc,
  html[data-theme="light"] .price-list,
  html[data-theme="light"] .price-note{color:var(--muted)}
  html[data-theme="light"] .compare-card.yes{
    border-color:rgba(11,127,110,.28);
    background:linear-gradient(180deg,rgba(11,127,110,.06),#fff);
  }
  html[data-theme="light"] .bottom-cta{
    background:linear-gradient(180deg,#FFFCF7,#FFFFFF);
    border:1px solid var(--border);
  }
  html[data-theme="light"] .bottom-cta h2{color:var(--text)}
  html[data-theme="light"] .bottom-cta p{color:var(--muted)}
  html[data-theme="light"] .panel-label{color:var(--brass)}
  html[data-theme="light"] .panel h3{color:var(--text)}
  html[data-theme="light"] .panel p{color:var(--muted)}
  .ambient{position:fixed;inset:0;pointer-events:none;z-index:0;background:
    radial-gradient(ellipse at 50% -8%,rgba(123,235,212,.14),transparent 52%),
    radial-gradient(ellipse at 100% 20%,rgba(231,169,97,.1),transparent 48%),
    radial-gradient(ellipse at 0% 80%,rgba(124,92,219,.08),transparent 45%),
    radial-gradient(ellipse at 80% 100%,rgba(231,169,97,.06),transparent 40%)}
  .wrap{position:relative;z-index:1;max-width:1120px;margin:0 auto;padding:0 20px 96px;width:100%;box-sizing:border-box;min-width:0;overflow-x:clip}
  /* Sticky glass chrome (Suno / modern iOS feel) */
  .top-chrome{
    position:fixed;
    top:0;
    left:0;
    right:0;
    z-index:100;
    width:100%;
    box-sizing:border-box;
    background:rgba(8,8,12,.72);
    backdrop-filter:saturate(180%) blur(22px);
    -webkit-backdrop-filter:saturate(180%) blur(22px);
    border-bottom:1px solid var(--glass-border, rgba(255,255,255,.1));
    box-shadow:0 1px 0 rgba(255,255,255,.04), 0 12px 40px rgba(0,0,0,.28);
  }
  /* Reserve space so content is not under the fixed chrome */
  .top-chrome-spacer{
    height:var(--chrome-h, 88px);
    width:100%;
    flex-shrink:0;
  }
  .sale-banner{
    text-decoration:none;
    color:var(--text);
    white-space:nowrap;
    overflow:hidden;
    position:relative;
    z-index:1;
    display:flex;
    align-items:center;
    justify-content:center;
    gap:8px;
    padding:6px 14px;
    background:rgba(231,169,97,.07);
    border-bottom:1px solid rgba(255,255,255,.05);
    font-size:12px;
    line-height:1.3;
    text-align:center;
  }
  .sale-pill{
    display:inline-flex;
    align-items:center;
    padding:1px 7px;
    border-radius:999px;
    border:1px solid rgba(231,169,97,.4);
    background:rgba(231,169,97,.08);
    color:var(--brass);
    font-size:10px;
    font-weight:700;
    letter-spacing:.06em;
    text-transform:uppercase;
  }
  .sale-copy{color:var(--muted);font-weight:400}
  .sale-copy strong{color:var(--text);font-weight:700}
  .sale-cta{color:var(--brass);font-weight:700;white-space:nowrap}
  .sale-banner:hover .sale-cta{text-decoration:underline}
  .sale-copy-short{display:none}
  @media (max-width:560px){
    .sale-copy-long{display:none}
    .sale-copy-short{display:inline}
  }
  @media (max-width:340px){ .sale-cta{display:none} }
  html[data-theme="light"] .top-chrome{
    background:rgba(255,251,246,.82);
    border-bottom-color:rgba(48,36,22,.08);
    box-shadow:0 1px 0 rgba(48,36,22,.04), 0 8px 28px rgba(48,36,22,.06);
  }
  html[data-theme="light"] .sale-banner{
    background:rgba(196,120,32,.08);
    border-bottom-color:rgba(48,36,22,.06);
  }
  .header{
    position:relative;
    z-index:1;
    width:100%;
    box-sizing:border-box;
    background:transparent;
  }
  .header-inner{
    display:flex;align-items:center;justify-content:space-between;gap:12px;
    max-width:1200px;margin:0 auto;width:100%;
    padding:10px 20px;min-height:52px;box-sizing:border-box;
    min-width:0;
  }
  .nav a:not(.primary):not(.ghost){
    transition:color .15s, background .15s;
  }
  .nav a:not(.primary):not(.ghost):hover{
    color:var(--text);
    background:rgba(255,255,255,.06);
  }
  .ghost{
    background:rgba(255,255,255,.06) !important;
    border:1px solid rgba(255,255,255,.12) !important;
    backdrop-filter:blur(8px);
    -webkit-backdrop-filter:blur(8px);
  }
  .ghost:hover{
    background:rgba(255,255,255,.1) !important;
    border-color:rgba(255,255,255,.18) !important;
  }
  .logo{display:inline-flex;align-items:center;gap:10px;font-weight:600;color:inherit;text-decoration:none;flex-shrink:0;min-width:0}
  .logo-img{border-radius:6px;flex-shrink:0;display:block}
  .nav{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;min-width:0;max-width:100%}
  .nav a{color:var(--muted);font-size:14px;font-weight:500;padding:8px 12px;border-radius:999px;text-decoration:none}
  .primary{display:inline-flex;align-items:center;justify-content:center;background:linear-gradient(180deg,#FFB089,var(--brass));color:#1A1208!important;font-weight:600;font-size:14.5px;padding:10px 18px;border-radius:999px;text-decoration:none}
  .primary.lg{font-size:16px;padding:14px 28px}.primary.block,.secondary.block{width:100%;text-align:center}
  .secondary,.ghost{display:inline-flex;align-items:center;justify-content:center;background:var(--surface);border:1px solid var(--border-hi);color:var(--text)!important;font-weight:500;font-size:14.5px;padding:12px 20px;border-radius:999px;text-decoration:none}
  .ghost{padding:8px 16px;font-size:14px}
  .hero{text-align:center;padding:72px 0 48px;max-width:760px;margin:0 auto}
  .eyebrow{display:inline-flex;align-items:center;gap:8px;font-size:12px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:var(--brass);margin-bottom:18px}
  .eyebrow span{width:6px;height:6px;border-radius:99px;background:var(--signal);box-shadow:0 0 12px var(--signal)}
  h1{font-family:Fraunces,Georgia,serif;font-weight:500;font-size:clamp(2.1rem,6vw,3.5rem);line-height:1.08;letter-spacing:-.02em;margin:0 0 16px}
  h1 em{font-style:normal;background:linear-gradient(120deg,var(--signal),#a8f0e0 40%,var(--brass));-webkit-background-clip:text;background-clip:text;color:transparent}
  .hero-sub{font-size:clamp(1rem,2.2vw,1.15rem);line-height:1.55;color:var(--muted);max-width:560px;margin:0 auto 28px}
  .hero-sub strong{color:var(--text);font-weight:600}
  .cta-row{display:flex;flex-wrap:wrap;gap:12px;justify-content:center;margin-bottom:20px}
  .trust{font-size:13px;color:var(--faint);margin:0}
  .showcase{margin:40px auto 0;max-width:880px;border-radius:24px;border:1px solid var(--border);background:linear-gradient(180deg,rgba(255,255,255,.04),rgba(255,255,255,.02));box-shadow:0 40px 80px -40px rgba(0,0,0,.8);overflow:hidden}
  .showcase-bar{display:flex;align-items:center;gap:8px;padding:14px 18px;border-bottom:1px solid var(--border);background:rgba(0,0,0,.25)}
  .dot{width:10px;height:10px;border-radius:99px;background:#3a3a44}
  .dot:nth-child(1){background:#ff5f57}.dot:nth-child(2){background:#febc2e}.dot:nth-child(3){background:#28c840}
  .showcase-title{margin-left:8px;font-size:12.5px;color:var(--faint)}
  .showcase-body{display:grid;grid-template-columns:1.1fr .9fr;min-height:320px}
  .panel{padding:28px 24px}
  .panel-producer{border-left:1px solid var(--border);background:rgba(123,235,212,.03)}
  .panel-label{font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:var(--brass);font-weight:600;margin-bottom:10px}
  .panel h3{font-family:Fraunces,serif;font-weight:500;font-size:22px;margin:0 0 8px}
  .panel p{color:var(--muted);font-size:14.5px;line-height:1.5;margin:0 0 18px}
  .wave{
    display:flex;align-items:flex-end;justify-content:center;
    gap:3px;height:56px;margin:16px auto 8px;
    max-width:320px;width:100%;
    transform-origin:center bottom;
  }
  .wave i{
    flex:1;min-width:3px;max-width:10px;border-radius:4px;
    background:linear-gradient(180deg,var(--signal),rgba(123,235,212,.22));
    opacity:.9;
    transform-origin:center bottom;
    animation:wavePulse 1.35s ease-in-out infinite;
    will-change:transform,opacity;
  }
  .wave i:nth-child(odd){animation-delay:.12s}
  .wave i:nth-child(3n){animation-delay:.28s}
  .wave i:nth-child(4n){animation-delay:.42s}
  .wave i:nth-child(5n){animation-delay:.08s}
  @keyframes wavePulse{
    0%,100%{transform:scaleY(.42);opacity:.5}
    50%{transform:scaleY(1);opacity:1}
  }

  @media (min-width:900px){
    .wave{
      height:88px;gap:5px;max-width:520px;margin:24px auto 14px;
    }
    .wave i{
      min-width:5px;max-width:14px;border-radius:5px;
      animation-duration:1.5s;
    }
  }
  @media (min-width:1200px){
    .wave{
      height:108px;gap:6px;max-width:640px;margin:28px auto 16px;
    }
    .wave i{min-width:6px;max-width:16px;border-radius:6px}
  }
  .chip{display:inline-flex;font-size:12px;padding:6px 10px;border-radius:999px;background:rgba(123,235,212,.14);color:var(--signal);border:1px solid rgba(123,235,212,.25);margin-right:6px;margin-bottom:6px}
  .task{display:flex;gap:12px;align-items:flex-start;padding:12px;border-radius:14px;background:var(--surface);border:1px solid var(--border);margin-bottom:10px}
  .task strong{display:block;font-size:13.5px;margin-bottom:2px}.task span{font-size:12.5px;color:var(--muted);line-height:1.4}
  .task-num{width:28px;height:28px;border-radius:8px;background:rgba(231,169,97,.15);color:var(--brass);font-size:12px;font-weight:600;display:grid;place-items:center;flex-shrink:0}
  .showcase-cta{display:flex;width:100%;margin-top:14px;padding:12px 16px;font-size:14px}
  .section{margin-top:88px}
  .section-head{text-align:center;max-width:640px;margin:0 auto 40px}
  .section-head h2{font-family:Fraunces,serif;font-weight:500;font-size:clamp(1.55rem,4vw,2.2rem);margin:0 0 12px}
  .section-head p{color:var(--muted);line-height:1.55;font-size:15px;margin:0}
  .pipeline{
    display:grid;
    grid-template-columns:1fr;
    gap:12px;
    max-width:920px;
    margin:0 auto;
  }
  @media (min-width:720px){
    .pipeline{grid-template-columns:1fr 1fr;gap:14px}
    .pipeline .pipe-row:last-child{grid-column:1 / -1;max-width:460px;margin:0 auto;width:100%}
  }
  .pipe-row{
    display:grid;
    grid-template-columns:44px 1fr;
    gap:0 14px;
    align-items:start;
    padding:20px 18px;
    border-radius:18px;
    border:1px solid var(--border);
    background:rgba(255,255,255,.03);
    transition:border-color .2s ease, background .2s ease, transform .2s ease;
  }
  .pipe-row:hover{
    border-color:rgba(231,169,97,.35);
    background:rgba(231,169,97,.06);
    transform:translateY(-1px);
  }
  .pipe-num{
    width:40px;height:40px;border-radius:12px;
    display:grid;place-items:center;
    font-size:14px;font-weight:700;
    color:var(--brass);
    background:rgba(231,169,97,.14);
    border:1px solid rgba(231,169,97,.28);
  }
  .pipe-body h3{font-size:16px;font-weight:650;margin:2px 0 6px;letter-spacing:-.01em}
  .pipe-body p,.pipe-row p{font-size:14px;color:var(--muted);line-height:1.55;margin:0}
  .section-kicker{
    display:inline-block;
    margin:0 0 10px;
    font-size:12px;font-weight:700;
    letter-spacing:.12em;text-transform:uppercase;
    color:var(--brass);
  }
  .compare{display:grid;grid-template-columns:1fr 1fr;gap:14px;max-width:800px;margin:0 auto}
  .compare-card{padding:22px;border-radius:18px;border:1px solid var(--border);background:var(--surface)}
  .compare-card.yes{border-color:rgba(123,235,212,.35);background:radial-gradient(ellipse at 50% 0%,rgba(123,235,212,.08),transparent 55%),rgba(255,255,255,.04)}
  .compare-card h3{font-family:Fraunces,serif;font-weight:500;font-size:1.2rem;margin:0 0 12px}
  .compare-card ul{list-style:none;margin:0;padding:0}
  .compare-card li{font-size:14px;padding:8px 0;border-top:1px solid var(--border);color:var(--muted)}
  .compare-card.yes li{color:var(--text)}
  .cost-compare{display:grid;grid-template-columns:1fr 1fr;gap:16px;max-width:900px;margin:0 auto}
  .cost-card{padding:28px 24px;border-radius:22px;border:1px solid var(--border);background:var(--surface)}
  .cost-card.studio-app{border-color:rgba(123,235,212,.35);background:radial-gradient(ellipse at 50% 0%,rgba(123,235,212,.1),transparent 55%),rgba(255,255,255,.04)}
  .cost-label{font-size:12px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;margin-bottom:10px;color:var(--muted)}
  .cost-card.studio-app .cost-label{color:var(--signal)}
  .cost-card h3{font-family:Fraunces,serif;font-weight:500;font-size:1.45rem;margin:0 0 8px}
  .cost-card>p{font-size:14px;color:var(--muted);line-height:1.5;margin:0 0 18px}
  .cost-total{font-family:Fraunces,serif;font-size:2.1rem;font-weight:500;margin-bottom:4px}
  .cost-total span{font-family:Inter,sans-serif;font-size:14px;font-weight:500;color:var(--muted)}
  .cost-sub{font-size:13px;color:var(--faint);margin-bottom:16px}
  .cost-list{list-style:none;margin:0;padding:0}
  .cost-list li{font-size:14px;padding:9px 0;border-top:1px solid var(--border);color:var(--text);line-height:1.4;display:flex;justify-content:space-between;gap:12px}
  .cost-list li em{font-style:normal;color:var(--muted);font-size:13px;text-align:right;white-space:nowrap}
  .cost-list li.dim{color:var(--muted)}
  .gap-callout{max-width:900px;margin:20px auto 0;padding:18px 20px;border-radius:16px;border:1px solid rgba(231,169,97,.28);background:rgba(231,169,97,.15);font-size:14.5px;line-height:1.55;color:var(--text)}
  .gap-callout strong{color:var(--brass);font-weight:600}
  .vs-wrap{overflow-x:auto;border:1px solid var(--border);border-radius:16px;background:var(--surface);-webkit-overflow-scrolling:touch}
  .vs-table{width:100%;min-width:760px;border-collapse:collapse;font-size:.9rem;line-height:1.45}
  .vs-table th,.vs-table td{padding:13px 16px;text-align:left;vertical-align:top;border-top:1px solid var(--border)}
  .vs-table thead th{border-top:0;color:var(--muted);font-weight:500;font-size:.76rem;text-transform:uppercase;letter-spacing:.06em}
  .vs-table tbody th{font-weight:600;white-space:nowrap;color:var(--text)}
  .vs-table td{color:var(--muted)}
  .vs-table td:nth-child(3){color:var(--text)}
  .vs-mark{display:inline-block;width:1.2em;margin-right:6px;font-weight:700}
  .vs-yes{color:var(--signal)}.vs-no{color:#F07A6A}.vs-partial{color:var(--brass)}
  .vs-us{background:var(--brass-soft)}
  .vs-us th,.vs-us td{color:var(--text)}
  .vs-us th{color:var(--brass)}
  .vs-mobile{display:none;list-style:none;margin:0;padding:0;border:1px solid var(--border);border-radius:16px;background:var(--surface);overflow:hidden}
  .vs-m-row{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px;padding:10px 14px;border-top:1px solid var(--border)}
  .vs-m-row:first-child{border-top:0}
  .vs-m-name{font-weight:600;font-size:.92rem;color:var(--text)}
  .vs-m-price{margin-left:auto;color:var(--muted);font-size:.78rem;text-align:right}
  .vs-m-marks{display:flex;gap:14px;flex-basis:100%}
  .vs-m-mark{font-size:.76rem}
  .vs-m-us{background:var(--brass-soft)}
  .vs-m-us .vs-m-name{color:var(--brass)}
  .vs-intro-m{display:none}
  @media (max-width:760px){
    #compare .vs-wrap{display:none}
    #compare .vs-mobile{display:block}
    #compare .vs-intro{display:none}
    #compare .vs-intro-m{display:block;font-size:.85rem;margin-bottom:14px}
    #compare .section-head h2{font-size:1.3rem}
    #compare .gap-callout{margin-top:14px;padding:13px 15px;font-size:13px;line-height:1.5}
  }
  .pricing{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;align-items:stretch;width:100%;max-width:100%;box-sizing:border-box}
  .price-card{position:relative;padding:18px 14px 16px;border-radius:16px;border:1px solid var(--border);background:var(--surface);display:flex;flex-direction:column;min-width:0;overflow:hidden}
  .price-card.featured{border-color:rgba(231,169,97,.45);background:radial-gradient(ellipse at 50% 0%,rgba(231,169,97,.12),transparent 55%),rgba(255,255,255,.05);box-shadow:0 12px 28px -18px rgba(231,169,97,.4)}
  .price-badge{position:absolute;top:10px;right:10px;font-size:9px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#1A1208;background:linear-gradient(180deg,#FFB089,var(--brass));padding:3px 8px;border-radius:999px}
  .price-name{font-size:12px;font-weight:700;color:var(--muted);margin-bottom:4px;letter-spacing:.04em;text-transform:uppercase}
  .price-amount{font-family:Fraunces,serif;font-size:1.65rem;font-weight:500;letter-spacing:-.02em;margin-bottom:2px;line-height:1.15}
  .price-amount span{font-family:Inter,sans-serif;font-size:12px;font-weight:500;color:var(--muted)}
  .price-desc{font-size:12px;color:var(--muted);line-height:1.35;margin:0 0 12px}
  .price-list{list-style:none;margin:0 0 14px;padding:0;flex:1}
  .price-list li{font-size:12px;color:var(--text);padding:5px 0;border-top:1px solid var(--border);display:flex;gap:6px;align-items:flex-start;line-height:1.3}
  .price-list li::before{content:"✓";color:var(--signal);font-weight:600;flex-shrink:0}
  .price-card .primary.block,.price-card .secondary.block{margin-top:auto;padding:10px 12px;font-size:12px;white-space:nowrap}
  .price-note{text-align:center;margin-top:20px;font-size:13px;color:var(--faint)}
  .bottom-cta{margin-top:72px;text-align:center;padding:48px 24px;border-radius:24px;border:1px solid var(--border);background:radial-gradient(ellipse at 50% 0%,rgba(123,235,212,.1),transparent 55%),rgba(255,255,255,.03)}
  .bottom-cta h2{font-family:Fraunces,serif;font-weight:500;font-size:clamp(1.45rem,3.5vw,2rem);margin:0 0 10px}
  .bottom-cta p{color:var(--muted);margin:0 0 20px}
  @media (max-width:1100px){.pricing{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}}@media (max-width:640px){.pricing{grid-template-columns:1fr;max-width:360px;margin:0 auto}.compare,.cost-compare{grid-template-columns:1fr}}
  @media (max-width:720px){.wrap{padding-left:16px;padding-right:16px}.desktop-nav a:not(.primary):not(.ghost){display:none}.hero{padding:28px 0 20px}.section{margin-top:56px}.cta-row{flex-direction:column;align-items:stretch}.cta-row .primary,.cta-row .secondary{width:100%}.showcase-body{grid-template-columns:1fr}.panel-producer{border-left:none;border-top:1px solid var(--border)}footer{flex-direction:column;align-items:flex-start}}
  
  @media (max-width:720px){
    .desktop-nav a:not(.primary):not(.ghost){display:none}
    .header-inner{padding:10px 16px;gap:8px}
    .nav{gap:6px}
    .wrap{padding-left:16px;padding-right:16px}
  }
  @media (max-width:400px){.wrap{padding-left:14px;padding-right:14px}}


  .create-hook{
    max-width:min(560px,100%);margin:28px auto 0;text-align:center;width:100%;box-sizing:border-box;
  }
  .create-hook-lead{
    font-size:15px;line-height:1.55;color:var(--muted);margin:0 0 18px;
  }
  .create-bar{
    display:flex;flex-direction:column;gap:12px;width:100%;max-width:100%;box-sizing:border-box;
    padding:14px 14px 12px;
    border-radius:20px;
    background:rgba(255,255,255,.04);
    border:1px solid var(--border-hi);
    box-shadow:0 16px 40px rgba(0,0,0,.25);
    text-align:left;
  }
  .create-bar input{
    width:100%;box-sizing:border-box;
    background:transparent;border:none;outline:none;
    color:var(--text);font-size:16px;padding:8px 6px;
    font-family:inherit;
  }
  .create-bar input::placeholder{color:var(--faint)}
  .create-bar-actions{
    display:flex;align-items:center;justify-content:space-between;gap:10px;
  }
  .create-bar-hint{
    width:36px;height:36px;border-radius:999px;
    display:grid;place-items:center;
    background:rgba(255,255,255,.06);color:var(--muted);font-size:20px;
  }
  .create-btn{
    border:none;cursor:pointer;font-family:inherit;font-weight:700;
    font-size:14.5px;padding:11px 20px;border-radius:999px;
    color:#1A1208;
    background:linear-gradient(135deg,#FFB089 0%,#E7A961 40%,#E85D4C 100%);
    box-shadow:0 8px 22px rgba(231,169,97,.28);
    display:inline-flex;align-items:center;gap:8px;
  }
  .create-btn:hover{filter:brightness(1.05)}
  .create-google-row{
    display:flex;flex-direction:column;align-items:center;gap:10px;
    margin-top:16px;
  }
  .google-btn{
    display:inline-flex;align-items:center;justify-content:center;gap:10px;
    width:100%;max-width:320px;
    padding:12px 16px;border-radius:999px;
    border:1px solid var(--border-hi);
    background:rgba(255,255,255,.06);
    color:var(--text);font-weight:600;font-size:14px;
    font-family:inherit;cursor:pointer;
  }
  .google-btn:hover{background:rgba(255,255,255,.1)}
  .google-btn:disabled{opacity:.6;cursor:wait}
  .create-email-link{
    background:none;border:none;color:var(--muted);font-size:13px;
    cursor:pointer;font-family:inherit;text-decoration:underline;
    text-underline-offset:3px;
  }
  .create-error{color:#F07167;font-size:13px;margin-top:10px}

  .reg-modal-backdrop{
    position:fixed;inset:0;z-index:80;
    background:rgba(5,5,8,.72);
    backdrop-filter:blur(8px);
    display:grid;place-items:center;
    padding:20px;
  }
  .reg-modal{
    width:100%;max-width:400px;
    background:#12101A;
    border:1px solid rgba(255,255,255,.1);
    border-radius:20px;
    padding:28px 24px 24px;
    box-shadow:0 24px 64px rgba(0,0,0,.45);
    position:relative;
    text-align:left;
  }
  .reg-modal-close{
    position:absolute;top:12px;right:14px;
    background:none;border:none;color:var(--muted);
    font-size:24px;line-height:1;cursor:pointer;padding:4px 8px;
  }
  .reg-modal-kicker{
    font-size:11px;letter-spacing:.12em;text-transform:uppercase;
    color:var(--brass);margin:0 0 8px;font-weight:600;
  }
  .reg-modal h2{
    font-family:Fraunces,Georgia,serif;font-size:1.45rem;
    margin:0 0 10px;color:var(--text);font-weight:600;
  }
  .reg-modal-body{
    font-size:14.5px;line-height:1.5;color:var(--muted);margin:0 0 20px;
  }
  .reg-modal-body strong{color:var(--text);font-weight:600}
  .reg-modal-google{max-width:none;width:100%;margin:0}
  .reg-modal-or{
    display:flex;align-items:center;gap:12px;margin:16px 0;
    color:var(--faint);font-size:12px;
  }
  .reg-modal-or::before,.reg-modal-or::after{
    content:"";flex:1;height:1px;background:rgba(255,255,255,.1);
  }
  .reg-modal-primary{
    display:block;text-align:center;text-decoration:none;
    padding:13px 16px;border-radius:12px;font-weight:700;font-size:14.5px;
    background:linear-gradient(135deg,#FFB089,#E7A961);
    color:#1A1208;margin-bottom:10px;
  }
  .reg-modal-secondary{
    display:block;text-align:center;font-size:13px;color:var(--muted);
    text-decoration:none;padding:8px;
  }
  .reg-modal-secondary:hover{color:var(--text)}
  html[data-theme="light"] .reg-modal-backdrop{background:rgba(40,28,12,.45)}
  html[data-theme="light"] .reg-modal{
    background:#FFFBF6;border-color:var(--border);box-shadow:var(--shadow);
  }
  html[data-theme="light"] .reg-modal-or::before,
  html[data-theme="light"] .reg-modal-or::after{background:var(--border)}

  .sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);border:0}
  html[data-theme="light"] .create-bar{
    background:#fff;border-color:var(--border);box-shadow:var(--shadow);
  }
  html[data-theme="light"] .create-bar-hint{background:var(--brass-soft);color:var(--brass)}
  html[data-theme="light"] .google-btn{
    background:#fff;border-color:var(--border);color:var(--text);
  }
  @media (min-width:900px){
    .create-hook{max-width:640px;margin:36px auto 12px}
    .create-hook-lead{font-size:16px}
    .create-bar{padding:16px 16px 14px;border-radius:22px}
    .create-bar input{font-size:17px}
  }

  @media (min-width:1100px){
    .wrap{max-width:1240px;padding:0 40px 96px}
    .header-inner{max-width:1240px;padding:12px 40px}
    .hero{padding:72px 0 48px;max-width:880px}
    .hero h1{font-size:clamp(2.6rem,4vw,3.4rem);letter-spacing:-0.03em}
    .hero-sub{font-size:1.2rem;max-width:620px}
    .hero-actions{gap:14px;margin-top:28px}
    .grid-3{grid-template-columns:repeat(3,1fr);gap:22px}
    .grid-2{grid-template-columns:repeat(2,1fr);gap:22px}
    .price-grid{grid-template-columns:repeat(3,1fr);gap:22px;max-width:1100px;margin-left:auto;margin-right:auto}
    .section{padding:56px 0}
    .section-title{font-size:clamp(1.6rem,2.2vw,2rem)}
    .card{padding:28px 26px;border-radius:18px}
    .nav-inner{max-width:1240px;padding:0 40px}
  }
  @media (min-width:1400px){
    .wrap{max-width:1320px}
    .header-inner{max-width:1320px}
    .nav-inner{max-width:1320px}
  }

  /* —— Listen rail (Suno-style) —— */
  .listen-section{
    margin:56px auto 8px;
    max-width:100%;
    padding:8px 0 12px;
  }
  .listen-head{text-align:center;max-width:640px;margin:0 auto 28px;padding:0 8px}
  .listen-title{
    font-family:var(--serif,Georgia,serif);
    font-size:clamp(1.75rem,4vw,2.4rem);
    font-weight:500;
    letter-spacing:-0.02em;
    line-height:1.15;
    color:var(--text);
    margin:0 0 12px;
  }
  .listen-sub{
    margin:0;
    font-size:15px;
    line-height:1.55;
    color:var(--muted);
  }
  .listen-rail-wrap{position:relative;margin:0 -8px}
  .listen-rail{
    display:flex;
    gap:16px;
    overflow-x:auto;
    scroll-snap-type:x mandatory;
    padding:8px 40px 20px;
    -webkit-overflow-scrolling:touch;
    scrollbar-width:none;
  }
  .listen-rail::-webkit-scrollbar{display:none}
  .listen-arrow{
    position:absolute;
    top:42%;
    transform:translateY(-50%);
    z-index:2;
    width:36px;height:36px;
    border-radius:999px;
    border:1px solid var(--border);
    background:rgba(12,10,16,.85);
    color:var(--text);
    font-size:22px;
    line-height:1;
    cursor:pointer;
    display:grid;place-items:center;
    backdrop-filter:blur(8px);
  }
  .listen-arrow-left{left:4px}
  .listen-arrow-right{right:4px}
  @media (max-width:640px){
    .listen-arrow{display:none}
    .listen-rail{padding-left:16px;padding-right:16px}
  }
  .listen-card{
    flex:0 0 228px;
    max-width:248px;
    scroll-snap-align:start;
    padding:8px 8px 12px;
    border-radius:20px;
    border:1px solid var(--border);
    background:linear-gradient(180deg,rgba(255,255,255,.055),rgba(255,255,255,.02));
    transition:transform .25s ease,border-color .25s ease,box-shadow .25s ease;
  }
  .listen-card:hover{transform:translateY(-3px);border-color:rgba(231,169,97,.35)}
  .listen-card.is-playing{
    border-color:rgba(231,169,97,.6);
    box-shadow:0 0 0 1px rgba(231,169,97,.25),0 22px 50px -24px rgba(231,169,97,.55);
  }
  .listen-cover{
    position:relative;display:block;width:100%;aspect-ratio:1;
    border-radius:14px;border:none;padding:0;cursor:pointer;overflow:hidden;
    background:
      radial-gradient(120% 90% at 85% 0%,color-mix(in srgb,var(--c2,#E7A961) 70%,transparent),transparent 60%),
      radial-gradient(90% 80% at 0% 100%,color-mix(in srgb,var(--c2,#E7A961) 28%,transparent),transparent 70%),
      linear-gradient(160deg,var(--c1,#14101c) 0%,#09080c 100%);
    box-shadow:inset 0 0 0 1px rgba(255,255,255,.06);
  }
  .listen-cover:focus-visible{outline:2px solid var(--brass);outline-offset:3px}
  .listen-cover-img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
  .listen-art{position:absolute;inset:0;pointer-events:none}
  .listen-art-glow{position:absolute;width:70%;height:70%;left:15%;top:6%;border-radius:50%;
    background:radial-gradient(circle,rgba(231,169,97,.28),transparent 65%);filter:blur(6px);
    animation:lglow 6s ease-in-out infinite}
  @keyframes lglow{50%{transform:scale(1.12);opacity:.75}}
  .listen-art-diamond{position:absolute;width:30%;aspect-ratio:1;left:35%;top:16%;
    border-radius:28%;transform:rotate(45deg);
    background:linear-gradient(135deg,rgba(255,255,255,.22),rgba(255,255,255,.04));
    border:1px solid rgba(255,255,255,.28);box-shadow:0 10px 30px -8px rgba(0,0,0,.6)}
  .listen-tag{position:absolute;top:10px;left:10px;display:inline-flex;align-items:center;gap:6px;
    padding:4px 9px 4px 7px;border-radius:999px;background:rgba(8,7,10,.55);
    border:1px solid rgba(255,255,255,.12);backdrop-filter:blur(8px);
    color:#F4F1EC;font-size:10.5px;font-weight:700;letter-spacing:.02em}
  .listen-tag-mark{width:9px;height:9px;border-radius:2.5px;transform:rotate(45deg);background:#CD8921}
  .listen-card.is-playing .listen-tag{background:rgba(205,137,33,.92);color:#130D04;border-color:transparent}
  .listen-card.is-playing .listen-tag-mark{background:#130D04}
  .listen-wave{position:absolute;left:12px;right:12px;bottom:16px;height:30%;
    display:flex;align-items:flex-end;gap:2px;pointer-events:none}
  .listen-wave i{flex:1;min-width:2px;height:calc(var(--h) * 100%);border-radius:2px;
    background:rgba(255,255,255,.38);transform-origin:bottom;transition:background .2s}
  .listen-wave i.past{background:#E7A961}
  .listen-card.is-playing .listen-wave i{animation:lwave .9s ease-in-out infinite alternate;animation-delay:var(--d)}
  @keyframes lwave{from{transform:scaleY(.55)}to{transform:scaleY(1)}}
  .listen-play{position:absolute;right:12px;top:50%;transform:translateY(-70%);
    width:48px;height:48px;border-radius:999px;display:grid;place-items:center;
    background:rgba(244,241,236,.95);color:#0B0A0F;
    box-shadow:0 10px 24px -8px rgba(0,0,0,.7);transition:transform .2s ease,background .2s}
  .listen-play svg{margin-left:2px}
  .listen-play.on svg{margin-left:0}
  .listen-cover:hover .listen-play{transform:translateY(-70%) scale(1.07)}
  .listen-play.on{background:linear-gradient(180deg,#F2B544,#CD8921);color:#130D04}
  .listen-spin{width:18px;height:18px;border-radius:50%;border:2px solid rgba(11,10,15,.25);border-top-color:#0B0A0F;animation:lspin .8s linear infinite}
  @keyframes lspin{to{transform:rotate(360deg)}}
  .listen-progress{position:absolute;left:0;right:0;bottom:0;height:3px;background:rgba(255,255,255,.08)}
  .listen-progress span{display:block;height:100%;background:linear-gradient(90deg,#CD8921,#F2B544);transform-origin:left;transition:transform .25s linear}
  .listen-meta{margin-top:11px;padding:0 4px}
  .listen-track-title{font-size:15px;font-weight:700;letter-spacing:-.01em;color:var(--text);
    overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .listen-track-artist{margin-top:5px;font-size:12.5px;color:var(--muted);
    display:flex;align-items:center;gap:6px;white-space:nowrap;overflow:hidden;font-variant-numeric:tabular-nums}
  .listen-genre{padding:2px 8px;border-radius:999px;background:rgba(231,169,97,.14);color:var(--brass);font-weight:650;font-size:11.5px}
  .listen-dot{opacity:.5}
  @media (max-width:640px){
    .listen-card{flex-basis:min(72vw,236px)}
    .listen-play{width:52px;height:52px}
  }
  @media (prefers-reduced-motion:reduce){
    .listen-art-glow,.listen-card.is-playing .listen-wave i{animation:none}
    .listen-card,.listen-card:hover{transform:none}
  }
  .listen-cta-row{text-align:center;margin-top:8px}
  .listen-cta{
    display:inline-flex;justify-content:center;
    padding:12px 28px;border-radius:999px;
    font-size:14.5px;font-weight:650;
  }
  .listen-footnote{margin:10px 0 0;font-size:12.5px;color:var(--faint)}
  html[data-theme="light"] .listen-arrow{
    background:rgba(255,255,255,.92);
  }
  html[data-theme="light"] .listen-play{
    background:rgba(255,255,255,.85);
    color:#1A1208;
  }

  /* —— Product demo (desktop workspace screenshots) —— */
  .product-demo{
    margin:36px auto 12px;
    width:100%;
    max-width:100%;
    padding:0;
    box-sizing:border-box;
  }
  .product-demo-card{
    border-radius:20px;
    border:1px solid var(--border);
    background:linear-gradient(180deg,rgba(255,255,255,.05),rgba(255,255,255,.02));
    box-shadow:0 32px 64px -40px rgba(0,0,0,.75);
    padding:22px 16px 20px;
    text-align:left;
    width:100%;
    box-sizing:border-box;
  }
  .product-demo-title{
    margin:0 0 10px;
    font-family:var(--serif,Georgia,serif);
    font-size:clamp(1.35rem,3vw,1.85rem);
    font-weight:500;
    letter-spacing:-0.02em;
    line-height:1.2;
    color:var(--text);
  }
  .product-demo-body{
    margin:0 0 16px;
    font-size:14.5px;
    line-height:1.55;
    color:var(--muted);
    max-width:56ch;
  }
  .product-demo-frame{
    border-radius:14px;
    overflow:hidden;
    border:1px solid var(--border);
    background:#0a0a0c;
    width:100%;
    margin:0;
    /* No forced aspect-ratio — keep natural image height */
  }
  .product-demo-img{
    width:100%;
    height:auto;
    max-width:100%;
    display:block;
    object-fit:contain;
    object-position:center top;
    vertical-align:top;
  }
  .product-demo-dots{
    display:flex;
    justify-content:center;
    gap:8px;
    margin:14px 0 4px;
    pointer-events:none;
  }
  .product-demo-dot{
    width:7px;height:7px;border-radius:999px;
    background:rgba(255,255,255,.22);
    display:inline-block;
  }
  .product-demo-dot.on{background:var(--brass,#e7a961);width:18px}
  .product-demo-cta{margin-top:14px;text-align:center}
  .product-demo-cta .primary{
    display:inline-flex;justify-content:center;
    padding:12px 28px;border-radius:999px;
    font-size:14.5px;font-weight:650;
  }
  html[data-theme="light"] .product-demo-card{
    background:linear-gradient(180deg,#fff,rgba(255,255,255,.92));
    box-shadow:0 24px 48px -28px rgba(0,0,0,.18);
  }
  html[data-theme="light"] .product-demo-dot{background:rgba(0,0,0,.18)}
  @media (min-width:720px){
    .product-demo{
      margin-top:48px;
      position:relative;
      left:50%;
      transform:translateX(-50%);
      width:min(100vw - 48px, 1100px);
      max-width:1100px;
    }
    .product-demo-card{padding:28px 28px 24px;border-radius:24px}
    .product-demo-frame{border-radius:16px}
  }
  @media (min-width:1100px){
    .product-demo{
      width:min(100vw - 64px, 1280px);
      max-width:1280px;
    }
    .product-demo-card{padding:32px 40px 28px}
    .product-demo-body{font-size:15.5px;max-width:64ch}
  }
  @media (min-width:1400px){
    .product-demo{
      width:min(100vw - 80px, 1400px);
      max-width:1400px;
    }
  }


  .motion-sections{
    margin:56px 0 24px;
    padding:0 4px;
  }
  .motion-head{margin-bottom:28px}
  .motion-card-featured{
    margin-bottom:28px;
    max-width:440px;
    margin-left:auto;
    margin-right:auto;
  }
  @media (min-width:900px){
    .motion-card-featured{
      max-width:100%;
      display:grid;
      grid-template-columns:1fr minmax(280px, 360px);
      gap:28px 36px;
      align-items:center;
      margin-bottom:40px;
    }
    .motion-card-featured .motion-copy{text-align:left}
    .motion-card-featured .motion-body{max-width:36ch}
    .motion-card-featured .motion-frame{max-width:360px;margin:0 auto}
    .motion-card-landscape.motion-card-featured .motion-frame{max-width:100%!important}
  }

  .motion-grid{
    display:grid;
    gap:28px;
    grid-template-columns:1fr;
  }
  .motion-card{
    display:flex;
    flex-direction:column;
    gap:16px;
  }
  .motion-kicker{
    margin:0 0 6px;
    font-size:11px;
    font-weight:700;
    letter-spacing:.12em;
    text-transform:uppercase;
    color:var(--brass,#e7a961);
  }
  .motion-title{
    margin:0 0 8px;
    font-family:Fraunces,serif;
    font-weight:500;
    font-size:clamp(1.25rem,3.5vw,1.65rem);
    color:var(--text,#f4f1ec);
  }
  .motion-body{
    margin:0;
    font-size:14.5px;
    line-height:1.55;
    color:var(--muted,#9b96a3);
    max-width:42ch;
  }
  .motion-frame{
    position:relative;
    width:100%;
    max-width:440px;
    margin:0 auto;
    aspect-ratio:4/5;
    border-radius:24px;
    overflow:hidden;
    background:#050508;
    box-shadow:0 24px 48px -28px rgba(0,0,0,.55);
    border:1px solid rgba(255,255,255,.07);
  }
  /* Landscape stages must win over base 4/5 + featured 360px cap */
  .motion-frame.landscape{
    aspect-ratio:16/9 !important;
    max-width:100% !important;
    width:100%;
  }
  .motion-card-landscape{
    max-width:100%;
  }
  .motion-card-landscape .motion-frame{
    max-width:100% !important;
  }
  @media (min-width:900px){
    .motion-card-landscape.motion-card-featured{
      grid-template-columns:1fr minmax(360px, 640px);
    }
  }
  .motion-frame.ready .motion-skeleton{opacity:0;pointer-events:none}
  .motion-skeleton{
    position:absolute;inset:0;
    background:linear-gradient(120deg,rgba(255,255,255,.04),rgba(231,169,97,.08),rgba(255,255,255,.04));
    background-size:200% 100%;
    animation:motionShimmer 1.4s ease-in-out infinite;
    transition:opacity .35s ease;
  }
  @keyframes motionShimmer{
    0%{background-position:100% 0}
    100%{background-position:-100% 0}
  }
  .motion-iframe{
    position:absolute;inset:0;
    width:100%;height:100%;
    border:0;
    display:block;
    background:transparent;
  }
  html[data-theme="light"] .motion-title{color:var(--text)}
  html[data-theme="light"] .motion-body{color:var(--muted)}
  html[data-theme="light"] .motion-frame{
    box-shadow:0 20px 40px -24px rgba(0,0,0,.2);
    border-color:rgba(0,0,0,.08);
  }
  @media (min-width:900px){
    .motion-sections{margin:72px 0 32px}
    .motion-card-featured{
    margin-bottom:28px;
    max-width:440px;
    margin-left:auto;
    margin-right:auto;
  }
  @media (min-width:900px){
    .motion-card-featured{
      max-width:100%;
      display:grid;
      grid-template-columns:1fr minmax(280px, 360px);
      gap:28px 36px;
      align-items:center;
      margin-bottom:40px;
    }
    .motion-card-featured .motion-copy{text-align:left}
    .motion-card-featured .motion-body{max-width:36ch}
    .motion-card-featured .motion-frame{max-width:360px;margin:0 auto}
    .motion-card-landscape.motion-card-featured .motion-frame{max-width:100%!important}
  }

  .motion-grid{
      grid-template-columns:1fr 1fr;
      gap:32px;
      align-items:start;
    }
    .motion-frame{max-width:100%}
  }

  /* Footer banner follows the page content column (.wrap: 1120/1240/1320)
     instead of stretching full-bleed: the 1400px source upscaled and
     centre-cropped badly on desktop. Fixed aspect via height clamp +
     focal point keeps face, phone and logo mark in frame at every width. */
  .footer-banner{
    width:min(1120px,calc(100% - 40px));
    margin:48px auto 0;
    padding:0;
    line-height:0;
    overflow:hidden;
    background:#0a0a0a;
    border-radius:28px;
  }
  .footer-banner-img{
    width:100%;
    height:clamp(240px,44vw,420px);
    display:block;
    object-fit:cover;
    object-position:center 38%;
  }
  @media (min-width:900px){
    .footer-banner{width:min(1240px,calc(100% - 80px))}
    .footer-banner-img{height:clamp(360px,42vw,520px)}
  }
  @media (min-width:1400px){
    .footer-banner{width:min(1320px,calc(100% - 80px))}
  }
  @media (max-width:720px){
    .footer-banner{width:calc(100% - 32px);border-radius:20px;margin-top:40px}
    .footer-banner-img{height:clamp(200px,62vw,300px);object-position:58% 38%}
  }

  /* Conversion pass: clearer outcomes, lower-risk decisions and consistent next steps */
  .primary,.secondary,.footer-cta{transition:transform .18s ease,filter .18s ease,box-shadow .18s ease}
  .primary:hover,.footer-cta:hover{transform:translateY(-2px);filter:brightness(1.05);box-shadow:0 12px 28px -12px rgba(231,169,97,.55)}
  .secondary:hover{transform:translateY(-2px);border-color:rgba(231,169,97,.38)}
  .primary:focus-visible,.secondary:focus-visible,.ghost:focus-visible,.footer-cta:focus-visible{outline:2px solid var(--signal);outline-offset:3px}
  .section-head h2{font-size:clamp(1.9rem,4vw,2.7rem);line-height:1.12;letter-spacing:-.035em;text-wrap:balance}
  .section-head p{max-width:590px;margin-left:auto;margin-right:auto}
  .section-head .section-kicker{margin-bottom:12px;color:var(--brass);font-size:11px}
  .section-action{display:flex;flex-direction:column;align-items:center;gap:10px;margin-top:26px;text-align:center}
  .section-action .primary{padding:12px 24px;font-weight:700}
  .section-action>span{font-size:12.5px;line-height:1.45;color:var(--muted)}
  .outcome-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;max-width:960px;margin:0 auto}
  .outcome-card{position:relative;overflow:hidden;padding:26px 24px;border:1px solid var(--border);border-radius:22px;background:linear-gradient(145deg,rgba(255,255,255,.055),rgba(255,255,255,.02))}
  .outcome-card::after{content:"";position:absolute;width:120px;height:120px;right:-60px;top:-60px;border-radius:50%;background:rgba(123,235,212,.07);pointer-events:none}
  .outcome-number{display:inline-flex;margin-bottom:24px;color:var(--brass);font-size:11px;font-weight:750;letter-spacing:.12em}
  .outcome-card h3{font-family:Fraunces,Georgia,serif;font-size:1.25rem;font-weight:500;line-height:1.2;margin:0 0 10px;letter-spacing:-.02em}
  .outcome-card p{font-size:14px;line-height:1.6;color:var(--muted);margin:0}
  .inline-cta{display:flex;align-items:center;justify-content:space-between;gap:24px;max-width:960px;margin:16px auto 0;padding:20px 22px;border:1px solid rgba(231,169,97,.24);border-radius:20px;background:linear-gradient(110deg,rgba(231,169,97,.11),rgba(123,235,212,.055))}
  .inline-cta>div{display:flex;flex-direction:column;gap:5px}
  .inline-cta strong{font-size:15px;color:var(--text)}
  .inline-cta span{font-size:13px;line-height:1.45;color:var(--muted)}
  .inline-cta .primary{flex-shrink:0;font-weight:700}
  .cost-card{position:relative}
  .cost-card.studio-app{box-shadow:0 24px 60px -34px rgba(123,235,212,.38)}
  .cost-badge{position:absolute;top:18px;right:18px;padding:5px 9px;border-radius:999px;background:rgba(123,235,212,.12);border:1px solid rgba(123,235,212,.25);color:var(--signal);font-size:10px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
  .pricing-assurance{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:8px 22px;max-width:820px;margin:-14px auto 24px;color:var(--muted);font-size:12.5px}
  .pricing-assurance span{white-space:nowrap}
  .pricing-assurance span::first-letter{color:var(--signal)}
  .price-card{padding:24px 20px 20px;border-radius:22px;transition:transform .2s ease,border-color .2s ease,box-shadow .2s ease}
  .price-card:hover{transform:translateY(-4px);border-color:var(--border-hi);box-shadow:0 24px 50px -34px rgba(0,0,0,.7)}
  .price-card.featured{border-color:rgba(231,169,97,.6);box-shadow:0 24px 60px -30px rgba(231,169,97,.34)}
  .price-card.featured:hover{border-color:var(--brass)}
  .price-badge{top:16px;right:16px;font-size:9px;padding:4px 9px}
  .price-name{font-size:11px;margin-bottom:9px}
  .price-amount{font-size:2rem;margin-bottom:8px}
  .price-desc{min-height:34px;font-size:13px;line-height:1.45;margin-bottom:16px}
  .price-list li{font-size:13px;padding:7px 0;line-height:1.4}
  .price-card .primary.block,.price-card .secondary.block{padding:12px 14px;font-size:13px;font-weight:700}
  .price-note{max-width:680px;margin:20px auto 0;line-height:1.55}
  .faq-layout{display:grid;grid-template-columns:minmax(0,1fr) 280px;gap:24px;max-width:960px;margin:0 auto;align-items:start}
  .faq-layout .faq-list{max-width:none;width:100%}
  .faq-item{transition:border-color .18s ease,background .18s ease}
  .faq-item:hover{border-color:rgba(231,169,97,.25)}
  .faq-item[open]{border-color:rgba(231,169,97,.28);background:rgba(231,169,97,.045)}
  .faq-item summary{font-size:15px;line-height:1.4}
  .faq-cta{position:sticky;top:110px;padding:26px 22px;border:1px solid rgba(231,169,97,.28);border-radius:22px;background:linear-gradient(155deg,rgba(231,169,97,.12),rgba(123,235,212,.05));text-align:left}
  .faq-cta h3{font-family:Fraunces,Georgia,serif;font-size:1.45rem;font-weight:500;line-height:1.2;letter-spacing:-.025em;margin:0 0 10px}
  .faq-cta>p:not(.section-kicker){font-size:13.5px;line-height:1.55;color:var(--muted);margin:0 0 20px}
  .faq-cta .primary{font-weight:700}
  .faq-cta>span{display:block;margin-top:12px;text-align:center;font-size:11.5px;color:var(--muted)}
  .secondary.lg{font-size:15px;padding:13px 24px}
  .bottom-cta{position:relative;overflow:hidden;margin-top:88px;padding:64px 32px;border-color:rgba(231,169,97,.3);background:radial-gradient(ellipse at 50% -10%,rgba(231,169,97,.18),transparent 58%),radial-gradient(ellipse at 90% 100%,rgba(123,235,212,.09),transparent 45%),rgba(255,255,255,.035);box-shadow:0 32px 80px -48px rgba(231,169,97,.35)}
  .bottom-cta h2{max-width:680px;margin:0 auto 14px;font-size:clamp(2rem,4.6vw,3.15rem);line-height:1.1;letter-spacing:-.035em;text-wrap:balance}
  .bottom-cta>p:not(.section-kicker){max-width:570px;margin:0 auto 26px;line-height:1.6}
  .bottom-cta-actions{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:12px}
  .bottom-cta-actions .primary{font-weight:750}
  .bottom-cta-note{display:block;margin-top:18px;font-size:12px;color:var(--muted)}
  .mobile-start{display:none}
  html[data-theme="light"] .outcome-card{background:#fff;box-shadow:var(--shadow)}
  html[data-theme="light"] .inline-cta{background:linear-gradient(110deg,rgba(196,120,32,.1),rgba(10,143,122,.06))}
  html[data-theme="light"] .cost-badge{background:rgba(10,143,122,.09)}
  html[data-theme="light"] .faq-item[open]{background:#FFFCF7}
  html[data-theme="light"] .faq-cta{background:linear-gradient(155deg,rgba(196,120,32,.1),rgba(10,143,122,.05))}
  @media (min-width:1100px){
    .price-card.featured{transform:translateY(-8px)}
    .price-card.featured:hover{transform:translateY(-12px)}
  }
  @media (max-width:800px){
    .faq-layout{grid-template-columns:1fr;max-width:680px}
    .faq-cta{position:static;text-align:center}
    .faq-cta .primary{max-width:320px;margin:0 auto}
  }
  @media (max-width:720px){
    .section{margin-top:68px}
    .section-head{margin-bottom:28px}
    .section-head h2{font-size:clamp(1.65rem,8vw,2rem)}
    .outcome-grid{grid-template-columns:1fr;gap:10px}
    .outcome-card{padding:20px;border-radius:18px}
    .outcome-number{margin-bottom:12px}
    .outcome-card h3{font-size:1.18rem;margin-bottom:7px}
    .outcome-card p{font-size:13.5px;line-height:1.5}
    .inline-cta{flex-direction:column;align-items:stretch;text-align:center;gap:16px;padding:20px 18px}
    .inline-cta .primary{width:100%}
    .cost-badge{top:14px;right:14px;font-size:9px}
    .pricing-assurance{gap:7px 14px;margin:-6px auto 20px;font-size:11.5px}
    .price-card{padding:24px 22px 20px}
    .price-desc{min-height:0}
    .bottom-cta{margin-top:68px;padding:40px 20px;border-radius:22px}
    .bottom-cta h2{font-size:clamp(1.8rem,8.5vw,2.35rem)}
    .bottom-cta-actions{flex-direction:column;align-items:stretch}
    .bottom-cta-actions .primary,.bottom-cta-actions .secondary{width:100%}
    .site-footer{padding-bottom:112px}
    .mobile-start{position:fixed;display:flex;align-items:center;justify-content:space-between;gap:12px;left:12px;right:12px;bottom:12px;z-index:70;padding:10px 10px 10px 16px;border:1px solid rgba(255,255,255,.14);border-radius:18px;background:rgba(15,15,20,.92);box-shadow:0 16px 44px rgba(0,0,0,.45);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px)}
    .mobile-start>div{display:flex;flex-direction:column;gap:2px;min-width:0}
    .mobile-start strong{font-size:13px;color:var(--text)}
    .mobile-start span{font-size:10.5px;color:var(--muted);white-space:nowrap}
    .mobile-start .primary{flex-shrink:0;padding:11px 16px;font-size:13px;font-weight:750}
    html[data-theme="light"] .mobile-start{background:rgba(255,251,246,.94);border-color:rgba(48,36,22,.14);box-shadow:0 16px 40px rgba(40,28,12,.18)}
  }
  @media (max-width:360px){
    .mobile-start{left:8px;right:8px;bottom:8px;padding-left:12px}
    .mobile-start strong{font-size:12px}
    .mobile-start span{font-size:9.5px}
    .mobile-start .primary{padding:10px 13px}
  }

  /* step visuals (How it works) */
  .pipe-viz{position:relative;overflow:hidden;gap:2px;display:flex!important;align-items:flex-end;justify-content:center;padding:8px}
  .pipe-viz i{display:block;width:4px;border-radius:2px;background:var(--brass);height:30%;animation:pv 1.6s ease-in-out infinite alternate;animation-delay:calc(var(--i,0) * .25s)}
  .pipe-viz i:nth-child(2){animation-delay:calc(var(--i,0) * .25s + .15s)}
  .pipe-viz i:nth-child(3){animation-delay:calc(var(--i,0) * .25s + .3s)}
  .pipe-viz i:nth-child(4){animation-delay:calc(var(--i,0) * .25s + .45s)}
  @keyframes pv{to{height:90%}}
  .pv-plan{align-items:center;flex-direction:column;gap:3px}
  .pv-plan i{width:22px;height:4px!important;animation:pvw 2.4s ease-in-out infinite;opacity:.35}
  @keyframes pvw{0%,100%{opacity:.35}25%{opacity:1}}
  .pv-plan i:nth-child(2){animation-delay:.6s}.pv-plan i:nth-child(3){animation-delay:1.2s}.pv-plan i:nth-child(4){animation-delay:1.8s}
  .pv-mic i{border-radius:50%;width:6px;height:6px!important;animation:pvm 1.4s ease-out infinite}
  @keyframes pvm{0%{transform:scale(.6);opacity:.4}50%{transform:scale(1.25);opacity:1}100%{transform:scale(.6);opacity:.4}}
  .pv-stack{flex-direction:column;align-items:center;gap:3px}
  .pv-stack i{width:24px;height:4px!important;animation:pvs 2s ease-in-out infinite}
  @keyframes pvs{0%{transform:translateX(-6px);opacity:.3}40%,100%{transform:none;opacity:1}}
  .pv-stack i:nth-child(2){animation-delay:.2s}.pv-stack i:nth-child(3){animation-delay:.4s}.pv-stack i:nth-child(4){animation-delay:.6s}
  .pv-master i:nth-child(1){height:40%}.pv-master i:nth-child(2){height:60%}.pv-master i:nth-child(3){height:80%}.pv-master i:nth-child(4){height:95%}
  .pv-master i{animation:pvg 2s ease-in-out infinite}
  @keyframes pvg{0%,100%{filter:brightness(.7)}50%{filter:brightness(1.3)}}
  /* cost bars (value) */
  .cost-bars{max-width:900px;margin:20px auto 0;padding:18px 20px;border-radius:16px;border:1px solid var(--border);background:var(--surface)}
  .cb-row{display:grid;grid-template-columns:120px 1fr 110px;align-items:center;gap:12px;padding:6px 0}
  .cb-name{font-size:13.5px;color:var(--muted)}
  .cb-us .cb-name,.cb-us .cb-val{color:var(--brass);font-weight:650}
  .cb-val{font-size:14px;text-align:right;color:var(--text);white-space:nowrap}
  .cb-track{height:12px;border-radius:99px;background:rgba(255,255,255,.05);overflow:hidden}
  .cb-fill{display:block;height:100%;border-radius:99px;transform-origin:left;animation:cbgrow 1.6s cubic-bezier(.2,.7,.2,1) both}
  .cb-studio{width:100%;background:linear-gradient(90deg,rgba(255,255,255,.18),rgba(255,255,255,.35))}
  .cb-ap{width:2.5%;min-width:10px;background:var(--brass);animation-delay:.4s}
  @keyframes cbgrow{from{transform:scaleX(0)}to{transform:scaleX(1)}}
  .cb-note{margin:10px 0 0;font-size:13.5px;color:var(--muted);text-align:center}
  @media (max-width:560px){.cb-row{grid-template-columns:90px 1fr 84px;gap:8px}.cb-val{font-size:12.5px}}
  /* compare punchline */
  .vs-punch{max-width:900px;margin:20px auto 0;display:grid;grid-template-columns:1fr 1fr;gap:12px}
  .vp-card{padding:16px 18px;border-radius:16px;border:1px solid var(--border);background:var(--surface);display:flex;flex-direction:column;gap:4px}
  .vp-us{border-color:rgba(231,169,97,.4);background:rgba(231,169,97,.08)}
  .vp-price{font-family:Fraunces,serif;font-size:1.8rem;color:var(--text)}
  .vp-us .vp-price{color:var(--brass)}
  .vp-what{font-size:13.5px;color:var(--muted);line-height:1.4}
  @media (max-width:560px){.vs-punch{grid-template-columns:1fr}}
  @media (prefers-reduced-motion:reduce){
    .primary,.secondary,.footer-cta,.price-card{transition:none}
    .primary:hover,.secondary:hover,.footer-cta:hover,.price-card:hover,.price-card.featured:hover{transform:none}
    .pipe-viz i,.cb-fill{animation:none!important}
  }

`;
