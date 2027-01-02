/* global getRelativeTime, humanDuration, editRules */
'use strict';

// localization
[...document.querySelectorAll('[data-i18n]')].forEach(e => {
  e[e.dataset.i18nValue || 'textContent'] = chrome.i18n.getMessage(e.dataset.i18n);
});

// the dock's password field has no visible label of its own
document.getElementById('password').setAttribute('aria-label', chrome.i18n.getMessage('options_master_password'));

// do not work in incognito
if (chrome.extension.inIncognitoContext) {
  window.addEventListener('load', () => {
    alert(chrome.i18n.getMessage('options_incognito'));
    window.close();
  });
}

const toast = (msg, period = 2000, type = 'info') => {
  const e = document.getElementById('toast');
  e.notify(msg, type, period);
};

const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const warning = e => {
  e.returnValue = 'Changes you made are not saved';
  return true;
};

const DEFAULTS = {
  'unlock-default': 1, // how long an unlock lasts: minutes | 'tab' | 'session'
  'idle-lock': 0, // minutes of inactivity before every unlock is locked again, 0 = off
  'close': 0, // seconds
  'message': '',
  'css': '',
  'redirect': '',
  'blocked': [],
  'notes': {},
  'sha256': '',
  'password': '', // deprecated
  'wrong': 1, // minutes
  'reverse': false,
  'no-password-on-add': false,
  'no-password-on-remove': false,
  'no-password-on-unlock': false,
  'map': {},
  'schedule': {
    time: { // deprecated
      start: '',
      end: ''
    },
    days, // deprecated
    times: null // per day scheduling {'Mon': [{start, end}], ...}
  },
  'schedules': {},
  'schedule-offset': 0, // minutes
  'initialBlock': true,
  'initialBlockCurrent': true,
  'contextmenu-resume': true,
  'contextmenu-pause': true,
  'contextmenu-remove-temporary': true,
  'contextmenu-frame': true,
  'contextmenu-top': true,
  'pause-periods': [5, 10, 15, 30, 60, 360, 1440, -1],
  'per-site-pause-max-size': 10,
  'disable-actions-options': true,
  'disable-actions-page': true,
  'notification': true,
  'popup': true,
  'contexts': ['main_frame', 'sub_frame']
};
const prefs = {};
// the rule list the table was built from: a save compares against it to tell what
// was blocked or removed elsewhere since this page loaded
let base = [];

const list = document.getElementById('list');
const wildcard = h => {
  if (h.indexOf('://') === -1 && h.startsWith('R:') === false) {
    return `*://${h}/*`;
  }
  return h;
};

function validateRegex(regexStr) {
  try {
    new RegExp(regexStr, 'i');
    return '';
  }
  catch (error) {
    return error;
  }
}

function add(hostname) {
  const template = document.querySelector('#list template');
  const node = document.importNode(template.content, true);
  const div = node.querySelector('div');
  div.dataset.pattern = node.querySelector('[data-id=href]').textContent = wildcard(hostname);
  div.dataset.hostname = hostname;
  div.dataset.note = JSON.stringify(prefs.notes[hostname] || {
    date: Date.now(),
    origin: 'options',
    count: 0
  });
  const d = new Date(prefs.notes[hostname]?.date);
  if (isNaN(d) === false) {
    node.querySelector('[data-id=date]').textContent = getRelativeTime(d);
  }

  const rd = node.querySelector('[data-id=redirect]');
  rd.value = prefs.map[hostname] || '';
  // rd.disabled = hostname.indexOf('*') !== -1;
  if (prefs.notes[hostname]?.note) {
    node.querySelector('[data-id=note]').value = prefs.notes[hostname].note;
    div.classList.add('note');
  }
  node.querySelector('[data-id=note]').placeholder = chrome.i18n.getMessage('options_note');
  rd.setAttribute('aria-label', 'Redirect for ' + hostname);
  node.querySelector('[data-id=note]').setAttribute('aria-label', 'Note for ' + hostname);
  // the buttons say what they do, then which rule they belong to
  const toggle = node.querySelector('[data-cmd="toggle-note"]');
  toggle.value = chrome.i18n.getMessage('options_toggle_note');
  toggle.setAttribute('aria-label', toggle.value + ' ' + hostname);
  const remove = node.querySelector('[data-cmd="remove"]');
  remove.value = chrome.i18n.getMessage('options_remove');
  remove.setAttribute('aria-label', remove.value + ' ' + hostname);
  document.getElementById('rules-container').appendChild(node);
  list.dataset.visible = true;

  return rd;
}

