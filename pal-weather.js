/**
 * pal-weather.js v1.1 — Glasgow weather for the suite (PeteCal Dashboard, launcher Home).
 * Source: Open-Meteo (free, no key, no account). Display only: nothing is saved to Supabase or backups.
 * One small cache in localStorage ('pal_wx_v1', same for every app on this origin), refreshed when older than 60 minutes.
 * Offline or a failed request: the last cached reading is used (marked stale); with none, callers get null and show nothing.
 *   PalWeather.load(function(d){ ... })   // d = {at, stale, cur:{t,h,code}, days:{'YYYY-MM-DD':{code,max,min,rain}}} or null
 *   PalWeather.icon(code)  PalWeather.word(code)
 */
(function () {
  if (window.PalWeather) return;
  var KEY = 'pal_wx_v1', MAX_AGE = 60 * 60 * 1000;
  var LAT = 55.8642, LON = -4.2518;   // Glasgow
  var URL = 'https://api.open-meteo.com/v1/forecast?latitude=' + LAT + '&longitude=' + LON +
    '&current=temperature_2m,relative_humidity_2m,weather_code' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
    '&timezone=Europe%2FLondon&forecast_days=8';
  var inflight = null;
  function readCache() { try { var d = JSON.parse(localStorage.getItem(KEY)); return d && d.cur && d.days ? d : null; } catch (e) { return null; } }
  function icon(c) {
    c = +c;
    if (c === 0) return '☀️'; if (c === 1 || c === 2) return '🌤️'; if (c === 3) return '☁️';
    if (c === 45 || c === 48) return '🌫️'; if (c >= 51 && c <= 57) return '🌦️';
    if ((c >= 61 && c <= 67) || (c >= 80 && c <= 82)) return '🌧️';
    if ((c >= 71 && c <= 77) || c === 85 || c === 86) return '🌨️'; if (c >= 95) return '⛈️';
    return '☁️';
  }
  function word(c) {
    c = +c;
    if (c === 0) return 'Clear'; if (c === 1 || c === 2) return 'Partly cloudy'; if (c === 3) return 'Cloudy';
    if (c === 45 || c === 48) return 'Fog'; if (c >= 51 && c <= 57) return 'Drizzle';
    if ((c >= 61 && c <= 67) || (c >= 80 && c <= 82)) return 'Rain';
    if ((c >= 71 && c <= 77) || c === 85 || c === 86) return 'Snow'; if (c >= 95) return 'Thunderstorms';
    return 'Cloudy';
  }
  function parse(j) {
    var days = {}, dd = j.daily || {}, ts = dd.time || [];
    for (var i = 0; i < ts.length; i++) days[ts[i]] = { code: dd.weather_code[i], max: Math.round(dd.temperature_2m_max[i]), min: Math.round(dd.temperature_2m_min[i]), rain: dd.precipitation_probability_max[i] };
    var c = j.current || {};
    return { at: Date.now(), cur: { t: Math.round(c.temperature_2m), h: c.relative_humidity_2m, code: c.weather_code }, days: days };
  }
  function load(cb) {
    var cached = readCache();
    if (cached && Date.now() - cached.at < MAX_AGE) { cb(cached); return; }
    if (cached) { cached.stale = true; cb(cached); }   // show what we have straight away, then refresh
    if (!inflight) {
      inflight = fetch(URL).then(function (r) { if (!r.ok) throw new Error('wx ' + r.status); return r.json(); }).then(function (j) {
        var d = parse(j); try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (e) {} return d;
      }).then(function (d) { inflight = null; return d; }, function () { inflight = null; return null; });
    }
    inflight.then(function (d) { if (d) cb(d); else if (!cached) cb(null); });
  }
  window.PalWeather = { VERSION: '1.1', load: load, icon: icon, word: word };
})();
