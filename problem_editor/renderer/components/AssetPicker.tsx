import React, { useState } from 'react';
import { FileArchive, FileAudio, FileCode, FileText, Film, Search, Upload } from 'lucide-react';
import { Asset, AssetKind, assetUrl } from '../../shared/domain';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/app';
import { formatBytes } from '../lib/format';
import { Empty, Modal } from './ui';

export function AssetThumb(props: { asset: Asset; size?: number }) {
  const a = props.asset;
  if (a.kind === 'image' || a.kind === 'animation') {
    if (a.mimeType.indexOf('video/') === 0) return <video src={assetUrl(a.id)} muted />;
    return <img src={assetUrl(a.id)} alt={a.fileName} />;
  }
  if (a.kind === 'video') return <Film size={40} color="#3b82f6" />;
  if (a.kind === 'audio') return <FileAudio size={40} color="#8b5cf6" />;
  if (a.kind === 'zip') return <FileArchive size={40} color="#f59e0b" />;
  if (a.kind === 'code') return <FileCode size={40} color="#2563eb" />;
  return <FileText size={40} color="#ef4444" />;
}

/** Modal to choose a library asset of the given kinds, or upload a new one. */
export function AssetPicker(props: { kinds: AssetKind[]; title?: string; onPick: (asset: Asset) => void; onClose: () => void }) {
  const app = useApp();
  const [search, setSearch] = useState('');
  const [assets, reload] = useLoad(
    () => api.media.list({ search }).then((list) => list.filter((a) => props.kinds.indexOf(a.kind) >= 0)),
    [search],
    [] as Asset[]
  );
  const upload = async () => {
    // Restrict the file dialog only when one kind is wanted; passing the first of several kinds
    // made e.g. "Add media" accept pictures only (no video/audio) and "Add file" ZIPs only.
    // ("image" also accepts animations.)
    const imageOnly = props.kinds.every((k) => k === 'image' || k === 'animation');
    const uploadKind = props.kinds.length === 1 ? props.kinds[0] : imageOnly ? 'image' : null;
    const uploaded = await app.run(() => api.media.upload(null, uploadKind, false));
    if (uploaded && uploaded.length > 0) {
      if (props.kinds.indexOf(uploaded[0].kind) < 0) {
        app.notify('"' + uploaded[0].fileName + '" was added to the media library, but it cannot be used here.', 'error');
        reload();
        return;
      }
      props.onPick(uploaded[0]);
      props.onClose();
    } else reload();
  };
  return (
    <Modal
      title={props.title || 'Choose file'}
      onClose={props.onClose}
      size="wide"
      footer={
        <>
          <button className="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={upload}>
            <Upload size={16} /> Upload new
          </button>
        </>
      }
    >
      <div className="search mb">
        <Search size={16} />
        <input className="input" placeholder="Search files by name..." value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {assets.length === 0 ? (
        <Empty title="No matching files in the media library" hint="Upload a file to use it here." />
      ) : (
        <div className="file-grid">
          {assets.map((a) => (
            <div
              key={a.id}
              className="file-card"
              onClick={() => {
                props.onPick(a);
                props.onClose();
              }}
            >
              <div className="file-thumb">
                <AssetThumb asset={a} />
              </div>
              <div className="file-name" title={a.fileName}>
                {a.fileName}
              </div>
              <div className="file-size">{formatBytes(a.size)}</div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