document.getElementById('add').addEventListener('submit', e => {
  e.preventDefault();
  const hostname = e.target.querySelector('input[type=text]').value;
  if (hostname) {
    if (hostname.startsWith('R:')) {
      const e = validateRegex(hostname.substr(2));
      if (e) {
        return toast(e.message, 3000, 'error');
      }
    }
    add(hostname);
  }
});

const fs = schedule => {
  fs.clean();

  const root = document.getElementById('schedule');

  if (schedule.times) {
    for (const day of days) {
      root.querySelector(`input[type=time][name=start][data-id=${day}]`).value = '';
      root.querySelector(`input[type=time][name=end][data-id=${day}]`).value = '';
    }
    for (const [day, times] of Object.entries(schedule.times)) {
      times.forEach((time, i) => {
        if (i === 0) {
          root.querySelector(`input[type=time][name=start][data-id=${day}]`).value = time.start;
          root.querySelector(`input[type=time][name=end][data-id=${day}]`).value = time.end;
        }
        else {
          const [start, end] = addSchedlue(
            root.querySelector(`input[type=time][name=start][data-id=${day}]`)
          );
          start.value = time.start;
          end.value = time.end;
        }
      });
    }
  }
  else { // old method
    for (const day of days) {
      if (schedule.days.indexOf(day) !== -1) {
        root.querySelector(`input[type=time][name=start][data-id=${day}]`).value = schedule.time.start;
        root.querySelector(`input[type=time][name=end][data-id=${day}]`).value = schedule.time.end;
      }
      else {
        root.querySelector(`input[type=time][name=start][data-id=${day}]`).value = '';
        root.querySelector(`input[type=time][name=end][data-id=${day}]`).value = '';
      }
    }
  }
};
fs.clean = (wipe = false) => {
  // cleanup
  const es = [];
  for (const e of document.querySelectorAll('#schedule [data-extra=true]')) {
    es.push(e);
    es.push(e.nextElementSibling);
    es.push(e.nextElementSibling.nextElementSibling);
    es.push(e.nextElementSibling.nextElementSibling.nextElementSibling);
  }
  for (const e of es) {
    e.remove();
  }
  if (wipe) {
    for (const e of document.querySelectorAll('#schedule input[type=time]')) {
      e.value = '';
    }
  }
};

// the master password was accepted: Save, export and import are enabled and need no second prompt
let unlocked = false;
const setUnlocked = on => {
  unlocked = on;
  // remember who had focus: disabling a control drops focus to the body
  const focused = document.activeElement;
  document.querySelector('[data-cmd="unlock"]').disabled = on;
  for (const cmd of ['save', 'export', 'import-json']) {
    document.querySelector(`[data-cmd="${cmd}"]`).disabled = !on;
  }
  // the control that just became disabled hands focus on
  if (focused?.disabled) {
    (on ? document.querySelector('[data-cmd="save"]') : document.getElementById('password')).focus();
  }
};
// the worker answers true, or {error} (wrong password, lockout)
const denied = resp => toast(resp?.error || chrome.i18n.getMessage('bg_msg_2'), 3000, 'error');

// double-check password; based on https://github.com/ray-lothian/Block-Site/issues/51
const grant = callback => chrome.storage.local.get({
  'sha256': ''
}, prefs => {
  if (prefs.sha256 && unlocked === false) {
    chrome.runtime.sendMessage({
      method: 'ask-for-password'
    }, password => {
      chrome.runtime.sendMessage({
        method: 'check-password',
        password
      }, resp => {
        if (resp === true) {
          setUnlocked(true);
          callback();
        }
        else {
          denied(resp);
        }
      });
    });
  }
  else {
    callback();
  }
});

