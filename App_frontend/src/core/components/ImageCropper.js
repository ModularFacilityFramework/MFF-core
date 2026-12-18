import React, { useEffect, useMemo, useRef, useState } from 'react';
import Dialog from './Dialog';

// Crop a picture the user chose (coreApi.ui.ImageCropper). It is its own Dialog: render it while the user is cropping,
// remove it on onDone or onCancel. A crop rectangle of a fixed shape sits on the picture: drag it to move it, drag a
// corner to resize it. Keyboard: arrows move it (Shift = bigger steps), + and - resize it. Touch works the same.
//   file       the picture: a File (or Blob) the user chose
//   aspect     width / height of the crop, e.g. 4 / 3 (default 1)
//   maxWidth, maxHeight   the cropped picture is made smaller to fit (never larger; a small picture is kept as it is)
//   quality    0 to 1 (default 0.9)
//   type       'image/jpeg' (default) or 'image/webp'
//   onDone     (blob, fileName) => ...  the cropped part only; fileName is the old name with the new extension
//   onCancel   () => ...  Cancel, the × and Escape
//   title      the dialog title (default "Crop the picture")
const CORNERS = ['nw', 'ne', 'sw', 'se'];
const EXTENSION = { 'image/jpeg': 'jpg', 'image/webp': 'webp' };

// the biggest rectangle of this shape that fits the picture, in the middle
function startRect(w, h, aspect) {
    let cw = w;
    let ch = cw / aspect;
    if (ch > h) { ch = h; cw = ch * aspect; }
    return { x: (w - cw) / 2, y: (h - ch) / 2, w: cw, h: ch };
}

function moveRect(r, w, h, dx, dy) {
    return { ...r, x: Math.min(Math.max(0, r.x + dx), w - r.w), y: Math.min(Math.max(0, r.y + dy), h - r.h) };
}

// grow or shrink around the middle by `by` (width, in picture pixels), staying inside the picture
function sizeRect(r, w, h, aspect, by) {
    const maxW = Math.min(w, h * aspect);
    const minW = Math.min(maxW, Math.max(16, w * 0.05));
    const nw = Math.min(Math.max(minW, r.w + by), maxW);
    const nh = nw / aspect;
    const x = Math.min(Math.max(0, r.x + (r.w - nw) / 2), w - nw);
    const y = Math.min(Math.max(0, r.y + (r.h - nh) / 2), h - nh);
    return { x, y, w: nw, h: nh };
}

// a corner is dragged to (px, py): the opposite corner stays where it is
function dragCorner(r, corner, px, py, w, h, aspect, minW) {
    const right = corner === 'ne' || corner === 'se';
    const bottom = corner === 'sw' || corner === 'se';
    const ax = right ? r.x : r.x + r.w;
    const ay = bottom ? r.y : r.y + r.h;
    const roomX = right ? w - ax : ax;
    const roomY = bottom ? h - ay : ay;
    const maxW = Math.min(roomX, roomY * aspect);
    const nw = Math.min(Math.max(Math.min(minW, maxW), Math.abs(px - ax)), maxW);
    const nh = nw / aspect;
    return { x: right ? ax : ax - nw, y: bottom ? ay : ay - nh, w: nw, h: nh };
}

