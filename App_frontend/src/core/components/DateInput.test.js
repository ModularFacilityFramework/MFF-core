// coreApi.ui.DateInput / DateTimeInput: shows and reads day month year; the value is the one a browser date box uses.
import React, { useState } from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { DateInput, DateTimeInput } from './DateInput';

function Owner({ Box = DateInput, start = '', onValue = () => {}, ...props }) {
    const [value, setValue] = useState(start);
    return (
        <form aria-label="f">
            <label htmlFor="d">When</label>
            <Box id="d" name="when" value={value} onChange={(v, info) => { setValue(v); onValue(v, info); }} {...props} />
            <output data-testid="value">{value}</output>
            <button type="button" onClick={() => setValue('2027-01-02' + (Box === DateTimeInput ? 'T03:04' : ''))}>set</button>
            <button type="button" onClick={() => setValue('')}>reset</button>
        </form>
    );
}
const box = () => screen.getByLabelText('When');
const value = () => screen.getByTestId('value').textContent;
const type = (text) => fireEvent.change(box(), { target: { value: text } });
const openCalendar = () => fireEvent.click(screen.getByRole('button', { name: 'Open the calendar' }));
const dialog = () => screen.getByRole('dialog', { name: 'Choose a date' });
const day = (name) => within(dialog()).getByRole('button', { name });