// radio card: label.choice > input[type=radio] + span.card > b + small (see theme.css)
const choice = (name, value, label, hint) => {
  const input = Object.assign(document.createElement('input'), {type: 'radio', name, value: String(value)});
  const card = document.createElement('span');
  card.className = 'card';
  card.appendChild(document.createElement('b')).textContent = label;
  if (hint) {
    card.appendChild(document.createElement('small')).textContent = hint;
  }
  const e = document.createElement('label');
  e.className = 'choice';
  e.append(input, card);
  return e;
};

// hours and minutes in a box that looks like the schedule's time inputs. It is not a native type=time:
// that is a time of day and shows AM/PM ("01:30 AM") for a duration of 90 minutes
const duration = box => {
  const segment = placeholder => Object.assign(document.createElement('input'), {
    placeholder,
    inputMode: 'numeric',
    maxLength: 2,
    autocomplete: 'off'
  });
  const unit = key => Object.assign(document.createElement('span'), {textContent: chrome.i18n.getMessage(key)});
  const hours = segment('0');
  const minutes = segment('00');
  // the box carries the row's label ("Custom"): each segment names itself after it
  const label = key => {
    const id = box.getAttribute('aria-labelledby');
    return [id ? document.getElementById(id)?.textContent : '', chrome.i18n.getMessage(key)]
      .filter(Boolean).join(' ');
  };
  hours.setAttribute('aria-label', label('duration_hours'));
  minutes.setAttribute('aria-label', label('duration_minutes'));
  box.append(hours, unit('duration_hours'), minutes, unit('duration_minutes'));
  // the same clock the time inputs show
  box.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path></svg>');

  const pad = value => String(value).padStart(2, '0');
  hours.addEventListener('input', () => {
    hours.value = hours.value.replace(/\D/g, '');
    if (hours.value.length === 2) {
      minutes.focus();
    }
  });
  minutes.addEventListener('input', () => {
    minutes.value = minutes.value.replace(/\D/g, '');
    if (Number(minutes.value) > 59) {
      minutes.value = '59';
    }
  });
  minutes.addEventListener('blur', () => {
    if (minutes.value) {
      minutes.value = pad(minutes.value);
    }
  });
  box.addEventListener('keydown', e => {
    const step = {ArrowUp: 1, ArrowDown: -1}[e.key];
    if (step && (e.target === hours || e.target === minutes)) {
      e.preventDefault();
      const next = Math.min(e.target === hours ? 99 : 59, Math.max(0, (Number(e.target.value) || 0) + step));
      e.target.value = e.target === hours ? next : pad(next);
    }
  });
  box.addEventListener('focusin', e => e.target.select?.());
  box.addEventListener('click', e => {
    if (e.target.closest('input') === null) {
      hours.focus();
    }
  });

  return {
    get: () => (Number(hours.value) || 0) * 60 + (Number(minutes.value) || 0),
    set: total => {
      hours.value = Math.floor(total / 60);
      minutes.value = pad(total % 60);
    },
    focus: () => hours.focus()
  };
};

// quick-select cards plus a last "Custom" card with a duration field. The field's row is only
// shown while that card is checked. Call it after the preset cards were added.
// get() returns the minutes (or a named value like 'tab'), NaN when Custom is 0
const presets = (box, field, hint) => {
  const row = field.closest('.row');
  const custom = duration(field);
  box.appendChild(choice(box.id, 'custom', chrome.i18n.getMessage('choice_custom'), hint));

  const refresh = () => {
    row.hidden = box.querySelector('input:checked')?.value !== 'custom';
  };
  box.addEventListener('change', e => {
    refresh();
    if (e.target.value === 'custom') {
      custom.focus();
    }
  });

  return {
    get: () => {
      const value = box.querySelector('input:checked')?.value;
      if (value === 'custom') {
        return custom.get() || NaN;
      }
      return isNaN(value) ? value : Number(value);
    },
    // a preset checks its card, any other number checks Custom and fills the field
    set: value => {
      const radios = [...box.querySelectorAll('input')];
      const radio = radios.find(r => r.value === String(value) && r.value !== 'custom');
      (radio || radios.find(r => r.value === 'custom')).checked = true;
      if (!radio) {
        custom.set(value);
      }
      refresh();
    },
    // bring the field into view, even when its page is not the visible one
    focus: () => {
      openPage(row.closest('section[data-page]').dataset.page);
      custom.focus();
    }
  };
};

