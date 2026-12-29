// ==UserScript==
// @name         Yandex Music Ext
// @namespace    yandex-music-ext
// @version      1.0.2
// @description  Скачивание музыки с Яндекс Музыки (MP3 + ID3-теги): кнопка в плеере (нижнем и Vibe), скачивание плейлиста/альбома целиком и отдельных треков из списка
// @author       Deito
// @match        https://music.yandex.ru/*
// @match        https://music.yandex.com/*
// @match        https://music.yandex.kz/*
// @match        https://music.yandex.by/*
// @match        https://music.yandex.uz/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @grant        GM_download
// @connect      api.music.yandex.ru
// @connect      api.music.yandex.com
// @connect      api.music.yandex.kz
// @connect      api.music.yandex.by
// @connect      api.music.yandex.uz
// @connect      music.yandex.ru
// @connect      strm.yandex.net
// @connect      strm.yandex.ru
// @connect      yandex.net
// @connect      yandex.ru
// @connect      music-avatars.music.yandex.net
// @connect      avatars.yandex.net
// @connect      *
// @noframes
// @run-at       document-start
// @homepageURL  https://github.com/r35p3ct/YandexMusic-ext
// @supportURL   https://github.com/r35p3ct/YandexMusic-ext/issues
// @updateURL    https://raw.githubusercontent.com/r35p3ct/YandexMusic-ext/main/yandex-music-ext.user.js
// @downloadURL  https://raw.githubusercontent.com/r35p3ct/YandexMusic-ext/main/yandex-music-ext.user.js
// ==/UserScript==

