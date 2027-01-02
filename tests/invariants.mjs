/* Invariants of the background scripts, checked on the real code.

   Each check loads v3/worker.js (and everything it imports) into a fake browser
   where storage, declarativeNetRequest and alarm calls finish only when the
   explorer says so. The explorer replays the scenario once for every possible
   order, so "holds" means no order of these calls breaks the invariant for that
   scenario. It is a proof for the listed scenarios, not for any number of events.

   node tests/invariants.mjs [path to v3] */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const V3 = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '../v3'));
const MAX_RUNS = 200000;

const scripts = new Map();
const script = name => {
  if (scripts.has(name) === false) {
    scripts.set(name, new vm.Script(fs.readFileSync(path.join(V3, name), 'utf8'), {filename: name}));
  }
  return scripts.get(name);
};
const clone = o => o === undefined ? undefined : JSON.parse(JSON.stringify(o));
const settle = () => new Promise(resolve => setImmediate(resolve));

const browser = ({storage = {}, onChanged = false, password} = {}) => {
  const state = {storage: clone(storage), dynamic: new Map(), session: new Map(), alarms: new Map()};
  const pending = []; // calls the explorer has to order
  const event = () => {
    const listeners = [];
    return {listeners, addListener: f => listeners.push(f), fire: (...args) => listeners.forEach(f => f(...args))};
  };
  const settleCall = (cb, resolve, value) => {
    cb?.(value);
    resolve(value);
  };
  // a call whose order matters
  const ordered = (name, f) => (...args) => {
    const cb = typeof args.at(-1) === 'function' ? args.pop() : undefined;
    return new Promise((resolve, reject) => pending.push({
      name,
      run: () => {
        try {
          settleCall(cb, resolve, clone(f(...args)));
        }
        catch (e) {
          reject(e);
        }
      }
    }));
  };
  // a call that touches no shared state
  const plain = f => (...args) => {
    const cb = typeof args.at(-1) === 'function' ? args.pop() : undefined;
    return new Promise(resolve => settleCall(cb, resolve, clone(f?.(...args))));
  };
  const rules = (name, map) => ({
    get: ordered(name + '.get', () => [...map.values()]),
    update: ordered(name + '.update', ({removeRuleIds = [], addRules = []}) => {
      const next = new Map(map);
      removeRuleIds.forEach(id => next.delete(id));
      for (const rule of addRules) {
        if (next.has(rule.id)) {
          throw Error('Rule with id ' + rule.id + ' does not have a unique ID.');
        }
        next.set(rule.id, clone(rule));
      }
      map.clear();
      next.forEach((rule, id) => map.set(id, rule));
    })
  });
  const dynamic = rules('dynamic', state.dynamic);
  const session = rules('session', state.session);
  const changed = event();
  const write = next => {
    const diff = {};
    for (const key of new Set([...Object.keys(next), ...Object.keys(state.storage)])) {
      if (JSON.stringify(next[key]) !== JSON.stringify(state.storage[key])) {
        diff[key] = {oldValue: clone(state.storage[key]), newValue: clone(next[key])};
      }
    }
    state.storage = next;
    if (onChanged && Object.keys(diff).length) {
      changed.fire(diff, 'local');
    }
  };
  const pick = keys => {
    if (keys === null) {
      return state.storage;
    }
    if (typeof keys === 'string' || Array.isArray(keys)) {
      return Object.fromEntries([keys].flat().filter(k => k in state.storage).map(k => [k, state.storage[k]]));
    }
    return Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, k in state.storage ? state.storage[k] : v]));
  };

  let windows = 0;
  const chrome = {
    runtime: {
      getURL: p => 'chrome-extension://id' + p,
      getManifest: () => ({name: 'Block Site', version: '0', homepage_url: 'https://x.test/'}),
      setUninstallURL() {},
      sendMessage: plain(),
      onMessage: event(), onConnect: event(), onStartup: event(), onInstalled: event()
    },
    i18n: {getMessage: id => id},
    storage: {
      onChanged: changed,
      managed: {get: plain(() => ({}))},
      session: {get: plain(() => ({})), set: plain()},
      local: {
        get: ordered('storage.get', pick),
        set: ordered('storage.set', o => write({...state.storage, ...clone(o)})),
        remove: ordered('storage.remove', keys => write(Object.fromEntries(
          Object.entries(state.storage).filter(([k]) => [keys].flat().includes(k) === false)
        )))
      }
    },
    declarativeNetRequest: {
      MAX_NUMBER_OF_REGEX_RULES: 1000,
      isRegexSupported: plain(() => ({isSupported: true})),
      getDynamicRules: dynamic.get, updateDynamicRules: dynamic.update,
      getSessionRules: session.get, updateSessionRules: session.update
    },
    alarms: {
      onAlarm: event(),
      create: ordered('alarms.create', (name, o) => void state.alarms.set(name, {name, ...o})),
      clear: ordered('alarms.clear', name => state.alarms.delete(name)),
      get: ordered('alarms.get', name => state.alarms.get(name)),
      getAll: ordered('alarms.getAll', () => [...state.alarms.values()])
    },
    idle: {onStateChanged: event(), setDetectionInterval() {}, queryState: plain(() => 'active')},
    tabs: {
      onUpdated: event(), onRemoved: event(), query: plain(() => []), reload: plain(), create: plain(),
      update: plain(), remove: plain(), sendMessage: plain()
    },
    windows: {
      getCurrent: plain(() => ({left: 0, top: 0, width: 800, height: 600})),
      create: (o, cb) => {
        const id = windows += 1;
        cb({id});
        // the person types the password at some point
        pending.push({
          name: 'password typed',
          run: () => vm.runInContext(`prompt.instances[${id}]`, context).resolve(password)
        });
      },
      update: plain(), remove: plain()
    },
    action: {
      onClicked: event(), setIcon: plain(), setTitle: plain(), setPopup: plain(), setBadgeText: plain()
    },
    contextMenus: {onClicked: event(), create() {}, update() {}, removeAll() {}},
    notifications: {create: plain(), clear: plain()},
    management: {getSelf: plain(() => ({installType: 'development'}))},
    permissions: {contains: plain(() => false), onAdded: event(), onRemoved: event()}
  };
  // Web Locks: first come, first served
  const locks = new Map();
  const context = vm.createContext({
    chrome, URL, URLSearchParams, TextEncoder, setTimeout() {}, clearTimeout() {},
    console: {...console, info() {}, warn() {}, error() {}},
    crypto: {subtle: {digest: async (type, buffer) => new Uint8Array(createHash('sha256').update(buffer).digest()).buffer}},
    navigator: {
      userAgent: 'Chrome', language: 'en', webdriver: true,
      locks: {
        request: (name, f) => {
          const run = (locks.get(name) || Promise.resolve()).then(f);
          locks.set(name, run.catch(() => {}));
          return run;
        }
      }
    }
  });
  context.self = context;
  context.importScripts = (...names) => names.forEach(name => script(name).runInContext(context));
  script('worker.js').runInContext(context);

  return {
    state, pending, chrome,
    send: request => new Promise(resolve => {
      chrome.runtime.onMessage.fire(request, {tab: {id: 1}, frameId: 0}, resolve);
    }),
    menu: menuItemId => chrome.contextMenus.onClicked.fire({menuItemId}, {id: 1}),
    eval: code => vm.runInContext(code, context)
  };
};