// unlock duration: minutes, or 'tab' (while the tab is open) or 'session'
const unlockBox = document.getElementById('unlock-default');
for (const m of [1, 5, 60]) {
  unlockBox.appendChild(choice('unlock-default', m, humanDuration(m)));
}
for (const [value, label, hint] of [
  ['tab', 'blocked_unlock_tab_short', 'blocked_unlock_tab_hint'],
  ['session', 'blocked_unlock_session_short', 'blocked_unlock_session_hint']
]) {
  unlockBox.appendChild(choice('unlock-default', value, chrome.i18n.getMessage(label), chrome.i18n.getMessage(hint)));
}
const unlock = presets(
  unlockBox, document.getElementById('unlock-custom'), chrome.i18n.getMessage('choice_custom_hint')
);
// minutes are at least 1, 'tab' and 'session' pass through
const setUnlock = value => unlock.set(isNaN(value) ? value : Math.max(Number(value) || 1, 1));

// auto-lock: minutes of inactivity, 0 = off (the Off card)
const idleBox = document.getElementById('idle-lock');
for (const m of [0, 1, 5, 15, 30, 60]) {
  const label = m ? chrome.i18n.getMessage('idle_min').replace('##', m) : chrome.i18n.getMessage('idle_off');
  idleBox.appendChild(choice('idle-lock', m, label));
}
const idle = presets(idleBox, document.getElementById('idle-custom'));
const setIdle = minutes => idle.set(Math.max(0, Number(minutes) || 0));

const init = (table = true) => chrome.storage.local.get(DEFAULTS, ps => {
  Object.assign(prefs, ps);

  if (table) {
    base = [...prefs.blocked];
    const blocked = prefs.blocked;
    blocked.sort((a, b) => {
      const da = prefs.notes[a]?.date;
      const db = prefs.notes[b]?.date;

      if (da && db) {
        return da - db;
      }
    });

    prefs.blocked.filter(a => a).forEach(add);
  }
  document.getElementById('disable-actions-options').checked = prefs['disable-actions-options'];
  document.getElementById('disable-actions-page').checked = prefs['disable-actions-page'];
  document.getElementById('notification').checked = prefs['notification'];
  document.getElementById('popup').checked = prefs['popup'];
  document.getElementById('initialBlock').checked = prefs.initialBlock;
  document.getElementById('initialBlockCurrent').checked = prefs.initialBlockCurrent;
  document.getElementById('schedule-offset').value = prefs['schedule-offset'];
  document.getElementById('schedule-offset').dispatchEvent(new Event('input'));
  document.getElementById('reverse').checked = prefs.reverse;
  document.getElementById('no-password-on-add').checked = prefs['no-password-on-add'];
  document.getElementById('no-password-on-remove').checked = prefs['no-password-on-remove'];
  document.getElementById('no-password-on-unlock').checked = prefs['no-password-on-unlock'];
  setUnlock(prefs['unlock-default']);
  setIdle(prefs['idle-lock']);
  document.getElementById('close').value = prefs.close;
  document.getElementById('wrong').value = prefs.wrong;
  document.getElementById('message').value = prefs.message;
  document.getElementById('css').value = prefs.css;
  document.getElementById('redirect').value = prefs.redirect;
  document.getElementById('contexts').value = prefs.contexts.includes('sub_frame') ? 'both' : 'page';

  fs(prefs.schedule);
  document.querySelector('#schedule [name=hostname]').value = '';

  document.getElementById('contextmenu-resume').checked = prefs['contextmenu-resume'];
  document.getElementById('contextmenu-pause').checked = prefs['contextmenu-pause'];
  document.getElementById('contextmenu-remove-temporary').checked = prefs['contextmenu-remove-temporary'];
  document.getElementById('contextmenu-frame').checked = prefs['contextmenu-frame'];
  document.getElementById('contextmenu-top').checked = prefs['contextmenu-top'];

  const safe = prefs.password !== '' || prefs.sha256 !== '';
  setUnlocked(safe === false);
  document.getElementById('rules').textContent = '';
  for (const rule of Object.keys(prefs.schedules)) {
    const option = document.createElement('option');
    option.value = rule;
    document.getElementById('rules').appendChild(option);
  }
  document.getElementById('mode-top').value = localStorage.getItem('mode-top') || 'complete';
  document.getElementById('mode-frame').value = localStorage.getItem('mode-frame') || 'simple'; // 'simple'

  document.getElementById('pause-periods').value = prefs['pause-periods'].join(', ');
  document.getElementById('per-site-pause-max-size').value = prefs['per-site-pause-max-size'];

  // disable contextmenu
  document.oncontextmenu = prefs['disable-actions-options'] ? e => {
    e.preventDefault();
    toast(chrome.i18n.getMessage('blocked_context'));
  } : undefined;
});
init();

