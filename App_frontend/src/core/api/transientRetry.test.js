// A read that fails because the backend is restarting (no response, 502/503/504) is repeated, so a page opened during a
// deploy does not show "Failed to load ..."; writes and real errors are never repeated.
import api from './client';
import { ACCESS_TOKEN_KEY } from '../config/storageKeys';

describe('transient read failures', () => {
    let calls;
    const script = (outcomes) => {
        calls = [];
        api.defaults.adapter = async (config) => {
            calls.push(config.method + ' ' + config.url);
            const o = outcomes[Math.min(calls.length - 1, outcomes.length - 1)];
            if (o === 'ok') return { data: [{ id: 1 }], status: 200, statusText: 'OK', headers: {}, config };
            const err = new Error(o === 'net' ? 'Network Error' : `status ${o}`);
            err.config = config;
            if (o !== 'net') err.response = { status: o, data: {}, config, headers: {} };
            throw err;
        };
    };
    beforeEach(() => { localStorage.setItem(ACCESS_TOKEN_KEY, 'T'); });
    afterEach(() => { localStorage.clear(); });
    const fast = { __transientDelays: [1, 1, 1] };

    test('502 then 503 then success: the page just gets the data', async () => {
        script([502, 503, 'ok']);
        const res = await api.get('/files', fast);
        expect(res.data).toEqual([{ id: 1 }]);
        expect(calls).toHaveLength(3);
    });
    test('no answer at all (backend down) is retried too', async () => {
        script(['net', 'ok']);
        expect((await api.get('/files', fast)).status).toBe(200);
        expect(calls).toHaveLength(2);
    });
    test('still down after the retries: the error is passed on (4 attempts in all)', async () => {
        script([503]);
        await expect(api.get('/files', fast)).rejects.toMatchObject({ response: { status: 503 } });
        expect(calls).toHaveLength(4);
    });
    test('real answers (500, 403, 404) and writes are never repeated', async () => {
        script([500]); await expect(api.get('/files', fast)).rejects.toBeTruthy(); expect(calls).toHaveLength(1);
        script([403]); await expect(api.get('/files', fast)).rejects.toBeTruthy(); expect(calls).toHaveLength(1);
        script([502]); await expect(api.post('/files', {}, fast)).rejects.toBeTruthy(); expect(calls).toHaveLength(1);
    });
});