(function () {
    'use strict';

    if (window.__ymExtLoaded) return;
    window.__ymExtLoaded = true;

    // =====================================================================
    // Константы и иконки
    // =====================================================================
    const VERSION = '1.0.2';
    const TLD = (location.hostname.replace(/^music\.yandex\./, '') || 'ru');
    const API_BASE = 'https://api.music.yandex.' + TLD;
    const SIGN_SECRET = '7tvSmFbyf5hJnIHhCimDDD';
    const SETTINGS_KEY = 'ymExtSettings';
    const PLAYER_SELECTOR = 'section[class*="PlayerBar_root"], section[class*="VibePlayerBar_root"], section[aria-label="Player"], section[aria-label="Плеер"]';
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const XLINK_NS = 'http://www.w3.org/1999/xlink';

    const DOWNLOAD_PATH = 'M12 3a1 1 0 0 1 1 1v8.59l2.3-2.3a1 1 0 1 1 1.4 1.42l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.42l2.3 2.3V4a1 1 0 0 1 1-1ZM5 19a1 1 0 0 1 1-1h12a1 1 0 1 1 0 2H6a1 1 0 0 1-1-1Z';
    const CHECK_PATH = 'M9.55 16.55a1 1 0 0 1-.7-.29l-3.36-3.36a1 1 0 1 1 1.41-1.42l2.65 2.66 6.06-6.07a1 1 0 0 1 1.42 1.42l-6.77 6.77a1 1 0 0 1-.71.29Z';

    // =====================================================================
    // Настройки (GM_getValue/GM_setValue с фолбэком на localStorage)
    // =====================================================================
    const DEFAULT_SETTINGS = {
        preferredBitrate: 320,
        rowButtons: true,
        subfolder: true,
        downloadPreviewsInPlaylist: false,
        delayMs: 1200
    };

    function sanitizeSettings(raw) {
        const s = Object.assign({}, DEFAULT_SETTINGS);
        if (!raw || typeof raw !== 'object') return s;
        if (Number(raw.preferredBitrate) === 192 || Number(raw.preferredBitrate) === 320) {
            s.preferredBitrate = Number(raw.preferredBitrate);
        }
        if (typeof raw.rowButtons === 'boolean') s.rowButtons = raw.rowButtons;
        if (typeof raw.subfolder === 'boolean') s.subfolder = raw.subfolder;
        if (typeof raw.downloadPreviewsInPlaylist === 'boolean') s.downloadPreviewsInPlaylist = raw.downloadPreviewsInPlaylist;
        const delay = Number(raw.delayMs);
        if (isFinite(delay) && delay >= 0 && delay <= 60000) s.delayMs = delay;
        return s;
    }

    function loadSettings() {
        try {
            let raw = null;
            if (typeof GM_getValue === 'function') {
                raw = GM_getValue(SETTINGS_KEY, null);
                if (typeof raw === 'string') raw = raw ? JSON.parse(raw) : null;
            } else {
                const str = localStorage.getItem(SETTINGS_KEY);
                raw = str ? JSON.parse(str) : null;
            }
            return sanitizeSettings(raw);
        } catch (e) {
            return Object.assign({}, DEFAULT_SETTINGS);
        }
    }

    let settings = loadSettings();

    function saveSettings() {
        try {
            const str = JSON.stringify(settings);
            if (typeof GM_setValue === 'function') GM_setValue(SETTINGS_KEY, str);
            else localStorage.setItem(SETTINGS_KEY, str);
        } catch (e) { /* хранилище может быть недоступно — не критично */ }
    }

    // =====================================================================
    // Утилиты: ошибки, сон с отменой, безопасные имена файлов
    // =====================================================================
    function makeAbortError() {
        const err = new Error('Отменено');
        err.name = 'AbortError';
        return err;
    }

    function makeHttpError(status) {
        let msg = 'HTTP ' + status;
        if (status === 401) msg += ' — требуется вход в аккаунт Яндекса (обновите страницу и войдите)';
        else if (status === 403) msg += ' — нет доступа: проверьте вход в аккаунт и наличие подписки';
        else if (status === 429) msg += ' — слишком много запросов, снизьте скорость (увеличьте паузу между треками)';
        else if (status >= 500) msg += ' — временная ошибка сервера';
        const err = new Error(msg);
        err.status = status;
        return err;
    }

    function isRetryableError(err) {
        if (!err || err.name === 'AbortError') return false;
        if (typeof err.status === 'number') return err.status === 429 || err.status >= 500;
        return true; // сетевые сбои без HTTP-статуса
    }

    function cancellableSleep(ms, isCancelled) {
        return new Promise((resolve) => {
            if (!ms || ms <= 0 || (isCancelled && isCancelled())) { resolve(); return; }
            const step = Math.min(100, ms);
            let waited = 0;
            const timer = setInterval(() => {
                waited += step;
                if (waited >= ms || (isCancelled && isCancelled())) {
                    clearInterval(timer);
                    resolve();
                }
            }, step);
        });
    }

    function safeSegment(str, maxLen = 100) {
        const clean = String(str == null ? '' : str)
            .replace(/[\\/:*?"<>|\x00-\x1F]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/[. ]+$/, '')
            .slice(0, maxLen)
            .replace(/[. ]+$/, '');
        return clean || 'Track';
    }

    function padNum(index, total) {
        const width = total > 100 ? String(total).length : 2;
        return String(index).padStart(Math.max(2, width), '0');
    }

    // =====================================================================
    // HTTP-слой: GM_xmlhttpRequest -> GM.xmlHttpRequest -> fetch
    // =====================================================================
    function httpRequest(opts) {
        const {
            method = 'GET',
            url,
            responseType = 'text',
            headers = {},
            timeout = 30000,
            onprogress = null,
            anonymous = false
        } = opts || {};

        const notifyProgress = (loaded, total) => {
            if (!onprogress) return;
            try { onprogress(loaded || 0, total || 0); } catch (e) { /* игнорируем ошибки UI */ }
        };

        // 1. Классический GM_xmlhttpRequest (Tampermonkey / Violentmonkey)
        if (typeof GM_xmlhttpRequest === 'function') {
            let handle = null;
            let settled = false;
            let rejectPromise = null;
            const promise = new Promise((resolve, reject) => {
                rejectPromise = reject;
                const finish = (fn, val) => {
                    if (settled) return;
                    settled = true;
                    fn(val);
                };
                try {
                    handle = GM_xmlhttpRequest({
                        method,
                        url,
                        headers,
                        timeout,
                        anonymous,
                        responseType: responseType === 'json' ? 'text' : responseType,
                        onload: (res) => {
                            const status = res.status || 0;
                            if (status < 200 || status >= 300) {
                                finish(reject, makeHttpError(status));
                                return;
                            }
                            try {
                                if (responseType === 'json') {
                                    const text = res.responseText != null ? res.responseText : (typeof res.response === 'string' ? res.response : '');
                                    finish(resolve, JSON.parse(text));
                                } else if (responseType === 'blob') {
                                    const b = res.response;
                                    finish(resolve, b instanceof Blob ? b : new Blob([b || '']));
                                } else {
                                    finish(resolve, res.response);
                                }
                            } catch (e) {
                                finish(reject, new Error('Не удалось разобрать ответ сервера: ' + (e.message || e)));
                            }
                        },
                        onerror: () => {
                            let host = String(url);
                            try { host = new URL(url).host; } catch (e) { /* ignore */ }
                            const e = new Error('Сетевая ошибка или доступ к ' + host + ' не разрешён в менеджере скриптов (разрешите домен в Tampermonkey/Violentmonkey)');
                            e.networkError = true;
                            finish(reject, e);
                        },
                        ontimeout: () => {
                            const e = new Error('Таймаут запроса (' + Math.round(timeout / 1000) + ' с)');
                            e.networkError = true;
                            finish(reject, e);
                        },
                        onabort: () => finish(reject, makeAbortError()),
                        onprogress: (e) => notifyProgress(e.loaded, e.lengthComputable ? e.total : 0)
                    });
                } catch (e) {
                    finish(reject, e instanceof Error ? e : new Error(String(e)));
                }
            });
            // Глушим unhandled rejection, если abort вызовут до присоединения catch
            promise.catch(() => {});
            return {
                promise,
                abort: () => {
                    if (settled) return;
                    settled = true;
                    try { if (handle && typeof handle.abort === 'function') handle.abort(); } catch (e) { /* ignore */ }
                    if (rejectPromise) rejectPromise(makeAbortError());
                }
            };
        }

        // 2. Современный promise-вариант GM.xmlHttpRequest
        if (typeof GM !== 'undefined' && GM && typeof GM.xmlHttpRequest === 'function') {
            let cancelled = false;
            let inner = null;
            const promise = new Promise((resolve, reject) => {
                let req;
                try {
                    req = GM.xmlHttpRequest({
                        method,
                        url,
                        headers,
                        timeout,
                        anonymous,
                        responseType: responseType === 'json' ? 'text' : responseType,
                        onprogress: (e) => notifyProgress(e.loaded, e.lengthComputable ? e.total : 0)
                    });
                } catch (e) {
                    reject(e);
                    return;
                }
                inner = req;
                Promise.resolve(req).then((res) => {
                    if (cancelled) { reject(makeAbortError()); return; }
                    const status = (res && res.status) || 0;
                    if (status < 200 || status >= 300) { reject(makeHttpError(status)); return; }
                    try {
                        if (responseType === 'json') {
                            const text = res.responseText != null ? res.responseText : (typeof res.response === 'string' ? res.response : '');
                            resolve(JSON.parse(text));
                        } else {
                            resolve(res.response != null ? res.response : res.responseText);
                        }
                    } catch (e) {
                        reject(new Error('Не удалось разобрать ответ сервера: ' + (e.message || e)));
                    }
                }, (err) => {
                    if (cancelled) reject(makeAbortError());
                    else reject(err instanceof Error ? err : new Error(String(err)));
                });
            });
            promise.catch(() => {});
            return {
                promise,
                abort: () => {
                    cancelled = true;
                    try { if (inner && typeof inner.abort === 'function') inner.abort(); } catch (e) { /* ignore */ }
                }
            };
        }

        // 3. Фолбэк на fetch (например, при прямой инъекции в контекст страницы)
        const controller = new AbortController();
        const promise = (async () => {
            const r = await fetch(url, {
                method,
                credentials: anonymous ? 'omit' : 'include',
                headers,
                signal: controller.signal
            });
            if (!r.ok) throw makeHttpError(r.status);
            if (responseType === 'json') return await r.json();
            if (responseType === 'blob') {
                if (onprogress && r.body && typeof r.body.getReader === 'function') {
                    const reader = r.body.getReader();
                    const total = Number(r.headers.get('content-length')) || 0;
                    const chunks = [];
                    let loaded = 0;
                    for (;;) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        chunks.push(value);
                        loaded += value.byteLength;
                        notifyProgress(loaded, total);
                    }
                    return new Blob(chunks);
                }
                return await r.blob();
            }
            return await r.text();
        })();
        promise.catch(() => {});
        return {
            promise,
            abort: () => controller.abort()
        };
    }

    function httpJson(url, opts = {}) {
        return httpRequest(Object.assign({}, opts, {
            url,
            method: opts.method || 'GET',
            responseType: 'json',
            anonymous: false,
            headers: Object.assign({ Accept: 'application/json' }, opts.headers || {})
        }));
    }

    // Регистрация активной задачи в очереди на время её выполнения
    async function runTrackedTask(task, registerTask) {
        let release = null;
        if (typeof registerTask === 'function') {
            release = registerTask(task);
        }
        try {
            return await task.promise;
        } finally {
            if (typeof release === 'function') release();
        }
    }

    // =====================================================================
    // API Яндекс Музыки: подпись, download-info, треки и коллекции
    // =====================================================================
    async function makeDownloadSign(trackId) {
        const ts = Math.floor(Date.now() / 1000);
        try {
            if (typeof crypto === 'undefined' || !crypto.subtle) return { ts, sign: '' };
            const data = `${ts}${trackId}hqmp3raw`;
            const key = await crypto.subtle.importKey(
                'raw',
                new TextEncoder().encode(SIGN_SECRET),
                { name: 'HMAC', hash: { name: 'SHA-256' } },
                false,
                ['sign']
            );
            const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
            const sign = btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/=+$/, '');
            return { ts, sign };
        } catch (e) {
            return { ts, sign: '' };
        }
    }

    function pickMp3Variant(list) {
        const mp3 = (Array.isArray(list) ? list : []).filter(v => v && v.codec === 'mp3' && v.downloadInfoUrl);
        if (!mp3.length) throw new Error('Трек недоступен для скачивания');

        const nonPreview = mp3.filter(v => v.preview === false);
        const previewOnly = nonPreview.length === 0;
        const pool = previewOnly ? mp3 : nonPreview;

        const preferred = Number(settings.preferredBitrate);
        const byPreferred = pool.filter(v => Number(v.bitrateInKbps) === preferred);
        const chosen = (byPreferred.length ? byPreferred : pool.slice().sort((a, b) => (Number(b.bitrateInKbps) || 0) - (Number(a.bitrateInKbps) || 0)).slice(0, 1))[0];

        return Object.assign({}, chosen, {
            preview: chosen.preview === true,
            previewOnly
        });
    }

    async function getTrackDownloadInfo(trackId, registerTask, isCancelled) {
        const cancelled = () => Boolean(isCancelled && isCancelled());
        let lastError = null;

        // До 2 повторов (всего 3 попытки) при сетевых сбоях, HTTP 429 и 5xx
        for (let attempt = 0; attempt < 3; attempt++) {
            if (cancelled()) throw makeAbortError();
            try {
                let chosen = null;
                // Защита от промежуточного /get-mp3/ XML: 1 дополнительный запрос
                for (let directTry = 0; directTry < 2; directTry++) {
                    const { ts, sign } = await makeDownloadSign(trackId);
                    const url = `${API_BASE}/tracks/${encodeURIComponent(trackId)}/download-info` +
                        `?direct=true&formatFlags=mp3&ts=${ts}&sign=${encodeURIComponent(sign)}`;
                    const data = await runTrackedTask(httpJson(url, { timeout: 30000 }), registerTask);
                    const result = data && data.result;
                    if (!Array.isArray(result) || !result.length) {
                        throw new Error('Трек недоступен для скачивания');
                    }
                    chosen = pickMp3Variant(result);
                    if (String(chosen.downloadInfoUrl).indexOf('/get-mp3/') === -1) break;
                    chosen = null;
                }
                if (!chosen || String(chosen.downloadInfoUrl).indexOf('/get-mp3/') !== -1) {
                    throw new Error('Сервер вернул промежуточную ссылку вместо прямого MP3');
                }
                return chosen;
            } catch (err) {
                lastError = err;
                if (cancelled() || (err && err.name === 'AbortError')) throw makeAbortError();
                if (!isRetryableError(err) || attempt === 2) throw err;
                await cancellableSleep(attempt === 0 ? 1500 : 4000, cancelled);
            }
        }
        throw lastError || new Error('Не удалось получить ссылку на трек');
    }

    function normalizeTrack(raw) {
        raw = raw && typeof raw === 'object' ? raw : {};
        const rawId = raw.id != null ? raw.id : raw.realId;
        let id = '';
        let albumId = '';
        if (rawId != null) {
            const str = String(rawId).trim();
            if (/^\d+:\d+$/.test(str)) {
                const parts = str.split(':');
                id = parts[0];
                albumId = parts[1];
            } else if (/^\d+$/.test(str)) {
                id = str;
            }
        }

        let artists = [];
        if (Array.isArray(raw.artists)) {
            artists = raw.artists
                .map(a => typeof a === 'string' ? a : (a && (a.title || a.name)))
                .filter(Boolean)
                .map(String);
        } else if (typeof raw.artists === 'string' && raw.artists.trim()) {
            artists = [raw.artists.trim()];
        }

        let album = '';
        if (Array.isArray(raw.albums) && raw.albums[0]) {
            album = raw.albums[0].title || raw.albums[0].name || '';
        }
        if (!album && raw.album) {
            album = typeof raw.album === 'string' ? raw.album : (raw.album.title || raw.album.name || '');
        }

        const coverUri = raw.coverUri
            || (raw.cover && raw.cover.uri)
            || (Array.isArray(raw.albums) && raw.albums[0] && raw.albums[0].coverUri)
            || '';

        return {
            id,
            albumId,
            title: String(raw.title || '').trim(),
            artists,
            album: String(album || '').trim(),
            coverUri: String(coverUri || ''),
            durationMs: Number(raw.durationMs) || 0,
            // Поле только информативное: доступность для скачивания решает download-info
            available: raw.available !== false && raw.playable !== false
        };
    }

    async function fetchTrackMeta(trackId) {
        const data = await runTrackedTask(
            httpJson(`${API_BASE}/tracks/v2/tracks/${encodeURIComponent(trackId)}`),
            null
        );
        const result = data && data.result != null ? data.result : data;
        const raw = Array.isArray(result) ? result[0] : result;
        const track = normalizeTrack(raw);
        if (!track.id) track.id = String(trackId);
        return track;
    }

    // Постраничная выгрузка треков плейлиста (page начинается с 0, pageSize=100)
    async function fetchPagedPlaylist(baseUrl) {
        const pageSize = 100;
        const tracks = [];
        const seenIds = new Set();
        let title = '';
        let total = null;
        let fetchedRawCount = 0;

        for (let page = 0; page < 200; page++) {
            const url = `${baseUrl}?richTracks=true&page=${page}&pageSize=${pageSize}`;
            const data = await runTrackedTask(httpJson(url, { timeout: 45000 }), null);
            const result = (data && data.result) || {};
            if (!title && result.title) title = String(result.title);
            if (result.pager && Number(result.pager.total) > 0) total = Number(result.pager.total);

            const rawItems = Array.isArray(result.tracks) ? result.tracks : [];
            if (!rawItems.length) break;
            fetchedRawCount += rawItems.length;

            for (const item of rawItems) {
                if (!item || typeof item !== 'object') continue;
                const rawTrack = (item.track && item.track.title != null) ? item.track : (item.track || item);
                const t = normalizeTrack(rawTrack);
                if (!t.id) continue;
                if (seenIds.has(t.id)) continue; // дубликаты внутри плейлиста пропускаем в очереди
                seenIds.add(t.id);
                tracks.push(t);
            }

            if (total != null && fetchedRawCount >= total) break;
            if (rawItems.length < pageSize && total == null) break;
        }

        return { title, tracks };
    }

    async function fetchCollectionTracks(source) {
        try {
            if (!source) throw new Error('Неизвестная коллекция');
            if (source.type === 'playlist') {
                const mPair = String(source.uuid).match(/^(\d+):(\d+)$/);
                const res = mPair
                    ? await fetchPagedPlaylist(`${API_BASE}/users/${mPair[1]}/playlists/${mPair[2]}`)
                    : await fetchPagedPlaylist(`${API_BASE}/playlist/${encodeURIComponent(source.uuid)}`);
                if (!res.title) {
                    const h1 = document.querySelector('main h1');
                    if (h1 && h1.textContent.trim()) res.title = h1.textContent.trim();
                }
                if (!res.title) res.title = source.uuid || 'Плейлист';
                return res;
            }
            if (source.type === 'userPlaylist') {
                const res = await fetchPagedPlaylist(
                    `${API_BASE}/users/${encodeURIComponent(source.userId)}/playlists/${encodeURIComponent(source.kind)}`
                );
                if (!res.title) {
                    const h1 = document.querySelector('main h1');
                    if (h1 && h1.textContent.trim()) res.title = h1.textContent.trim();
                }
                if (!res.title) res.title = 'Плейлист';
                return res;
            }
            if (source.type === 'album') {
                const data = await runTrackedTask(
                    httpJson(`${API_BASE}/albums/${encodeURIComponent(source.albumId)}/with-tracks`, { timeout: 45000 }),
                    null
                );
                const result = (data && data.result) || {};
                const rawTracks = Array.isArray(result.volumes)
                    ? result.volumes.reduce((acc, vol) => acc.concat(Array.isArray(vol) ? vol : []), [])
                    : (Array.isArray(result.tracks) ? result.tracks : []);
                const tracks = [];
                const seen = new Set();
                for (const item of rawTracks) {
                    if (!item || typeof item !== 'object') continue;
                    const t = normalizeTrack(item.track || item);
                    if (!t.id || seen.has(t.id)) continue;
                    seen.add(t.id);
                    tracks.push(t);
                }
                const h1 = document.querySelector('main h1');
                const title = result.title || (h1 && h1.textContent.trim()) || 'Альбом';
                return { title, tracks };
            }
            throw new Error('Неподдерживаемый тип коллекции');
        } catch (err) {
            const msg = (err && err.message) ? err.message : String(err);
            throw new Error('Не удалось получить треки коллекции: ' + msg);
        }
    }

    // =====================================================================
    // Обложка и ID3v2.3 теги
    // =====================================================================
    function normalizeCoverUrl(coverUri) {
        if (!coverUri) return '';
        let url = String(coverUri).trim();
        if (!url) return '';
        if (url.indexOf('//') === 0) url = 'https:' + url;
        else if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
        url = url.replace('%%', '200x200');
        url = url.replace(/\/100x100(?=$|\?)/, '/200x200');
        return url;
    }

    async function loadCover(coverUri, registerTask) {
        const url = normalizeCoverUrl(coverUri);
        if (!url) return null;
        let blob = null;
        try {
            const task = httpRequest({
                method: 'GET',
                url,
                responseType: 'blob',
                timeout: 8000,
                anonymous: true
            });
            blob = await runTrackedTask(task, registerTask);
        } catch (e1) {
            try {
                blob = await runTrackedTask(fetchBlobFallbackTask(url, null), null);
            } catch (e2) {
                return null;
            }
        }
        try {
            if (!blob || !blob.size) return null;
            const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
            let mime = 'image/jpeg';
            if (head[0] === 0xFF && head[1] === 0xD8) mime = 'image/jpeg';
            else if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47) mime = 'image/png';
            const bytes = new Uint8Array(await blob.arrayBuffer());
            return { bytes, mime };
        } catch (e) {
            return null; // ошибка обложки не должна ломать скачивание трека
        }
    }

    function concatBytes(arrays) {
        const parts = arrays.filter(a => a && a.byteLength !== 0).map(a => (a instanceof Uint8Array ? a : new Uint8Array(a)));
        let total = 0;
        for (const p of parts) total += p.byteLength;
        const out = new Uint8Array(total);
        let offset = 0;
        for (const p of parts) {
            out.set(p, offset);
            offset += p.byteLength;
        }
        return out;
    }

    function synchsafe(n) {
        return [(n >>> 21) & 0x7f, (n >>> 14) & 0x7f, (n >>> 7) & 0x7f, n & 0x7f];
    }

    function frameHeader(id, bodySize) {
        return new Uint8Array([
            id.charCodeAt(0), id.charCodeAt(1), id.charCodeAt(2), id.charCodeAt(3),
            (bodySize >>> 24) & 0xff, (bodySize >>> 16) & 0xff, (bodySize >>> 8) & 0xff, bodySize & 0xff,
            0x00, 0x00
        ]);
    }

    function textFrame(id, value) {
        if (value == null) return null;
        const str = String(value);
        if (!str) return null;
        const body = new Uint8Array(3 + str.length * 2 + 2);
        body[0] = 0x01; // UTF-16 с BOM
        body[1] = 0xFF;
        body[2] = 0xFE;
        for (let i = 0; i < str.length; i++) {
            const c = str.charCodeAt(i);
            body[3 + i * 2] = c & 0xff;
            body[4 + i * 2] = (c >> 8) & 0xff;
        }
        body[body.length - 2] = 0x00;
        body[body.length - 1] = 0x00;
        return concatBytes([frameHeader(id, body.byteLength), body]);
    }

    function buildId3v23({ title, artist, album, trackNo }, coverBytes, coverMime) {
        const frames = [
            textFrame('TIT2', title),
            textFrame('TPE1', artist),
            textFrame('TALB', album)
        ];
        if (trackNo !== undefined && trackNo !== null && String(trackNo) !== '') {
            frames.push(textFrame('TRCK', String(trackNo)));
        }

        if (coverBytes && coverBytes.byteLength > 0) {
            const bytes = coverBytes instanceof Uint8Array ? coverBytes : new Uint8Array(coverBytes);
            const mimeStr = coverMime || 'image/jpeg';
            const mimeAscii = new Uint8Array(mimeStr.length);
            for (let i = 0; i < mimeStr.length; i++) mimeAscii[i] = mimeStr.charCodeAt(i) & 0x7f;
            const prefix = new Uint8Array([0x00]); // кодировка описания ISO-8859-1
            const sepAndPicType = new Uint8Array([0x00, 0x03, 0x00]); // конец MIME, фронтальная обложка, пустое описание
            const body = concatBytes([prefix, mimeAscii, sepAndPicType, bytes]);
            frames.push(concatBytes([frameHeader('APIC', body.byteLength), body]));
        }

        const body = concatBytes(frames);
        const header = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00].concat(synchsafe(body.byteLength)));
        return concatBytes([header, body]);
    }

    // =====================================================================
    // Сохранение файлов и скачивание одного трека
    // =====================================================================
    const trackMetaCache = new Map();
    function getCachedTrackMeta(trackId) {
        if (trackMetaCache.has(trackId)) return trackMetaCache.get(trackId);
        const p = fetchTrackMeta(trackId).catch(err => {
            trackMetaCache.delete(trackId);
            throw err;
        });
        if (trackMetaCache.size >= 500) {
            const oldest = trackMetaCache.keys().next().value;
            trackMetaCache.delete(oldest);
        }
        trackMetaCache.set(trackId, p);
        return p;
    }

    function mergeTrackMeta(base, meta) {
        const out = {
            id: base.id,
            title: base.title,
            artists: (base.artists || []).slice(),
            album: base.album || '',
            coverUri: base.coverUri || '',
            durationMs: base.durationMs || 0
        };
        if (!meta) return out;
        if (meta.title) out.title = meta.title;
        if (meta.artists && meta.artists.length && meta.artists.length >= out.artists.length) out.artists = meta.artists;
        if (meta.album) out.album = meta.album;
        if (meta.coverUri) out.coverUri = meta.coverUri;
        if (meta.durationMs) out.durationMs = meta.durationMs;
        return out;
    }

    function buildFilename(track, index, total, collectionTitle, preview) {
        const artistStr = (track.artists && track.artists.length) ? safeSegment(track.artists.join(', '), 60) : '';
        const titleStr = safeSegment(track.title || ('Track ' + (track.id || '')), 80);
        const numPrefix = index != null ? padNum(index, total) + ' - ' : '';
        const artistPart = artistStr ? artistStr + ' - ' : '';
        const fileName = `${numPrefix}${artistPart}${titleStr}${preview ? ' [preview]' : ''}.mp3`;

        let folder = '';
        if (settings.subfolder) {
            folder = 'YandexMusic/';
            if (collectionTitle != null) folder += safeSegment(collectionTitle || 'Playlist', 60) + '/';
        }
        return folder + fileName;
    }

    function saveBlobViaAnchor(url, relativePath) {
        const a = document.createElement('a');
        a.href = url;
        a.download = relativePath;
        a.style.display = 'none';
        (document.body || document.documentElement).appendChild(a);
        a.click();
        a.remove();
    }

    function saveBlob(blob, relativePath) {
        const url = URL.createObjectURL(blob);
        let fallbackDone = false;
        const fallback = () => {
            if (fallbackDone) return;
            fallbackDone = true;
            try { saveBlobViaAnchor(url, relativePath); } catch (e) { /* ignore */ }
        };
        // В менеджере userscript предпочитаем GM_download (chrome.downloads API): надёжнее при скачивании
        // множества файлов и корректно создаёт подпапки. Вне менеджера — обычный <a download>.
        if (typeof GM_download === 'function') {
            try {
                const res = GM_download({
                    url,
                    name: relativePath,
                    saveAs: false,
                    conflictAction: 'uniquify',
                    onerror: fallback
                });
                if (res && typeof res.catch === 'function') res.catch(fallback);
            } catch (e) {
                fallback();
            }
        } else {
            fallback();
        }
        // Не отзываем ссылку раньше времени — файл ещё пишется на диск
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 120000);
    }

    // Запасной вариант: сохранение файла по прямой ссылке через менеджер скриптов (или ссылкой-якорем)
    function saveDirectUrlFile(audioUrl, relativePath) {
        const openViaAnchor = () => {
            const a = document.createElement('a');
            a.href = audioUrl;
            a.download = relativePath;
            a.rel = 'noopener';
            a.target = '_blank';
            (document.body || document.documentElement).appendChild(a);
            a.click();
            a.remove();
        };
        if (typeof GM_download === 'function') {
            try {
                const res = GM_download({
                    url: audioUrl,
                    name: relativePath,
                    saveAs: false,
                    conflictAction: 'uniquify',
                    onerror: openViaAnchor
                });
                if (res && typeof res.catch === 'function') res.catch(openViaAnchor);
                return;
            } catch (e) { /* fallback ниже */ }
        }
        openViaAnchor();
    }

    // Запасной вариант загрузки аудио через fetch (в контексте страницы, чтобы Origin был music.yandex.ru)
    function fetchBlobFallbackTask(url, onProgress) {
        const controller = new AbortController();
        const f = (typeof unsafeWindow !== 'undefined' && unsafeWindow && typeof unsafeWindow.fetch === 'function')
            ? unsafeWindow.fetch.bind(unsafeWindow)
            : fetch.bind(window);
        const promise = (async () => {
            const r = await f(url, { method: 'GET', credentials: 'omit', signal: controller.signal });
            if (!r.ok) throw makeHttpError(r.status);
            if (onProgress && r.body && typeof r.body.getReader === 'function') {
                const reader = r.body.getReader();
                const total = Number(r.headers.get('content-length')) || 0;
                const chunks = [];
                let loaded = 0;
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    chunks.push(value);
                    loaded += value.byteLength;
                    try { onProgress(loaded, total); } catch (e) { /* ignore */ }
                }
                return new Blob(chunks);
            }
            return await r.blob();
        })();
        promise.catch(() => {});
        return { promise, abort: () => controller.abort() };
    }

    async function downloadOneTrack({
        track,
        index = null,
        total = 0,
        collectionTitle = null,
        allowPreview = true,
        onProgress = () => {},
        isCancelled = () => false,
        registerTask = null
    }) {
        const cancelled = () => Boolean(isCancelled && isCancelled());
        if (cancelled()) throw makeAbortError();
        onProgress('info', 0);

        const chosen = await getTrackDownloadInfo(track.id, registerTask, isCancelled);
        if (cancelled()) throw makeAbortError();
        if (chosen.preview && !allowPreview) {
            return { status: 'skipped', reason: 'только превью' };
        }

        // Обложка, полные метаданные (в richTracks/fiber иногда не хватает части артистов) и аудио качаются параллельно
        const coverPromise = loadCover(track.coverUri, registerTask).catch(() => null);
        const metaPromise = getCachedTrackMeta(track.id).catch(() => null);
        const progressCb = (loaded, size) => {
            onProgress('audio', size ? Math.min(1, loaded / size) : 0);
        };

        let audioBlob = null;
        let directDownloadOnly = false;
        try {
            audioBlob = await runTrackedTask(httpRequest({
                method: 'GET',
                url: chosen.downloadInfoUrl,
                responseType: 'blob',
                timeout: 180000,
                anonymous: true,
                onprogress: progressCb
            }), registerTask);
        } catch (err1) {
            if (cancelled() || (err1 && err1.name === 'AbortError')) throw makeAbortError();
            try {
                audioBlob = await runTrackedTask(fetchBlobFallbackTask(chosen.downloadInfoUrl, progressCb), registerTask);
            } catch (err2) {
                if (cancelled() || (err2 && err2.name === 'AbortError')) throw makeAbortError();
                directDownloadOnly = true;
            }
        }

        if (cancelled()) throw makeAbortError();

        if (directDownloadOnly) {
            // Прямая загрузка файла менеджером скриптов с CDN — не требует получения байтов в JS (без вшивания ID3)
            const meta = await metaPromise.catch(() => null);
            const fullTrack = mergeTrackMeta(track, meta);
            const relativePath = buildFilename(fullTrack, index, total, collectionTitle, Boolean(chosen.preview));
            onProgress('save', 1);
            saveDirectUrlFile(chosen.downloadInfoUrl, relativePath);
            return {
                status: 'ok',
                preview: Boolean(chosen.preview),
                bitrate: chosen.bitrateInKbps,
                filename: relativePath,
                directNoTags: true
            };
        }

        if (!audioBlob || audioBlob.size < 4096) {
            throw new Error('Сервер вернул не аудиофайл');
        }
        const headText = (await audioBlob.slice(0, 16).text()).trim();
        if (headText.charAt(0) === '<') {
            throw new Error('Сервер вернул не аудиофайл');
        }

        const cover = await coverPromise;
        const meta = await metaPromise;
        const fullTrack = mergeTrackMeta(track, meta);
        onProgress('save', 1);

        const id3 = buildId3v23({
            title: fullTrack.title || ('Track ' + fullTrack.id),
            artist: (fullTrack.artists || []).join(', '),
            album: fullTrack.album || '',
            trackNo: index != null ? String(index) : undefined
        }, cover ? cover.bytes : null, cover ? cover.mime : undefined);

        const relativePath = buildFilename(fullTrack, index, total, collectionTitle, Boolean(chosen.preview));
        const taggedBlob = new Blob([id3, audioBlob], { type: 'audio/mpeg' });
        saveBlob(taggedBlob, relativePath);

        return {
            status: 'ok',
            preview: Boolean(chosen.preview),
            bitrate: chosen.bitrateInKbps,
            filename: relativePath
        };
    }

    // =====================================================================
    // Метаданные трека из React Fiber и DOM
    // =====================================================================
    const FIBER_SKIP_KEYS = {
        owner: 1, _owner: 1, ref: 1, stateNode: 1, return: 1, child: 1,
        sibling: 1, alternate: 1, _debugOwner: 1
    };

    function isTrackLike(raw) {
        return Boolean(
            raw && typeof raw === 'object' &&
            raw.title && typeof raw.title === 'string' && raw.title.trim() &&
            raw.id != null && /^\d+(:|$)/.test(String(raw.id)) &&
            Array.isArray(raw.artists) && raw.artists.length > 0 &&
            (raw.durationMs != null || raw.realId != null || raw.trackSource != null) &&
            !raw.playlistUuid && !raw.trackCount
        );
    }

    function findTrackInObject(rootObj, budget, seen) {
        if (!rootObj || typeof rootObj !== 'object') return null;
        const stack = [{ obj: rootObj, depth: 0 }];
        while (stack.length) {
            if (budget.n-- <= 0) return null;
            const { obj, depth } = stack.pop();
            if (!obj || typeof obj !== 'object') continue;
            if (depth > 8) continue;
            if (seen.has(obj)) continue;
            seen.add(obj);

            if (isTrackLike(obj)) return obj;

            let keys;
            try { keys = Object.keys(obj); } catch (e) { continue; }
            for (let i = keys.length - 1; i >= 0; i--) {
                const k = keys[i];
                if (FIBER_SKIP_KEYS[k]) continue;
                let val;
                try { val = obj[k]; } catch (e) { continue; }
                if (val && typeof val === 'object') stack.push({ obj: val, depth: depth + 1 });
            }
        }
        return null;
    }

    function findTrackFromFiber(el) {
        if (!el) return null;
        try {
            const key = Object.keys(el).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
            if (!key) return null;
            let f = el[key];
            const seen = new WeakSet();
            for (let level = 0; f && level < 35; level++, f = f.return) {
                try {
                    const budget = { n: 600 };
                    let found = null;
                    try { found = findTrackInObject(f.memoizedProps, budget, seen); } catch (e) { found = null; }
                    if (!found) {
                        try { found = findTrackInObject(f.memoizedState, budget, seen); } catch (e) { found = null; }
                    }
                    if (found) return normalizeTrack(found);
                } catch (e) { /* идём к родителю выше */ }
            }
        } catch (e) { /* нет fiber — используем DOM */ }
        return null;
    }

    function getTrackLinkId(container) {
        if (!container || !container.querySelector) return '';
        const link = container.querySelector('a[href*="/track/"]');
        if (!link) return '';
        const m = String(link.getAttribute('href') || '').match(/\/track\/(\d+)/);
        return m ? m[1] : '';
    }

    function resolveTrackFromElementSync(container) {
        const fiber = findTrackFromFiber(container);
        const hrefId = container && container.querySelector ? getTrackLinkId(container) : '';

        let domTitle = '';
        let domArtists = [];
        let domCover = '';
        if (container && container.querySelectorAll) {
            const links = Array.from(container.querySelectorAll('a[href*="/track/"]'))
                .filter(a => !a.closest('[data-ym-ext]'));
            const link = links[0];
            if (link) domTitle = (link.textContent || '').trim();
            const artistNames = [];
            container.querySelectorAll('a[href*="/artist/"]').forEach(a => {
                if (a.closest('[data-ym-ext]')) return;
                const name = (a.textContent || '').trim();
                if (name && artistNames.indexOf(name) === -1) artistNames.push(name);
            });
            domArtists = artistNames;
            const img = container.querySelector('img');
            if (img) domCover = img.getAttribute('src') || img.src || '';
        }

        const id = hrefId || (fiber && fiber.id) || '';
        const title = (fiber && fiber.title) || domTitle || '';
        let artists = (fiber && fiber.artists && fiber.artists.length) ? fiber.artists.slice() : domArtists;
        if (domArtists.length > artists.length) artists = domArtists;
        const album = (fiber && fiber.album) || '';
        const coverUri = (fiber && fiber.coverUri) || domCover || '';
        const durationMs = (fiber && fiber.durationMs) || 0;

        return { id, title, artists, album, coverUri, durationMs };
    }

    async function resolveTrackFromElement(container) {
        const base = resolveTrackFromElementSync(container);
        if (base.id && (!base.title || !base.artists.length)) {
            try {
                const meta = await fetchTrackMeta(base.id);
                if (!base.title && meta.title) base.title = meta.title;
                if (!base.artists.length && meta.artists.length) base.artists = meta.artists;
                if (!base.album && meta.album) base.album = meta.album;
                if (!base.coverUri && meta.coverUri) base.coverUri = meta.coverUri;
            } catch (e) { /* частичных данных достаточно для скачивания */ }
        }
        if (!base.id) throw new Error('Не удалось определить ID трека');
        if (!base.title) base.title = 'Трек ' + base.id;
        return base;
    }

    // Восходящий поиск предка — одной строки трека (а не всего списка)
    function findRowRoot(fromEl, boundary) {
        let p = fromEl && fromEl.parentElement;
        const stopAt = boundary || document.querySelector('main') || document.body;
        for (let i = 0; i < 7 && p; i++) {
            if (p === stopAt || p.tagName === 'MAIN') break;
            if (p.querySelectorAll) {
                const links = p.querySelectorAll('a[href*="/track/"]').length;
                if (links >= 1 && links <= 2) return p;
            }
            p = p.parentElement;
        }
        return null;
    }

    // =====================================================================
    // Стили и тосты
    // =====================================================================
    const STYLES = `
.ym-ext-spin svg { animation: ym-ext-spin 1s linear infinite; transform-origin: center; }
@keyframes ym-ext-spin { to { transform: rotate(360deg); } }
.ym-ext-btn-ok { color: #4caf50 !important; }
.ym-ext-btn-ok svg { color: #4caf50 !important; fill: currentColor; }
.ym-ext-btn-err { color: #ff4d4f !important; }
.ym-ext-btn-err svg { color: #ff4d4f !important; fill: currentColor; }
.ym-ext-btn-loading { opacity: .75; }
[data-ym-player-dl], [data-ym-row-dl], [data-ym-playlist-dl] { pointer-events: auto !important; cursor: pointer !important; }

.ym-ext-panel {
    position: fixed; right: 20px; bottom: 108px; width: min(360px, calc(100vw - 32px));
    z-index: 2147480000; background: rgba(24,24,27,.97); color: #fff;
    border: 1px solid rgba(255,255,255,.12); border-radius: 14px;
    box-shadow: 0 12px 36px rgba(0,0,0,.45); font-size: 13px; line-height: 1.35;
    font-family: "YS Text", system-ui, -apple-system, "Segoe UI", sans-serif;
    overflow: hidden; box-sizing: border-box;
}
.ym-ext-panel *, .ym-ext-fab *, .ym-ext-toast * { box-sizing: border-box; }
.ym-ext-panel-head {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 10px 12px; background: rgba(255,255,255,.04); border-bottom: 1px solid rgba(255,255,255,.08);
}
.ym-ext-panel-head-titles { min-width: 0; flex: 1 1 auto; }
.ym-ext-panel-title { font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ym-ext-panel-sub { color: rgba(255,255,255,.65); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
.ym-ext-panel-head-btns { display: flex; gap: 4px; flex: 0 0 auto; }
.ym-ext-icon-btn {
    cursor: pointer; background: rgba(255,255,255,.1); color: #fff; border: 0; border-radius: 8px;
    width: 26px; height: 26px; font-size: 15px; line-height: 1; padding: 0; display: inline-flex;
    align-items: center; justify-content: center;
}
.ym-ext-icon-btn:hover, .ym-ext-btn:hover { background: rgba(255,255,255,.2); }
.ym-ext-panel-body { padding: 10px 12px 12px; }
.ym-ext-panel-summary { font-size: 12px; color: rgba(255,255,255,.9); margin-bottom: 7px; }
.ym-ext-bar { height: 5px; background: rgba(255,255,255,.14); border-radius: 999px; overflow: hidden; }
.ym-ext-bar-fill { height: 100%; width: 0%; background: #ffcc00; border-radius: 999px; transition: width .15s linear; }
.ym-ext-current {
    margin-top: 8px; font-size: 12px; color: rgba(255,255,255,.85);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.ym-ext-bar-current { height: 3px; margin-top: 5px; background: rgba(255,255,255,.14); border-radius: 999px; overflow: hidden; }
.ym-ext-bar-current-fill { height: 100%; width: 0%; background: #ffe066; }
.ym-ext-list { max-height: 220px; overflow-y: auto; margin-top: 8px; padding-right: 2px; }
.ym-ext-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 3px 0; font-size: 12px; }
.ym-ext-row-name { min-width: 0; flex: 1 1 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: rgba(255,255,255,.82); }
.ym-ext-row[data-status="running"] .ym-ext-row-name { color: #fff; font-weight: 600; }
.ym-ext-row-badge { flex: 0 0 auto; min-width: 24px; text-align: right; font-variant-numeric: tabular-nums; color: rgba(255,255,255,.55); }
.ym-ext-row[data-status="ok"] .ym-ext-row-badge { color: #4caf50; }
.ym-ext-row[data-status="error"] .ym-ext-row-badge { color: #ff4d4f; }
.ym-ext-row[data-status="skipped"] .ym-ext-row-badge { color: #ffcc00; }
.ym-ext-panel-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; justify-content: flex-end; }
.ym-ext-btn {
    cursor: pointer; background: rgba(255,255,255,.1); color: #fff; border: 0;
    border-radius: 8px; padding: 5px 10px; font: inherit; font-size: 12px;
}
.ym-ext-btn-danger { background: rgba(255,77,79,.24); }
.ym-ext-btn-danger:hover { background: rgba(255,77,79,.4); }

.ym-ext-fab {
    position: fixed; right: 20px; bottom: 108px; z-index: 2147480000;
    cursor: pointer; border: 1px solid rgba(255,255,255,.16); border-radius: 999px;
    background: rgba(24,24,27,.97); color: #ffcc00; font-weight: 600; font-size: 13px;
    padding: 8px 14px; box-shadow: 0 6px 22px rgba(0,0,0,.4);
    font-family: "YS Text", system-ui, -apple-system, "Segoe UI", sans-serif; display: none;
}
@keyframes ym-ext-flash-kf {
    0%, 100% { box-shadow: 0 12px 36px rgba(0,0,0,.45); border-color: rgba(255,255,255,.12); }
    50% { box-shadow: 0 0 0 4px rgba(255,204,0,.45), 0 12px 36px rgba(0,0,0,.45); border-color: #ffcc00; }
}
.ym-ext-panel-flash { animation: ym-ext-flash-kf .5s ease-in-out 2; }

.ym-ext-toasts {
    position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
    z-index: 2147480001; display: flex; flex-direction: column; gap: 8px;
    align-items: center; pointer-events: none; max-width: min(520px, calc(100vw - 32px));
}
.ym-ext-toast {
    pointer-events: auto; cursor: pointer; background: rgba(28,28,30,.97); color: #fff;
    padding: 10px 16px; border-radius: 10px; border-left: 3px solid #ffcc00;
    box-shadow: 0 8px 26px rgba(0,0,0,.35); word-break: break-word; max-width: 100%;
    font-size: 13px; line-height: 1.4; font-family: "YS Text", system-ui, -apple-system, "Segoe UI", sans-serif;
}
.ym-ext-toast-ok { border-left-color: #4caf50; }
.ym-ext-toast-error { border-left-color: #ff4d4f; }
.ym-ext-toast-warn, .ym-ext-toast-info { border-left-color: #ffcc00; }
`;

    function ensureStyles() {
        if (document.getElementById('ym-ext-styles')) return;
        const style = document.createElement('style');
        style.id = 'ym-ext-styles';
        style.textContent = STYLES;
        (document.head || document.documentElement).appendChild(style);
    }

    let toastContainer = null;
    function showToast(text, type = 'info', duration = 4500) {
        try {
            if (!document.body) return;
            ensureStyles();
            if (!toastContainer || !toastContainer.isConnected) {
                toastContainer = document.createElement('div');
                toastContainer.className = 'ym-ext-toasts';
                document.body.appendChild(toastContainer);
            }
            const el = document.createElement('div');
            const kind = ['ok', 'warn', 'error', 'info'].indexOf(type) !== -1 ? type : 'info';
            el.className = 'ym-ext-toast ym-ext-toast-' + kind;
            el.textContent = String(text);
            const close = () => { if (el.parentNode) el.parentNode.removeChild(el); };
            el.addEventListener('click', close);
            toastContainer.appendChild(el);
            // Ограничим число одновременных тостов, чтобы не перекрывали шапку
            while (toastContainer.children.length > 4) {
                toastContainer.removeChild(toastContainer.firstElementChild);
            }
            setTimeout(close, duration);
        } catch (e) { /* тосты некритичны */ }
    }

    // =====================================================================
    // Кнопки: поиск Like, клонирование, изоляция событий
    // =====================================================================
    function getUseHref(useEl) {
        if (!useEl) return '';
        return useEl.getAttribute('href')
            || useEl.getAttribute('xlink:href')
            || useEl.getAttributeNS(XLINK_NS, 'href')
            || '';
    }

    function findLikeButton(root) {
        if (!root || !root.querySelectorAll) return null;
        const buttons = root.querySelectorAll('button');
        for (let i = 0; i < buttons.length; i++) {
            const b = buttons[i];
            if (b.hasAttribute('data-ym-ext')) continue;
            const use = b.querySelector('use');
            const href = getUseHref(use);
            if (href && /#liked?(_|$)/.test(href)) return b;
            const aria = (b.getAttribute('aria-label') || '').trim();
            if (/^(Like|Нравится)$/i.test(aria)) return b;
        }
        return null;
    }

    function createIconSvg(templateSvg, pathD) {
        const svg = document.createElementNS(SVG_NS, 'svg');
        const cls = templateSvg && templateSvg.getAttribute('class');
        if (cls) svg.setAttribute('class', cls);
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'currentColor');
        svg.setAttribute('focusable', 'false');
        svg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', pathD);
        svg.appendChild(path);
        return svg;
    }

    function makeIconButtonFromLike(likeBtn, label, titleText, pathD) {
        const btn = likeBtn.cloneNode(true);
        ['aria-pressed', 'aria-disabled', 'data-disabled', 'aria-live', 'aria-busy', 'data-intersection-property-id', 'disabled'].forEach(attr => btn.removeAttribute(attr));
        btn.className = String(likeBtn.className || '')
            .split(/\s+/)
            .filter(c => c && !/likeIcon|trailer|mobilePaused|disabled/i.test(c))
            .join(' ');
        ['data-ym-row-dl', 'data-ym-player-dl', 'data-ym-playlist-dl', 'data-ym-busy'].forEach(attr => btn.removeAttribute(attr));
        btn.setAttribute('type', 'button');
        btn.dataset.ymExt = 'btn';
        btn.removeAttribute('data-ym-player-dl');
        btn.removeAttribute('data-ym-row-dl');
        btn.removeAttribute('data-ym-playlist-dl');
        btn.classList.remove('ym-ext-spin', 'ym-ext-btn-ok', 'ym-ext-btn-err');
        btn.setAttribute('aria-label', label);
        btn.setAttribute('title', titleText);

        const directSpan = Array.from(btn.children).find(el => el.tagName === 'SPAN');
        const holder = directSpan || btn.querySelector('span') || btn;
        if (holder !== btn) {
            // Убираем прочие дочерние узлы клона (например, счётчик лайков), чтобы осталась только иконка
            Array.from(btn.childNodes).forEach(node => { if (node !== holder) node.remove(); });
        }
        holder.textContent = '';
        holder.appendChild(createIconSvg(likeBtn.querySelector('svg'), pathD));
        return btn;
    }

    function attachSafeEvents(btn, onClick) {
        ['pointerdown', 'mousedown', 'touchstart'].forEach(ev => {
            btn.addEventListener(ev, e => e.stopPropagation(), { passive: true });
        });
        btn.addEventListener('dblclick', e => e.stopPropagation());
        ['keydown', 'keyup'].forEach(ev => {
            btn.addEventListener(ev, e => {
                if (e.key === ' ' || e.key === 'Enter' || e.code === 'Space') e.stopPropagation();
            });
        });
        btn.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            try {
                const res = onClick(e);
                if (res && typeof res.catch === 'function') {
                    res.catch(err => showToast((err && err.message) || String(err), 'error', 7000));
                }
            } catch (err) {
                showToast((err && err.message) || String(err), 'error', 7000);
            }
        });
    }

    function setIconButtonState(btn, state, durationMs) {
        if (btn._ymStateTimer) { clearTimeout(btn._ymStateTimer); btn._ymStateTimer = null; }
        btn.classList.remove('ym-ext-spin', 'ym-ext-btn-ok', 'ym-ext-btn-err');
        const path = btn.querySelector('path');
        if (path) path.setAttribute('d', DOWNLOAD_PATH);

        if (state === 'busy') {
            btn.dataset.ymBusy = '1';
            btn.classList.add('ym-ext-spin');
            return;
        }
        delete btn.dataset.ymBusy;
        if (state === 'ok') {
            if (path) path.setAttribute('d', CHECK_PATH);
            btn.classList.add('ym-ext-btn-ok');
            btn._ymStateTimer = setTimeout(() => {
                btn.classList.remove('ym-ext-btn-ok');
                const p = btn.querySelector('path');
                if (p) p.setAttribute('d', DOWNLOAD_PATH);
                btn._ymStateTimer = null;
            }, durationMs || 2500);
        } else if (state === 'err') {
            btn.classList.add('ym-ext-btn-err');
            btn._ymStateTimer = setTimeout(() => {
                btn.classList.remove('ym-ext-btn-err');
                btn._ymStateTimer = null;
            }, durationMs || 3000);
        }
    }

    async function handleSingleDownload(btn, resolveFn) {
        if (btn.dataset.ymBusy === '1') return;
        const defaultTitle = btn.getAttribute('title') || 'Скачать трек (MP3)';
        setIconButtonState(btn, 'busy');
        try {
            const track = await resolveFn();
            const artistPart = track.artists && track.artists.length ? track.artists.join(', ') + ' — ' : '';
            showToast(`Ищу ссылку: ${artistPart}${track.title}…`, 'info');
            btn.title = `Скачиваю: ${track.title}`;
            const r = await downloadOneTrack({
                track,
                index: null,
                allowPreview: true,
                onProgress: (stage, frac) => {
                    if (stage === 'audio' && frac > 0) btn.title = `Скачиваю: ${track.title} — ${Math.round(frac * 100)}%`;
                }
            });
            setIconButtonState(btn, 'ok', 2500);
            if (r.directNoTags) {
                showToast(
                    `Сохранено: ${r.filename} (${r.bitrate || '?'} kbps, прямой ссылкой без ID3 — чтобы вшивать теги, разрешите домен CDN в Tampermonkey)`,
                    'warn',
                    9000
                );
            } else {
                showToast(
                    `Сохранено: ${r.filename} (${r.bitrate || '?'} kbps${r.preview ? ', только фрагмент!' : ''})`,
                    r.preview ? 'warn' : 'ok',
                    6000
                );
            }
        } catch (err) {
            setIconButtonState(btn, 'err', 3000);
            if (!err || err.name !== 'AbortError') {
                showToast('Ошибка скачивания: ' + ((err && err.message) || String(err)), 'error', 7000);
            }
        } finally {
            btn.title = defaultTitle;
        }
    }

    // =====================================================================
    // Внедрение кнопок: плеер, шапка плейлиста/альбома, строки треков
    // =====================================================================
    function injectPlayerButtons() {
        const all = Array.from(document.querySelectorAll(PLAYER_SELECTOR));
        // Оставляем внутренние плееры, если внешний контейнер содержит вложенный плеер с Like
        const roots = all.filter(root => !all.some(other =>
            other !== root && root.contains(other) && findLikeButton(other)
        ));

        roots.forEach(bar => {
            if (bar.querySelector('[data-ym-player-dl]')) return;
            const likeBtn = findLikeButton(bar);
            if (!likeBtn || !likeBtn.parentElement) return;

            const btn = makeIconButtonFromLike(likeBtn, 'Скачать текущий трек', 'Скачать текущий трек (MP3)', DOWNLOAD_PATH);
            btn.setAttribute('data-ym-player-dl', '1');
            btn.dataset.ymExt = 'btn';
            attachSafeEvents(btn, () => {
                // Трек берём на момент клика — плеер меняет песню без пересоздания DOM
                return handleSingleDownload(btn, () => resolveTrackFromElement(bar));
            });
            likeBtn.parentElement.insertBefore(btn, likeBtn.nextSibling);
        });
    }

    function getCollectionSource() {
        const path = location.pathname;
        let m = path.match(/^\/playlists\/([^/]+)\/?$/);
        if (m) {
            let uuid = m[1];
            try { uuid = decodeURIComponent(m[1]); } catch (e) { /* оставляем как есть */ }
            return { type: 'playlist', uuid, key: 'playlist:' + uuid, label: 'плейлист' };
        }
        m = path.match(/^\/users\/([^/]+)\/playlists\/([^/]+)\/?$/);
        if (m) {
            let userId = m[1];
            let kind = m[2];
            try { userId = decodeURIComponent(m[1]); kind = decodeURIComponent(m[2]); } catch (e) { /* ignore */ }
            return { type: 'userPlaylist', userId, kind, key: 'userPlaylist:' + userId + ':' + kind, label: 'плейлист' };
        }
        m = path.match(/^\/album\/([^/]+)\/?$/);
        if (m) {
            let albumId = m[1];
            try { albumId = decodeURIComponent(m[1]); } catch (e) { /* ignore */ }
            return { type: 'album', albumId, key: 'album:' + albumId, label: 'альбом' };
        }
        return null;
    }

    function isTrailerButton(btn) {
        if (!btn || btn.hasAttribute('data-ym-ext')) return false;
        const aria = btn.getAttribute('aria-label') || '';
        if (/trailer|трейлер/i.test(aria)) return true;
        const use = btn.querySelector('use');
        return /trailer/i.test(getUseHref(use));
    }

    function isCollectionControls(div) {
        const buttons = Array.from(div.querySelectorAll('button')).filter(b => !b.hasAttribute('data-ym-ext'));
        if (!buttons.length) return false;
        if (buttons.some(isTrailerButton)) return true;
        return buttons.some(b => {
            const text = (b.textContent || '').trim();
            const cls = String(b.className || '');
            const aria = b.getAttribute('aria-label') || '';
            if (/playback/i.test(cls) && text) return true;
            return /^(listen|слушать)$/i.test(text) || /^(listen|слушать|playback)/i.test(aria.trim());
        });
    }

    function findTrailerTemplate(mainControls) {
        const buttons = Array.from(mainControls.querySelectorAll('button')).filter(b => !b.hasAttribute('data-ym-ext'));
        return buttons.find(isTrailerButton)
            || buttons.find(b => /secondary/i.test(String(b.className || '')) && (b.textContent || '').trim())
            || buttons.find(b => (b.textContent || '').trim())
            || null;
    }

    function injectCollectionHeaderButton() {
        const source = getCollectionSource();
        if (!source) {
            document.querySelectorAll('[data-ym-playlist-dl]').forEach(b => b.remove());
            return;
        }
        const main = document.querySelector('main');
        if (!main) return;

        const controlsList = Array.from(main.querySelectorAll('div[class*="mainControls"]')).filter(isCollectionControls);
        controlsList.forEach(mainControls => {
            const existing = mainControls.querySelector('[data-ym-playlist-dl]');
            if (existing) {
                if (existing.dataset.ymKey === source.key) return;
                existing.remove();
            }
            const tpl = findTrailerTemplate(mainControls);
            if (!tpl) return;

            const btn = tpl.cloneNode(false);
            btn.className = String(tpl.className || '')
                .split(/\s+/)
                .filter(c => c && !/trailer/i.test(c))
                .join(' ');
            btn.removeAttribute('data-intersection-property-id');
            btn.removeAttribute('aria-pressed');
            btn.removeAttribute('aria-busy');
            btn.removeAttribute('aria-disabled');
            btn.removeAttribute('data-disabled');
            btn.removeAttribute('disabled');
            btn.setAttribute('type', 'button');
            btn.setAttribute('data-ym-playlist-dl', '1');
            btn.dataset.ymExt = 'btn';
            btn.dataset.ymKey = source.key;
            btn.setAttribute('aria-label', 'Скачать ' + source.label);
            btn.setAttribute('title', 'Скачать ' + source.label + ' целиком (MP3)');

            const span = document.createElement('span');
            const tplSpan = tpl.querySelector('span');
            if (tplSpan && tplSpan.getAttribute('class')) span.setAttribute('class', tplSpan.getAttribute('class'));
            span.appendChild(createIconSvg(tpl.querySelector('svg'), DOWNLOAD_PATH));
            const textNode = document.createTextNode('Скачать');
            span.appendChild(textNode);
            btn.appendChild(span);
            btn._ymTextNode = textNode;

            attachSafeEvents(btn, () => startCollectionDownload(source, btn));
            if (tpl.parentElement === mainControls) mainControls.insertBefore(btn, tpl.nextSibling);
            else mainControls.appendChild(btn);
        });
    }

    function injectRowButtons() {
        if (!settings.rowButtons) {
            document.querySelectorAll('[data-ym-row-dl]').forEach(b => b.remove());
            return;
        }
        document.querySelectorAll('main [class*="CommonControlsBar_controls"]').forEach(controls => {
            if (controls.closest('section[class*="PlayerBar"], section[class*="VibePlayerBar"]')) return;
            if (controls.querySelector('[data-ym-row-dl]')) return;

            const main = controls.closest('main');
            const rowRoot = findRowRoot(controls, main);
            if (!rowRoot) return; // не вставляем кнопку в общий контейнер списка

            const likeBtn = findLikeButton(controls);
            const templateBtn = likeBtn || controls.querySelector('button:not([data-ym-ext])');
            if (!templateBtn) return;

            const btn = makeIconButtonFromLike(templateBtn, 'Скачать трек', 'Скачать этот трек (MP3)', DOWNLOAD_PATH);
            btn.setAttribute('data-ym-row-dl', '1');
            btn.dataset.ymExt = 'btn';
            attachSafeEvents(btn, () => {
                // Virtuoso переиспользует DOM-узлы строк при скролле — ищем строку заново от кнопки
                const currentMain = btn.closest('main') || main;
                const currentRow = findRowRoot(btn, currentMain) || rowRoot;
                return handleSingleDownload(btn, () => resolveTrackFromElement(currentRow));
            });

            if (likeBtn && likeBtn.parentElement) likeBtn.parentElement.insertBefore(btn, likeBtn.nextSibling);
            else controls.insertBefore(btn, controls.firstChild);
        });
    }

    // =====================================================================
    // Пункт скачивания в штатном контекстном меню «…» (плейлист, альбом, трек)
    // =====================================================================
    let pendingMenuTarget = null;
    let pendingMenuTargetAt = 0;
    let pendingMenuTriggerEl = null;

    function isContextMenuTriggerButton(btn) {
        if (!btn || btn.hasAttribute('data-ym-ext') || btn.hasAttribute('data-ym-menu-dl')) return false;
        const hp = btn.getAttribute('aria-haspopup') || '';
        if (hp === 'menu' || hp === 'dialog') return true;
        if (/_rootMenu_/.test(String(btn.className || ''))) return true;
        return /^(Context menu|Контекстное меню)$/i.test(btn.getAttribute('aria-label') || '');
    }

    function pureAlbumIdFromHref(href) {
        try {
            const pn = new URL(href, location.origin).pathname;
            const m = pn.match(/^\/album\/([^/]+)\/?$/);
            return m ? decodeURIComponent(m[1]) : '';
        } catch (e) { return ''; }
    }

    function playlistSourceFromHref(href) {
        try {
            const pn = new URL(href, location.origin).pathname;
            let m = pn.match(/^\/playlists\/([^/]+)\/?$/);
            if (m) {
                const uuid = decodeURIComponent(m[1]);
                return { type: 'playlist', uuid, key: 'playlist:' + uuid, label: 'плейлист' };
            }
            m = pn.match(/^\/users\/([^/]+)\/playlists\/([^/]+)\/?$/);
            if (m) {
                const userId = decodeURIComponent(m[1]);
                const kind = decodeURIComponent(m[2]);
                return { type: 'userPlaylist', userId, kind, key: 'userPlaylist:' + userId + ':' + kind, label: 'плейлист' };
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    // Быстрый поиск URL/объекта плейлиста или альбома в собственных пропсах строки/карточки
    // (не поднимаемся выше maxLevels, чтобы не зацепить общий стор соседних элементов списка)
    function findCollectionSourceFromProps(el, maxLevels) {
        if (!el || !el.querySelector && !el.closest) return null;
        try {
            const key = Object.keys(el).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
            if (!key) return null;
            let f = el[key];
            for (let level = 0; f && level < (maxLevels || 7); level++, f = f.return) {
                const p = f.memoizedProps;
                if (!p || typeof p !== 'object') continue;
                if (typeof p.entityUrl === 'string' && p.entityUrl) {
                    const ps = playlistSourceFromHref(p.entityUrl);
                    if (ps) return ps;
                    const aid = pureAlbumIdFromHref(p.entityUrl);
                    if (aid) return { type: 'album', albumId: aid, key: 'album:' + aid, label: 'альбом' };
                }
                const pl = p.playlist;
                if (pl && typeof pl === 'object') {
                    const uuid = pl.uuid || pl.playlistUuid;
                    if (uuid && typeof uuid === 'string' && uuid.indexOf('-') !== -1) {
                        return { type: 'playlist', uuid, key: 'playlist:' + uuid, label: 'плейлист' };
                    }
                    if (pl.uid != null && pl.kind != null) {
                        return { type: 'userPlaylist', userId: String(pl.uid), kind: String(pl.kind), key: 'userPlaylist:' + pl.uid + ':' + pl.kind, label: 'плейлист' };
                    }
                }
                if (p.album && typeof p.album === 'object' && p.album.id != null && (p.album.title || p.album.name)) {
                    const aid = String(p.album.id);
                    return { type: 'album', albumId: aid, key: 'album:' + aid, label: 'альбом' };
                }
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    function sourceToMenuLabel(src) {
        return src.type === 'album' ? 'Скачать альбом' : 'Скачать плейлист';
    }

    // Вызывается в момент клика по «…» — пока DOM точно соответствует этому элементу
    function resolveMenuContextTarget(trigger) {
        if (!trigger) return null;

        // 1. Кнопка «…» в шапке открытого плейлиста / альбома
        if (trigger.closest('main') && (trigger.closest('div[class*="mainControls"]') || trigger.closest('div[class*="PageHeader"]'))) {
            const src = getCollectionSource();
            if (src) return { kind: 'collection', source: src, label: sourceToMenuLabel(src) };
        }

        // 2. Строка трека
        const trackBox = trigger.closest('[class*="CommonTrack_root"]');
        if (trackBox) return { kind: 'track', el: trackBox, label: 'Скачать трек' };

        // 3. Кнопка «…» в плеере (нижнем или Vibe)
        const bar = trigger.closest(PLAYER_SELECTOR);
        if (bar) return { kind: 'track', el: bar, label: 'Скачать трек' };

        // 4. Строка списка (закреплённые плейлисты в сайдбаре, списки плейлистов): строго внутри своего listitem
        const listItem = trigger.closest('[role="listitem"], li');
        if (listItem && listItem.tagName !== 'MAIN') {
            const plA = listItem.querySelector('a[href*="/playlists/"]');
            if (plA) {
                const ps = playlistSourceFromHref(plA.getAttribute('href') || '');
                if (ps) return { kind: 'collection', source: ps, label: sourceToMenuLabel(ps) };
            }
            const propSrc = findCollectionSourceFromProps(listItem, 8);
            if (propSrc) return { kind: 'collection', source: propSrc, label: sourceToMenuLabel(propSrc) };
            // listitem принадлежит сущности (например, My Vibe), которую мы не качаем как плейлист — выше не идём
            return null;
        }

        // 5. Карточки вне listitem (гриды альбомов/плейлистов)
        let p = trigger.parentElement;
        for (let i = 0; i < 9 && p; i++, p = p.parentElement) {
            if (p.tagName === 'MAIN' || p.tagName === 'BODY' || p.tagName === 'HTML') break;
            if (p.getAttribute('role') === 'list') break;
            if (!p.querySelectorAll) continue;
            if (p.querySelectorAll('a').length > 12) continue; // общий контейнер списка, не карточка

            const trackLinks = p.querySelectorAll('a[href*="/track/"]').length;
            const plAnchors = Array.from(p.querySelectorAll('a[href*="/playlists/"]'));
            const albIds = Array.from(p.querySelectorAll('a[href*="/album/"]'))
                .map(a => pureAlbumIdFromHref(a.getAttribute('href') || ''))
                .filter(Boolean);

            if (trackLinks === 1 && plAnchors.length === 0) {
                return { kind: 'track', el: (p.closest('[class*="CommonTrack_root"]') || p), label: 'Скачать трек' };
            }
            if (plAnchors.length >= 1 && plAnchors.length <= 2 && trackLinks === 0) {
                const src = playlistSourceFromHref(plAnchors[0].getAttribute('href') || '');
                if (src) return { kind: 'collection', source: src, label: sourceToMenuLabel(src) };
            }
            if (albIds.length === 1 && trackLinks === 0 && plAnchors.length === 0) {
                const albumId = albIds[0];
                return { kind: 'collection', source: { type: 'album', albumId, key: 'album:' + albumId, label: 'альбом' }, label: 'Скачать альбом' };
            }
        }

        // Запасной вариант — пропсы entityUrl / playlist на предках кнопки
        const propSrc = findCollectionSourceFromProps(trigger, 7);
        if (propSrc) return { kind: 'collection', source: propSrc, label: sourceToMenuLabel(propSrc) };
        return null;
    }

    function captureMenuTriggerEvent(e) {
        try {
            const t = e.target;
            const btn = (t && t.closest) ? t.closest('button') : null;
            if (!btn || !isContextMenuTriggerButton(btn)) return;
            pendingMenuTriggerEl = btn;
            pendingMenuTarget = resolveMenuContextTarget(btn);
            pendingMenuTargetAt = Date.now();
        } catch (e) { /* ignore */ }
    }

    function closeContextMenu(menu) {
        try {
            if (menu && menu.isConnected) {
                menu.dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true
                }));
            }
        } catch (e) { /* ignore */ }
    }

    function injectMenuItems() {
        const all = Array.from(document.querySelectorAll('[role="menu"]'));
        let menu = null;
        for (const m of all) {
            if (m.querySelector('[data-ym-menu-dl]')) return; // уже есть наш пункт в этом меню
            if (m.hasAttribute('data-ym-menu-skip')) continue;
            const r = m.getBoundingClientRect();
            if (r.width <= 40 || r.height <= 20) continue;
            // Пропускаем служебные меню вроде выбора исполнителей и подменю
            if (/ArtistsMenu/i.test(String(m.className)) || /with artists/i.test(m.getAttribute('aria-label') || '')) {
                m.setAttribute('data-ym-menu-skip', '1');
                continue;
            }
            menu = m;
            break;
        }
        if (!menu) return;

        // Триггер — строго кнопка, по которой был клик (чтобы никогда не подтянуть чужой плейлист)
        let triggerEl = (pendingMenuTriggerEl && pendingMenuTriggerEl.isConnected && Date.now() - pendingMenuTargetAt < 15000)
            ? pendingMenuTriggerEl
            : null;
        if (!triggerEl) {
            const lblId = menu.getAttribute('aria-labelledby');
            const lblEl = lblId ? document.getElementById(lblId) : null;
            if (lblEl && lblEl.tagName === 'BUTTON') triggerEl = lblEl;
        }

        let target = null;
        if (triggerEl) {
            target = resolveMenuContextTarget(triggerEl)
                || ((triggerEl === pendingMenuTriggerEl && Date.now() - pendingMenuTargetAt < 15000) ? pendingMenuTarget : null);
        }
        if (!target) {
            menu.setAttribute('data-ym-menu-skip', '1');
            return;
        }

        const content = menu.querySelector(':scope > div') || menu;
        const directBtns = Array.from(content.children).filter(el => el.tagName === 'BUTTON' && el.getAttribute('role') === 'menuitem');
        const tpl = directBtns.find(b => !b.hasAttribute('aria-haspopup') && b.querySelector('svg'))
            || directBtns[0]
            || menu.querySelector('button[role="menuitem"]');
        if (!tpl) return;

        const btn = tpl.cloneNode(true);
        ['id', 'aria-controls', 'aria-haspopup', 'aria-expanded', 'data-nested', 'disabled', 'data-disabled', 'aria-checked', 'aria-selected'].forEach(attr => btn.removeAttribute(attr));
        btn.classList.remove('ym-ext-spin', 'ym-ext-btn-ok', 'ym-ext-btn-err');
        btn.setAttribute('type', 'button');
        btn.setAttribute('role', 'menuitem');
        btn.setAttribute('tabindex', '-1');
        btn.setAttribute('data-ym-menu-dl', '1');
        btn.dataset.ymExt = 'menu-btn';
        btn.setAttribute('aria-label', target.label);
        btn.title = target.label;

        const holder = btn.querySelector('span') || btn;
        holder.textContent = '';
        holder.appendChild(createIconSvg(tpl.querySelector('svg'), DOWNLOAD_PATH));
        holder.appendChild(document.createTextNode(target.label));

        attachSafeEvents(btn, () => {
            closeContextMenu(menu);
            if (target.kind === 'collection') {
                return startCollectionDownload(target.source, btn);
            }
            const scopeEl = (target.el && target.el.isConnected) ? target.el : null;
            if (!scopeEl) throw new Error('Источник трека уже недоступен на странице — откройте меню ещё раз');
            return handleSingleDownload(btn, () => resolveTrackFromElement(scopeEl));
        });

        // Добавляем в самый конец контейнера пунктов — безопасно для React при размонтировании меню
        if (tpl.parentElement === content) content.appendChild(btn);
        else (tpl.parentElement || content).appendChild(btn);
    }

    // =====================================================================
    // Панель очереди и фоновый цикл скачивания коллекций
    // =====================================================================
    let activeQueue = null;
    let lastQueue = null;
    let panelUi = null;
    let panelUpdateTimer = null;

    function countQueue(q) {
        const c = { ok: 0, failed: 0, skipped: 0, cancelled: 0, finished: 0, total: q.items.length };
        for (const item of q.items) {
            if (item.status === 'ok') c.ok++;
            else if (item.status === 'error') c.failed++;
            else if (item.status === 'skipped') c.skipped++;
            else if (item.status === 'cancelled') c.cancelled++;
        }
        c.finished = c.ok + c.failed + c.skipped + c.cancelled;
        return c;
    }

    function ensureQueuePanel() {
        if (panelUi && panelUi.root.isConnected) return panelUi;
        ensureStyles();
        if (!document.body) return null;

        const root = document.createElement('div');
        root.className = 'ym-ext-panel';
        root.style.display = 'none';

        const head = document.createElement('div');
        head.className = 'ym-ext-panel-head';
        const titles = document.createElement('div');
        titles.className = 'ym-ext-panel-head-titles';
        const titleEl = document.createElement('div');
        titleEl.className = 'ym-ext-panel-title';
        titleEl.textContent = 'Yandex Music — загрузки';
        const subEl = document.createElement('div');
        subEl.className = 'ym-ext-panel-sub';
        subEl.textContent = '';
        titles.appendChild(titleEl);
        titles.appendChild(subEl);

        const headBtns = document.createElement('div');
        headBtns.className = 'ym-ext-panel-head-btns';
        const collapseBtn = document.createElement('button');
        collapseBtn.type = 'button';
        collapseBtn.className = 'ym-ext-icon-btn';
        collapseBtn.title = 'Свернуть / развернуть';
        collapseBtn.textContent = '−';
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'ym-ext-icon-btn';
        closeBtn.title = 'Закрыть панель';
        closeBtn.textContent = '×';
        headBtns.appendChild(collapseBtn);
        headBtns.appendChild(closeBtn);
        head.appendChild(titles);
        head.appendChild(headBtns);

        const body = document.createElement('div');
        body.className = 'ym-ext-panel-body';
        const summaryEl = document.createElement('div');
        summaryEl.className = 'ym-ext-panel-summary';

        const totalBar = document.createElement('div');
        totalBar.className = 'ym-ext-bar';
        const totalFill = document.createElement('div');
        totalFill.className = 'ym-ext-bar-fill';
        totalBar.appendChild(totalFill);

        const currentEl = document.createElement('div');
        currentEl.className = 'ym-ext-current';
        const currentBar = document.createElement('div');
        currentBar.className = 'ym-ext-bar-current';
        const currentFill = document.createElement('div');
        currentFill.className = 'ym-ext-bar-current-fill';
        currentBar.appendChild(currentFill);

        const listEl = document.createElement('div');
        listEl.className = 'ym-ext-list';
        const actionsEl = document.createElement('div');
        actionsEl.className = 'ym-ext-panel-actions';

        body.appendChild(summaryEl);
        body.appendChild(totalBar);
        body.appendChild(currentEl);
        body.appendChild(currentBar);
        body.appendChild(listEl);
        body.appendChild(actionsEl);
        root.appendChild(head);
        root.appendChild(body);

        const fab = document.createElement('button');
        fab.type = 'button';
        fab.className = 'ym-ext-fab';
        fab.textContent = '⬇';

        const ui = {
            root, body, subEl, summaryEl, totalFill, currentEl, currentFill,
            listEl, actionsEl, collapseBtn, closeBtn, fab,
            rowRefs: [], rowsQueue: null, minimized: false, actionsKey: ''
        };
        panelUi = ui;

        const hidePanel = () => {
            ui.root.style.display = 'none';
            const q = activeQueue || lastQueue;
            updateFab(q && q.running ? q : null);
        };
        const showPanel = () => {
            ui.root.style.display = 'block';
            fab.style.display = 'none';
            if (activeQueue || lastQueue) renderQueuePanel(activeQueue || lastQueue);
        };
        ui.showPanel = showPanel;
        ui.hidePanel = hidePanel;

        collapseBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            ui.minimized = !ui.minimized;
            body.style.display = ui.minimized ? 'none' : '';
            collapseBtn.textContent = ui.minimized ? '+' : '−';
            const q = activeQueue || lastQueue;
            if (q) renderQueuePanel(q);
        });
        closeBtn.addEventListener('click', (e) => { e.stopPropagation(); hidePanel(); });
        fab.addEventListener('click', (e) => { e.stopPropagation(); showPanel(); });

        // Изолируем события мыши/клавиатуры панели от плеера и DnD сортировки
        ['pointerdown', 'mousedown', 'touchstart', 'keydown', 'keyup'].forEach(ev => {
            root.addEventListener(ev, e => e.stopPropagation(), { passive: true });
            fab.addEventListener(ev, e => e.stopPropagation(), { passive: true });
        });

        document.body.appendChild(root);
        document.body.appendChild(fab);
        return ui;
    }

    function updateFab(q) {
        const ui = panelUi;
        if (!ui || !ui.fab) return;
        const panelHidden = ui.root.style.display === 'none';
        if (q && q.running && panelHidden) {
            const c = countQueue(q);
            ui.fab.textContent = `⬇ ${c.ok + c.skipped + c.failed}/${q.total}`;
            ui.fab.style.display = 'block';
        } else {
            ui.fab.style.display = 'none';
        }
    }

    function buildPanelRows(q) {
        const ui = panelUi;
        ui.listEl.textContent = '';
        ui.rowRefs = [];
        const frag = document.createDocumentFragment();

        q.items.forEach((item, idx) => {
            const row = document.createElement('div');
            row.className = 'ym-ext-row';
            row.dataset.status = '';
            const name = document.createElement('div');
            name.className = 'ym-ext-row-name';
            const artistPart = (item.track.artists && item.track.artists.length) ? item.track.artists.join(', ') + ' - ' : '';
            name.textContent = `${padNum(item.index, q.total)}. ${artistPart}${item.track.title || ''}`;
            name.title = name.textContent;
            const badge = document.createElement('div');
            badge.className = 'ym-ext-row-badge';
            row.appendChild(name);
            row.appendChild(badge);
            frag.appendChild(row);
            ui.rowRefs.push({ row, badge, lastKey: '', index: idx });
        });
        ui.listEl.appendChild(frag);
        ui.rowsQueue = q;
    }

    function renderQueuePanel(q) {
        const ui = ensureQueuePanel();
        if (!ui) return;
        if (ui.rowsQueue !== q || ui.rowRefs.length !== q.items.length) buildPanelRows(q);

        const c = countQueue(q);
        ui.subEl.textContent = q.title || '';
        ui.summaryEl.textContent = `Готово: ${c.ok} · Осталось: ${Math.max(0, q.total - c.finished)} · Пропущ.: ${c.skipped} · Ошибок: ${c.failed}`;
        ui.totalFill.style.width = (q.total ? Math.round((c.finished / q.total) * 100) : 0) + '%';

        const current = q.items.find(i => i.status === 'running');
        if (current) {
            const pct = Math.round((current.progress || 0) * 100);
            ui.currentEl.textContent = `${current.track.title || ''} — ${pct}%`;
            ui.currentEl.title = current.track.title || '';
            ui.currentFill.style.width = pct + '%';
        } else {
            ui.currentEl.textContent = q.running ? 'Подготовка…' : (q.cancelled ? 'Остановлено' : 'Загрузка завершена');
            ui.currentFill.style.width = q.running ? '0%' : '100%';
        }

        // Обновляем только те строки, чьё состояние или процент реально изменились
        for (let i = 0; i < ui.rowRefs.length; i++) {
            const ref = ui.rowRefs[i];
            const item = q.items[i];
            if (!item) continue;
            const pct = Math.round((item.progress || 0) * 100);
            const key = item.status + '|' + (item.status === 'running' ? pct : 0);
            if (key === ref.lastKey) continue;
            ref.lastKey = key;
            ref.row.dataset.status = item.status;
            ref.row.title = '';
            if (item.status === 'ok') ref.badge.textContent = '✓';
            else if (item.status === 'running') ref.badge.textContent = pct + '%';
            else if (item.status === 'skipped') {
                ref.badge.textContent = '⏭';
                ref.row.title = item.reason || 'только превью';
            } else if (item.status === 'error') {
                ref.badge.textContent = '✗';
                ref.row.title = item.reason || 'Ошибка';
            } else if (item.status === 'cancelled') ref.badge.textContent = '×';
            else ref.badge.textContent = '…';
        }

        const failedOrCancelled = q.items.filter(i => i.status === 'error' || i.status === 'cancelled').length;
        const pendingCount = q.items.filter(i => i.status === 'pending').length;
        // Если очередь остановили — продолжаем все незавершённые (pending + отменённые + ошибочные),
        // а если дошла до конца сама — повторяем только ошибки.
        const retryCount = q.cancelled ? (pendingCount + failedOrCancelled) : failedOrCancelled;
        const actionsKey = (q.running ? 'running' : 'done') + ':' + (q.cancelled ? 'c' : 'n') + ':' + retryCount;
        if (ui.actionsKey !== actionsKey) {
            ui.actionsKey = actionsKey;
            ui.actionsEl.textContent = '';
            if (q.running) {
                const stopBtn = document.createElement('button');
                stopBtn.type = 'button';
                stopBtn.className = 'ym-ext-btn ym-ext-btn-danger';
                stopBtn.textContent = 'Остановить';
                stopBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    cancelQueue(q);
                });
                ui.actionsEl.appendChild(stopBtn);
            } else {
                if (retryCount > 0) {
                    const retryBtn = document.createElement('button');
                    retryBtn.type = 'button';
                    retryBtn.className = 'ym-ext-btn';
                    retryBtn.textContent = (q.cancelled ? 'Продолжить загрузку' : 'Повторить ошибки') + ` (${retryCount})`;
                    retryBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        retryFailed(q);
                    });
                    ui.actionsEl.appendChild(retryBtn);
                }
                const hideBtn = document.createElement('button');
                hideBtn.type = 'button';
                hideBtn.className = 'ym-ext-btn';
                hideBtn.textContent = 'Скрыть';
                hideBtn.addEventListener('click', (e) => { e.stopPropagation(); ui.hidePanel(); });
                ui.actionsEl.appendChild(hideBtn);
            }
        }
        updateFab(activeQueue && activeQueue.running ? activeQueue : null);
    }

    function scheduleQueuePanelUpdate(q) {
        if (panelUpdateTimer) return;
        panelUpdateTimer = setTimeout(() => {
            panelUpdateTimer = null;
            if (q) renderQueuePanel(q);
        }, 120);
    }

    function cancelQueue(q) {
        if (!q) return;
        q.cancelled = true;
        q.activeTasks.forEach(task => {
            try { task.abort(); } catch (e) { /* ignore */ }
        });
        if (q.abortCurrent) {
            try { q.abortCurrent(); } catch (e) { /* ignore */ }
            q.abortCurrent = null;
        }
        renderQueuePanel(q);
    }

    async function runQueueLoop(q, itemsToProcess) {
        const registerTask = (task) => {
            if (q.cancelled) {
                try { task.abort(); } catch (e) { /* ignore */ }
            }
            q.activeTasks.add(task);
            return () => { q.activeTasks.delete(task); };
        };

        try {
            for (let i = 0; i < itemsToProcess.length; i++) {
                if (q.cancelled) break;
                const item = itemsToProcess[i];
                if (!item || item.status !== 'pending') continue;

                item.status = 'running';
                item.progress = 0;
                item.reason = '';
                renderQueuePanel(q);

                try {
                    const r = await downloadOneTrack({
                        track: item.track,
                        index: item.index,
                        total: q.total,
                        collectionTitle: q.title,
                        allowPreview: settings.downloadPreviewsInPlaylist,
                        isCancelled: () => q.cancelled,
                        registerTask,
                        onProgress: (stage, frac) => {
                            item.progress = stage === 'audio' ? frac : (stage === 'info' ? 0 : 1);
                            scheduleQueuePanelUpdate(q);
                        }
                    });
                    if (r.status === 'skipped') {
                        item.status = 'skipped';
                        item.reason = r.reason || 'только превью';
                    } else {
                        item.status = 'ok';
                        item.progress = 1;
                        item.filename = r.filename;
                        if (r.directNoTags) {
                            item.reason = 'прямая ссылка (без ID3)';
                            q.directNoTags = true;
                        }
                    }
                } catch (err) {
                    if (q.cancelled || (err && err.name === 'AbortError')) {
                        item.status = 'cancelled';
                        item.reason = 'отменено';
                        item.progress = 0;
                        q.cancelled = true;
                        renderQueuePanel(q);
                        break;
                    }
                    item.status = 'error';
                    item.reason = String((err && err.message) || err || 'Ошибка').slice(0, 140);
                    item.progress = 0;
                }
                renderQueuePanel(q);

                // Пауза между треками, чтобы не получать HTTP 429 от CDN
                if (!q.cancelled && i < itemsToProcess.length - 1) {
                    await cancellableSleep(settings.delayMs, () => q.cancelled);
                }
            }
        } finally {
            q.running = false;
            if (activeQueue === q) activeQueue = null;
            lastQueue = q;
            q.activeTasks.forEach(task => { try { task.abort(); } catch (e) { /* ignore */ } });
            q.activeTasks.clear();
            if (panelUpdateTimer) { clearTimeout(panelUpdateTimer); panelUpdateTimer = null; }
            if (panelUi) {
                panelUi.actionsKey = ''; // перерисуем нижнюю панель кнопок
                renderQueuePanel(q);
            }

            const c = countQueue(q);
            const parts = [`Готово: скачано ${c.ok} из ${q.total}`];
            if (c.skipped) parts.push(`пропущено превью: ${c.skipped}`);
            if (c.failed) parts.push(`ошибок: ${c.failed}`);
            if (c.cancelled) parts.push(`отменено: ${c.cancelled}`);
            if (q.directNoTags) parts.push('часть файлов — прямой ссылкой без ID3 (разрешите домены CDN в менеджере скриптов)');
            const type = (c.failed > 0 || q.cancelled || c.skipped > 0 || q.directNoTags) ? 'warn' : 'ok';
            showToast(parts.join(' · '), type, 9000);
        }
    }

    async function startCollectionDownload(source, btn) {
        if (activeQueue && activeQueue.running) {
            const ui = ensureQueuePanel();
            if (ui) {
                ui.showPanel();
                ui.root.classList.remove('ym-ext-panel-flash');
                void ui.root.offsetWidth; // перезапуск CSS-анимации
                ui.root.classList.add('ym-ext-panel-flash');
                setTimeout(() => ui.root.classList.remove('ym-ext-panel-flash'), 1000);
            }
            showToast('Очередь уже скачивается — прогресс в панели', 'info', 4000);
            return;
        }
        if (btn.classList.contains('ym-ext-btn-loading')) return;

        const textNode = btn._ymTextNode || (function findText(el) {
            for (const n of el.childNodes) {
                if (n.nodeType === 3) return n;
                if (n.childNodes) { const r = findText(n); if (r) return r; }
            }
            return null;
        })(btn);
        const originalText = textNode ? textNode.nodeValue : 'Скачать';
        if (textNode) textNode.nodeValue = 'Список…';
        btn.classList.add('ym-ext-btn-loading');

        let title = '', tracks = null;
        try {
            const res = await fetchCollectionTracks(source);
            title = res.title;
            tracks = res.tracks;
        } catch (err) {
            showToast((err && err.message) ? err.message : String(err), 'error', 7000);
            btn.classList.remove('ym-ext-btn-loading');
            if (textNode && textNode.isConnected) textNode.nodeValue = originalText || 'Скачать';
            return;
        }

        // Список получен — сразу возвращаем кнопке нормальный вид, чтобы она оставалась кликабельной
        btn.classList.remove('ym-ext-btn-loading');
        if (textNode && textNode.isConnected) textNode.nodeValue = originalText || 'Скачать';

        if (!tracks || !tracks.length) {
            showToast('В коллекции нет треков', 'warn', 4500);
            return;
        }
        const collectionTitle = title || 'Плейлист';
        const q = {
            title: collectionTitle,
            source,
            items: tracks.map((t, i) => ({ track: t, index: i + 1, status: 'pending', reason: '', progress: 0 })),
            total: tracks.length,
            done: 0,
            ok: 0,
            failed: 0,
            skipped: 0,
            cancelled: false,
            running: true,
            activeTasks: new Set(),
            abortCurrent: null
        };
        activeQueue = q;
        lastQueue = q;

        try {
            const ui = ensureQueuePanel();
            if (ui) {
                ui.minimized = false;
                ui.body.style.display = '';
                ui.collapseBtn.textContent = '−';
                ui.actionsKey = '';
                ui.showPanel();
                renderQueuePanel(q);
            }

            showToast(
                `Скачиваю: ${collectionTitle} (${tracks.length} треков). Если браузер спросит разрешение на скачивание нескольких файлов — разрешите.`,
                'info',
                7500
            );
            await runQueueLoop(q, q.items);
        } catch (err) {
            q.running = false;
            if (activeQueue === q) activeQueue = null;
            showToast((err && err.message) ? err.message : String(err), 'error', 7000);
        }
    }

    async function retryFailed(queue) {
        const q = queue || lastQueue;
        if (!q) return;
        if (activeQueue && activeQueue.running) {
            showToast('Очередь уже скачивается — прогресс в панели', 'info');
            return;
        }
        const itemsToProcess = q.items.filter(i =>
            i.status === 'error' || i.status === 'cancelled' || (q.cancelled && i.status === 'pending')
        );
        if (!itemsToProcess.length) return;

        itemsToProcess.forEach((i) => { i.status = 'pending'; i.reason = ''; i.progress = 0; });
        q.cancelled = false;
        q.running = true;
        activeQueue = q;

        const ui = ensureQueuePanel();
        if (ui) {
            ui.actionsKey = '';
            ui.showPanel();
            renderQueuePanel(q);
        }
        await runQueueLoop(q, itemsToProcess);
    }

    // =====================================================================
    // Меню Tampermonkey / Violentmonkey
    // =====================================================================
    let menuRegistered = false;

    function registerMenu() {
        if (menuRegistered || typeof GM_registerMenuCommand !== 'function') return;
        const add = (caption, onClick) => {
            try {
                GM_registerMenuCommand(caption, onClick);
                return true;
            } catch (e) { return false; }
        };

        // Пункты регистрируем один раз с постоянными подписями — значения показываем в тостах,
        // иначе при каждом переключении в меню Tampermonkey оставались бы старые пункты.
        let ok = true;
        ok = add('Yandex Music Ext: битрейт MP3 — переключить 320 / 192', () => {
            settings.preferredBitrate = settings.preferredBitrate === 320 ? 192 : 320;
            saveSettings();
            showToast(`Yandex Music Ext: предпочтительный битрейт ${settings.preferredBitrate} kbps`, 'ok', 2500);
        }) && ok;
        ok = add('Yandex Music Ext: кнопки в строках треков — вкл / выкл', () => {
            settings.rowButtons = !settings.rowButtons;
            saveSettings();
            injectRowButtons();
            scheduleScan();
            showToast(`Yandex Music Ext: кнопки в строках треков ${settings.rowButtons ? 'включены' : 'выключены'}`, 'ok', 2500);
        }) && ok;
        ok = add('Yandex Music Ext: подпапка YandexMusic — вкл / выкл', () => {
            settings.subfolder = !settings.subfolder;
            saveSettings();
            showToast(`Yandex Music Ext: подпапка YandexMusic ${settings.subfolder ? 'включена' : 'выключена'}`, 'info', 2500);
        }) && ok;
        ok = add('Yandex Music Ext: превью в плейлисте — скачивать / пропускать', () => {
            settings.downloadPreviewsInPlaylist = !settings.downloadPreviewsInPlaylist;
            saveSettings();
            showToast(`Yandex Music Ext: превью в плейлисте — ${settings.downloadPreviewsInPlaylist ? 'скачивать' : 'пропускать'}`, 'info', 2500);
        }) && ok;
        ok = add('Yandex Music Ext: пауза между треками — изменить', () => {
            const cycle = [800, 1200, 2500];
            const idx = cycle.indexOf(settings.delayMs);
            settings.delayMs = cycle[(idx + 1) % cycle.length];
            saveSettings();
            showToast(`Yandex Music Ext: пауза между треками ${settings.delayMs} мс`, 'info', 2500);
        }) && ok;

        if (ok) menuRegistered = true;
    }

    // =====================================================================
    // Сканирование DOM и жизненный цикл SPA
    // =====================================================================
    function scan() {
        try {
            ensureStyles();
            injectPlayerButtons();
            injectCollectionHeaderButton();
            if (settings.rowButtons) injectRowButtons();
            else document.querySelectorAll('[data-ym-row-dl]').forEach(b => b.remove());
            injectMenuItems();
        } catch (e) { /* ошибки одного узла не должны ломать весь сканер */ }
    }

    let scanTimer = null;
    function scheduleScan() {
        if (scanTimer) return;
        scanTimer = setTimeout(() => {
            scanTimer = null;
            scan();
        }, 150);
    }

    function startObserver() {
        if (!document.documentElement) {
            setTimeout(startObserver, 50);
            return;
        }
        try {
            const observer = new MutationObserver(() => scheduleScan());
            observer.observe(document.documentElement, { childList: true, subtree: true });
        } catch (e) { /* ignore */ }
    }

    function hookHistory() {
        ['pushState', 'replaceState'].forEach(fnName => {
            const orig = history[fnName];
            if (typeof orig !== 'function') return;
            try {
                history[fnName] = function () {
                    const result = orig.apply(this, arguments);
                    try { scheduleScan(); } catch (e) { /* ignore */ }
                    return result;
                };
            } catch (e) { /* sandbox может запрещать подмену */ }
        });
    }

    // Публичный API для отладки и автотестов
    window.YandexMusicExt = {
        version: VERSION,
        scan,
        getSettings: () => Object.assign({}, settings),
        downloadTrackById: async (id) => {
            const meta = await fetchTrackMeta(id);
            return downloadOneTrack({ track: meta, allowPreview: true, index: null, onProgress: () => {} });
        },
        resolveTrackFromElement,
        findTrackFromFiber,
        fetchCollectionTracks,
        getLastQueue: () => lastQueue || activeQueue,
        debugMenu: () => ({
            target: pendingMenuTarget ? { kind: pendingMenuTarget.kind, label: pendingMenuTarget.label } : null,
            targetAgeMs: Date.now() - pendingMenuTargetAt,
            menus: Array.from(document.querySelectorAll('[role="menu"]')).map(m => ({
                cls: String(m.className),
                w: Math.round(m.getBoundingClientRect().width),
                skip: m.getAttribute('data-ym-menu-skip'),
                hasItem: !!m.querySelector('[data-ym-menu-dl]'),
                childTags: Array.from((m.querySelector(':scope > div') || m).children).slice(0, 5).map(c => c.tagName + '/' + c.getAttribute('role'))
            }))
        })
    };

    // Запуск
    startObserver();
    hookHistory();
    registerMenu();
    ['pointerdown', 'click', 'contextmenu'].forEach(ev => {
        document.addEventListener(ev, captureMenuTriggerEvent, true);
    });
    window.addEventListener('popstate', scheduleScan);
    document.addEventListener('DOMContentLoaded', () => { ensureStyles(); scan(); }, { once: true });
    window.addEventListener('load', () => scheduleScan(), { once: true });

    let lastHref = location.href;
    setInterval(() => {
        if (location.href !== lastHref) {
            lastHref = location.href;
            scheduleScan();
        } else {
            scheduleScan();
        }
    }, 2000);

    scheduleScan();
})();
