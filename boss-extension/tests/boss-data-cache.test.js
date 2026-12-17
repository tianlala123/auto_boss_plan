const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { BossDataCache, cacheKey } = require(path.join(__dirname, '..', 'src', 'boss-data-cache.js'));

test('BossData 缓存使用招聘者与安全标识组合键', () => {
  assert.equal(cacheKey({ encryptBossId: 'boss', securityId: 'sec' }), 'boss|sec');
  assert.equal(cacheKey({ encryptBossId: 'boss' }), '');
});

test('相同 key 的并发请求复用一个 Promise，失败不缓存', async () => {
  const cache = new BossDataCache();
  let calls = 0;
  const loader = async () => { calls++; return { ok: true }; };
  const [a, b] = await Promise.all([cache.getOrLoad('boss|sec', loader), cache.getOrLoad('boss|sec', loader)]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);

  let failures = 0;
  await assert.rejects(cache.getOrLoad('bad|sec', async () => { failures++; throw new Error('bad'); }));
  await assert.rejects(cache.getOrLoad('bad|sec', async () => { failures++; throw new Error('bad'); }));
  assert.equal(failures, 2);
});

test('缓存按 TTL 过期并限制最大条目', () => {
  let now = 1000;
  const cache = new BossDataCache({ ttlMs: 1000, maxEntries: 2, now: () => now });
  cache.set('a', 1); now += 1;
  cache.set('b', 2); now += 1;
  cache.set('c', 3);
  assert.equal(cache.size, 2);
  assert.equal(cache.get('a'), undefined);
  now += 1001;
  assert.equal(cache.get('b'), undefined);
  cache.set('d', 4);
  cache.clear();
  assert.equal(cache.size, 0);
});
