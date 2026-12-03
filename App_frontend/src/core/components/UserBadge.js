import React, { useEffect, useState } from 'react';
import api, { buildFileUrl } from '../api/client';
import { nsKey } from '../config/storageKeys';
import styles from '../styles/AppLayout.module.css';

// Guard against 'undefined'/'null' string values stored in localStorage
const normalizePath = (val) => {
    if (!val) return '';
    const s = String(val).trim();
    if (!s || s.toLowerCase() === 'undefined' || s.toLowerCase() === 'null') return '';
    return s;
};

// The signed-in person in the header: a 22 px picture (initials when there is none) and the name on one line, the
// e-mail address on hover. (It used to be the top of the left menu.)
export default function UserBadge({ user }) {
    // Only the stored file path is cached (never a built URL: that carries a login token that expires); the URL is
    // built from it with the current token.
    const [imageUrl, setImageUrl] = useState(() => buildFileUrl(normalizePath(localStorage.getItem(nsKey('userImage')))));
    // The picture that failed to load, by URL: a new URL (fresh token, another picture) gets a fresh chance - the
    // initials stand in only for the URL that really failed.
    const [failedUrl, setFailedUrl] = useState('');
    const showImage = !!imageUrl && imageUrl !== failedUrl;

    // The fetch is what makes the picture show up even when this is the first page this session has rendered.
    useEffect(() => {
        let cancelled = false;
        api.get('/user-preferences')
            .then((res) => {
                if (cancelled) return;
                const path = res.data?.user_image_path;
                if (path) {
                    localStorage.setItem(nsKey('userImage'), path);
                    setImageUrl(buildFileUrl(path));
                } else {
                    localStorage.removeItem(nsKey('userImage'));
                    setImageUrl('');
                }
            })
            .catch((err) => console.error('Error loading profile picture:', err));
        return () => { cancelled = true; };
    }, []);

    const first = user?.first_name || '';
    const last = user?.last_name || '';
    const name = `${first} ${last}`.trim();

    return (
        <div className={styles.userBadge} title={[name, user?.email].filter(Boolean).join(' - ')}>
            {showImage ? (
                <img
                    src={imageUrl}
                    alt="User Profile"
                    className={styles.userImage}
                    onError={() => {
                        console.error('User image failed to load');
                        setFailedUrl(imageUrl);   // initials until a different URL comes along
                    }}
                />
            ) : (
                <span className={styles.userInitials} aria-hidden="true">{first.charAt(0)}{last.charAt(0)}</span>
            )}
            <span className={styles.userName}>{name}</span>
        </div>
    );
}