// run everything that is pending, oldest first
const drain = async b => {
  await settle();
  while (b.pending.length) {
    b.pending.shift().run();
    await settle();
  }
};

const explore = async ({options, before, start, check}) => {
  let plan = [];
  for (let runs = 1; runs <= MAX_RUNS; runs += 1) {
    const b = browser(options?.());
    await drain(b);
    await before?.(b);
    await drain(b);
    start(b);
    await settle();
    const taken = [];
    const trace = [];
    while (b.pending.length) {
      const n = plan[taken.length]?.n ?? 0;
      taken.push({n, of: b.pending.length});
      const [call] = b.pending.splice(n, 1);
      trace.push(call.name);
      call.run();
      await settle();
    }
    const problem = check(b);
    if (problem) {
      return {runs, problem, trace};
    }
    // next order: move the deepest choice that still has an alternative
    while (taken.length && taken.at(-1).n + 1 >= taken.at(-1).of) {
      taken.pop();
    }
    if (taken.length === 0) {
      return {runs};
    }
    taken.at(-1).n += 1;
    plan = taken;
  }
  return {runs: MAX_RUNS, problem: 'too many orders to finish', trace: []};
};

const sha = text => createHash('sha256').update(text).digest('hex');
const missing = (b, hosts) => {
  const lost = hosts.filter(h => b.state.storage.blocked.includes(h) === false);
  return lost.length ? 'lost rule: ' + lost : '';
};
const unlock = (b, host) => b.send({method: 'open-once', host, mode: {type: 'for', seconds: 60}});
const MINUTES = 1000000; // ids from here on are timed or session unlocks (TAB_ID_MAX)