describe('DateInput', () => {
    test('a stored value is shown day first, in a text box (never a browser date box)', () => {
        render(<Owner start="2026-11-05" />);
        expect(box().value).toBe('05/11/2026');
        expect(box().type).toBe('text');
        expect(box().placeholder).toBe('dd/mm/yyyy');
        expect(document.querySelector('input[type="date"]')).toBeNull();
        expect(document.querySelector('input[type="hidden"]').value).toBe('2026-11-05');
    });

    test('typing is read day first; the value is given only for a whole, real date', () => {
        const seen = [];
        render(<Owner onValue={(v, info) => seen.push([v, info.problem])} />);
        for (const part of ['0', '03/04/20']) type(part);
        expect(seen).toEqual([['', 'Enter a date as dd/mm/yyyy'], ['', 'Enter a date as dd/mm/yyyy']]);
        seen.length = 0;
        type('3/4/2026');
        expect(value()).toBe('2026-04-03');
        expect(box().value).toBe('3/4/2026');   // not rewritten while typing
        fireEvent.blur(box());
        expect(box().value).toBe('03/04/2026');
        expect(seen).toEqual([['2026-04-03', '']]);
    });

    test('a date that cannot be used gives "", says why, and stops the form', () => {
        render(<Owner start="2026-11-05" />);
        for (const bad of ['31/04/2026', '2026-11-05', '11/30/2026', '05/11/26']) {
            type(bad);
            expect(value()).toBe('');
            expect(box().value).toBe(bad);
            expect(box().validationMessage).toBe('Enter a date as dd/mm/yyyy');
            expect(screen.getByRole('form').checkValidity()).toBe(false);
        }
        expect(screen.queryByRole('alert')).toBeNull();   // not while still typing
        fireEvent.blur(box());
        expect(screen.getByRole('alert').textContent).toBe('Enter a date as dd/mm/yyyy');
        expect(box().getAttribute('aria-invalid')).toBe('true');
        expect(document.querySelector('input[type="hidden"]').value).toBe('');
        type('05/11/2026');
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.getByRole('form').checkValidity()).toBe(true);
    });

    test('Tab on to the calendar button: the box already says what is wrong; the owner is told only on leaving both', () => {
        let left = 0;
        render(<Owner onBlur={() => { left += 1; }} />);
        const calendar = screen.getByRole('button', { name: 'Open the calendar' });
        type('11/30/2026');
        fireEvent.blur(box(), { relatedTarget: calendar });
        expect(screen.getByRole('alert').textContent).toBe('Enter a date as dd/mm/yyyy');
        expect(left).toBe(0);
        fireEvent.blur(calendar, { relatedTarget: screen.getByText('reset') });
        expect(left).toBe(1);
    });

    test('min and max', () => {
        render(<Owner min="2026-11-10" max="2026-11-20" />);
        type('09/11/2026');
        expect([value(), box().validationMessage]).toEqual(['', 'Enter 10/11/2026 or later']);
        type('21/11/2026');
        expect([value(), box().validationMessage]).toEqual(['', 'Enter 20/11/2026 or earlier']);
        type('20/11/2026');
        expect(value()).toBe('2026-11-20');
        openCalendar();
        expect(day('21 Nov 2026').disabled).toBe(true);
        expect(day('09 Nov 2026').disabled).toBe(true);
        expect(day('10 Nov 2026').disabled).toBe(false);
    });

    test('while there is no value the owner is told of every change of text, so a wrong date is never taken for an empty box', () => {
        const seen = [];
        render(<Owner onValue={(v, info) => seen.push([v, info.text, info.problem])} />);
        const wrong = 'Enter a date as dd/mm/yyyy';
        type('31/02/2026');                       // empty box -> a date that does not exist: the value was "" already
        expect(seen).toEqual([['', '31/02/2026', wrong]]);
        type('');
        expect(seen[1]).toEqual(['', '', '']);
        type('31/02/2026');
        openCalendar();
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Clear' }));
        expect(seen[seen.length - 1]).toEqual(['', '', '']);
    });

    test('emptying a stored date: the last call has no text', () => {
        const seen = [];
        render(<Owner start="2026-11-05" onValue={(v, info) => seen.push([v, info.text])} />);
        for (const part of ['05/11/202', '05/1', '']) type(part);
        expect(seen).toEqual([['', '05/11/202'], ['', '05/1'], ['', '']]);
    });

    test('an owner that keeps its old date when told "" does not overwrite what is being typed', () => {
        const calls = jest.fn();
        const { rerender } = render(<DateInput aria-label="When" value="2026-11-05" onChange={calls} />);
        type('31/02/2026');
        rerender(<DateInput aria-label="When" value="2026-11-05" onChange={calls} />);
        expect(box().value).toBe('31/02/2026');
        expect(calls).toHaveBeenLastCalledWith('', { text: '31/02/2026', problem: 'Enter a date as dd/mm/yyyy' });
    });

    test('a limit that changes: typed text that is now allowed gives its value; a held date is never taken away', () => {
        const calls = jest.fn();
        const Both = ({ min, value }) => <DateInput aria-label="When" min={min} value={value} onChange={calls} />;
        const { rerender } = render(<Both min="2026-11-10" value="" />);
        type('05/11/2026');
        expect(calls).toHaveBeenLastCalledWith('', { text: '05/11/2026', problem: 'Enter 10/11/2026 or later' });
        calls.mockClear();
        rerender(<Both min="2026-11-01" value="" />);
        expect(calls.mock.calls).toEqual([['2026-11-05', { text: '05/11/2026', problem: '' }]]);
        calls.mockClear();
        rerender(<Both min="2026-11-01" value="2026-11-05" />);
        rerender(<Both min="2026-11-20" value="2026-11-05" />);
        expect(calls).not.toHaveBeenCalled();
        expect(box().validationMessage).toBe('Enter 20/11/2026 or later');
        // the owner empties the value and moves the limit at once: the old text must not come back
        rerender(<Both min="2026-11-01" value="" />);
        expect(box().value).toBe('');
        expect(calls).not.toHaveBeenCalled();
    });

    test('the owner changing or clearing the value is shown, also over text that was not a date', () => {
        render(<Owner />);
        type('31/04/2026');
        fireEvent.click(screen.getByText('set'));
        expect(box().value).toBe('02/01/2027');
        fireEvent.click(screen.getByText('reset'));
        expect(box().value).toBe('');
    });

    test('the calendar: Monday first, the chosen month, picking, Clear and Escape', () => {
        render(<Owner start="2026-11-05" />);
        openCalendar();
        expect(within(dialog()).getByLabelText('Month').value).toBe('11');
        expect(within(dialog()).getByLabelText('Year').value).toBe('2026');
        expect(dialog().textContent).toMatch(/MoTuWeThFrSaSu/);
        const all = within(dialog()).getAllByRole('button').filter((b) => b.dataset.day);
        expect(all).toHaveLength(42);
        expect(all[0].getAttribute('aria-label')).toBe('26 Oct 2026');
        expect(day('05 Nov 2026').getAttribute('aria-pressed')).toBe('true');
        expect(document.activeElement).toBe(day('05 Nov 2026'));
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Next month' }));
        fireEvent.click(day('25 Dec 2026'));
        expect([value(), box().value]).toEqual(['2026-12-25', '25/12/2026']);
        expect(screen.queryByRole('dialog')).toBeNull();
        openCalendar();
        fireEvent.keyDown(dialog(), { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
        openCalendar();
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Clear' }));
        expect([value(), box().value]).toEqual(['', '']);
    });

    test('the calendar by keyboard, over month and year ends and 29 February', () => {
        render(<Owner start="2024-01-31" />);
        openCalendar();
        const press = (key, extra) => fireEvent.keyDown(document.activeElement, { key, ...extra });
        press('PageDown');
        expect(document.activeElement.getAttribute('aria-label')).toBe('29 Feb 2024');
        press('ArrowRight');
        expect(document.activeElement.getAttribute('aria-label')).toBe('01 Mar 2024');
        press('ArrowUp');
        expect(document.activeElement.getAttribute('aria-label')).toBe('23 Feb 2024');
        press('PageDown', { shiftKey: true });
        expect(document.activeElement.getAttribute('aria-label')).toBe('23 Feb 2025');
        fireEvent.change(within(dialog()).getByLabelText('Year'), { target: { value: '1999' } });
        fireEvent.change(within(dialog()).getByLabelText('Month'), { target: { value: '12' } });
        fireEvent.click(day('31 Dec 1999'));
        expect(value()).toBe('1999-12-31');
    });

    test('outside click closes; disabled and read-only boxes have no calendar', () => {
        const { unmount } = render(<Owner />);
        openCalendar();
        fireEvent.mouseDown(document.body);
        expect(screen.queryByRole('dialog')).toBeNull();
        unmount();
        render(<Owner disabled />);
        expect(screen.getByRole('button', { name: 'Open the calendar' }).disabled).toBe(true);
    });
});

describe('DateTimeInput', () => {
    test('shows dd/MM/yyyy HH:mm; the value is the browser datetime-local one', () => {
        render(<Owner Box={DateTimeInput} start="2026-11-05T09:07" />);
        expect(box().value).toBe('05/11/2026 09:07');
        expect(box().placeholder).toBe('dd/mm/yyyy hh:mm');
        type('06/11/2026 14:30');
        expect(value()).toBe('2026-11-06T14:30');
        type('06/11/2026');
        expect([value(), box().validationMessage]).toEqual(['', 'Enter a date and time as dd/mm/yyyy hh:mm']);
    });

    test('a latest day given without a time includes that whole day', () => {
        render(<Owner Box={DateTimeInput} max="2026-11-20" />);
        type('20/11/2026 23:59');
        expect(value()).toBe('2026-11-20T23:59');
        type('21/11/2026 00:00');
        expect(value()).toBe('');
    });

    test('in the calendar: a day, then a 24-hour time; the calendar stays open until Close', () => {
        render(<Owner Box={DateTimeInput} start="2026-11-05T09:07" />);
        openCalendar();
        fireEvent.click(day('12 Nov 2026'));
        expect(value()).toBe('2026-11-12T09:07');
        expect(screen.getByRole('dialog')).toBeTruthy();
        fireEvent.change(within(dialog()).getByLabelText('Time (24 h)'), { target: { value: '17:45' } });
        expect([value(), box().value]).toEqual(['2026-11-12T17:45', '12/11/2026 17:45']);
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }));
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    test('a day picked with no time yet starts at 00:00, shown so it can be changed', () => {
        render(<Owner Box={DateTimeInput} />);
        openCalendar();
        const some = within(dialog()).getAllByRole('button').filter((b) => b.dataset.day)[10];
        fireEvent.click(some);
        expect(value()).toBe(`${some.dataset.day}T00:00`);
        expect(within(dialog()).getByLabelText('Time (24 h)').value).toBe('00:00');
    });
});
