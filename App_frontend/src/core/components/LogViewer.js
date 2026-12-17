// THE log viewer of MFF (coreApi.ui.LogViewer): a box that does not grow the page and follows the newest line while the
// text grows - unless the user has scrolled up to read, then it stays put until they return to the bottom or press
// "↓ Latest". The page loads the text (and refreshes it); dates in it are shown day month year.
//   text       the log
//   cut        true: the server sent only the end of the file (said above the box)
//   note       added to what is said when something is left out, e.g. 'The whole file is in the Files tab.'
//   maxLines   only the last so many lines are put in the page (default 5000)
//   year       for lines whose dates carry no year (syslog)
//   empty      shown when there is no text
//   label      the box's name for screen readers
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatDatesInText } from '../dates';

const MAX_LINES = 5000;
const AT_BOTTOM = 24;   // px short of the end that still counts as the end

export default function LogViewer({ text, cut = false, note, maxLines = MAX_LINES, year, empty = 'Nothing in the log yet.', label = 'Log' }) {
    const box = useRef(null);
    const following = useRef(true);
    const [follows, setFollows] = useState(true);
    const { shown, hidden } = useMemo(() => {
        const lines = String(text === null || text === undefined ? '' : text).split('\n');
        const over = Math.max(0, lines.length - maxLines);
        return { shown: formatDatesInText((over ? lines.slice(over) : lines).join('\n'), { year }), hidden: over };
    }, [text, maxLines, year]);

    // after the new text is in the box and before it is painted, so the old place never flashes up
    useLayoutEffect(() => {
        if (box.current && following.current) box.current.scrollTop = box.current.scrollHeight;
    }, [shown]);

    const follow = (yes) => { following.current = yes; setFollows(yes); };
    const onScroll = () => {
        const el = box.current;
        follow(el.scrollHeight - el.scrollTop - el.clientHeight <= AT_BOTTOM);
    };
    const latest = () => { follow(true); box.current.scrollTop = box.current.scrollHeight; };

    if (!shown) return <div className="mff-empty">{empty}</div>;
    return (
        <div className="mff-log">
            {(hidden > 0 || cut) && (
                <p className="mff-hint">
                    {hidden > 0 ? `Showing the last ${maxLines} lines (${hidden} earlier lines not shown).` : 'Only the end of the log is shown.'}
                    {note ? ` ${note}` : ''}
                </p>
            )}
            <pre ref={box} className="mff-pre" onScroll={onScroll} tabIndex={0} aria-label={label}>{shown}</pre>
            {!follows && <button type="button" className="mff-btn mff-btn-primary mff-btn-small mff-log-latest" onClick={latest}>↓ Latest</button>}
        </div>
    );
}
