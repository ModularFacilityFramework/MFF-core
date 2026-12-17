// THE dialog of MFF (coreApi.ui.Dialog): a box in front of the page. Escape and × call onClose; the dialog takes the
// keyboard when it opens and gives it back when it closes. A click beside it does nothing, so typed text is not lost.
//   title      what it is about (also its name for screen readers)
//   onClose    () => ...; without it there is no × and Escape does nothing
//   actions    the buttons at the bottom (class mff-btn ...)
//   width      px (default 560; never wider than the window)
import React, { useEffect, useRef } from 'react';

export default function Dialog({ title, onClose, actions, width, children }) {
    const box = useRef(null);
    useEffect(() => {
        const before = document.activeElement;
        // a field with autoFocus keeps the keyboard
        if (box.current && !box.current.contains(document.activeElement)) box.current.focus();
        return () => { if (before && before.focus) before.focus(); };
    }, []);
    const onKeyDown = (e) => {
        if (e.key === 'Escape' && onClose && !e.defaultPrevented) { e.stopPropagation(); onClose(); }
    };
    return (
        <div className="mff-dialog-shade" role="presentation">
            <div ref={box} className="mff-dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
                onKeyDown={onKeyDown} style={width ? { width: `min(${Number(width)}px, 94vw)` } : undefined}>
                <div className="mff-dialog-head">
                    <h3>{title}</h3>
                    {onClose && <button type="button" className="mff-btn mff-btn-small" aria-label="Close" onClick={onClose}>×</button>}
                </div>
                <div className="mff-dialog-body">{children}</div>
                {actions ? <div className="mff-actions">{actions}</div> : null}
            </div>
        </div>
    );
}
