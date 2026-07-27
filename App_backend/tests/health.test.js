const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const request = require('supertest');
const app = require('../src/core/index');

describe('Health endpoint', () => {
  it('returns ok', async () => {
    process.env.API_BASE_PATH = process.env.API_BASE_PATH || '/api';
    const res = await request(app).get(`${process.env.API_BASE_PATH}/health`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('status', 'ok');
    expect(res.body).toHaveProperty('timestamp');
  });
});
