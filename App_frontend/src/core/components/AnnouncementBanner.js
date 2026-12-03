import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { buildFileUrl } from '../api/client';
import { durationSeconds, nextIndex, indexAfterRefresh, SHOW_SECONDS } from './announcementCycle';
import styles from '../styles/AppLayout.module.css';

// The header banner: a gold pill in the middle of the 32 px header. Every active announcement is shown in turn, in the order
// the server sends them (weight, then newest), and after the last it starts again at the first - never stopping.
//  - A text that fits in the pill stays still for SHOW_SECONDS, then the next one comes.
//  - A text that does NOT fit scrolls across the pill once, right to left (as the banner always did), then the next one
//    comes. It is never cut off: the whole message passes by. Hovering the pill pauses the scroll, and its title holds the
//    full text.
// A pass ends on the animation's own "end" event; a timer a little longer than the pass is a safety net (an animation that
// never reports its end would otherwise freeze the banner for good).
export default function AnnouncementBanner({ announcements }) {
    const [index, setIndex] = useState(0);
    const [pass, setPass] = useState(0);                       // finished passes: part of the key, so a lone announcement restarts
    const [scroll, setScroll] = useState(null);                // null = the text fits; { seconds, startPx } = it scrolls
    const previous = useRef({ list: [], index: 0 });
    const viewRef = useRef(null);
    const textRef = useRef(null);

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

    // Does the text fit in the pill? Measured from the real widths, again when the window is resized.
    useLayoutEffect(() => {
        const measure = () => {
            const view = viewRef.current;
            const text = textRef.current;
            if (!view || !text) return;
            const room = view.clientWidth;
            const width = text.offsetWidth;
            if (room > 0 && width > room) {
                const seconds = durationSeconds(room, width);
                setScroll((old) => (old && old.seconds === seconds && old.startPx === room ? old : { seconds, startPx: room }));
            } else {
                setScroll((old) => (old === null ? old : null));
            }
        };
        measure();
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
    }, [currentId, currentContent, pass, count]);

    const finishPass = () => {
        setIndex((i) => nextIndex(Math.min(i, count - 1), count));
        setPass((p) => p + 1);
    };

    // Moving on: a fixed time for a text that fits (only when there is more than one announcement); for a scrolling text the
    // animation's end does it, and this timer is the safety net.
    const key = current ? `${current.id}-${pass}` : 'none';
    const scrolls = scroll !== null;
    const seconds = scrolls ? scroll.seconds + 2 : SHOW_SECONDS;
    useEffect(() => {
        if (!current) return undefined;
        if (!scrolls && count < 2) return undefined;
        const timer = setTimeout(finishPass, seconds * 1000);
        return () => clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, scrolls, seconds, count]);

    if (!current) return null;

    return (
        <div className={styles.announcementBanner} data-testid="announcement-banner" title={current.content} role="status">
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
            {count > 1 && (
                <div className={styles.announcementCounter}>{safeIndex + 1}/{count}</div>
            )}
        </div>
    );
}
