import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDirectory, '..');
const origin = 'https://example.test';

const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('index.html');
const serviceWorkerSource = read('sw.js');
const manifest = JSON.parse(read('manifest.json'));
const cacheVersion = serviceWorkerSource.match(/CACHE_VERSION = '([^']+)'/)[1];
const appCacheName = 'fitcounter-app-'+cacheVersion;

assert.match(
  html,
  /\.warm \.bar span\s*\{[\s\S]*?background:\s*#247bff;/,
  'warm-up progress bar must use the electric blue color'
);

assert.match(
  html,
  /id=["']warmMinus["']/,
  'warm-up card must provide a decrease control'
);

assert.match(
  html,
  /id=["']warmPlus["']/,
  'warm-up card must provide an increase control'
);

assert.match(
  html,
  /navigator\.serviceWorker\.addEventListener\(\s*["']controllerchange["']/,
  'service worker updates must be handled without interrupting a session'
);

assert.match(
  html,
  /const SWIPE_MIN_DISTANCE\s*=\s*56;/,
  'exercise pages must define a deliberate swipe threshold'
);

assert.match(
  html,
  /addEventListener\(\s*["']touchstart["']/,
  'exercise pages must listen for the start of a swipe'
);

assert.match(
  html,
  /addEventListener\(\s*["']touchend["']/,
  'exercise pages must listen for the end of a swipe'
);

assert.match(
  html,
  /addEventListener\(\s*["']touchmove["']/,
  'exercise pages must move with the finger during a swipe'
);

assert.match(
  html,
  /function animateExerciseSwipe\s*\(/,
  'exercise pages must animate the outgoing and incoming cards'
);

assert.match(
  html,
  /exercise-swipe-ghost/,
  'exercise swipe animation must keep an outgoing card above the next one'
);

assert.match(
  html,
  /function switchExerciseBySwipe\s*\(/,
  'exercise pages must switch exercises after a valid swipe'
);

assert.match(
  html,
  /function hasUnsavedExerciseState\s*\(/,
  'exercise swipes must protect unsaved workout values'
);

assert.match(
  html,
  /id=["']calendarPage["']/,
  'the app must provide a full calendar page'
);

assert.match(
  html,
  /id=["']fullCalendarGrid["']/,
  'the full calendar must provide a month grid'
);

assert.match(
  html,
  /id=["']calendarDayResults["']/,
  'the full calendar must provide daily workout results'
);

assert.match(
  html,
  /function renderFullCalendar\s*\(/,
  'the app must render the full month calendar'
);

assert.match(
  html,
  /function renderCalendarDayDetails\s*\(/,
  'the app must render saved workout details for a selected date'
);

assert.match(
  html,
  /const WARM_DEFAULT_MINUTES\s*=\s*10;/,
  'warm-up timer must default to 10 minutes'
);

assert.match(
  html,
  /const WARM_MAX_MINUTES\s*=\s*60;/,
  'warm-up timer must cap custom duration at 60 minutes'
);

assert.match(
  html,
  /fitcounter_warm_minutes_v1/,
  'warm-up duration must be persisted locally'
);

assert.match(
  html,
  /<link\s+rel=["']manifest["']\s+href=["']\.\/manifest\.json["']>/i,
  'index.html must link the web app manifest'
);

const expectedIcons = new Map([
  ['./icons/icon-192.png', [192, 192]],
  ['./icons/icon-512.png', [512, 512]],
  ['./icons/icon-maskable-512.png', [512, 512]]
]);

for(const icon of manifest.icons){
  assert.ok(expectedIcons.has(icon.src), `unexpected manifest icon: ${icon.src}`);

  const file = path.join(root, icon.src.replace(/^\.\//, ''));
  const png = fs.readFileSync(file);
  const dimensions = [png.readUInt32BE(16), png.readUInt32BE(20)];

  assert.deepEqual(
    dimensions,
    expectedIcons.get(icon.src),
    `${icon.src} has incorrect dimensions`
  );
}

assert.equal(manifest.icons.length, expectedIcons.size);

for(const [index, match] of [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)].entries()){
  assert.doesNotThrow(
    () => new Function(match[1]),
    `inline script ${index + 1} must parse`
  );
}

const documentIds = [
  ...html.matchAll(/\sid=["']([^"']+)["']/gi)
].map(match => match[1]);
const duplicateIds = documentIds.filter(
  (id, index) => documentIds.indexOf(id) !== index
);

assert.deepEqual(
  [...new Set(duplicateIds)],
  [],
  'HTML IDs must be unique'
);

const referencedIds = [
  ...html.matchAll(/\$\(\s*["']([^"']+)["']\s*\)/g)
].map(match => match[1]);
const missingIds = referencedIds.filter(id => !documentIds.includes(id));

assert.deepEqual(
  [...new Set(missingIds)],
  [],
  'all JavaScript element references must exist in the document'
);

const handlers = {};
const cacheBuckets = new Map();
const openedCaches = [];
const deletedCaches = [];
let skipWaitingCalls = 0;
let claimCalls = 0;
let fetchImplementation = async () => {
  throw new Error('network is offline');
};

const normalizeRequest = request => new URL(
  typeof request === 'string' ? request : request.url,
  `${origin}/`
).href;

const cloneResponse = response => (
  typeof response?.clone === 'function'
    ? response.clone()
    : response
);

class MockCache{
  constructor(){
    this.entries = new Map();
    this.precached = [];
  }

  async addAll(files){
    this.precached = [...files];
  }

  async put(request, response){
    this.entries.set(normalizeRequest(request), cloneResponse(response));
  }

  async match(request){
    return cloneResponse(this.entries.get(normalizeRequest(request)));
  }
}

const cachesMock = {
  async open(name){
    openedCaches.push(name);

    if(!cacheBuckets.has(name)){
      cacheBuckets.set(name, new MockCache());
    }

    return cacheBuckets.get(name);
  },

  async keys(){
    return [...cacheBuckets.keys()];
  },

  async delete(name){
    deletedCaches.push(name);
    return cacheBuckets.delete(name);
  },

  async match(request){
    for(const cache of cacheBuckets.values()){
      const response = await cache.match(request);

      if(response){
        return response;
      }
    }

    return undefined;
  }
};

const selfMock = {
  location: new URL(`${origin}/sw.js`),
  clients: {
    async claim(){
      claimCalls += 1;
    }
  },
  addEventListener(type, handler){
    handlers[type] = handler;
  },
  async skipWaiting(){
    skipWaitingCalls += 1;
  }
};

vm.runInNewContext(serviceWorkerSource, {
  self: selfMock,
  caches: cachesMock,
  fetch: request => fetchImplementation(request),
  URL,
  Response,
  Promise,
  setTimeout,
  console
});

let installPromise;
handlers.install({
  waitUntil(promise){
    installPromise = promise;
  }
});
await installPromise;

assert.equal(skipWaitingCalls, 1, 'new service worker must activate immediately');
assert.equal(openedCaches[0], appCacheName);

const appCache = cacheBuckets.get(appCacheName);

for(const entry of appCache.precached){
  const localPath = entry === './'
    ? path.join(root, 'index.html')
    : path.join(root, entry.replace(/^\.\//, ''));

  assert.ok(fs.existsSync(localPath), `precache file does not exist: ${entry}`);
}

cacheBuckets.set('fitcounter-offline-v1', new MockCache());
cacheBuckets.set('fitcounter-runtime-v7', new MockCache());
cacheBuckets.set('unrelated-cache', new MockCache());

let activatePromise;
handlers.activate({
  waitUntil(promise){
    activatePromise = promise;
  }
});
await activatePromise;

assert.ok(deletedCaches.includes('fitcounter-offline-v1'));
assert.ok(deletedCaches.includes('fitcounter-runtime-v7'));
assert.ok(cacheBuckets.has('unrelated-cache'), 'unrelated caches must be preserved');
assert.equal(claimCalls, 1, 'active service worker must claim open clients');

const basicResponse = (body, options) => {
  const response = new Response(body, options);
  Object.defineProperty(response, 'type', {value: 'basic'});
  return response;
};

const dispatchFetch = request => {
  let responsePromise;

  handlers.fetch({
    request,
    waitUntil(){},
    respondWith(promise){
      responsePromise = Promise.resolve(promise);
    }
  });

  return responsePromise;
};

const navigationRequest = {
  method: 'GET',
  mode: 'navigate',
  url: `${origin}/`
};

fetchImplementation = async () => basicResponse('<!doctype html>', {
  status: 200,
  headers: {'Content-Type': 'text/html'}
});

const onlineNavigation = await dispatchFetch(navigationRequest);
assert.equal(onlineNavigation.status, 200);
assert.ok(
  appCache.entries.has(`${origin}/`),
  'online navigation must refresh the canonical app root'
);
assert.ok(
  appCache.entries.has(`${origin}/index.html`),
  'online navigation must refresh the canonical index page'
);

appCache.entries.set(
  `${origin}/index.html`,
  new Response('<!doctype html><title>offline</title>', {status: 200})
);

const staleRuntimeCache = new MockCache();
staleRuntimeCache.entries.set(
  `${origin}/`,
  new Response('<!doctype html><title>stale runtime</title>', {status: 200})
);
cacheBuckets.set('fitcounter-runtime-stale', staleRuntimeCache);

/* Имитируем iPhone: сетевой запрос без интернета может долго не завершаться. */
fetchImplementation = () => new Promise(() => {});

const offlineNavigation = await dispatchFetch({
  ...navigationRequest,
  url: `${origin}/?launch=home-screen`
});
assert.equal(
  offlineNavigation.status,
  200,
  'offline navigation must use index.html without waiting for the network'
);
assert.match(
  await offlineNavigation.text(),
  /<title>offline<\/title>/,
  'offline navigation must ignore stale navigation copies in the runtime cache'
);

appCache.entries.set(
  `${origin}/icons/icon-192.png`,
  new Response('cached icon', {status: 200})
);

const offlineIcon = await dispatchFetch({
  method: 'GET',
  mode: 'same-origin',
  url: `${origin}/icons/icon-192.png`
});
assert.equal(offlineIcon.status, 200, 'cached assets must work offline');

const crossOriginResult = dispatchFetch({
  method: 'GET',
  mode: 'cors',
  url: 'https://cdn.example.test/file.js'
});
assert.equal(crossOriginResult, undefined, 'cross-origin requests must not be intercepted');

console.log('Offline smoke checks passed.');

const macroSource=html.match(/function nMacroNorm\(p\)\{[^\n]+\}/)[0];
const macro=new Function(macroSource+';return nMacroNorm')();
const profile={age:30,sex:'m',height:175,weight:75,activity:1.55,goal:'Поддержание веса'};
assert.deepEqual(macro(profile),[2633,132,88,328]);
assert.deepEqual(macro({...profile,manual:[2000,0,0,0]}),[2000,100,67,249]);
assert.deepEqual(macro(null),[0,0,0,0]);
console.log('Nutrition macro checks passed.');
