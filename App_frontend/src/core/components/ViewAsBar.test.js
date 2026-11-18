import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import ViewAsBar, { viewAsDescription } from './ViewAsBar';

describe('ViewAsBar', () => {
    test('renders nothing when not previewing', () => {
        const { container } = render(<ViewAsBar viewAs={null} onReset={() => {}} />);
        expect(container).toBeEmptyDOMElement();
    });

    test('says who is viewed, read-only, tab-only, and Reset view works - for a role', () => {
        const onReset = jest.fn();
        render(<ViewAsBar viewAs={{ role: 'facility_user' }} viewedUser={null} onReset={onReset} />);
        const bar = screen.getByTestId('view-as-bar');
        expect(bar).toHaveTextContent('Viewing as role facility_user');
        expect(bar).toHaveTextContent('read-only');
        expect(bar).toHaveTextContent('This tab only');
        fireEvent.click(screen.getByRole('button', { name: 'Reset view' }));
        expect(onReset).toHaveBeenCalledTimes(1);
    });

    test('for a user it shows the name and email once loaded, a loading hint before', () => {
        const { rerender } = render(<ViewAsBar viewAs={{ userId: 5 }} viewedUser={null} onReset={() => {}} />);
        expect(screen.getByTestId('view-as-bar')).toHaveTextContent('loading user');
        rerender(<ViewAsBar viewAs={{ userId: 5 }} viewedUser={{ first_name: 'Jane', last_name: 'Doe', email: 'jane@x' }} onReset={() => {}} />);
        expect(screen.getByTestId('view-as-bar')).toHaveTextContent('Viewing as Jane Doe (jane@x)');
    });

    test('description falls back to username', () => {
        expect(viewAsDescription({ userId: 5 }, { username: 'jd' })).toBe('jd');
        expect(viewAsDescription(null, null)).toBe('');
    });
});
