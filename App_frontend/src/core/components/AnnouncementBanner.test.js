import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, act, fireEvent } from '@testing-library/react';
import AnnouncementBanner from './AnnouncementBanner';
import { durationSeconds, nextIndex, indexAfterRefresh, MIN_SECONDS, SHOW_SECONDS } from './announcementCycle';

jest.mock('../api/client', () => ({ buildFileUrl: (f) => `/files/${f}` }));

const ann = (id, content) => ({ id, content, weight: 5, status: 'active' });
const textNode = () => screen.getByTestId('announcement-text');
// a pass is over when the scroll animation ends
const endPass = () => fireEvent.animationEnd(textNode());

// jsdom has no layout, so the widths the banner measures are set here: the pill's inner box is 300 px wide; a text is 800 px
// wide when it is long (more than 50 characters) and 100 px when it is short.
const widths = { viewport: 300 };
let clientSpy;
let offsetSpy;
beforeEach(() => {
    widths.viewport = 300;
    clientSpy = jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function () {
        return this.className && String(this.className).includes('announcementViewport') ? widths.viewport : 0;
    });
    offsetSpy = jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function () {
        return this.dataset && this.dataset.testid === 'announcement-text' ? (this.textContent.length > 50 ? 800 : 100) : 0;
    });
});
afterEach(() => { clientSpy.mockRestore(); offsetSpy.mockRestore(); jest.useRealTimers(); delete window.matchMedia; });

const LONG = 'The Krios is down for service until the fifth of December; please book the Glacios instead and tell us.';
const FITS = 'Krios down for service until 05/12/2026 - book the Glacios'.slice(0, 57);   // 57 characters: fits the pill

describe('cycle rules', () => {
    test('nextIndex wraps from the last back to the first, and stays on 0 for one announcement', () => {
        expect([0, 1, 2].map((i) => nextIndex(i, 3))).toEqual([1, 2, 0]);
        expect(nextIndex(0, 1)).toBe(0);
        expect(nextIndex(0, 0)).toBe(0);
    });

    test('duration grows with the text, never below the minimum', () => {
        expect(durationSeconds(600, 0)).toBe(Math.max(MIN_SECONDS, durationSeconds(600, 0)));
        expect(durationSeconds(600, 10)).toBeGreaterThanOrEqual(MIN_SECONDS);
        expect(durationSeconds(600, 3000)).toBeGreaterThan(durationSeconds(600, 300));
        expect(durationSeconds(300, 4000)).toBeGreaterThan(40); // a very long text gets a long, readable pass
    });

    test('after a refetch the announcement on screen stays on screen; a removed one carries on from the same place', () => {
        const a = [ann(1, 'a'), ann(2, 'b'), ann(3, 'c')];
        expect(indexAfterRefresh(a, 1, [ann(9, 'new'), ann(1, 'a'), ann(2, 'b'), ann(3, 'c')])).toBe(2);
        expect(indexAfterRefresh(a, 1, [ann(1, 'a'), ann(3, 'c')])).toBe(1);      // 2 removed: the next one takes its place
        expect(indexAfterRefresh(a, 2, [ann(1, 'a')])).toBe(0);                    // clamped
        expect(indexAfterRefresh(a, 1, [])).toBe(0);
    });
});