document.querySelector('#schedule [name="hostname"]').addEventListener('input', e => {
  const schedule = prefs.schedules[e.target.value];
  if (schedule) {
    fs(schedule);
  }
});

document.getElementById('save-container').onsubmit = e => {
  e.preventDefault();
  e.stopPropagation();

  const password = document.getElementById('password').value;
  chrome.runtime.sendMessage({
    method: 'check-password',
    password
  }, resp => {
    if (resp === true) {
      setUnlocked(true);
    }
    else {
      denied(resp);
      document.getElementById('password').focus();
    }
  });
};

document.addEventListener('click', e => {
  const {target} = e;
  const cmd = target.dataset.cmd;
  if (cmd === 'remove') {
    const row = target.closest('#rules-container > div');
    const rows = [...document.querySelectorAll('#rules-container > div')];
    const i = rows.indexOf(row);
    row.remove();
    // focus moves to the next rule's Remove button, else the previous one's
    const next = (rows[i + 1] || rows[i - 1])?.querySelector('[data-cmd=remove]');
    if (next) {
      next.focus();
    }
    else {
      document.getElementById('new-hostname').focus();
    }
  }
  else if (cmd === 'toggle-note') {
    target.closest('div').classList.toggle('note');
  }
  else if (cmd === 'save') {
    const invalid = [unlock, idle].find(group => Number.isNaN(group.get()));
    if (invalid) {
      invalid.focus();
      return toast(chrome.i18n.getMessage('custom_duration_invalid'), 3000, 'error');
    }
    const sp = document.getElementById('pause-periods').value.split(/\s*,\s*/);

    const periods = sp.map(Number).filter(n => isNaN(n) === false && n > 0).filter((n, i, l) => l.indexOf(n) == i);
    periods.sort((a, b) => a - b);

    if (sp.includes('-1')) {
      periods.push(-1);
    }

    grant(async () => {
      let schedule = {
        times: days.reduce((p, c) => {
          const starts = [...document.querySelectorAll(`#schedule input[type=time][name=start][data-id=${c}]`)]
            .map(e => e.value);
          const ends = [...document.querySelectorAll(`#schedule input[type=time][name=end][data-id=${c}]`)]
            .map(e => e.value);

          const listed = [];

          for (let n = 0; n < starts.length; n += 1) {
            const start = starts[n];
            const end = ends[n];

            const key = start + '-' + end;
            if (listed.includes(key)) {
              continue;
            }
            listed.push(key);

            if (start && end) {
              p[c] = p[c] || [];
              p[c].push({start, end});
            }
          }

          return p;
        }, {})
      };

      const rule = document.querySelector('#schedule [name="hostname"]');
      if (rule.value) {
        const e = validateRegex(rule.value);
        if (e) {
          return toast('Schedule Blocking; ' + e.message, 3000, 'error');
        }
        else {
          if (Object.values(schedule.times).some(times => times.some(({start, end}) => start && end))) {
            prefs.schedules[rule.value] = schedule;
          }
          else {
            delete prefs.schedules[rule.value];
            console.warn('Deleting rules for', rule.value);
          }
          schedule = prefs.schedule;
        }
      }
      localStorage.setItem('mode-top', document.getElementById('mode-top').value);
      localStorage.setItem('mode-frame', document.getElementById('mode-frame').value);

      const password = document.getElementById('password').value;
      const sha256 = password ? await new Promise(resolve => {
        chrome.runtime.sendMessage({
          method: 'convert-to-sha256',
          password
        }, resolve);
      }) : '';

      // the table as it is now: hostname, the note it was loaded with, its text and its redirect
      const rows = [...document.querySelectorAll('#rules-container > div')].map(tr => ({
        hostname: tr.dataset.hostname,
        note: JSON.parse(tr.dataset.note),
        text: tr.querySelector('[data-id=note]').value.trim(),
        redirect: tr.querySelector('[data-id=redirect]').value
      }));

      // clear deprecated password preference
      chrome.storage.local.remove('password');
      // one gated write for everything: the rule list is merged with what it holds
      // now, so a rule blocked or removed elsewhere (popup, lock page) survives Save
      editRules(p => {
        const table = new Map(rows.map(r => [r.hostname, r]));
        const loaded = new Set(base);
        const blocked = [];
        const notes = {};
        const map = {};
        for (const r of rows) {
          // removed elsewhere since this page loaded: it stays removed
          if (p.blocked.includes(r.hostname) === false && loaded.has(r.hostname)) {
            continue;
          }
          blocked.push(r.hostname);
          // the stored note carries the fresh count, its text comes from the table
          const note = {...(p.notes[r.hostname] || r.note)};
          if (r.text) {
            note.note = r.text;
          }
          else {
            delete note.note;
          }
          notes[r.hostname] = note;
          if (r.redirect) {
            map[r.hostname] = r.redirect;
          }
        }
        // blocked elsewhere since this page loaded: added with its stored note and map
        for (const hostname of p.blocked) {
          if (table.has(hostname) || loaded.has(hostname)) {
            continue;
          }
          blocked.push(hostname);
          if (p.notes[hostname]) {
            notes[hostname] = p.notes[hostname];
          }
          if (p.map[hostname]) {
            map[hostname] = p.map[hostname];
          }
        }
        p.blocked = [...new Set(blocked)].filter(s => s);
        p.notes = notes;
        p.map = map;

        return {
          sha256,
          'initialBlock': document.getElementById('initialBlock').checked,
          'initialBlockCurrent': document.getElementById('initialBlockCurrent').checked,
          'disable-actions-options': document.getElementById('disable-actions-options').checked,
          'disable-actions-page': document.getElementById('disable-actions-page').checked,
          'notification': document.getElementById('notification').checked,
          'popup': document.getElementById('popup').checked,
          'schedule-offset': Number(document.getElementById('schedule-offset').value),
          'reverse': document.getElementById('reverse').checked,
          'no-password-on-add': document.getElementById('no-password-on-add').checked,
          'no-password-on-remove': document.getElementById('no-password-on-remove').checked,
          'no-password-on-unlock': document.getElementById('no-password-on-unlock').checked,
          'redirect': document.getElementById('redirect').value,
          'message': document.getElementById('message').value,
          'css': document.getElementById('css').value,
          'unlock-default': unlock.get(),
          'idle-lock': idle.get(),
          'close': Math.max(Number(document.getElementById('close').value), 0),
          'wrong': Math.max(Number(document.getElementById('wrong').value), 1),
          schedule,
          'schedules': prefs.schedules,
          'contextmenu-resume': document.getElementById('contextmenu-resume').checked,
          'contextmenu-pause': document.getElementById('contextmenu-pause').checked,
          'contextmenu-remove-temporary': document.getElementById('contextmenu-remove-temporary').checked,
          'per-site-pause-max-size': Math.max(0, document.getElementById('per-site-pause-max-size').valueAsNumber),
          'contextmenu-frame': document.getElementById('contextmenu-frame').checked,
          'contextmenu-top': document.getElementById('contextmenu-top').checked,

          'pause-periods': periods,

          'contexts': document.getElementById('contexts').value === 'both' ? ['main_frame', 'sub_frame'] : ['main_frame']
        };
      }).then(() => {
        toast('Options saved');
        window.removeEventListener('beforeunload', warning);
        // redraw from what was just stored, so the table and base agree again
        document.getElementById('rules-container').textContent = '';
        init();
      });
    });
  }
  else if (cmd === 'import-txt') {
    const input = document.createElement('input');
    input.style.display = 'none';
    input.type = 'file';
    input.accept = '.txt';
    input.acceptCharset = 'utf-8';

    document.body.appendChild(input);
    input.initialValue = input.value;
    input.onchange = () => {
      if (input.value !== input.initialValue) {
        const file = input.files[0];
        if (file.size > 100e6) {
          return toast('100MB backup? I don\'t believe you.', undefined, 'error');
        }
        const reader = new FileReader();
        reader.onloadend = event => {
          input.remove();
          event.target.result.split('\n').map(l => l.trim()).filter(l => l && l[0] !== '#').forEach(l => {
            const [a, b] = l.split(/\s+/);
            const rd = add(a);
            if (b) {
              rd.value = b;
            }
          });
        };
        reader.readAsText(file, 'utf-8');
      }
    };
    input.click();
  }
  else if (cmd === 'export') {
    grant(() => {
      chrome.storage.local.get(null, prefs => {
        const guid = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
          const r = Math.random() * 16 | 0;
          const v = c == 'x' ? r : (r & 0x3 | 0x8);
          return v.toString(16);
        });

        const blob = new Blob([
          JSON.stringify(Object.assign({}, prefs, {
            'managed.storage.overwrite.on.start': false,
            guid
          }), null, e.shiftKey ? '' : '  ')
        ], {type: 'application/json'});
        const href = URL.createObjectURL(blob);
        Object.assign(document.createElement('a'), {
          href,
          type: 'application/json',
          download: 'block-site-preferences.json'
        }).dispatchEvent(new MouseEvent('click'));
        setTimeout(() => URL.revokeObjectURL(href));
      });
    });
  }
  else if (cmd == 'import-json') {
    grant(() => {
      const input = document.createElement('input');
      input.style.display = 'none';
      input.type = 'file';
      input.accept = '.json';
      input.acceptCharset = 'utf-8';

      document.body.appendChild(input);
      input.initialValue = input.value;
      input.onchange = () => {
        if (input.value !== input.initialValue) {
          const file = input.files[0];
          if (file.size > 100e6) {
            return toast('100MB backup? I don\'t believe you.', undefined, 'error');
          }
          const reader = new FileReader();
          reader.onloadend = event => {
            input.remove();
            // validate before wiping the current preferences
            try {
              const json = JSON.parse(event.target.result);
              if (!json || typeof json !== 'object' || Array.isArray(json)) {
                throw Error('This file does not contain a preferences object');
              }
              if (Object.keys(json).some(key => key in DEFAULTS) === false) {
                throw Error('No known preferences found in this file');
              }
              chrome.storage.local.clear(() => chrome.storage.local.set(json, () => {
                window.removeEventListener('beforeunload', warning);
                chrome.runtime.reload();
                window.close();
              }));
            }
            catch (e) {
              toast('Import failed: ' + e.message, 4000, 'error');
            }
          };
          reader.readAsText(file, 'utf-8');
        }
      };
      input.click();
    });
  }
  else if (cmd === 'reset') {
    if (e.detail === 1) {
      toast('Double-click to reset!');
    }
    else {
      localStorage.clear();
      chrome.storage.local.clear(() => {
        chrome.runtime.reload();
        window.close();
      });
    }
  }
});

