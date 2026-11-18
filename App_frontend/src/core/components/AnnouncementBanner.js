import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { buildFileUrl } from '../api/client';
import { durationSeconds, nextIndex, indexAfterRefresh } from './announcementCycle';
import styles from '../styles/AppLayout.module.css';

// The header banner: every active announcement scrolls across once, in the order the server sends them
// (weight, then newest), then the next one, and after the last it starts again at the first - without ever
// stopping, also when there is only one announcement. A pass ends on the animation's own "end" event; a
// timer slightly longer than the pass is a safety net (an animation that never reports its end would
// otherwise freeze the banner for good).
export default function AnnouncementBanner({ announcements }) {
    const [index, setIndex] = useState(0);
    const [pass, setPass] = useState(0);           // counts finished passes: part of the key, so a lone announcement restarts
    const [seconds, setSeconds] = useState(15);
    const [startPx, setStartPx] = useState(600);   // the text starts just outside the right edge of the box
    const previous = useRef({ list: [], index: 0 });
    const boxRef = useRef(null);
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

    // How long this pass should take, from the real widths (the box is at most 600px wide).
    useLayoutEffect(() => {
        const box = boxRef.current;
        const text = textRef.current;
        if (box && text) {
            setSeconds(durationSeconds(box.clientWidth, text.scrollWidth));
            setStartPx(box.clientWidth || 600);
        }
    }, [currentId, currentContent, pass]);

    const finishPass = () => {
        setIndex((i) => nextIndex(Math.min(i, announcements.length - 1), announcements.length));
        setPass((p) => p + 1);
    };

    // Safety net: if "animationend" never arrives, move on anyway shortly after the pass should have ended.
    const key = current ? `${current.id}-${pass}` : 'none';
    useEffect(() => {
        if (!current) return undefined;
        const timer = setTimeout(finishPass, (seconds + 2) * 1000);
        return () => clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, seconds]);

    if (!current) return null;

    return (
        <div className={styles.announcementBanner} data-testid="announcement-banner">
            {current.image_file_id && current.file_name && (
                <img src={buildFileUrl(current.file_name)} alt="Announcement" className={styles.announcementImage} />
            )}
            <div className={styles.announcementViewport} ref={boxRef}>
                <div
                    key={key}
                    ref={textRef}
                    data-testid="announcement-text"
                    className={styles.announcementText}
                    style={{ animationDuration: `${seconds}s`, '--announcement-start': `${startPx}px` }}
                    onAnimationEnd={(e) => { if (e.target === e.currentTarget) finishPass(); }}
                >
                    {current.content}
                </div>
            </div>
            {announcements.length > 1 && (
                <div className={styles.announcementCounter}>{safeIndex + 1}/{announcements.length}</div>
            )}
        </div>
    );
}