describe('every text scrolls across the pill, whatever its length (v0.1.275 made it static, v0.1.277 only scrolled a long one)', () => {
    test('a short text scrolls too', () => {
        render(<AnnouncementBanner announcements={[ann(1, 'Short')]} />);
        expect(textNode()).toHaveAttribute('data-scrolling', 'true');
        expect(textNode().className).toMatch(/announcementScrolling/);
        expect(parseFloat(textNode().style.animationDuration)).toBeGreaterThanOrEqual(MIN_SECONDS);
        expect(textNode().style.getPropertyValue('--announcement-start')).toBe('300px');
    });

    test('a 57-character text that fits in the pill scrolls (the live case)', () => {
        expect(FITS).toHaveLength(57);
        render(<AnnouncementBanner announcements={[ann(1, FITS)]} />);
        expect(textNode()).toHaveAttribute('data-scrolling', 'true');
        expect(textNode()).toHaveTextContent(FITS);
    });

    test('a long text scrolls: the whole message passes by, slower than a short one', () => {
        const { unmount } = render(<AnnouncementBanner announcements={[ann(1, 'Short')]} />);
        const shortSeconds = parseFloat(textNode().style.animationDuration);
        unmount();
        render(<AnnouncementBanner announcements={[ann(1, LONG)]} />);
        expect(textNode()).toHaveAttribute('data-scrolling', 'true');
        expect(textNode()).toHaveTextContent(LONG);
        expect(parseFloat(textNode().style.animationDuration)).toBeGreaterThan(shortSeconds);
    });

    test('the pill\'s title holds the full text', () => {
        render(<AnnouncementBanner announcements={[ann(1, LONG)]} />);
        expect(screen.getByTestId('announcement-banner')).toHaveAttribute('title', LONG);
    });

    test('the pill is measured again when the window is resized', () => {
        render(<AnnouncementBanner announcements={[ann(1, LONG)]} />);
        expect(textNode().style.getPropertyValue('--announcement-start')).toBe('300px');
        widths.viewport = 1000;
        act(() => { window.dispatchEvent(new Event('resize')); });
        expect(textNode().style.getPropertyValue('--announcement-start')).toBe('1000px');
        expect(textNode()).toHaveAttribute('data-scrolling', 'true');
    });
});

