import test from 'node:test';
import assert from 'node:assert/strict';
import { isProductionEnvironment } from './runtime.ts';

test('detects Railway production even when NODE_ENV is not production', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousRailwayEnv = process.env.RAILWAY_ENVIRONMENT_NAME;
  const previousVercel = process.env.VERCEL;
  const previousVercelEnv = process.env.VERCEL_ENV;
  try {
    process.env.NODE_ENV = 'test';
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
    assert.equal(isProductionEnvironment(), true);
    process.env.RAILWAY_ENVIRONMENT_NAME = 'staging';
    assert.equal(isProductionEnvironment(), false);
    process.env.NODE_ENV = 'production';
    assert.equal(isProductionEnvironment(), true);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousRailwayEnv === undefined) delete process.env.RAILWAY_ENVIRONMENT_NAME;
    else process.env.RAILWAY_ENVIRONMENT_NAME = previousRailwayEnv;
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
    if (previousVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousVercelEnv;
  }
});


test('treats Vercel preview and production deployments as production-like, but not vercel dev', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousRailwayEnv = process.env.RAILWAY_ENVIRONMENT_NAME;
  const previousVercel = process.env.VERCEL;
  const previousVercelEnv = process.env.VERCEL_ENV;
  try {
    process.env.NODE_ENV = 'test';
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    process.env.VERCEL = '1';
    process.env.VERCEL_ENV = 'preview';
    assert.equal(isProductionEnvironment(), true);
    process.env.VERCEL_ENV = 'production';
    assert.equal(isProductionEnvironment(), true);
    process.env.VERCEL_ENV = 'development';
    assert.equal(isProductionEnvironment(), false);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousRailwayEnv === undefined) delete process.env.RAILWAY_ENVIRONMENT_NAME;
    else process.env.RAILWAY_ENVIRONMENT_NAME = previousRailwayEnv;
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
    if (previousVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousVercelEnv;
  }
});