export default function ImageCropper({ file, aspect = 1, maxWidth, maxHeight, quality = 0.9, type = 'image/jpeg', onDone, onCancel, title = 'Crop the picture' }) {
    const ratio = Number(aspect) > 0 ? Number(aspect) : 1;
    const outType = EXTENSION[type] ? type : 'image/jpeg';
    const url = useMemo(() => (file ? URL.createObjectURL(file) : ''), [file]);
    useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
    const img = useRef(null);
    const drag = useRef(null);
    const [size, setSize] = useState(null); // natural size of the picture
    const [rect, setRect] = useState(null); // the crop, in picture pixels
    const [failed, setFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState('');
    const frame = useRef(null);
    // the keyboard works at once
    const framed = !!rect;
    useEffect(() => { if (framed && frame.current) frame.current.focus(); }, [framed]);

    const loaded = () => {
        const el = img.current;
        if (!el || !el.naturalWidth) { setFailed(true); return; }
        setSize({ w: el.naturalWidth, h: el.naturalHeight });
        setRect(startRect(el.naturalWidth, el.naturalHeight, ratio));
    };

    // picture pixels per screen pixel
    const scale = () => {
        const box = img.current && img.current.getBoundingClientRect();
        return box && box.width ? size.w / box.width : 1;
    };

    const onPointerDown = (mode) => (e) => {
        if (!rect || e.button > 0) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { mode, x: e.clientX, y: e.clientY, start: rect };
    };
    const onPointerMove = (e) => {
        const d = drag.current;
        if (!d) return;
        const k = scale();
        if (d.mode === 'move') {
            setRect(moveRect(d.start, size.w, size.h, (e.clientX - d.x) * k, (e.clientY - d.y) * k));
        } else {
            const box = img.current.getBoundingClientRect();
            setRect(dragCorner(d.start, d.mode, (e.clientX - box.left) * k, (e.clientY - box.top) * k, size.w, size.h, ratio, 24 * k));
        }
    };
    const onPointerUp = () => { drag.current = null; };

    const onKeyDown = (e) => {
        if (!rect) return;
        const step = (e.shiftKey ? 0.1 : 0.01) * size.w;
        const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        if (arrows[e.key]) {
            e.preventDefault();
            setRect(moveRect(rect, size.w, size.h, arrows[e.key][0] * step, arrows[e.key][1] * step));
        } else if (e.key === '+' || e.key === '=') {
            e.preventDefault();
            setRect(sizeRect(rect, size.w, size.h, ratio, step));
        } else if (e.key === '-' || e.key === '_') {
            e.preventDefault();
            setRect(sizeRect(rect, size.w, size.h, ratio, -step));
        } else if (e.key === 'Enter') {
            e.preventDefault();
            done();
        }
    };

    function done() {
        if (!rect || busy) return;
        // only ever smaller: a part smaller than the limit is kept at its own size
        let k = 1;
        if (Number(maxWidth) > 0) k = Math.min(k, Number(maxWidth) / rect.w);
        if (Number(maxHeight) > 0) k = Math.min(k, Number(maxHeight) / rect.h);
        const outW = Math.max(1, Math.round(rect.w * k));
        const outH = Math.max(1, Math.round(rect.h * k));
        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (!ctx) { setProblem('This browser cannot crop the picture.'); return; }
        setBusy(true);
        setProblem('');
        // a picture with see-through parts gets a white back, as JPEG has none
        ctx.fillStyle = (getComputedStyle(document.documentElement).getPropertyValue('--on-chrome') || '').trim() || 'white';
        ctx.fillRect(0, 0, outW, outH);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img.current, rect.x, rect.y, rect.w, rect.h, 0, 0, outW, outH);
        canvas.toBlob((blob) => {
            setBusy(false);
            if (!blob) { setProblem('The picture could not be cropped.'); return; }
            const name = String((file && file.name) || 'picture').replace(/\.[^./\\]*$/, '') || 'picture';
            onDone(blob, `${name}.${EXTENSION[outType]}`);
        }, outType, Number(quality) > 0 && Number(quality) <= 1 ? Number(quality) : 0.9);
    }

    const pct = (v, total) => `${(v / total) * 100}%`;
    const actions = (
        <>
            <button type="button" className="mff-btn" onClick={onCancel}>Cancel</button>
            <button type="button" className="mff-btn mff-btn-primary" disabled={!rect || busy} onClick={done}>Crop</button>
        </>
    );
    return (
        <Dialog title={title} onClose={onCancel} actions={actions} width={720}>
            {failed ? <div className="mff-error" role="alert">This file is not a picture the browser can show.</div> : (
                <>
                    <p className="mff-hint">Drag the frame to move it, drag a corner to make it bigger or smaller. With the keyboard: arrows move it, + and - resize it.</p>
                    <div className="mff-crop-stage">
                        <div className="mff-crop-wrap">
                            <img ref={img} src={url} alt="" className="mff-crop-img" draggable={false} onLoad={loaded} onError={() => setFailed(true)} />
                            {rect && (
                                <div ref={frame} className="mff-crop-frame" tabIndex={0} role="group" aria-label="Crop frame"
                                    style={{ left: pct(rect.x, size.w), top: pct(rect.y, size.h), width: pct(rect.w, size.w), height: pct(rect.h, size.h) }}
                                    onPointerDown={onPointerDown('move')} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
                                    onKeyDown={onKeyDown}>
                                    {CORNERS.map((c) => (
                                        <span key={c} className={`mff-crop-handle mff-crop-${c}`}
                                            onPointerDown={onPointerDown(c)} />
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                    {problem && <div className="mff-error" role="alert">{problem}</div>}
                </>
            )}
        </Dialog>
    );
}
