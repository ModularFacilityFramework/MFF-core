import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { buildFileUrl } from '../api/client';
import { durationSeconds, nextIndex, indexAfterRefresh, SHOW_SECONDS } from './announcementCycle';
import AttachmentList from './AttachmentList';
import { appWidth } from '../userHelp/helpDock';
import styles from '../styles/AppLayout.module.css';

// The header banner: a gold pill in the middle of the 32 px header. Every active announcement is shown in turn, in the order
// the server sends them (weight, then newest), and after the last it starts again at the first - never stopping.
// The text ALWAYS scrolls across the pill once, right to left, whatever its length (as the banner always did), then the next
// one comes. It is never cut off: the whole message passes by. Hovering the pill pauses the scroll, and its title holds the
// full text. Only a user who asked their system for reduced motion gets a still text, SHOW_SECONDS each.
// A pass ends on the animation's own "end" event; a timer a little longer than the pass is a safety net (an animation that
// never reports its end would otherwise freeze the banner for good).
const FALLBACK_WIDTH = 400;   // the pill's inner width when it cannot be measured

function prefersReducedMotion() {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export default function AnnouncementBanner({ announcements }) {
    const [index, setIndex] = useState(0);
    const [pass, setPass] = useState(0);                       // finished passes: part of the key, so a lone announcement restarts
    const [scroll, setScroll] = useState({ seconds: durationSeconds(FALLBACK_WIDTH, 0), startPx: FALLBACK_WIDTH });
    const [hovered, setHovered] = useState(false);
    const previous = useRef({ list: [], index: 0 });
    const viewRef = useRef(null);
    const textRef = useRef(null);
    // The files of the announcement whose paperclip was pressed: kept open while the banner goes on to the next one.
    const [files, setFiles] = useState(null);
    const filesRef = useRef(null);
    useEffect(() => {
        if (!files) return undefined;
        const outside = (e) => { if (filesRef.current && !filesRef.current.contains(e.target)) setFiles(null); };
        const escape = (e) => { if (e.key === 'Escape') setFiles(null); };
        document.addEventListener('mousedown', outside);
        document.addEventListener('keydown', escape);
        return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape); };
    }, [files]);

    // A re-fetched list keeps the announcement on screen where it is, instead of restarting the cycle.
    useEffect(() => {
        setIndex((current) => {
            const next = indexAfterRefresh(previous.current.list, current, announcements);
            previous.current = { list: announcements, index: next };
            return next;
        });
    }, [announcements]);

    const safeIndex = announcements.length ? Math.min(index, announcements.length - 1) : 0;
    const current = announcements[safeIndex];
    const currentId = current ? current.id : null;
    const currentContent = current ? current.content : '';
    previous.current = { list: announcements, index: safeIndex };
    const count = announcements.length;

    // How long one pass takes: measured from the real widths of the pill and the text, again when the window is resized.
    useLayoutEffect(() => {
        const measure = () => {
            const view = viewRef.current;
            const text = textRef.current;
            if (!view || !text) return;
            const room = view.clientWidth || FALLBACK_WIDTH;
            const seconds = durationSeconds(room, text.offsetWidth);
            setScroll((old) => (old.seconds === seconds && old.startPx === room ? old : { seconds, startPx: room }));
        };
        measure();
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
    }, [currentId, currentContent, pass, count]);

    const finishPass = () => {
        setIndex((i) => nextIndex(Math.min(i, count - 1), count));
        setPass((p) => p + 1);
    };

    // Moving on: for a scrolling text the animation's end does it, and this timer is the safety net; a still text (reduced
    // motion) moves on after SHOW_SECONDS, only when there is more than one announcement.
    const key = current ? `${current.id}-${pass}` : 'none';
    const scrolls = !prefersReducedMotion();
    const seconds = scrolls ? scroll.seconds + 2 : SHOW_SECONDS;
    // While the pointer is on the pill the scroll is paused (CSS), so the timer waits too.
    useEffect(() => {
        if (!current || hovered) return undefined;
        if (!scrolls && count < 2) return undefined;
        const timer = setTimeout(finishPass, seconds * 1000);
        return () => clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, scrolls, seconds, count, hovered]);

    if (!current) return null;
    const attached = current.attachments || [];
    const openFiles = (e) => {
        const box = e.currentTarget.getBoundingClientRect();
        setFiles(files ? null : { title: current.title, list: attached, top: box.bottom + 6, left: box.left });
    };

    return (
        <>
        <div className={styles.announcementBanner} data-testid="announcement-banner" title={current.content} role="status"
            onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
            {current.image_file_id && current.file_name && (
                <img src={buildFileUrl(current.file_name)} alt="Announcement" className={styles.announcementImage} />
            )}
            <div className={styles.announcementViewport} ref={viewRef}>
                <div
                    key={key}
                    ref={textRef}
                    data-testid="announcement-text"
                    data-scrolling={scrolls ? 'true' : 'false'}
                    className={scrolls ? `${styles.announcementText} ${styles.announcementScrolling}` : styles.announcementText}
                    style={scrolls ? { animationDuration: `${scroll.seconds}s`, '--announcement-start': `${scroll.startPx}px` } : undefined}
                    onAnimationEnd={(e) => { if (scrolls && e.target === e.currentTarget) finishPass(); }}
                >
                    {current.content}
                </div>
            </div>
            {attached.length > 0 && (
                <button type="button" className={styles.announcementClip} onClick={openFiles} aria-expanded={!!files}
                    title="Files attached to this announcement" aria-label={`Attached files (${attached.length})`}>
                    📎 {attached.length}
                </button>
            )}
            {count > 1 && (
                <div className={styles.announcementCounter}>{safeIndex + 1}/{count}</div>
            )}
        </div>
        {files && (
            <div ref={filesRef} className={styles.announcementFiles} role="dialog" aria-label="Attached files"
                style={{ top: files.top, left: Math.max(8, Math.min(files.left, appWidth() - 328)) }}>
                <strong>{files.title}</strong>
                <AttachmentList files={files.list} />
            </div>
        )}
        </>
    );
}
