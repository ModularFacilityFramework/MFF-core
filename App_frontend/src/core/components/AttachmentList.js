import React from 'react';
import { buildFileUrl } from '../api/client';

export const sizeText = (bytes) => {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    return n < 1024 * 1024 ? `${Math.round(n / 1024)} kB` : `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

// Attached files as links ([{ id, file_name, original_name, file_size }]); with onRemove(id), each can be taken off.
export default function AttachmentList({ files, onRemove }) {
    if (!files || !files.length) return null;
    return (
        <ul style={{ listStyle: 'none', margin: '6px 0', padding: 0 }}>
            {files.map((file) => (
                <li key={file.id} style={{ marginBottom: '4px', overflowWrap: 'anywhere' }}>
                    📎 <a href={buildFileUrl(file.file_name)} target="_blank" rel="noreferrer" download={file.original_name}>{file.original_name}</a>
                    <span style={{ fontSize: '12px', color: 'var(--ink-muted)', marginLeft: '6px' }}>{sizeText(file.file_size)}</span>
                    {onRemove && (
                        <button type="button" onClick={() => onRemove(file.id)} aria-label={`Remove ${file.original_name}`}
                            style={{ marginLeft: '8px', border: '1px solid var(--line)', borderRadius: '4px', background: 'transparent', color: 'var(--ink)', cursor: 'pointer' }}>
                            Remove
                        </button>
                    )}
                </li>
            ))}
        </ul>
    );
}
