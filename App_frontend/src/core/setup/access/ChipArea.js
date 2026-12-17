import React, { useState } from 'react';
import { TYPE_ICON } from './types';

// The boxes of chips that say who has access (Setup -> Preferences -> Access, and Users & Groups -> Resources -> Windows
// computers): roles, groups and people as chips tagged by a type icon; click a chip, or drag it to another box.
// `dragKind` names the box; `pool` marks the box of those who are not in (chips show "+", the others "×"); `hint` is the
// chip's tooltip. onDropItem(type, id, from) is called when a chip of another box is dropped here.

export const GREEN = 'var(--status-ok)';
export const RED = 'var(--danger)';

const chipStyle = (color) => ({
    display: 'inline-flex', alignItems: 'center', gap: '5px',
    padding: '4px 12px', margin: '3px 4px', borderRadius: '14px',
    backgroundColor: color, color: 'var(--on-chrome)', fontSize: '12px',
    border: 'none', cursor: 'grab', userSelect: 'none'
});

export const lockedChipStyle = {
    display: 'inline-flex', alignItems: 'center', gap: '5px',
    padding: '4px 12px', margin: '3px 4px', borderRadius: '14px',
    backgroundColor: 'var(--line)', color: 'var(--ink-muted)', fontSize: '12px',
    border: 'none', cursor: 'default', userSelect: 'none'
};

export default function ChipArea({ title, color, items, onDropItem, onClickItem, emptyText, dragKind, lockedChips, pool = false, hint, style }) {
    const [over, setOver] = useState(false);
    return (
        <div
            role="group" aria-label={title}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                const raw = e.dataTransfer.getData('text/plain');
                const [type, from, id] = raw.split(':');
                if (from && from !== dragKind) onDropItem(type, Number(id), from);
            }}
            style={{
                flex: 1, minWidth: '240px', minHeight: '44px', padding: '8px',
                border: `1px ${over ? 'solid' : 'dashed'} ${over ? color : 'var(--line)'}`,
                borderRadius: '4px', backgroundColor: over ? 'var(--ok-soft)' : 'var(--surface-alt)', ...style
            }}
        >
            <div style={{ fontSize: '12px', fontWeight: 'bold', color: 'var(--ink-muted)', marginBottom: '4px' }}>{title}</div>
            {lockedChips}
            {items.length === 0 && !lockedChips && (
                <div style={{ fontSize: '12px', color: 'var(--ink-muted)', fontStyle: 'italic', padding: '4px' }}>{emptyText}</div>
            )}
            {items.map(item => (
                <span
                    key={`${item.type}:${item.id}`}
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData('text/plain', `${item.type}:${dragKind}:${item.id}`)}
                    onClick={() => onClickItem(item.type, item.id)}
                    title={hint}
                    style={chipStyle(color)}
                >
                    {pool ? '+ ' : ''}{TYPE_ICON[item.type]} {item.name}{pool ? '' : ' ×'}
                </span>
            ))}
        </div>
    );
}
