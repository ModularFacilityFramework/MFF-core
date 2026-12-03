import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, act, fireEvent } from '@testing-library/react';
import AnnouncementBanner from './AnnouncementBanner';
import { durationSeconds, nextIndex, indexAfterRefresh, MIN_SECONDS, SHOW_SECONDS } from './announcementCycle';

jest.mock('../api/client', () => ({ buildFileUrl: (f) => `/files/${f}` }));

const ann = (id, content) => ({ id, content, weight: 5, status: 'active' });
const textNode = () => screen.getByTestId('announcement-text');
// each announcement stays SHOW_SECONDS, then the next one comes
const endPass = () => act(() => { jest.advanceTimersByTime(SHOW_SECONDS * 1000); });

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

describe('the banner keeps cycling', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('one announcement: it stays, no counter, nothing to cycle to', () => {
        render(<AnnouncementBanner announcements={[ann(1, 'Only one')]} />);
        for (let i = 0; i < 5; i++) {
            expect(textNode()).toHaveTextContent('Only one');
            endPass();
        }
        expect(screen.queryByText(/\d+\/\d+/)).toBeNull(); // no counter for a single announcement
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

    test('a long text: the pill\'s title holds the full text', () => {
        const long = 'x'.repeat(400);
        render(<AnnouncementBanner announcements={[ann(1, long)]} />);
        expect(screen.getByTestId('announcement-banner')).toHaveAttribute('title', long);
        expect(textNode()).toHaveTextContent(long);
    });
});

// jsdom has no layout, so the widths the banner measures are set here: the pill's inner box is 300 px wide, a text is 800 px
// wide when it is "long" and 100 px when it is short.
describe('a text that does not fit scrolls across the pill instead of being cut off (v0.1.275 cut it off with "...")', () => {
    const widths = { viewport: 300 };
    let clientSpy;
    let offsetSpy;
    beforeEach(() => {
        jest.useFakeTimers();
        clientSpy = jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function () {
            return this.className && String(this.className).includes('announcementViewport') ? widths.viewport : 0;
        });
        offsetSpy = jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function () {
            return this.dataset && this.dataset.testid === 'announcement-text' ? (this.textContent.length > 50 ? 800 : 100) : 0;
        });
    });
    afterEach(() => { clientSpy.mockRestore(); offsetSpy.mockRestore(); jest.useRealTimers(); });
    const LONG = 'The Krios is down for service until the fifth of December; please book the Glacios instead and tell us.';

    test('a long text scrolls: the whole message passes by, at a readable speed', () => {
        render(<AnnouncementBanner announcements={[ann(1, LONG)]} />);
        expect(textNode()).toHaveAttribute('data-scrolling', 'true');
        expect(textNode()).toHaveTextContent(LONG);                      // the full text is in the page, nothing is cut
        expect(parseFloat(textNode().style.animationDuration)).toBeGreaterThanOrEqual(8);
        expect(textNode().style.getPropertyValue('--announcement-start')).toBe('300px');
    });

    test('a short text stays still and has no animation', () => {
        render(<AnnouncementBanner announcements={[ann(1, 'Short')]} />);
        expect(textNode()).toHaveAttribute('data-scrolling', 'false');
        expect(textNode().style.animationDuration).toBe('');
    });

    test('the next announcement comes when the scroll ends, not before', () => {
        render(<AnnouncementBanner announcements={[ann(1, LONG), ann(2, 'Short')]} />);
        act(() => { jest.advanceTimersByTime((SHOW_SECONDS + 1) * 1000); });   // a still text would have changed by now
        expect(textNode()).toHaveTextContent(LONG);
        fireEvent.animationEnd(textNode());
        expect(textNode()).toHaveTextContent('Short');
        expect(textNode()).toHaveAttribute('data-scrolling', 'false');
        act(() => { jest.advanceTimersByTime(SHOW_SECONDS * 1000); });        // a still one moves on after SHOW_SECONDS
        expect(textNode()).toHaveTextContent(LONG);
    });

    test('a lone long announcement starts again after every pass (a new element each time)', () => {
        render(<AnnouncementBanner announcements={[ann(1, LONG)]} />);
        const seen = new Set();
        for (let i = 0; i < 4; i++) {
            const node = textNode();
            expect(seen.has(node)).toBe(false);
            seen.add(node);
            fireEvent.animationEnd(node);
        }
        expect(textNode()).toHaveAttribute('data-scrolling', 'true');
    });

    test('an end event from a child, or from a still text, does not skip an announcement', () => {
        render(<AnnouncementBanner announcements={[ann(1, LONG), ann(2, 'Short')]} />);
        const child = document.createElement('span');
        textNode().appendChild(child);
        fireEvent.animationEnd(child);
        expect(textNode()).toHaveTextContent(LONG);
    });

    test('safety net: if the animation never reports its end the banner moves on by itself', () => {
        render(<AnnouncementBanner announcements={[ann(1, LONG), ann(2, 'Short')]} />);
        const seconds = parseFloat(textNode().style.animationDuration);
        act(() => { jest.advanceTimersByTime((seconds + 3) * 1000); });
        expect(textNode()).toHaveTextContent('Short');
    });

    test('the pill is measured again when the window is resized', () => {
        render(<AnnouncementBanner announcements={[ann(1, LONG)]} />);
        expect(textNode()).toHaveAttribute('data-scrolling', 'true');
        widths.viewport = 1000;                                          // a wide window: the text now fits
        act(() => { window.dispatchEvent(new Event('resize')); });
        expect(textNode()).toHaveAttribute('data-scrolling', 'false');
        widths.viewport = 300;
    });
});