const checks = [{
  name: 'two sites blocked at once are both kept',
  options: () => ({storage: {blocked: ['a.test']}}),
  start: b => {
    b.send({method: 'block-host', host: 'b.test'});
    b.send({method: 'block-host', host: 'c.test'});
  },
  check: b => missing(b, ['a.test', 'b.test', 'c.test'])
}, {
  name: 'a rule added while the password prompt is open is kept',
  options: () => ({storage: {blocked: ['a.test'], sha256: sha('pw'), 'no-password-on-remove': true}, password: 'pw'}),
  start: b => {
    b.send({method: 'block-host', host: 'b.test'});
    b.send({method: 'remove-hosts', hosts: ['a.test']});
  },
  check: b => missing(b, ['b.test']) || (b.state.storage.blocked.includes('a.test') ? 'removed rule came back' : '')
}, {
  name: 'counting a visit writes only the notes, so it never reloads tabs',
  options: () => ({storage: {blocked: ['a.test']}}),
  start: b => {
    b.eval(`editRules(p => {
      p.notes['a.test'] = {count: 1};
    })`);
  },
  check: b => Object.keys(b.state.storage).join() === 'blocked,notes' ? '' : 'wrote ' + Object.keys(b.state.storage)
}, {
  name: 'the engine ends up with the saved rules, however many saves overlap',
  options: () => ({storage: {blocked: ['a.test']}}),
  start: b => {
    b.eval('update()').catch(() => {});
    b.chrome.storage.local.set({blocked: ['a.test', 'b.test']}).then(() => b.eval('update()')).catch(() => {});
  },
  check: b => b.state.dynamic.size === 2 ? '' : 'rules in the engine: ' + b.state.dynamic.size
}, {
  name: 'a timed unlock always has an alarm that ends it',
  before: async b => {
    unlock(b, 'a.test');
    await drain(b);
    b.state.alarms.delete('release.once.' + MINUTES); // it fires now
  },
  start: b => {
    b.chrome.alarms.onAlarm.fire({name: 'release.once.' + MINUTES});
    unlock(b, 'b.test');
  },
  check: b => {
    const open = [...b.state.session.keys()].filter(id => b.state.alarms.has('release.once.' + id) === false);
    return open.length ? 'never ends: unlock ' + open : '';
  }
}, {
  name: 'two unlocks at once both work',
  start: b => {
    unlock(b, 'a.test');
    unlock(b, 'b.test');
  },
  check: b => b.state.session.size === 2 ? '' : 'unlocks: ' + b.state.session.size
}, {
  name: 'blocking is paused only while a pause with an end (or "until resumed") is stored',
  start: b => {
    b.menu('pause-5');
    b.menu('resume');
  },
  check: b => {
    const until = b.state.storage['pause-until'];
    const ends = until === 'no-resume' || (until && b.state.alarms.has('release.pause'));
    return b.state.dynamic.has(999) && !ends ? 'paused with nothing to end it' : '';
  }
}, {
  name: 'block rules stay out of the ids of the pause (999) and the schedules (1000 and up)',
  options: () => ({storage: {
    'blocked': Array.from({length: 1000}, (_, n) => `s${n}.test`), 'max-number-of-rules': 1000
  }}),
  start: b => {
    b.eval('update()').catch(() => {});
  },
  check: b => Math.max(...b.state.dynamic.keys()) < 998 ? '' : 'highest block rule id: ' + Math.max(...b.state.dynamic.keys())
}, {
  name: 'an unlock survives a save while a rule still blocks its site',
  options: () => ({storage: {blocked: ['reddit']}}),
  before: async b => {
    unlock(b, 'reddit.com');
  },
  start: b => {
    b.eval('update()').catch(() => {});
  },
  check: b => b.state.session.size === 1 ? '' : 'the unlock was dropped'
}, {
  name: 'an unlock is dropped once no rule blocks its site',
  options: () => ({storage: {blocked: ['other.test']}}),
  before: async b => {
    unlock(b, 'reddit.com');
  },
  start: b => {
    b.eval('update()').catch(() => {});
  },
  check: b => b.state.session.size === 0 ? '' : 'the unlock is still there'
}];

let failed = 0;
// which addresses a rule blocks
{
  const convert = browser().eval('convert');
  const table = [
    ['x.com', ['https://x.com/', 'http://www.x.com/home', 'https://x.com:8443/', 'https://x.com./', 'https://X.COM/?q'],
      ['https://x.community/', 'https://x.com.evil.test/', 'https://x.co/', 'https://netflix.com/', 'https://a.test/x.com']],
    ['x.co', ['https://x.co/', 'https://x.co'], ['https://x.com/']],
    ['192.168.1.1', ['http://192.168.1.1/'], ['http://192.168.1.10/']],
    // the start of an address still matches everything after it
    ['reddit', ['https://www.reddit.com/r/a'], ['https://a.test/reddit']],
    ['google.', ['https://www.google.co.id/'], ['https://googleapis.com/']],
    ['x.com/page', ['https://x.com/page2'], ['https://x.com/home']],
    ['localhost:80', ['http://localhost:8080/'], ['http://localhost/']],
    ['*://x.com*', ['https://x.community/'], ['https://www.x.com/']],
    ['R:x\\.co', ['https://x.com/'], ['https://a.test/']]
  ];
  for (const [rule, yes, no] of table) {
    const re = new RegExp(convert(rule), 'i');
    const wrong = [...yes.filter(u => !re.test(u)), ...no.filter(u => re.test(u))];
    failed += wrong.length ? 1 : 0;
    console.log(`${wrong.length ? 'BROKEN' : 'holds '}  rule "${rule}" blocks what it should ${wrong.join(' ')}`);
  }
}
for (const c of checks) {
  const {runs, problem, trace} = await explore(c);
  failed += problem ? 1 : 0;
  console.log(`${problem ? 'BROKEN' : 'holds '}  ${c.name} (${runs} order${runs === 1 ? '' : 's'})`);
  if (problem) {
    console.log(`        ${problem}\n        ${trace.slice(0, 14).join(' > ')}`);
  }
}
process.exit(failed ? 1 : 0);