document.getElementById('support').addEventListener('click', () => chrome.tabs.create({
  url: chrome.runtime.getManifest().homepage_url + '?rd=donate'
}));

document.getElementById('preview').addEventListener('click', () => chrome.tabs.create({
  url: 'https://www.youtube.com/watch?v=maE-gOUSH4c'
}));

/* change reminder */
document.addEventListener('change', () => {
  window.addEventListener('beforeunload', warning);
});

/* auto type rule */
document.getElementById('rules-container').addEventListener('click', e => {
  if (e.target.dataset.id === 'href') {
    const value = e.target.parentElement.dataset.hostname;
    if (value) {
      document.querySelector('#add input[name="hostname"]').value = value;
      document.dispatchEvent(new Event('change'));
      document.getElementById('new-hostname').focus();
    }
  }
});

const links = window.links = (d = document) => {
  for (const a of [...d.querySelectorAll('[data-href]')]) {
    if (a.hasAttribute('href') === false) {
      a.href = chrome.runtime.getManifest().homepage_url + '#' + a.dataset.href;
    }
  }
};
document.addEventListener('DOMContentLoaded', () => links());

document.getElementById('schedule-offset').oninput = e => {
  const t = new Date();
  // apply offset
  t.setTime(
    t.getTime() + Number(e.target.value) * 60 * 1000
  );
  document.getElementById('local-time').textContent = t.toLocaleString();
};

