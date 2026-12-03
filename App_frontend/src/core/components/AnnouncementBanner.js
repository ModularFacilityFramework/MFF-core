import React, { useEffect, useRef, useState } from 'react';
import { buildFileUrl } from '../api/client';
import { nextIndex, indexAfterRefresh, SHOW_SECONDS } from './announcementCycle';
import styles from '../styles/AppLayout.module.css';

// The header banner: a gold pill in the middle of the header. Every active announcement is shown in turn, in the order
// the server sends them (weight, then newest), SHOW_SECONDS each, and after the last it starts again at the first -
// never stopping. The text is one line: a long one ends in "..." and the pill's title (hover) holds the full text.
export default function AnnouncementBanner({ announcements }) {
    const [index, setIndex] = useState(0);
    const previous = useRef({ list: [], index: 0 });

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
    previous.current = { list: announcements, index: safeIndex };

    // Next announcement after SHOW_SECONDS (only when there is more than one). A new timer starts for every one shown.
    const count = announcements.length;
    useEffect(() => {
        if (count < 2) return undefined;
        const timer = setTimeout(() => setIndex((i) => nextIndex(Math.min(i, count - 1), count)), SHOW_SECONDS * 1000);
        return () => clearTimeout(timer);
    }, [currentId, safeIndex, count]);

    if (!current) return null;

    return (
        <div className={styles.announcementBanner} data-testid="announcement-banner" title={current.content} role="status">
            {current.image_file_id && current.file_name && (
                <img src={buildFileUrl(current.file_name)} alt="Announcement" className={styles.announcementImage} />
            )}
            <div data-testid="announcement-text" className={styles.announcementText}>
                {current.content}
            </div>
            {announcements.length > 1 && (
                <div className={styles.announcementCounter}>{safeIndex + 1}/{announcements.length}</div>
            )}
        </div>
    );
}
