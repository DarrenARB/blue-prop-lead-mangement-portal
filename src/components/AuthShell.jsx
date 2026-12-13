// Full-screen photo frame for sign-in, first-run setup and forced password change: Cape Town homes at blue hour,
// a navy wash over the left where a white card holds the form, and the brand above it.
import bgWide from "../assets/login/login-bg.webp";
import bgJpg from "../assets/login/login-bg.jpg";
import bgMid from "../assets/login/login-bg-1280.webp";
import bgPhone from "../assets/login/login-bg-phone.webp";

const bgVars = {
  "--auth-bg": `image-set(url("${bgWide}") type("image/webp"), url("${bgJpg}") type("image/jpeg"))`,
  "--auth-bg-fallback": `url("${bgJpg}")`,
  "--auth-bg-mid": `image-set(url("${bgMid}") type("image/webp"), url("${bgJpg}") type("image/jpeg"))`,
  "--auth-bg-phone": `url("${bgPhone}")`,
};

export default function AuthShell({ children, kicker = "Welcome back", title }) {
  return (
    <div className="auth" style={bgVars}>
      <div className="auth-bg" aria-hidden="true" />
      <div className="auth-wash" aria-hidden="true" />
      <div className="auth-col">
        <header className="auth-brand">
          <img src="./brand/blue-property-group-logo.png" alt="Blue Property Group" />
          <span>WhatsApp Lead Portal</span>
        </header>
        <main className="auth-main">
          <p className="auth-kicker">{kicker}</p>
          <h1 className="auth-title">{title ?? <>Every lead, every reply, <span className="hl">one place</span>.</>}</h1>
          <div className="auth-panel">{children}</div>
        </main>
        <footer className="auth-foot">
          <span>Campaigns from your own WhatsApp number · replies in one inbox · hot leads ready for the CRM</span>
          <span className="auth-by">Built by Fin-Link</span>
        </footer>
      </div>
    </div>
  );
}
