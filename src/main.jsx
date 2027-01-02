import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowUpRight, Bookmark, Building2, CheckCircle2, ChevronDown, ChevronRight, Download, FileText, GraduationCap, LayoutDashboard, LogIn, LogOut, Menu, Plus, Radar, Search, ShieldCheck, Sparkles, Users, X, Zap } from 'lucide-react';
import './styles.css';
import { createPlayer, createScoutingNote, generateScoutingReport, getSession, loadNotes, loadPlayers, loadReports, loadWatchlist, saveReport, signIn, signOut, signUp, requestAdminRecovery, completeAdminRecovery, uploadPlayerPhoto, wtsConfigured, subscribeToAuth, toggleWatchlist, loadWorkspaces, switchWorkspace } from './wts-api.js';

const nav = [
  { key: 'dashboard', label: 'Overview', icon: LayoutDashboard },
  { key: 'discover', label: 'Discover Talent', icon: Radar },
  { key: 'players', label: 'Players', icon: Users },
  { key: 'shortlist', label: 'Shortlists', icon: Bookmark },
  { key: 'crm', label: 'Scout CRM', icon: Activity },
  { key: 'reports', label: 'Reports', icon: FileText },
  { key: 'clubs', label: 'Clubs', icon: Building2 },
  { key: 'academy', label: 'Academy', icon: GraduationCap },
];

function initials(name = '') { return name.split(' ').map(x => x[0]).join('').slice(0, 2).toUpperCase() || 'PL'; }