const addSchedlue = target => {
  // find first element
  let span = target;
  while (span.tagName !== 'SPAN') {
    span = span.previousElementSibling;
  }
  const start = span.nextElementSibling;
  const ns = start.cloneNode(true);
  ns.value = '';
  const end = start.nextElementSibling;
  const ne = end.cloneNode(true);
  ne.value = '';

  const add = [...document.querySelectorAll(`#schedule [data-id=${start.dataset.id}][name=end]`)].pop()
    .nextElementSibling;

  add.after(document.createElement('span'));
  add.after(ne);
  add.after(ns);
  const title = span.cloneNode(true);
  title.dataset.extra = true;
  add.after(title);

  return [ns, ne];
};

document.getElementById('schedule').addEventListener('click', e => {
  const cmd = e.target.dataset.cmd;

  if (cmd === 'add') {
    addSchedlue(e.target);
  }
});
document.getElementById('rate').onclick = () => {
  let url = 'https://chrome.google.com/webstore/detail/block-site/lebiggkccaodkkmjeimmbogdedcpnmfb/reviews/';
  if (/Edg/.test(navigator.userAgent)) {
    url = 'https://microsoftedge.microsoft.com/addons/detail/deiilejafkhhgekckholkdhfhopcnmeb';
  }
  else if (/Firefox/.test(navigator.userAgent)) {
    url = 'https://addons.mozilla.org/firefox/addon/block-website/reviews/';
  }
  else if (/OPR/.test(navigator.userAgent)) {
    url = 'https://addons.opera.com/extensions/details/block-site-2/';
  }

  chrome.storage.local.set({
    'rate': false
  }, () => chrome.tabs.create({
    url
  }));
};

