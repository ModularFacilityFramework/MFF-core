import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import UsersGroupsStats from './UsersGroupsStats';
import api from '../api/client';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn() } }));

const GROUPS = [{ key: 1, name: 'Smith lab', value: 4 }, { key: 2, name: 'Jones lab', value: 2 }, { key: 'No group', name: 'No group', value: 1 }];
const ROLES_ALL = [{ key: 1, name: 'PhD student', value: 5 }, { key: 5, name: 'Postdoc', value: 2 }];
const ROLES_G1 = [{ key: 1, name: 'PhD student', value: 3 }];

beforeEach(() => {
    api.get.mockReset();
    api.get.mockImplementation(async (url, opts) => {
        if (url === '/reports/groups-distribution') return { data: { success: true, data: GROUPS } };
        if (url === '/reports/job-roles-distribution') {
            const g = opts && opts.params ? opts.params.groupId : undefined;
            return { data: { success: true, data: g === 1 ? ROLES_G1 : (g === 0 ? [{ key: 5, name: 'Postdoc', value: 1 }] : ROLES_ALL) } };
        }
        throw new Error(`unexpected ${url}`);
    });
});

test('loads both pies on open, a group click filters the job roles pie, Reset restores everyone', async () => {
    render(<UsersGroupsStats />);
    expect(await screen.findByTestId('groups-pie-slice-1')).toBeInTheDocument();
    expect(await screen.findByTestId('roles-pie-slice-5')).toBeInTheDocument();
    expect(screen.getByText('Job Roles Distribution')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/reports/job-roles-distribution', undefined);

    fireEvent.click(screen.getByTestId('groups-pie-slice-1'));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/reports/job-roles-distribution', { params: { groupId: 1 } }));
    expect(await screen.findByText('Job Roles Distribution - Smith lab')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('roles-pie-slice-5')).not.toBeInTheDocument());

    fireEvent.click(screen.getAllByRole('button', { name: 'Reset' })[0]);
    expect(await screen.findByText('Job Roles Distribution')).toBeInTheDocument();
    expect(await screen.findByTestId('roles-pie-slice-5')).toBeInTheDocument();
});

test('the "No group" slice filters with groupId=0', async () => {
    render(<UsersGroupsStats />);
    fireEvent.click(await screen.findByTestId('groups-pie-slice-No group'));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/reports/job-roles-distribution', { params: { groupId: 0 } }));
});
