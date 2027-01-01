import React, { useEffect, useMemo, useState } from 'react';
import { upload } from '@vercel/blob/client';
import { Download, FileText, Film, ImagePlus, LoaderCircle, Trash2, UploadCloud } from 'lucide-react';

const ACCEPT = 'image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain';

function categoryFor(file) {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  return 'document';
}

function formatBytes(value) {
  const size = Number(value) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export default function MediaLibrary({ players, workspaceId, onToast }) {
  const [assets, setAssets] = useState([]);
  const [playerId, setPlayerId] = useState('');
  const [category, setCategory] = useState('all');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({});
  const [error, setError] = useState('');

  async function refresh() {
    const response = await fetch('/api/media', { credentials: 'same-origin', cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load workspace files.');
    setAssets(Array.isArray(data) ? data : []);
  }

  useEffect(() => {
    refresh().catch(reason => setError(reason.message));
  }, [workspaceId]);

  const visible = useMemo(() => assets.filter(item => category === 'all' || item.category === category), [assets, category]);

  async function handleFiles(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    setBusy(true);
    setError('');
    try {
      for (const file of files) {
        if (file.size > 100 * 1024 * 1024) throw new Error(`${file.name} exceeds the 100 MB upload limit.`);
        const mediaCategory = categoryFor(file);
        const path = `workspaces/${workspaceId}/${playerId ? `players/${playerId}` : 'general'}/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]+/g, '-')}`;
        await upload(path, file, {
          access: 'private',
          handleUploadUrl: '/api/media',
          clientPayload: JSON.stringify({ playerId: playerId || null, category: mediaCategory, description, filename: file.name }),
          onUploadProgress: ({ percentage }) => setProgress(current => ({ ...current, [file.name]: Math.round(percentage) })),
        });
      }
      await refresh();
      setDescription('');
      onToast?.('Files uploaded to your private workspace.');
    } catch (reason) {
      setError(reason.message || 'Upload failed.');
    } finally {
      setBusy(false);
      setProgress({});
    }
  }

  async function handleDelete(asset) {
    if (!window.confirm(`Delete ${asset.filename}? This cannot be undone.`)) return;
    try {
      const response = await fetch(`/api/media?id=${encodeURIComponent(asset.id)}`, { method: 'DELETE', credentials: 'same-origin' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not delete file.');
      setAssets(current => current.filter(item => item.id !== asset.id));
      onToast?.('File deleted.');
    } catch (reason) {
      setError(reason.message || 'Could not delete file.');
    }
  }

  return <section className="content media-page">
    <div className="page-heading"><div><div className="eyebrow">PRIVATE WORKSPACE STORAGE</div><h1>Media library</h1><p>Keep player photos, match footage and scouting documents inside your authorised workspace.</p></div></div>
    <div className="media-upload-card">
      <div className="media-upload-heading"><div className="media-upload-icon"><UploadCloud size={20}/></div><div><strong>Upload scouting evidence</strong><span>Private files · workspace access only · up to 100 MB each</span></div></div>
      <div className="media-upload-fields">
        <label>Link to player<select value={playerId} onChange={event => setPlayerId(event.target.value)}><option value="">General workspace file</option>{players.map(player => <option key={player.id} value={player.id}>{player.full_name}</option>)}</select></label>
        <label>Description<input value={description} onChange={event => setDescription(event.target.value)} maxLength={500} placeholder="e.g. Full match vs Cape Town City"/></label>
        <label className="media-file-picker"><span><ImagePlus size={16}/> Choose photos, videos or documents</span><input type="file" accept={ACCEPT} multiple disabled={busy} onChange={handleFiles}/></label>
      </div>
      {busy && <div className="media-progress">{Object.entries(progress).map(([name, value]) => <div key={name}><span>{name}</span><strong>{value}%</strong><div className="progress-track"><i style={{ width: `${value}%` }}/></div></div>)}</div>}
      {error && <div className="media-error">{error}</div>}
    </div>
    <div className="section-head media-section-head"><div><div className="eyebrow">WORKSPACE FILES</div><h2>{visible.length} files</h2></div><div className="media-filters">{['all', 'image', 'video', 'document'].map(value => <button key={value} className={category === value ? 'active' : ''} onClick={() => setCategory(value)}>{value === 'all' ? 'All' : value[0].toUpperCase() + value.slice(1)}</button>)}</div></div>
    {visible.length ? <div className="media-grid">{visible.map(asset => <article className="media-card" key={asset.id}><div className="media-card-icon">{asset.category === 'image' ? <ImagePlus size={24}/> : asset.category === 'video' ? <Film size={24}/> : <FileText size={24}/>}</div><div className="media-card-body"><strong title={asset.filename}>{asset.filename}</strong><span>{asset.category} · {formatBytes(asset.size_bytes)}</span><p>{asset.description || players.find(player => player.id === asset.player_id)?.full_name || 'General workspace file'}</p></div><div className="media-card-actions"><a href={`/api/media?id=${encodeURIComponent(asset.id)}`} target="_blank" rel="noreferrer" aria-label={`Open ${asset.filename}`}><Download size={15}/></a><button onClick={() => handleDelete(asset)} aria-label={`Delete ${asset.filename}`}><Trash2 size={15}/></button></div></article>)}</div> : <div className="media-empty"><FileText size={24}/><strong>No files yet</strong><span>Upload a player photo, match recording or scouting document to get started.</span></div>}
  </section>;
}