function App() {
  const [session, setSession] = useState(null);
  const [workspaces, setWorkspaces] = useState([]);
  const [ready, setReady] = useState(!wtsConfigured);
  const [page, setPage] = useState('dashboard');
  const [players, setPlayers] = useState([]);
  const [watchlist, setWatchlist] = useState([]);
  const [selected, setSelected] = useState(null);
  const [query, setQuery] = useState('');
  const [position, setPosition] = useState('All positions');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [modal, setModal] = useState(null);
  const [authMode, setAuthMode] = useState('signin');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [installPrompt, setInstallPrompt] = useState(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [reportsVersion, setReportsVersion] = useState(0);
  const [notesVersion, setNotesVersion] = useState(0);
  const toastTimer = useRef(null);

  useEffect(() => {
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
    setIsInstalled(Boolean(standalone));
    const onBeforeInstall = event => { event.preventDefault(); setInstallPrompt(event); };
    const onInstalled = () => { setInstallPrompt(null); setIsInstalled(true); showToast('WTS Scout installed successfully.'); };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    return () => { window.removeEventListener('beforeinstallprompt', onBeforeInstall); window.removeEventListener('appinstalled', onInstalled); };
  }, []);

  useEffect(() => {
    if (!wtsConfigured) {
      Promise.all([loadPlayers(), loadWatchlist(null)])
        .then(([rows, ids]) => { setPlayers(rows); setWatchlist(ids); setReady(true); })
        .catch(error => { setReady(true); showToast(error.message || 'Could not load preview data.'); });
      return undefined;
    }
    getSession().then(s => { setSession(s); setReady(true); }).catch(() => setReady(true));
    return subscribeToAuth(s => setSession(s));
  }, []);
  useEffect(() => {
    if (!session?.user?.id || !wtsConfigured) { setWorkspaces([]); return; }
    let active = true;
    loadWorkspaces().then(rows => { if (active) setWorkspaces(rows); })
      .catch(error => { if (active) showToast(error.message || 'Could not load workspaces.'); });
    return () => { active = false; };
  }, [session?.user?.id, session?.workspace?.id]);
  useEffect(() => {
    if (!session?.user?.id || !wtsConfigured) return;
    let active = true;
    Promise.all([loadPlayers(), loadWatchlist(session.user.id)])
      .then(([rows, ids]) => { if (active) { setPlayers(rows); setWatchlist(ids); } })
      .catch(error => { if (active) showToast(error.message || 'Could not load scouting data.'); });
    return () => { active = false; };
  }, [session?.user?.id, session?.workspace?.id]);
  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current); }, []);

  function showToast(message) {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = window.setTimeout(() => { setToast(''); toastTimer.current = null; }, 3500);
  }
  async function handleInstall() {
    if (installPrompt) {
      try {
        await installPrompt.prompt();
        const choice = await installPrompt.userChoice;
        if (choice?.outcome === 'accepted') setIsInstalled(true);
      } catch { showToast('Installation could not start. Use your browser menu to install WTS Scout.'); }
      finally { setInstallPrompt(null); }
      return;
    }
    const ios = /iphone|ipad|ipod/i.test(window.navigator.userAgent);
    showToast(ios ? 'To install: tap Share, then Add to Home Screen.' : 'Open your browser menu and choose Install app or Add to Home screen.');
  }
  async function handleWorkspaceChange(event) {
    const workspaceId = event.target.value;
    if (!workspaceId || workspaceId === session?.workspace?.id) return;
    setBusy(true);
    try { await switchWorkspace(workspaceId); showToast('Workspace switched.'); }
    catch (error) { showToast(error.message || 'Could not switch workspace.'); }
    finally { setBusy(false); }
  }
  async function handleAuth(values) {
    setBusy(true);
    try {
      if (authMode === 'signin') {
        const { error } = await signIn(values.email, values.password);
        if (error) throw error;
      } else if (authMode === 'recover') {
        if (values.recoveryStage === 'request') {
          const { error } = await requestAdminRecovery(values.email);
          if (error) throw error;
          showToast('If this is the authorised administrator address, a verification code has been sent.');
          return { recoverySent: true };
        }
        const { error } = await completeAdminRecovery(values.email, values.code, values.password, values.name);
        if (error) throw error;
        showToast('Administrator access recovered. You are signed in.');
      } else {
        const { error, data } = await signUp(values.email, values.password, values.name, values.role);
        if (error) throw error;
        if (!data?.session) showToast('Account created. Check your email to confirm the account, then sign in.');
        else setModal(null);
      }
      return { done: true };
    } catch (error) {
      showToast(error.message || 'Authentication failed.');
      return null;
    } finally { setBusy(false); }
  }
  async function handleAddPlayer(form) {
    setBusy(true);
    try {
      const payload = { full_name: form.name, position: form.position, secondary_position: form.secondary || null, preferred_foot: form.foot, nationality: form.nationality, city: form.city, current_club: form.club, league: form.league, status: 'Emerging', bio: form.bio, strengths: form.strengths.split(',').map(x => x.trim()).filter(Boolean), age: Number(form.age) || null, fit_score: null };
      const row = await createPlayer(payload, session?.user?.id || null); setPlayers(p => [row, ...p]); setSelected(row); setModal(null); showToast('Player profile created.');
    } catch (error) { showToast(error.message || 'Could not create player.'); } finally { setBusy(false); }
  }
  async function handleShortlist(player) {
    const active = watchlist.includes(player.id); setWatchlist(ids => active ? ids.filter(id => id !== player.id) : [...ids, player.id]);
    try { await toggleWatchlist(session?.user?.id, player.id, active); showToast(active ? 'Removed from shortlist.' : 'Added to shortlist.'); }
    catch (error) { setWatchlist(ids => active ? [...ids, player.id] : ids.filter(id => id !== player.id)); showToast(error.message || 'Could not update shortlist.'); }
  }
  async function handleSaveNote(playerId, note, stage) { try { await createScoutingNote(session?.user?.id, playerId, note, stage); setNotesVersion(version => version + 1); showToast('Scout note saved.'); return true; } catch (error) { showToast(error.message || 'Could not save note.'); return false; } }
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return players.filter(player => {
      const haystack = `${player.full_name || ''} ${player.position || ''} ${player.secondary_position || ''} ${player.nationality || ''} ${player.current_club || ''} ${player.city || ''}`.toLowerCase();
      return (!term || haystack.includes(term)) && (position === 'All positions' || player.position === position || player.secondary_position === position);
    });
  }, [players, query, position]);

  if (!ready) return <div className="loading-screen"><div className="loading-mark">WTS</div><div>Connecting to WTS Scout…</div></div>;
  if (wtsConfigured && !session) return <AuthScreen mode={authMode} setMode={setAuthMode} onSubmit={handleAuth} busy={busy} toast={toast} onInstall={handleInstall} showInstall={!isInstalled} />;
  const navigate = key => { setPage(key); setMobileOpen(false); };
  return <div className="app-shell">
    {toast && <div className="toast"><CheckCircle2 size={16}/>{toast}</div>}
    <aside className={mobileOpen ? 'sidebar mobile-open' : 'sidebar'}>
      <div className="brand"><img className="brand-logo" src="/wts-scout-approved-logo.svg" alt="WTS Scout crest"/><div><div className="brand-name">WTS Scout</div><div className="brand-sub">Talent intelligence</div></div><button className="icon-btn mobile-close" onClick={() => setMobileOpen(false)}><X size={18}/></button></div>
      <div className="workspace"><div className="workspace-dot"/><div className="workspace-switcher"><div className="workspace-label">ACTIVE WORKSPACE</div><select aria-label="Active workspace" className="workspace-select" value={session?.workspace?.id || ''} onChange={handleWorkspaceChange} disabled={busy || workspaces.length < 2}><option value={session?.workspace?.id || ''}>{session?.workspace?.name || 'Scout Workspace'}</option>{workspaces.filter(item => item.id !== session?.workspace?.id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div><ChevronDown size={15}/></div>
      <nav className="nav">{nav.map(item => { const Icon = item.icon; return <button key={item.key} className={page === item.key ? 'nav-item active' : 'nav-item'} onClick={() => navigate(item.key)}><Icon size={18}/><span>{item.label}</span>{item.key === 'shortlist' && <span className="nav-count">{watchlist.length}</span>}</button>; })}</nav>
      <div className="sidebar-footer"><div className="footer-row"><ShieldCheck size={16}/><span>{wtsConfigured ? 'Secure workspace' : 'Demo workspace'}</span></div><div className="profile-mini"><div className="avatar avatar-w">{initials(session?.user?.user_metadata?.full_name || 'William April')}</div><div><div className="profile-name">{session?.user?.user_metadata?.full_name || 'William April'}</div><div className="profile-role">Scout workspace</div></div><ChevronRight size={15}/></div>{wtsConfigured && <button className="logout-btn" onClick={() => signOut()}><LogOut size={14}/> Sign out</button>}</div>
    </aside>
    {mobileOpen && <button className="sidebar-backdrop" aria-label="Close navigation" onClick={() => setMobileOpen(false)}/>}
    <main className="main">
      <header className="topbar"><button className="icon-btn mobile-menu" onClick={() => setMobileOpen(true)}><Menu size={20}/></button><div className="top-search"><Search size={17}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search players, clubs, positions…" aria-label="Search players, clubs and positions"/>{query && <button className="search-clear" aria-label="Clear search" title="Clear search" onClick={() => setQuery('')}><X size={15}/></button>}</div><div className="top-actions">{!isInstalled && <button className="install-btn" onClick={handleInstall}><Download size={15}/><span>Install app</span></button>}<div className="top-divider"/><div className="avatar avatar-w">{initials(session?.user?.user_metadata?.full_name || 'William April')}</div></div></header>
      {page === 'dashboard' && <Dashboard players={filtered} totalPlayers={players.length} watchlist={watchlist} navigate={navigate} onSelect={setSelected} onShortlist={handleShortlist} addPlayer={() => setModal({ type: 'player' })}/> } 
      {page === 'discover' && <Discover players={filtered} query={query} setQuery={setQuery} position={position} setPosition={setPosition} onSelect={setSelected} watchlist={watchlist} onShortlist={handleShortlist} openBrief={() => setModal({ type: 'brief' })}/>} 
      {page === 'players' && <Players players={filtered} watchlist={watchlist} onSelect={setSelected} onShortlist={handleShortlist} addPlayer={() => setModal({ type: 'player' })}/>} 
      {page === 'shortlist' && <Shortlist players={filtered.filter(p => watchlist.includes(p.id))} onSelect={setSelected} onShortlist={handleShortlist}/>} 
      {page === 'crm' && <CRM players={filtered} watchlist={watchlist} onSelect={setSelected}/>} 
      {page === 'reports' && <Reports key={reportsVersion} players={players} onSelect={setSelected} openReport={p => { setSelected(p); setModal({ type: 'report', player: p }); }}/>} 
      {page === 'clubs' && <OrganisationPage kind="club"/>} 
      {page === 'academy' && <OrganisationPage kind="academy"/>} 
    </main>
    {selected && <PlayerDrawer player={selected} userId={session?.user?.id || null} notesVersion={notesVersion} shortlisted={watchlist.includes(selected.id)} onClose={() => setSelected(null)} onShortlist={() => handleShortlist(selected)} onPhotoUploaded={avatarUrl => { const updated = { ...selected, avatar_url: avatarUrl }; setSelected(updated); setPlayers(rows => rows.map(row => row.id === updated.id ? updated : row)); showToast('Player photo updated.'); }} openReport={() => setModal({ type: 'report', player: selected })} openNote={() => setModal({ type: 'note', player: selected })}/>} 
    {modal?.type === 'player' && <Modal title="Create player profile" onClose={() => setModal(null)}><PlayerForm onSubmit={handleAddPlayer} busy={busy}/></Modal>}
    {modal?.type === 'report' && <Modal title={`AI scouting report · ${modal.player.full_name}`} wide onClose={() => setModal(null)}><ReportBuilder player={modal.player} onSave={async report => { try { await saveReport(session?.user?.id, modal.player.id, report); setReportsVersion(version => version + 1); setModal(null); showToast('Report saved to your scouting workspace.'); } catch (error) { showToast(error.message || 'Could not save scouting report.'); } }}/></Modal>}
    {modal?.type === 'note' && <Modal title={`Scout note · ${modal.player.full_name}`} onClose={() => setModal(null)}><NoteForm onSubmit={async (note, stage) => { const saved = await handleSaveNote(modal.player.id, note, stage); if (saved) setModal(null); }}/></Modal>}
        {modal?.type === 'brief' && <Modal title="New recruitment brief" onClose={() => setModal(null)}><BriefForm onSubmit={brief => { setQuery(brief); setPage('discover'); setModal(null); showToast('Brief applied to your discovery search.'); }}/></Modal>}
  </div>;
}

function AuthScreen({ mode, setMode, onSubmit, busy, toast, onInstall, showInstall }) {
  const title = mode === 'signin' ? 'Welcome back.' : mode === 'signup' ? 'Build your scouting identity.' : 'Recover administrator access.';
  const description = mode === 'signin' ? 'Sign in to your scouting workspace.' : mode === 'signup' ? 'Create a player, scout, club or academy account.' : 'Verify the administrator email address and set a new password.';
  return <div className="auth-shell">{toast && <div className="toast" role="alert"><X size={16}/>{toast}</div>}<div className="auth-card">
    <div className="auth-brand"><img className="brand-logo" src="/wts-scout-approved-logo.svg" alt="WTS Scout crest"/><div><strong>WTS Scout</strong><span>Talent intelligence platform</span></div>{showInstall && <button className="install-btn" onClick={onInstall}><Download size={14}/><span>Install</span></button>}</div>
    <div className="eyebrow"><span className="eyebrow-dot"/> SCOUT ACCESS</div>
    <h1>{title}</h1><p>{description}</p>
    <AuthForm key={mode} mode={mode} onSubmit={onSubmit} busy={busy}/>
    <div className="auth-switch">
      {mode === 'signin' ? <>New to WTS Scout? <button type="button" onClick={() => setMode('signup')}>Create account</button><span> · </span><button type="button" onClick={() => setMode('recover')}>Forgot password / admin access?</button></> :
       <><button type="button" onClick={() => setMode('signin')}>Back to sign in</button>{mode === 'signup' ? <> · Already have an account? <button type="button" onClick={() => setMode('signin')}>Sign in</button></> : null}</>}
    </div>
  </div></div>;
}
function AuthForm({ mode, onSubmit, busy }) {
  const [form, setForm] = useState({ name: '', email: '', password: '', code: '', role: 'scout' });
  const [recoverySent, setRecoverySent] = useState(false);
  const update = (key, value) => setForm(current => ({ ...current, [key]: value }));
  async function submit(event) {
    event.preventDefault();
    const result = await onSubmit({ ...form, recoveryStage: recoverySent ? 'complete' : 'request' });
    if (mode === 'recover' && result?.recoverySent) setRecoverySent(true);
  }
  return <form className="form-stack" onSubmit={submit}>
    {mode === 'signup' && <><label>Full name<input required value={form.name} onChange={e => update('name', e.target.value)} placeholder="Your name"/></label><label>Account type<select value={form.role} onChange={e => update('role', e.target.value)}><option value="scout">Scout</option><option value="player">Player</option><option value="club">Club</option><option value="academy">Academy</option></select></label></>}
    <label>Email<input required type="email" autoComplete="email" value={form.email} onChange={e => update('email', e.target.value)} placeholder="you@example.com"/></label>
    {mode === 'recover' && recoverySent && <>
      <label>Six-digit verification code<input required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={form.code} onChange={e => update('code', e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="000000"/></label>
      <label>New password<input required minLength={8} maxLength={128} autoComplete="new-password" type="password" value={form.password} onChange={e => update('password', e.target.value)} placeholder="At least 8 characters"/></label>
      <label>Full name (optional)<input value={form.name} onChange={e => update('name', e.target.value)} placeholder="Administrator name"/></label>
    </>}
    {mode !== 'recover' && <label>Password<input required minLength={8} maxLength={128} autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} type="password" value={form.password} onChange={e => update('password', e.target.value)} placeholder="Minimum 8 characters"/></label>}
    <button className="btn btn-primary full" disabled={busy}><LogIn size={16}/>{busy ? 'Working…' : mode === 'signin' ? 'Sign in' : mode === 'signup' ? 'Create account' : recoverySent ? 'Verify code and recover access' : 'Send verification code'}</button>
    {mode === 'recover' && recoverySent && <button type="button" className="text-btn" disabled={busy} onClick={async () => { const result = await onSubmit({ ...form, recoveryStage: 'request' }); if (result?.recoverySent) setRecoverySent(true); }}>Resend code</button>}
  </form>;
}

function Dashboard({ players, totalPlayers, watchlist, navigate, onSelect, onShortlist, addPlayer }) { return <section className="content"><div className="hero"><div><div className="eyebrow"><span className="eyebrow-dot"/> SCOUT INTELLIGENCE</div><h1>Find the next player<br/><span>before everyone else.</span></h1><p>Move from discovery to evidence. Search your talent network, build shortlists, record live observations and generate structured recruitment reports.</p><div className="hero-actions"><button className="btn btn-primary" onClick={() => navigate('discover')}><Radar size={17}/> Discover talent</button><button className="btn btn-secondary" onClick={() => navigate('crm')}><Activity size={17}/> Open CRM</button></div></div><div className="hero-visual"><div className="pitch-card"><div className="pitch-label">SCOUTING VIEW</div><div className="pitch-lines"/><div className="pitch-player p1">10</div><div className="pitch-player p2">8</div><div className="pitch-player p3">7</div><div className="pitch-player p4">11</div><div className="pitch-marker">EVIDENCE FIRST</div></div></div></div><div className="metric-grid"><Metric icon={Users} label="Players in network" value={totalPlayers.toString()} delta="Live profile database"/><Metric icon={Bookmark} label="Shortlisted" value={watchlist.length.toString()} delta="Your active watchlist"/></div><div className="section-head"><div><div className="eyebrow">MATCHED TALENT</div><h2>Players to watch</h2></div><button className="text-btn" onClick={() => navigate('discover')}>View all <ArrowUpRight size={15}/></button></div><div className="player-grid">{players.slice(0, 4).map(player => <PlayerCard key={player.id} player={player} onSelect={onSelect} shortlisted={watchlist.includes(player.id)} onShortlist={() => onShortlist(player)}/>)}</div>{!players.length && (totalPlayers === 0 ? <div className="onboarding-card"><div className="onboarding-icon"><Users size={22}/></div><div><h3>Start your scouting workspace</h3><p>Add your first player profile, or explore the database to begin building a shortlist.</p><div className="hero-actions"><button className="btn btn-primary" onClick={addPlayer}><Plus size={16}/> Add your first player</button><button className="btn btn-secondary" onClick={() => navigate('discover')}><Radar size={16}/> Explore talent</button></div></div></div> : <EmptyState title="No players match your search" description="Try another name, club, country or position."/>) }<div className="dashboard-bottom"><div className="intel-card"><div className="card-kicker"><Sparkles size={15}/> WTS MATCH ENGINE</div><h3>Turn a recruitment idea into a structured search.</h3><p>Describe the player you need in plain language, then review matching evidence rather than relying on a black-box conclusion.</p><button className="btn btn-dark" onClick={() => navigate('discover')}>Build recruitment brief <ChevronRight size={16}/></button></div><div className="activity-card"><div className="section-head small"><div><div className="eyebrow">WORKSPACE STATUS</div><h3>Scouting operations</h3></div><Zap size={17}/></div><StatusRow title="Discovery database" value="Online"/><StatusRow title="Player profiles" value={`${players.length} loaded`}/><StatusRow title="Shortlist workflow" value={`${watchlist.length} active`}/></div></div></section>; }
function Discover({ players, query, setQuery, position, setPosition, onSelect, watchlist, onShortlist, openBrief }) { return <section className="content"><div className="page-heading"><div><div className="eyebrow">RECRUITMENT SEARCH</div><h1>Discover talent</h1><p>Search by football profile, geography and club context.</p></div><button className="btn btn-primary" onClick={openBrief}><Sparkles size={16}/> New recruitment brief</button></div><div className="filter-panel"><div className="filter-search"><Search size={17}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Name, club, country, city…"/></div><select value={position} onChange={e => setPosition(e.target.value)}><option>All positions</option><option>GK</option><option>CB</option><option>LB</option><option>RB</option><option>CDM</option><option>CM</option><option>CAM</option><option>LW</option><option>RW</option><option>ST</option></select><div className="result-count"><strong>{players.length}</strong><span>matches</span></div></div><div className="result-bar"><span>Sorted by <strong>profile fit</strong></span><span><ShieldCheck size={14}/> Workspace profiles</span></div><div className="discover-layout"><div className="results-list">{players.length ? players.map(player => <SearchResult key={player.id} player={player} shortlisted={watchlist.includes(player.id)} onSelect={onSelect} onShortlist={() => onShortlist(player)}/>) : <EmptyState title="No matching players" description="Try a different name, club, country or position, or add a new player profile."/>}</div><aside className="brief-card"><div className="card-kicker"><Search size={15}/> SEARCH TIPS</div><h3>Find the right player faster</h3><p>Search by player name, position, club, country or city. Use the position filter to narrow the results.</p><div className="brief-tags"><span>Name</span><span>Position</span><span>Club</span><span>Location</span></div><div className="brief-line"><span>Matching profiles</span><strong>{players.length}</strong></div><button className="btn btn-secondary full" onClick={openBrief}>Build a recruitment search</button></aside></div></section>; }
function Players({ players, watchlist, onSelect, onShortlist, addPlayer }) { return <section className="content"><div className="page-heading"><div><div className="eyebrow">TALENT DATABASE</div><h1>Players</h1><p>Full profiles, football context, scouting history.</p></div><button className="btn btn-primary" onClick={addPlayer}><Plus size={17}/> Add player</button></div>{players.length ? <div className="player-grid large">{players.map(player => <PlayerCard key={player.id} player={player} onSelect={onSelect} shortlisted={watchlist.includes(player.id)} onShortlist={() => onShortlist(player)}/>)}</div> : <EmptyState title="No players found" description="Clear your search or add a player profile to build your talent database."/>}</section>; }
function Shortlist({ players, onSelect, onShortlist }) { return <section className="content"><div className="page-heading"><div><div className="eyebrow">RECRUITMENT PIPELINE</div><h1>My shortlist</h1><p>Players flagged for deeper evidence collection and next-step action.</p></div></div>{players.length ? <div className="player-grid">{players.map(player => <PlayerCard key={player.id} player={player} onSelect={onSelect} shortlisted onShortlist={() => onShortlist(player)}/>)}</div> : <EmptyState title="Your shortlist is empty" description="Add players from Discover Talent or the Players database."/>}</section>; }
function CRM({ players, watchlist, onSelect }) { const stages = ['watching', 'shortlisted']; return <section className="content"><div className="page-heading"><div><div className="eyebrow">SCOUTING CRM</div><h1>Recruitment pipeline</h1><p>Organise observation, follow-up and movement through your scouting process.</p></div></div><div className="crm-grid">{stages.map(stage => { const stagePlayers = players.filter(p => stage === 'watching' ? !watchlist.includes(p.id) : stage === 'shortlisted' ? watchlist.includes(p.id) : false).slice(0, 5); return <div className="crm-column" key={stage}><div className="crm-header"><span>{stage}</span><strong>{stagePlayers.length}</strong></div>{stagePlayers.map(player => <button className="crm-card" key={player.id} onClick={() => onSelect(player)}><div className="result-avatar">{initials(player.full_name)}</div><div><strong>{player.full_name}</strong><span>{player.position} · {player.current_club || 'Independent'}</span></div><ChevronRight size={15}/></button>)}{!stagePlayers.length && <div className="empty-column">No players</div>}</div>; })}</div></section>; }
function Reports({ players, onSelect, openReport }) {
  const [reports, setReports] = useState([]);
  const [selectedReport, setSelectedReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    loadReports().then(rows => { if (active) setReports(rows); })
      .catch(err => { if (active) setError(err.message || 'Could not load saved reports.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  const playersById = new Map(players.map(player => [player.id, player]));
  return <section className="content">
    <div className="page-heading"><div><div className="eyebrow">SCOUTING OUTPUT</div><h1>Reports</h1><p>Saved AI scouting reports generated from player profiles and recruitment briefs.</p></div><button className="btn btn-primary" disabled={!players.length} onClick={() => players[0] && openReport(players[0])}><Sparkles size={16}/> Generate AI report</button></div>
    {loading ? <div className="empty-inline">Loading saved reports…</div> : error ? <div className="warning-box"><X size={16}/><span>{error}</span></div> : reports.length ? <div className="report-list">{reports.map(report => {
      const player = playersById.get(report.player_id);
      return <div className="report-row" key={report.id}><div className="result-avatar">{initials(player?.full_name || 'WTS Scout')}</div><div className="report-row-main"><strong>{report.title || 'Scouting report'}</strong><span>{player ? `${player.full_name} · ${player.position || 'Position not set'}` : 'Player profile unavailable'}</span></div><div className="report-status">{report.fit_score == null ? 'Fit not scored' : `${report.fit_score}% fit`}</div>{player ? <button className="icon-btn" aria-label={`View saved report ${report.title || "for " + (player?.full_name || "player")}`} onClick={() => setSelectedReport(report)}><ArrowUpRight size={16}/></button> : <span className="report-status">Unavailable</span>}</div>;
    })}</div> : <EmptyState title="No saved reports yet" description={players.length ? "Generate a report from a player's profile, then save it here." : "Add a player profile before generating your first report."}/>}
    {selectedReport && <Modal title={selectedReport.title || 'Saved scouting report'} wide onClose={() => setSelectedReport(null)}><SavedReportDetails report={selectedReport} player={playersById.get(selectedReport.player_id)}/></Modal>}
  </section>;
}
function SavedReportDetails({ report, player }) {
  const content = report.content && typeof report.content === 'object' ? report.content : {};
  const fitScore = content.fitScore ?? report.fit_score;
  return <div className="report-output">
    {player && <div className="card-kicker">{player.full_name} · {player.position || 'Position not set'}</div>}
    <div className="report-score"><span>Internal screening fit</span><strong>{fitScore == null ? '—' : `${fitScore}%`}</strong></div>
    <section><div className="card-kicker">SUMMARY</div><p>{content.summary || 'No summary was saved.'}</p></section>
    <ReportList title="Strengths" items={content.strengths}/>
    <ReportList title="Development areas" items={content.developmentAreas}/>
    <section><div className="card-kicker">TACTICAL FIT</div><p>{content.tacticalFit || 'No tactical fit assessment was saved.'}</p></section>
    <ReportList title="Evidence to verify" items={content.evidenceToVerify}/>
    <section><div className="card-kicker">NEXT OBSERVATION</div><p>{content.nextObservation || 'No next observation was saved.'}</p></section>
    <div className="report-status">Saved {report.created_at ? new Date(report.created_at).toLocaleString() : 'in this workspace'}</div>
  </div>;
}
function OrganisationPage({ kind }) {
  return <section className="content">
    <div className="page-heading"><div><div className="eyebrow">WTS {kind.toUpperCase()} PORTAL</div><h1>{kind === 'club' ? 'Club workspace' : 'Academy workspace'}</h1><p>{kind === 'club' ? 'Club recruitment and squad management.' : 'Academy development and player pathways.'}</p></div></div>
    <div className="org-grid">
      <div className="org-card"><div className="org-icon">{kind === 'club' ? <Building2 size={22}/> : <GraduationCap size={22}/>}</div><h3>{kind === 'club' ? 'Club recruitment' : 'Academy development'}</h3><p>{kind === 'club' ? 'Recruitment briefs, squad needs, shared shortlists and scouting reports.' : 'Player progression, coach assessments, development notes and pathway tracking.'}</p><div className="trait-row large"><span>Team accounts</span><span>Shared workspaces</span><span>Verified profiles</span></div></div>
      <div className="org-card"><div className="eyebrow">FEATURE STATUS</div><h3>Organisation management is not connected yet</h3><p>This screen is a product preview only. Organisation details entered here are not saved, and no workspace will be created from this page yet.</p></div>
    </div>
  </section>;
}
function PlayerCard({ player, onSelect, shortlisted, onShortlist }) { return <div className="player-card"><button className="player-photo" onClick={() => onSelect(player)}><span>{initials(player.full_name)}</span><b>{player.position}</b></button><div className="player-card-body"><div className="player-card-top"><button className="plain-link" onClick={() => onSelect(player)}><h3>{player.full_name}</h3></button><button className={shortlisted ? 'save-btn saved' : 'save-btn'} onClick={onShortlist} aria-label={shortlisted ? `Remove ${player.full_name} from shortlist` : `Add ${player.full_name} to shortlist`} title={shortlisted ? 'Remove from shortlist' : 'Add to shortlist'}><Bookmark size={14}/></button></div><div className="player-meta">{player.age ? `${player.age} · ` : ''}{player.current_club || 'Independent'} · {player.nationality || 'Unknown'}</div><div className="trait-row">{(player.strengths || []).slice(0, 3).map(t => <span key={t}>{t}</span>)}</div><div className="player-card-foot"><span>{player.city || 'Location not set'}</span>{player.fit_score != null ? <span className="fit">{player.fit_score}% fit</span> : <span>Not scored</span>}</div></div></div>; }
function SearchResult({ player, shortlisted, onSelect, onShortlist }) { return <button className="search-result" onClick={() => onSelect(player)}><div className="result-avatar">{initials(player.full_name)}</div><div><div className="result-name">{player.full_name}{player.verified && <ShieldCheck size={12}/>}</div><div className="result-meta">{player.position}{player.secondary_position ? ` / ${player.secondary_position}` : ''} · {player.current_club || 'Independent'} · {player.nationality || 'Unknown'}</div><div className="result-traits">{(player.strengths || []).slice(0, 3).map(t => <em key={t}>{t}</em>)}</div></div><div className="result-score">{player.fit_score != null ? <><strong>{player.fit_score}%</strong><span>fit</span></> : <><strong>—</strong><span>Not scored</span></>}</div><span className="result-location">{player.city || '—'}</span><span className={shortlisted ? 'mini-save active' : 'mini-save'} onClick={e => { e.stopPropagation(); onShortlist(); }}><Bookmark size={14}/></span></button>; }
function PlayerDrawer({ player, userId, notesVersion, shortlisted, onClose, onShortlist, onPhotoUploaded, openReport, openNote }) {
  const [tab, setTab] = useState('overview');
  const [notes, setNotes] = useState([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesError, setNotesError] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');
  useEffect(() => {
    if (tab !== 'notes') return undefined;
    let active = true;
    setNotesLoading(true);
    setNotesError('');
    loadNotes(userId, player.id)
      .then(rows => { if (active) setNotes(rows); })
      .catch(error => { if (active) setNotesError(error.message || 'Could not load scouting notes.'); })
      .finally(() => { if (active) setNotesLoading(false); });
    return () => { active = false; };
  }, [userId, player.id, tab, notesVersion]);
  async function handlePhotoChange(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setPhotoBusy(true); setPhotoError('');
    try {
      const result = await uploadPlayerPhoto(player.id, file);
      onPhotoUploaded?.(result.avatarUrl);
    } catch (error) { setPhotoError(error.message || 'Could not upload player photo.'); }
    finally { setPhotoBusy(false); event.target.value = ''; }
  }
  return <aside className="drawer"><div className="drawer-head"><div><div className="eyebrow">PLAYER PROFILE</div><h2>{player.full_name}</h2><span>{player.position}{player.secondary_position ? ` · ${player.secondary_position}` : ''} · {player.current_club || 'Independent'}</span></div><button className="icon-btn" onClick={onClose}><X size={17}/></button></div><div className="drawer-profile"><div className="big-avatar">{player.avatar_url ? <img src={player.avatar_url.startsWith('data:') ? player.avatar_url : `/api/media?playerId=${encodeURIComponent(player.id)}`} alt={`${player.full_name} profile`} loading="lazy" decoding="async"/> : initials(player.full_name)}</div><div><strong>{player.nationality || 'Unknown nationality'}</strong><span>{player.city || 'Location not set'}</span><span>{player.preferred_foot || 'Foot not set'} foot</span></div></div><label className="photo-upload">{photoBusy ? 'Uploading photo…' : 'Upload player photo'}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={photoBusy} onChange={handlePhotoChange}/></label>{photoError && <p className="photo-error">{photoError}</p>}<div className="drawer-actions"><button className={shortlisted ? 'btn btn-dark active-action' : 'btn btn-secondary'} onClick={onShortlist}><Bookmark size={15}/>{shortlisted ? 'Shortlisted' : 'Shortlist'}</button><button className="btn btn-secondary" onClick={openReport}><Sparkles size={15}/> AI report</button></div><div className="tabs"><button className={tab === 'overview' ? 'active' : ''} onClick={() => setTab('overview')}>Overview</button><button className={tab === 'evidence' ? 'active' : ''} onClick={() => setTab('evidence')}>Evidence</button><button className={tab === 'notes' ? 'active' : ''} onClick={() => setTab('notes')}>Notes</button></div>{tab === 'overview' && <div className="drawer-section"><div className="profile-stat-grid"><Stat label="Age" value={player.age || '—'}/><Stat label="Position" value={player.position || '—'}/><Stat label="Minutes" value={player.minutes || 0}/><Stat label="Goals" value={player.goals || 0}/><Stat label="Assists" value={player.assists || 0}/><Stat label="Status" value={player.status || 'Emerging'}/></div><div className="drawer-block"><div className="drawer-block-head"><strong>Player summary</strong><span>Profile</span></div><p>{player.bio || 'No biography has been added yet.'}</p></div><div className="drawer-block"><div className="drawer-block-head"><strong>Strengths</strong><span>{(player.strengths || []).length}</span></div><div className="trait-row large">{(player.strengths || []).map(t => <span key={t}>{t}</span>)}</div></div></div>}{tab === 'evidence' && <div className="drawer-section"><div className="evidence-card"><CheckCircle2 size={18}/><div><strong>Profile evidence</strong><p>Use external match footage, live observations and verified statistics to validate this profile before recruitment decisions.</p></div></div><div className="evidence-actions"><button className="btn btn-secondary" onClick={openNote}><Plus size={15}/> Add observation</button></div></div>}{tab === 'notes' && <div className="drawer-section"><div className="drawer-block"><div className="drawer-block-head"><strong>Scouting notes</strong><button className="text-btn" onClick={openNote}>Add <Plus size={14}/></button></div>{notesLoading ? <EmptyInline text="Loading scouting notes…"/> : notesError ? <div className="warning-box"><X size={16}/><span>{notesError}</span></div> : notes.length ? notes.map(note => <div className="note-row" key={note.id}><span>{note.stage}</span><p>{note.note}</p></div>) : <EmptyInline text="No notes yet. Add your first observation."/>}</div></div>}</aside>; }
function ReportBuilder({ player, onSave }) { const [brief, setBrief] = useState('Find a creative attacking midfielder with strong chance creation, press resistance and development upside.'); const [loading, setLoading] = useState(false); const [report, setReport] = useState(null); const generate = async () => { setLoading(true); try { const data = await generateScoutingReport(player, brief); setReport(data); } catch (error) { setReport({ error: error.message }); } finally { setLoading(false); } }; return <div className="report-builder"><label>Recruitment brief<textarea rows="4" value={brief} onChange={e => setBrief(e.target.value)}/></label><button className="btn btn-primary" onClick={generate} disabled={loading}><Sparkles size={16}/>{loading ? 'Analysing evidence…' : 'Generate report'}</button>{report?.preview && <div className="evidence-card"><Sparkles size={18}/><div><strong>Preview report</strong><p>This report is simulated locally and is isolated from production AI services.</p></div></div>}{report?.error && <div className="warning-box"><X size={16}/><span>{report.error}</span></div>}{report && !report.error && <div className="report-output"><div className="report-score"><span>Internal screening fit</span><strong>{report.fitScore ?? '—'}%</strong></div><section><div className="card-kicker">SUMMARY</div><p>{report.summary}</p></section><ReportList title="Strengths" items={report.strengths}/><ReportList title="Development areas" items={report.developmentAreas}/><section><div className="card-kicker">TACTICAL FIT</div><p>{report.tacticalFit}</p></section><ReportList title="Evidence to verify" items={report.evidenceToVerify}/><section><div className="card-kicker">NEXT OBSERVATION</div><p>{report.nextObservation}</p></section><button className="btn btn-dark full" onClick={() => onSave({ title: `WTS Scout Report · ${player.full_name}`, content: report, fitScore: report.fitScore })}>Save report to workspace</button></div>}</div>; }
function ReportList({ title, items = [] }) { return <section><div className="card-kicker">{title}</div><div className="report-bullets">{items.map(item => <div key={item}><CheckCircle2 size={14}/><span>{item}</span></div>)}</div></section>; }
function PlayerForm({ onSubmit, busy }) { const [form, setForm] = useState({ name: '', position: 'CAM', secondary: '', foot: 'Right', nationality: 'South Africa', city: 'Cape Town', club: '', league: '', age: '', strengths: 'Vision, Control, Progression', bio: '' }); const set = (key, value) => setForm({ ...form, [key]: value }); return <form className="form-stack" onSubmit={e => { e.preventDefault(); onSubmit(form); }}><div className="two-col"><label>Full name<input required value={form.name} onChange={e => set('name', e.target.value)}/></label><label>Age<input type="number" min="6" max="50" value={form.age} onChange={e => set('age', e.target.value)}/></label></div><div className="two-col"><label>Primary position<select value={form.position} onChange={e => set('position', e.target.value)}><option>GK</option><option>CB</option><option>LB</option><option>RB</option><option>CDM</option><option>CM</option><option>CAM</option><option>LW</option><option>RW</option><option>ST</option></select></label><label>Preferred foot<select value={form.foot} onChange={e => set('foot', e.target.value)}><option>Right</option><option>Left</option><option>Both</option></select></label></div><div className="two-col"><label>Nationality<input value={form.nationality} onChange={e => set('nationality', e.target.value)}/></label><label>City<input value={form.city} onChange={e => set('city', e.target.value)}/></label></div><label>Current club<input value={form.club} onChange={e => set('club', e.target.value)} placeholder="Current club or academy"/></label><label>Strengths<input value={form.strengths} onChange={e => set('strengths', e.target.value)}/></label><label>Bio<textarea rows="4" value={form.bio} onChange={e => set('bio', e.target.value)} placeholder="Football profile summary…"/></label><button className="btn btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Create player profile'}</button></form>; }
function NoteForm({ onSubmit }) { const [note, setNote] = useState(''); const [stage, setStage] = useState('watching'); return <form className="form-stack" onSubmit={e => { e.preventDefault(); onSubmit(note, stage); }}><label>Pipeline stage<select value={stage} onChange={e => setStage(e.target.value)}><option value="watching">Watching</option><option value="shortlist">Shortlisted</option><option value="contacted">Contacted</option><option value="trial">Trial</option><option value="signed">Signed</option></select></label><label>Observation<textarea required rows="7" value={note} onChange={e => setNote(e.target.value)} placeholder="What did you observe? Keep this evidence-based."/></label><button className="btn btn-primary">Save observation</button></form>; }

function BriefForm({ onSubmit }) { const [text, setText] = useState(''); return <form className="form-stack" onSubmit={e => { e.preventDefault(); onSubmit(text); }}><label>Describe the player you need<textarea required rows="8" value={text} onChange={e => setText(e.target.value)} placeholder="Example: U19 right-footed CAM in Africa with strong chance creation, current competitive minutes and press resistance."/></label><button className="btn btn-primary"><Sparkles size={16}/> Apply brief</button></form>; }
function Modal({ title, children, onClose, wide }) { return <div className="modal-backdrop" onMouseDown={onClose}><div className={wide ? 'modal wide' : 'modal'} onMouseDown={e => e.stopPropagation()}><div className="modal-head"><h3>{title}</h3><button className="icon-btn" onClick={onClose}><X size={17}/></button></div>{children}</div></div>; }
function Metric({ icon: Icon, label, value, delta }) { return <div className="metric-card"><div className="metric-icon"><Icon size={17}/></div><div><div className="metric-label">{label}</div><div className="metric-value">{value}</div><div className="metric-delta">{delta}</div></div></div>; }
function StatusRow({ title, value }) { return <div className="status-row"><span><span className="status-dot"/>{title}</span><strong>{value}</strong></div>; }
function Stat({ label, value }) { return <div className="profile-stat"><span>{label}</span><strong>{value}</strong></div>; }
function EmptyState({ title, description }) { return <div className="empty-page"><div className="empty-icon"><Bookmark size={24}/></div><div className="eyebrow">WTS SCOUT</div><h1>{title}</h1><p>{description}</p></div>; }
function EmptyInline({ text }) { return <div className="empty-inline">{text}</div>; }
createRoot(document.getElementById('root')).render(<App />);