describe('the banner keeps cycling, one announcement after the other, forever', () => {
    test('one announcement: it starts again after every pass (a new element each time), no counter', () => {
        render(<AnnouncementBanner announcements={[ann(1, 'Only one')]} />);
        const seen = new Set();
        for (let i = 0; i < 5; i++) {
            const node = textNode();
            expect(node).toHaveTextContent('Only one');
            expect(seen.has(node)).toBe(false);   // a fresh element each pass restarts the CSS animation
            seen.add(node);
            endPass();
        }
        expect(screen.queryByText(/\d+\/\d+/)).toBeNull();
    });

    test('two announcements alternate one after the other, again and again', () => {
        render(<AnnouncementBanner announcements={[ann(1, 'First'), ann(2, 'Second')]} />);
        const order = [];
        for (let i = 0; i < 6; i++) { order.push(textNode().textContent); endPass(); }
        expect(order).toEqual(['First', 'Second', 'First', 'Second', 'First', 'Second']);
        expect(screen.getByText(/^[12]\/2$/)).toBeInTheDocument();
    });

    test('several announcements: every one is shown in order, then it starts again from the first, forever', () => {
        const list = ['A', 'B', 'C', 'D', 'E'].map((c, i) => ann(i + 1, c));
        render(<AnnouncementBanner announcements={list} />);
        const order = [];
        for (let i = 0; i < 12; i++) { order.push(textNode().textContent); endPass(); }
        expect(order).toEqual(['A', 'B', 'C', 'D', 'E', 'A', 'B', 'C', 'D', 'E', 'A', 'B']);
    });

    test('the next announcement comes when the scroll ends, not on a timer', () => {
        jest.useFakeTimers();
        render(<AnnouncementBanner announcements={[ann(1, FITS), ann(2, 'Short')]} />);
        act(() => { jest.advanceTimersByTime((SHOW_SECONDS + 1) * 1000); });
        expect(textNode()).toHaveTextContent(FITS);
        endPass();
        expect(textNode()).toHaveTextContent('Short');
    });

    test('hovering the pill holds the safety timer too, so a paused text is not replaced', () => {
        jest.useFakeTimers();
        render(<AnnouncementBanner announcements={[ann(1, 'First'), ann(2, 'Second')]} />);
        fireEvent.mouseEnter(screen.getByTestId('announcement-banner'));
        act(() => { jest.advanceTimersByTime(120 * 1000); });
        expect(textNode()).toHaveTextContent('First');
        fireEvent.mouseLeave(screen.getByTestId('announcement-banner'));
        act(() => { jest.advanceTimersByTime(40 * 1000); });
        expect(textNode()).toHaveTextContent('Second');
    });

    test('an end event from a child element does not skip an announcement', () => {
        render(<AnnouncementBanner announcements={[ann(1, 'First'), ann(2, 'Second')]} />);
        const child = document.createElement('span');
        textNode().appendChild(child);
        fireEvent.animationEnd(child);
        expect(textNode()).toHaveTextContent('First');
    });

    test('new and removed announcements are picked up on a refetch without restarting or stopping the cycle', () => {
        const { rerender } = render(<AnnouncementBanner announcements={[ann(1, 'A'), ann(2, 'B')]} />);
        endPass();                                                       // now showing B
        expect(textNode()).toHaveTextContent('B');
        rerender(<AnnouncementBanner announcements={[ann(1, 'A'), ann(2, 'B'), ann(3, 'C')]} />);
        expect(textNode()).toHaveTextContent('B');                       // still B: not restarted
        expect(screen.getByText('2/3')).toBeInTheDocument();
        endPass(); expect(textNode()).toHaveTextContent('C');
        endPass(); expect(textNode()).toHaveTextContent('A');
        rerender(<AnnouncementBanner announcements={[ann(1, 'A')]} />);   // the others were deleted
        expect(textNode()).toHaveTextContent('A');
        endPass(); expect(textNode()).toHaveTextContent('A');             // alone: keeps going
        rerender(<AnnouncementBanner announcements={[]} />);
        expect(screen.queryByTestId('announcement-banner')).toBeNull();
        rerender(<AnnouncementBanner announcements={[ann(7, 'Back again')]} />);
        expect(textNode()).toHaveTextContent('Back again');
    });

    test('safety net: if the animation never reports its end the banner moves on by itself', () => {
        jest.useFakeTimers();
        render(<AnnouncementBanner announcements={[ann(1, 'First'), ann(2, 'Second')]} />);
        expect(textNode()).toHaveTextContent('First');
        act(() => { jest.advanceTimersByTime(40 * 1000); });
        expect(textNode()).toHaveTextContent('Second');
        act(() => { jest.advanceTimersByTime(40 * 1000); });
        expect(textNode()).toHaveTextContent('First');
    });
});

describe('reduced motion is the only time the text stays still', () => {
    beforeEach(() => {
        window.matchMedia = (query) => ({ matches: query.includes('prefers-reduced-motion'), media: query, addEventListener() {}, removeEventListener() {} });
        jest.useFakeTimers();
    });

    test('no animation; each announcement stays SHOW_SECONDS, then the next one', () => {
        render(<AnnouncementBanner announcements={[ann(1, 'First'), ann(2, 'Second')]} />);
        expect(textNode()).toHaveAttribute('data-scrolling', 'false');
        expect(textNode().style.animationDuration).toBe('');
        expect(textNode().className).not.toMatch(/announcementScrolling/);
        act(() => { jest.advanceTimersByTime((SHOW_SECONDS - 1) * 1000); });
        expect(textNode()).toHaveTextContent('First');
        act(() => { jest.advanceTimersByTime(2000); });
        expect(textNode()).toHaveTextContent('Second');
        act(() => { jest.advanceTimersByTime(SHOW_SECONDS * 1000); });
        expect(textNode()).toHaveTextContent('First');
    });

    test('a lone announcement just stays', () => {
        render(<AnnouncementBanner announcements={[ann(1, 'Only one')]} />);
        act(() => { jest.advanceTimersByTime(60 * 1000); });
        expect(textNode()).toHaveTextContent('Only one');
        expect(textNode()).toHaveAttribute('data-scrolling', 'false');
    });
});
