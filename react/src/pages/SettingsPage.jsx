export default function SettingsPage({ profile, displayName, onEditProfile, onSignOut }) {
  return <section className="hn-settings-page" aria-labelledby="hn-settings-title">
    <header className="hn-settings-heading">
      <span className="hn-page-kicker">YOUR ACCOUNT</span>
      <h1 id="hn-settings-title">Settings</h1>
      <p>Manage your Hot-noodles account and personal details.</p>
    </header>
    <section className="hn-settings-section" aria-labelledby="hn-settings-account-title">
      <div className="hn-settings-section-heading">
        <div><h2 id="hn-settings-account-title">Account</h2><p>Your public identity on Hot-noodles.</p></div>
      </div>
      <div className="hn-settings-account">
        <div className="hn-settings-avatar">{profile?.avatar_url ? <img src={profile.avatar_url} alt="" /> : <span>{displayName.slice(0,1).toUpperCase()}</span>}</div>
        <div className="hn-settings-identity"><strong>{displayName}</strong><span>{profile?.username ? `@${profile.username}` : 'Username not set'}</span></div>
        <button type="button" onClick={onEditProfile}>Edit profile</button>
      </div>
    </section>
    <section className="hn-settings-section" aria-labelledby="hn-settings-access-title">
      <div className="hn-settings-section-heading"><div><h2 id="hn-settings-access-title">Account access</h2><p>End your current session on this device.</p></div></div>
      <button type="button" className="hn-settings-signout" onClick={onSignOut}>Sign out</button>
    </section>
  </section>
}
