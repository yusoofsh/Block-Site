function getRelativeTime(date) {
  const now = new Date();
  const timeDifferenceInSeconds = Math.floor((now - date) / 1000); // Convert to seconds
  const timeDifferenceInMinutes = Math.floor(timeDifferenceInSeconds / 60);
  const timeDifferenceInHours = Math.floor(timeDifferenceInMinutes / 60);
  const timeDifferenceInDays = Math.floor(timeDifferenceInHours / 24);
  const timeDifferenceInMonths = Math.floor(timeDifferenceInDays / 30);
  const timeDifferenceInYears = Math.floor(timeDifferenceInMonths / 12);

  const rtf = new Intl.RelativeTimeFormat(navigator.language, {numeric: 'auto'});

  if (timeDifferenceInSeconds < 60) {
    return rtf.format(-timeDifferenceInSeconds, 'second');
  }
  else if (timeDifferenceInMinutes < 60) {
    return rtf.format(-timeDifferenceInMinutes, 'minute');
  }
  else if (timeDifferenceInHours < 24) {
    return rtf.format(-timeDifferenceInHours, 'hour');
  }
  else if (timeDifferenceInDays < 30) {
    return rtf.format(-timeDifferenceInDays, 'day');
  }
  else if (timeDifferenceInMonths < 12) {
    return rtf.format(-timeDifferenceInMonths, 'month');
  }
  else {
    return rtf.format(-timeDifferenceInYears, 'year');
  }
}

// human-readable "X hour(s) Y minute(s)" for a whole number of minutes,
// localized with the same plural strings the pause menu uses
// eslint-disable-next-line no-unused-vars
function humanDuration(minutes) {
  const plural = new Intl.PluralRules(navigator.language);
  const m = minutes % 60;
  const h = Math.floor(minutes / 60);
  const parts = [];
  if (h) {
    parts.push(h + ' ' + chrome.i18n.getMessage(plural.select(h) === 'one' ? 'bg_msg_25' : 'bg_msg_26'));
  }
  if (m) {
    parts.push(m + ' ' + chrome.i18n.getMessage(plural.select(m) === 'one' ? 'bg_msg_23' : 'bg_msg_24'));
  }
  return parts.join(' ') || String(minutes);
}

// change the rule list on fresh values, one edit at a time across the worker and every page. edit() mutates
// {blocked, notes, map} and may return extra keys to store with it. Waiting for a person or a password must
// happen before the call, never inside it.
// eslint-disable-next-line no-unused-vars
function editRules(edit) {
  return navigator.locks.request('rules', async () => {
    const prefs = await chrome.storage.local.get({
      'blocked': [],
      'notes': {},
      'map': {}
    });
    const before = Object.entries(prefs).map(([key, value]) => [key, JSON.stringify(value)]);
    const extra = edit(prefs);
    // store only what the edit changed: a write to "blocked" or "map" reloads tabs, and Firefox
    // reports one even when the value is the same
    const changed = before.filter(([key, json]) => JSON.stringify(prefs[key]) !== json);

    await chrome.storage.local.set({
      ...Object.fromEntries(changed.map(([key]) => [key, prefs[key]])),
      ...extra
    });
  });
}

// the address our lock screen stands for, read from its own url: the raw address after "&url=" (an address
// can hold "&" itself, which URLSearchParams would cut), or the percent-encoded one an inline block sends
// eslint-disable-next-line no-unused-vars
function lockedUrl(href) {
  const {search} = new URL(href);
  if (/&url=\w+:\/\//.test(search)) {
    return search.split('&url=')[1];
  }
  return new URLSearchParams(search).get('url') || '';
}