document.getElementById('remove-all').onclick = () => {
  if (confirm(chrome.i18n.getMessage('options_remove_all_confirm'))) {
    // each click hands focus to the next rule's Remove button
    for (const input of document.querySelectorAll('#rules-container [data-cmd=remove]')) {
      input.click();
    }
    document.getElementById('new-hostname').focus();
  }
};

/* settings pages: one section[data-page] is visible at a time, chosen by the location hash.
   Hashes look like "#/lock" so they never match an element id (the schedule form is #schedule).
   #/sites is the default */
const showPage = () => {
  const pages = [...document.querySelectorAll('section[data-page]')];
  const name = location.hash.replace(/^#\/?/, '');
  const page = pages.some(s => s.dataset.page === name) ? name : pages[0].dataset.page;
  for (const s of pages) {
    s.hidden = s.dataset.page !== page;
  }
  for (const a of document.querySelectorAll('nav [data-nav]')) {
    if (a.dataset.nav === page) {
      a.setAttribute('aria-current', 'page');
    }
    else {
      a.removeAttribute('aria-current');
    }
  }
  window.scrollTo(0, 0); // every page starts at its top
};
// go to a page from code (pushState does not fire hashchange)
const openPage = name => {
  if (location.hash !== '#/' + name) {
    history.pushState(null, '', '#/' + name);
  }
  showPage();
};
window.addEventListener('hashchange', showPage);
showPage();

{
  const dismiss = document.getElementById('intro-dismiss');
  // the ✕ glyph is not a name: it reads as the localized word, which the tooltip repeats
  dismiss.setAttribute('aria-label', dismiss.title);
  dismiss.addEventListener('click', () => {
    document.getElementById('intro').hidden = true;
    document.getElementById('new-hostname').focus();
  });
}
