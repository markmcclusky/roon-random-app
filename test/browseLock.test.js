/**
 * Tests for browse workflow serialization and timeouts (browseLock.js)
 */

import { describe, test, expect, vi, afterEach } from 'vitest';
import { createBrowseLock, withTimeout } from '../browseLock.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('createBrowseLock', () => {
  test('runs workflows one at a time, in arrival order', async () => {
    const withLock = createBrowseLock();
    const log = [];
    const workflow = name => async () => {
      log.push(`${name}:start`);
      await tick();
      await tick();
      log.push(`${name}:end`);
      return name;
    };

    const results = await Promise.all([
      withLock(workflow('a')),
      withLock(workflow('b')),
      withLock(workflow('c')),
    ]);

    expect(results).toEqual(['a', 'b', 'c']);
    expect(log).toEqual([
      'a:start',
      'a:end',
      'b:start',
      'b:end',
      'c:start',
      'c:end',
    ]);
  });

  test('nested calls run immediately instead of deadlocking', async () => {
    const withLock = createBrowseLock();
    const inner = () => withLock(async () => 'inner');
    const outer = withLock(async () => {
      await tick();
      return `outer+${await inner()}`;
    });
    await expect(outer).resolves.toBe('outer+inner');
  });

  test('a failed workflow rejects but does not block the next one', async () => {
    const withLock = createBrowseLock();
    const failing = withLock(async () => {
      throw new Error('browse failed');
    });
    const next = withLock(async () => 'ok');

    await expect(failing).rejects.toThrow('browse failed');
    await expect(next).resolves.toBe('ok');
  });

  test('separate locks do not block each other', async () => {
    const lockA = createBrowseLock();
    const lockB = createBrowseLock();
    let release;
    const blocker = lockA(() => new Promise(resolve => (release = resolve)));
    await expect(lockB(async () => 'b')).resolves.toBe('b');
    release();
    await blocker;
  });
});

describe('withTimeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test('resolves with the result when the promise settles in time', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000, 'op')).resolves.toBe(
      42
    );
  });

  test('passes through rejections', async () => {
    await expect(
      withTimeout(Promise.reject(new Error('nope')), 1000, 'op')
    ).rejects.toThrow('nope');
  });

  test('rejects with a labelled error when the promise hangs', async () => {
    vi.useFakeTimers();
    const pending = withTimeout(new Promise(() => {}), 30000, 'Roon browse');
    const assertion = expect(pending).rejects.toThrow(
      'Roon browse timed out after 30s'
    );
    await vi.advanceTimersByTimeAsync(30000);
    await assertion;
  });

  test('a timed-out workflow releases the lock for the next caller', async () => {
    vi.useFakeTimers();
    const withLock = createBrowseLock();
    const stuck = withLock(() =>
      withTimeout(new Promise(() => {}), 1000, 'Roon load')
    );
    const next = withLock(async () => 'next');
    const stuckAssertion = expect(stuck).rejects.toThrow(/timed out/);

    await vi.advanceTimersByTimeAsync(1000);
    await stuckAssertion;
    await expect(next).resolves.toBe('next');
  });
});

describe('zone context through the browse lock', () => {
  test('queued workflows keep the zone of the request that queued them', async () => {
    const { runWithZone, getRequestZoneId } = await import('../zoneContext.js');
    const withLock = createBrowseLock();
    const workflow = async () => {
      await tick();
      return getRequestZoneId();
    };

    const results = await Promise.all([
      runWithZone('kitchen', () => withLock(workflow)),
      runWithZone('office', () => withLock(workflow)),
      withLock(workflow),
    ]);
    expect(results).toEqual(['kitchen', 'office', null]);
  });
});
