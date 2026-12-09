import React, { useState } from 'react';
import {
  Copy,
  Download,
  Files,
  Folder,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Info,
  LayoutGrid,
  Link2,
  List,
  Pencil,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload
} from 'lucide-react';
import { ASSET_KINDS, ASSET_KIND_LABELS, Asset, AssetKind, ZipValidation, assetUrl } from '../../shared/domain';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatBytes, formatDateTime } from '../lib/format';
import { AssetThumb } from '../components/AssetPicker';
import { PALETTE } from '../components/charts';
import { Badge, Card, Empty, PageHeader } from '../components/ui';

type FolderSel = { kind: 'all' } | { kind: 'type'; value: AssetKind } | { kind: 'folder'; id: string };

export function MediaView() {
  const app = useApp();
  const [sel, setSel] = useState<FolderSel>({ kind: 'all' });
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'newest' | 'oldest' | 'name' | 'size'>('newest');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const filter = { kind: sel.kind === 'type' ? sel.value : null, folderId: sel.kind === 'folder' ? sel.id : null, search, sort };
  const [assets] = useLoad(() => api.media.list(filter), [JSON.stringify(filter), tick, app.version], [] as Asset[]);
  const [folders] = useLoad(() => api.media.folders(), [tick], [] as Awaited<ReturnType<typeof api.media.folders>>);
  const [stats] = useLoad(() => api.media.stats(), [tick], null as null | Awaited<ReturnType<typeof api.media.stats>>);
  const selected = assets.find((a) => a.id === selectedId) || null;
  React.useEffect(() => {
    if ((!selectedId || !assets.some((a) => a.id === selectedId)) && assets.length > 0) setSelectedId(assets[0].id);
  }, [assets]); // eslint-disable-line react-hooks/exhaustive-deps
  const [refs] = useLoad(() => (selectedId ? api.media.references(selectedId) : Promise.resolve([])), [selectedId, tick], [] as Awaited<ReturnType<typeof api.media.references>>);
  const [zip, setZip] = useState<ZipValidation | null>(null);
  const refresh = () => setTick((t) => t + 1);

  const upload = async () => {
    const list = await app.run(() => api.media.upload(sel.kind === 'folder' ? sel.id : null, sel.kind === 'type' ? sel.value : null, true));
    if (list && list.length) {
      app.notify(list.length + ' file(s) uploaded', 'success');
      setSelectedId(list[0].id);
      refresh();
    }
  };
  const newFolder = async () => {
    const name = await app.prompt({ title: 'New folder', label: 'Folder name', confirmText: 'Create' });
    if (!name) return;
    const f = await app.run(() => api.media.createFolder(name));
    if (f) {
      setSel({ kind: 'folder', id: f.id });
      refresh();
    }
  };
  const renameFolder = async (id: string, current: string) => {
    const name = await app.prompt({ title: 'Rename folder', label: 'Folder name', initial: current, confirmText: 'Rename' });
    if (name && (await app.run(() => api.media.renameFolder(id, name).then(() => true)))) refresh();
  };
  const removeFolder = async (id: string, name: string) => {
    if (!(await app.confirm({ title: 'Delete folder', message: 'Delete folder "' + name + '"? Its files move to the library root.', confirmText: 'Delete', danger: true }))) return;
    if (await app.run(() => api.media.removeFolder(id).then(() => true))) {
      setSel({ kind: 'all' });
      refresh();
    }
  };
  const rename = async (a: Asset) => {
    const name = await app.prompt({ title: 'Rename file', label: 'File name', initial: a.fileName, confirmText: 'Rename' });
    if (name && (await app.run(() => api.media.rename(a.id, name)))) refresh();
  };
  const remove = async (a: Asset) => {
    const used = refs.length > 0;
    const ok = await app.confirm({
      title: 'Delete file',
      message: used
        ? '"' + a.fileName + '" is used in ' + refs.length + ' place(s):\n' + refs.slice(0, 5).map((r) => '• ' + r.title).join('\n') + '\nDelete it anyway? Those places will show a missing file.'
        : 'Delete "' + a.fileName + '"?',
      confirmText: 'Delete',
      danger: true
    });
    if (!ok) return;
    if (await app.run(() => api.media.remove(a.id, used).then(() => true), 'File deleted')) {
      setSelectedId(null);
      refresh();
    }
  };
  const replace = async (a: Asset) => {
    const r = await app.run(() => api.media.replace(a.id));
    if (r) {
      app.notify('File replaced; all references now use the new content.', 'success');
      refresh();
    }
  };

  const usedPct = stats && stats.quotaBytes ? Math.min(100, (stats.totalBytes / stats.quotaBytes) * 100) : 0;

  const navRow = (key: string, active: boolean, icon: React.ReactNode, label: string, count: number | undefined, onClick: () => void, extra?: React.ReactNode) => (
    <div key={key} className={'tree-row' + (active ? ' selected' : '')} onClick={onClick}>
      {icon}
      <span className="label">{label}</span>
      {extra}
      {count !== undefined && <span className="count">{count}</span>}
    </div>
  );

  return (
    <div className="page">
      <PageHeader
        icon={ImageIcon}
        title="Media & Files"
        subtitle="Manage pictures, animations, video, audio, source code and ZIP attachments used by your courses"
        actions={
          <>
            <button className="btn" onClick={newFolder}>
              <FolderPlus size={17} /> New Folder
            </button>
            <button className="btn primary" onClick={upload}>
              <Upload size={17} /> Upload Files
            </button>
          </>
        }
      />
      <div className="split" style={{ gridTemplateColumns: '250px minmax(0, 1fr) 320px' }}>
        <div className="col" style={{ gap: 16 }}>
          <Card title="Library" icon={Files} style={{ padding: '14px 10px' }}>
            {navRow('all', sel.kind === 'all', <Files size={16} className="course-icon" />, 'All files', stats ? stats.totalCount : undefined, () => setSel({ kind: 'all' }))}
            <div className="section-label" style={{ paddingLeft: 8 }}>
              By type
            </div>
            {ASSET_KINDS.map((k) =>
              navRow(k, sel.kind === 'type' && sel.value === k, <span className="legend-dot" style={{ background: PALETTE[ASSET_KINDS.indexOf(k)] }} />, ASSET_KIND_LABELS[k], stats ? stats.byKind[k].count : undefined, () =>
                setSel({ kind: 'type', value: k })
              )
            )}
            <div className="section-label" style={{ paddingLeft: 8 }}>
              Folders
            </div>
            {folders.length === 0 && <div className="muted small" style={{ paddingLeft: 8 }}>No folders</div>}
            {folders.map((f) =>
              navRow(
                f.id,
                sel.kind === 'folder' && sel.id === f.id,
                <Folder size={16} className="folder-icon" />,
                f.name,
                f.count,
                () => setSel({ kind: 'folder', id: f.id }),
                <span className="row-actions">
                  <button className="icon-btn" style={{ padding: 2 }} title="Rename" onClick={(e) => { e.stopPropagation(); renameFolder(f.id, f.name); }}>
                    <Pencil size={13} />
                  </button>
                  <button className="icon-btn danger" style={{ padding: 2 }} title="Delete" onClick={(e) => { e.stopPropagation(); removeFolder(f.id, f.name); }}>
                    <Trash2 size={13} />
                  </button>
                </span>
              )
            )}
          </Card>
          <Card title="Storage" icon={HardDrive}>
            {stats && (
              <>
                <div className="row small mb">
                  <b className="grow">{formatBytes(stats.totalBytes)} used</b>
                  <span className="muted">of {formatBytes(stats.quotaBytes)}</span>
                </div>
                <div className="storage-bar">
                  <div style={{ width: usedPct + '%', background: usedPct > 90 ? 'var(--red-600)' : undefined }} />
                </div>
                <div className="mt">
                  {ASSET_KINDS.filter((k) => stats.byKind[k].count > 0).map((k) => (
                    <div key={k} className="legend-row">
                      <span className="legend-dot" style={{ background: PALETTE[ASSET_KINDS.indexOf(k)] }} />
                      <span className="grow">{ASSET_KIND_LABELS[k]}</span>
                      <span className="muted">{formatBytes(stats.byKind[k].bytes)}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </Card>
        </div>

        <Card>
          <div className="row mb">
            <div className="search grow">
              <Search size={16} />
              <input className="input" placeholder="Search files by name..." value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <select className="select" style={{ width: 150 }} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="name">Name</option>
              <option value="size">Largest first</option>
            </select>
            <button className={'icon-btn' + (view === 'grid' ? ' active' : '')} title="Grid" onClick={() => setView('grid')} style={view === 'grid' ? { color: 'var(--blue-600)' } : undefined}>
              <LayoutGrid size={19} />
            </button>
            <button className="icon-btn" title="List" onClick={() => setView('list')} style={view === 'list' ? { color: 'var(--blue-600)' } : undefined}>
              <List size={19} />
            </button>
          </div>
          {assets.length === 0 ? (
            <Empty
              icon={Files}
              title="No files here"
              hint="Upload pictures (PNG, JPG, SVG), animations (GIF, WebP), video (MP4, WebM), audio (MP3, WAV, OGG), source code or ZIP archives."
              action={
                <button className="btn primary" onClick={upload}>
                  <Upload size={16} /> Upload Files
                </button>
              }
            />
          ) : view === 'grid' ? (
            <div className="file-grid">
              {assets.map((a) => (
                <div key={a.id} className={'file-card' + (a.id === selectedId ? ' selected' : '')} onClick={() => { setSelectedId(a.id); setZip(null); }}>
                  <div className="file-thumb">
                    <AssetThumb asset={a} />
                  </div>
                  <div className="file-name" title={a.fileName}>
                    {a.fileName}
                  </div>
                  <div className="file-size">
                    {formatBytes(a.size)}
                    {a.width ? ' · ' + a.width + '×' + a.height : ''}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Type</th>
                  <th className="right">Size</th>
                  <th>Uploaded</th>
                </tr>
              </thead>
              <tbody>
                {assets.map((a) => (
                  <tr key={a.id} className={'clickable' + (a.id === selectedId ? ' selected' : '')} onClick={() => { setSelectedId(a.id); setZip(null); }}>
                    <td>{a.fileName}</td>
                    <td>
                      <Badge color="blue">{ASSET_KIND_LABELS[a.kind]}</Badge>
                    </td>
                    <td className="right">{formatBytes(a.size)}</td>
                    <td className="muted small">{formatDateTime(a.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card title="File Details" icon={Info}>
          {!selected ? (
            <Empty title="No file selected" hint="Select a file to preview it and see where it is used." />
          ) : (
            <div className="col" style={{ gap: 12 }}>
              <div className="preview-box">
                {selected.kind === 'audio' ? (
                  <audio src={assetUrl(selected.id)} controls style={{ width: '92%' }} />
                ) : selected.kind === 'video' || selected.mimeType.indexOf('video/') === 0 ? (
                  <video src={assetUrl(selected.id)} controls />
                ) : selected.kind === 'image' || selected.kind === 'animation' ? (
                  <img src={assetUrl(selected.id)} alt={selected.fileName} />
                ) : (
                  <AssetThumb asset={selected} />
                )}
              </div>
              <div style={{ fontWeight: 700, wordBreak: 'break-all' }}>{selected.fileName}</div>
              <div className="kv">
                <div>Type</div>
                <div>{ASSET_KIND_LABELS[selected.kind]}</div>
                <div>Format</div>
                <div>{selected.mimeType}</div>
                <div>Size</div>
                <div>{formatBytes(selected.size)}</div>
                {selected.width ? (
                  <>
                    <div>Dimensions</div>
                    <div>
                      {selected.width} × {selected.height}
                    </div>
                  </>
                ) : null}
                <div>Folder</div>
                <div>
                  <select className="select" style={{ padding: '4px 8px' }} value={selected.folderId || ''} onChange={(e) => app.run(() => api.media.move(selected.id, e.target.value || null)).then(refresh)}>
                    <option value="">(root)</option>
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>Uploaded</div>
                <div>{formatDateTime(selected.createdAt)}</div>
                <div>SHA-256</div>
                <div className="mono small">{selected.sha256.slice(0, 32)}…</div>
              </div>
              <div>
                <div className="section-label">
                  <Link2 size={12} /> Used in ({refs.length})
                </div>
                {refs.length === 0 ? (
                  <div className="muted small">Not used by any course content.</div>
                ) : (
                  refs.map((r) => (
                    <div key={r.type + r.id} className="small" style={{ padding: '2px 0' }}>
                      <Badge color="gray">{r.type}</Badge> {r.title}
                    </div>
                  ))
                )}
              </div>
              {selected.kind === 'zip' && (
                <div>
                  <button className="btn sm" onClick={() => app.run(() => api.media.validateZip(selected.id)).then((v) => v && setZip(v))}>
                    <ShieldCheck size={15} /> Validate archive
                  </button>
                  {zip && (
                    <div className={'alert small mt ' + (zip.valid ? 'ok' : 'error')}>
                      {zip.valid ? 'Valid: ' + zip.entryCount + ' entries, ' + formatBytes(zip.totalUncompressedSize) + ' unpacked.' : zip.errors.join(' ')}
                    </div>
                  )}
                </div>
              )}
              <div className="grid cols-2" style={{ gap: 8 }}>
                <button className="btn sm" onClick={() => rename(selected)}>
                  <Pencil size={14} /> Rename
                </button>
                <button className="btn sm" onClick={() => app.run(() => api.media.copy(selected.id), 'Copy created').then(refresh)}>
                  <Copy size={14} /> Duplicate
                </button>
                <button className="btn sm" onClick={() => replace(selected)}>
                  <RefreshCw size={14} /> Replace
                </button>
                <button className="btn sm" onClick={() => app.run(() => api.media.saveAs(selected.id)).then((f) => f && app.notify('Saved to ' + f, 'success'))}>
                  <Download size={14} /> Save As
                </button>
                <button className="btn sm danger" style={{ gridColumn: 'span 2' }} onClick={() => remove(selected)}>
                  <Trash2 size={14} /> Delete
                </button>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
