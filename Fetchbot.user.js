// ==UserScript==
// @name         fotzenmaryhoe-Fetchbot
// @author       cursor
// @namespace    https://fotzenmaryhoe/
// @version      1.3.34
// @description  Schlanker Build-, Rekrut- & Forschungs-Bot (ohne Relay/App-Sync)
// @include      https://*.die-staemme.de/game.php*
// @include      https://*.tribalwars.co.uk/game.php*
// @include      https://*.tribalwars.net/game.php*
// @include      https://*.guerrastribales.es/game.php*
// @require      https://cdn.jsdelivr.net/npm/jquery@3.7.1/dist/jquery.min.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_addValueChangeListener
// @grant        GM_addStyle
// @grant        GM_notification
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      *
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    if (typeof game_data === 'undefined' || !game_data.village) return;

    const FMH_MIGRATED_FROM_TKK = 'fmh.lite.migratedFromTkk';

    /** Einmalige Übernahme alter Tampermonkey-Keys (tkk.* → fmh.*). */
    function migrateStorageFromTkk() {
        if (GM_getValue(FMH_MIGRATED_FROM_TKK, '0') === '1') return;
        try {
            GM_listValues().forEach(k => {
                if (!k || typeof k !== 'string') return;
                let nk = '';
                if (k.indexOf('tkk.lite.') === 0) nk = 'fmh.lite.' + k.slice(9);
                else if (k.indexOf('tkk.fetch.') === 0) nk = 'fmh.fetch.' + k.slice(10);
                else if (k.indexOf('tkk.build.') === 0) nk = 'fmh.build.' + k.slice(10);
                if (!nk) return;
                const old = GM_getValue(k);
                if (old == null || old === '') return;
                const cur = GM_getValue(nk);
                if (cur == null || cur === '') GM_setValue(nk, old);
            });
            GM_setValue(FMH_MIGRATED_FROM_TKK, '1');
        } catch (_) { /* */ }
    }

    migrateStorageFromTkk();

    const SETTINGS_BRIDGE_LS = 'fmh.lite.settingsBridge.v1';
    const SETTINGS_BRIDGE_GM_IMPORTED = 'fmh.lite.settingsBridge.importedAt';
    const SETTINGS_BRIDGE_GM_EXPORTED = 'fmh.lite.settingsBridge.exportedAt';

    function getPageLocalStorage() {
        try {
            const w = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
            return w && w.localStorage ? w.localStorage : null;
        } catch (_) {
            return null;
        }
    }

    function isSettingsBridgeStorageKey(k) {
        if (!k || typeof k !== 'string') return false;
        if (k === SETTINGS_BRIDGE_GM_IMPORTED || k === SETTINGS_BRIDGE_GM_EXPORTED) return false;
        if (/\.(lock|posting|postGuard|dedup|batchBusy)$/.test(k)) return false;
        return /^(fmh\.(lite|fetch|build)\.|tkk\.(lite|fetch|build)\.)/.test(k);
    }

    function isBridgeSourceKey(k) {
        return isSettingsBridgeStorageKey(k);
    }

    function normalizeBridgeImportKey(k) {
        if (k.indexOf('tkk.lite.') === 0) return 'fmh.lite.' + k.slice(9);
        if (k.indexOf('tkk.fetch.') === 0) return 'fmh.fetch.' + k.slice(10);
        if (k.indexOf('tkk.build.') === 0) return 'fmh.build.' + k.slice(10);
        return k;
    }

    function countBridgeableGmKeys() {
        let n = 0;
        GM_listValues().forEach(k => {
            if (!isSettingsBridgeStorageKey(k)) return;
            const v = GM_getValue(k);
            if (v != null && v !== '') n++;
        });
        return n;
    }

    function collectGmSettingsForBridge() {
        const keys = {};
        GM_listValues().forEach(k => {
            if (!isSettingsBridgeStorageKey(k)) return;
            const v = GM_getValue(k);
            if (v == null || v === '') return;
            keys[k] = v;
        });
        return keys;
    }

    function readSettingsBridgeFromPage() {
        const ls = getPageLocalStorage();
        if (!ls) return null;
        try {
            const raw = ls.getItem(SETTINGS_BRIDGE_LS);
            if (!raw) return null;
            const p = JSON.parse(raw);
            if (!p || p.v !== 1 || !p.keys || typeof p.keys !== 'object') return null;
            return p;
        } catch (_) {
            return null;
        }
    }

    function exportSettingsToBridge(silent) {
        const ls = getPageLocalStorage();
        if (!ls) {
            if (!silent) panelSettingErr('Browser-Speicher (localStorage) nicht erreichbar.');
            return { ok: false, count: 0 };
        }
        const keys = collectGmSettingsForBridge();
        const count = Object.keys(keys).length;
        if (!count) {
            if (!silent) panelSettingErr('In diesem Tampermonkey-Eintrag sind keine exportierbaren Werte.');
            return { ok: false, count: 0 };
        }
        const payload = {
            v: 1,
            exportedAt: Date.now(),
            source: 'fotzenmaryhoe-Fetchbot',
            keys: keys
        };
        try {
            const raw = JSON.stringify(payload);
            if (raw.length > 4500000) {
                if (!silent) panelSettingErr('Zu viele Daten (~' + Math.round(raw.length / 1024) + ' KB) – Brücke zu groß.');
                return { ok: false, count: 0 };
            }
            ls.setItem(SETTINGS_BRIDGE_LS, raw);
            GM_setValue(SETTINGS_BRIDGE_GM_EXPORTED, String(payload.exportedAt));
            if (!silent) {
                panelSettingOk('Brücke exportiert: ' + count + ' Werte (Browser, diese Welt-Domain).');
                try { hubLog('Settings-Brücke exportiert (' + count + ' Keys)'); } catch (_) { /* */ }
            }
            updateSettingsBridgeStatusDom();
            return { ok: true, count: count, exportedAt: payload.exportedAt };
        } catch (e) {
            if (!silent) panelSettingErr('Export fehlgeschlagen: ' + (e && e.message ? e.message : 'Speicher voll?'));
            return { ok: false, count: 0 };
        }
    }

    function importSettingsFromBridge(overwrite, silent) {
        const bridge = readSettingsBridgeFromPage();
        if (!bridge) {
            if (!silent) panelSettingErr('Keine Brücke gefunden – zuerst mit dem alten TM-Eintrag exportieren, dann Seite neu laden.');
            return { ok: false, imported: 0, skipped: 0 };
        }
        let imported = 0;
        let skipped = 0;
        Object.keys(bridge.keys).forEach(k => {
            if (!isBridgeSourceKey(k)) return;
            const nk = normalizeBridgeImportKey(k);
            if (!/^fmh\.(lite|fetch|build)\./.test(nk)) return;
            const val = bridge.keys[k];
            if (val == null || val === '') return;
            const cur = GM_getValue(nk);
            if (cur != null && cur !== '' && !overwrite) {
                skipped++;
                return;
            }
            GM_setValue(nk, val);
            imported++;
        });
        GM_setValue(SETTINGS_BRIDGE_GM_IMPORTED, String(bridge.exportedAt || Date.now()));
        migrateStorageFromTkk();
        try { migrateCustomGroupsGlobal(); } catch (_) { /* */ }
        if (!silent) {
            panelSettingOk('Import: ' + imported + ' übernommen' + (skipped ? ', ' + skipped + ' behalten (bereits gesetzt)' : '') + '. Seite neu laden empfohlen.');
            try { hubLog('Settings-Brücke importiert (' + imported + ')'); } catch (_) { /* */ }
            try { loadWebhookSettingsToDom(); } catch (_) { /* */ }
        }
        updateSettingsBridgeStatusDom();
        return { ok: true, imported: imported, skipped: skipped };
    }

    function maybeAutoExportSettingsBridge() {
        if (countBridgeableGmKeys() < 3) return;
        const last = parseInt(GM_getValue(SETTINGS_BRIDGE_GM_EXPORTED, '0'), 10) || 0;
        if (Date.now() - last < 120000) return;
        exportSettingsToBridge(true);
    }

    function maybeAutoImportSettingsBridge() {
        const bridge = readSettingsBridgeFromPage();
        if (!bridge || Object.keys(bridge.keys).length < 3) return;
        const importedAt = parseInt(GM_getValue(SETTINGS_BRIDGE_GM_IMPORTED, '0'), 10) || 0;
        if (bridge.exportedAt && bridge.exportedAt <= importedAt) return;
        const localN = countBridgeableGmKeys();
        if (localN >= 20) return;
        importSettingsFromBridge(false, true);
    }

    function updateSettingsBridgeStatusDom() {
        const el = document.getElementById('fmh-lite-bridge-status');
        if (!el) return;
        const bridge = readSettingsBridgeFromPage();
        const localN = countBridgeableGmKeys();
        const imp = parseInt(GM_getValue(SETTINGS_BRIDGE_GM_IMPORTED, '0'), 10) || 0;
        let s = 'Dieser TM-Eintrag: ' + localN + ' Werte. ';
        if (bridge) {
            const bn = Object.keys(bridge.keys).length;
            const dt = bridge.exportedAt ? new Date(bridge.exportedAt).toLocaleString('de-DE') : '?';
            s += 'Brücke im Browser: ' + bn + ' Werte (' + dt + ').';
            if (imp && bridge.exportedAt && imp >= bridge.exportedAt) s += ' Import ist aktuell.';
            else if (bridge.exportedAt > imp) s += ' Neuere Brücke – Import möglich.';
        } else {
            s += 'Keine Brücke – zuerst vom alten Eintrag exportieren.';
        }
        el.textContent = s;
    }

    const gd = game_data;
    const pageVillageId = String(gd.village.id);
    let villageId = pageVillageId;
    const csrf = gd.csrf;
    const world = gd.world;
    const host = location.host;
    const baseUrl = 'https://' + host + '/game.php';
    const premiumSlots = gd.features && gd.features.Premium && gd.features.Premium.active ? 5 : 2;

    const BUILDINGS = [
        { code: '0', name: 'wood', levels: 30 }, { code: '1', name: 'stone', levels: 30 },
        { code: '2', name: 'iron', levels: 30 }, { code: '3', name: 'farm', levels: 30 },
        { code: '4', name: 'storage', levels: 30 }, { code: '5', name: 'main', levels: 30 },
        { code: '6', name: 'place', levels: 1 }, { code: '7', name: 'statue', levels: 1 },
        { code: '8', name: 'smith', levels: 20 }, { code: '9', name: 'barracks', levels: 25 },
        { code: '10', name: 'stable', levels: 20 }, { code: '11', name: 'garage', levels: 15 },
        { code: '12', name: 'market', levels: 25 }, { code: '13', name: 'wall', levels: 20 },
        { code: '14', name: 'hide', levels: 10 }, { code: '15', name: 'snob', levels: 1 },
        { code: '16', name: 'church', levels: 3 }, { code: '17', name: 'watchtower', levels: 20 }
    ];
    const NAME_BY_CODE = {};
    const LABEL_BY_CODE = {
        '0': 'Holz', '1': 'Lehm', '2': 'Eisen', '3': 'Bauernhof', '4': 'Speicher', '5': 'Hauptgebäude',
        '6': 'Versammlungsplatz', '7': 'Statue', '8': 'Schmiede', '9': 'Kaserne', '10': 'Stall',
        '11': 'Werkstatt', '12': 'Markt', '13': 'Wall', '14': 'Versteck', '15': 'Adelshof',
        '16': 'Kirche', '17': 'Wachturm'
    };
    BUILDINGS.forEach(b => { NAME_BY_CODE[b.code] = b.name; });

    const Q_MINEN = ["0","1","0","1","2","5","5","0","1","2","0","1","5","5","0","1","2","0","1","2","0","1","2","0","1","2","0","1","2","0","1","2","12","12","12","12","12","5","5","5","0","1","4","4","2","0","1","5","5","4","2","0","1","4","2","0","1","3","4","2","0","1","3","4","4","2","0","1","4","2","0","1","3","4","2","0","1","3","4","2","0","1","3","4","2","0","1","4","2","0","1","3","4","4","2","0","1","3","4","2","0","1","3","4","4","2","0","1","3","4","2","0","1","3","4","4","2","0","1","3","4","2","0","1","3","4","4","2","0","1","3","4","2","0","1","0","1","2","2","2","2"];
    const Q_BALANCED = ["5","4","3","6","0","1","2","7","0","1","2","0","1","2","0","1","2","5","5","4","12","9","9","9","0","1","4","2","0","1","4","0","1","2","0","1","2","5","0","4","1","3","3","14","14","14","14","0","1","2","4","3","3","0","1","2","5","12","12","12","12","8","0","1","2","4","5","3","3","0","1","2","4","4","5","3","4","0","1","0","1","2","2","4","0","1","2","5","3","4","0","1","2","4","0","1","2","5","5","8","8","8","8","9","9","10","10","10","3","4","0","1","2","12","5","8","8","4","0","1","2","5","5","8","8","4","0","1","2","8","11","11","11","4","3","3","0","1","2","2","4","3","3","5","5","3","12","9","9","9","9","10","10","12","12","12","12","0","1","2","4","4","3","1","12","0","12","1","12","0","12","5","5","2","2","3","8","4","1","8","0","5","5","8","3","2","8","4","9","10","4","8","5","1","8","0","8","1","8","0","8","2","3","8","4","15","4","1","3","0","2","3","9","10","10","9","9","10","9","10","10","9","10","4","1","0","2","2","4","4","2","2","9","10","9","10","9","10","9","10","9","9","3","3","3","3","10","9","10","9","10","9","10","9","11","11"];

    const FUZZ_MIN_INDEX = 15;
    const DEFAULT_FUZZ = 4;
    const MAX_FUZZ = 10;
    const ZUFALLSSTART_TPL = 1;
    const BUILD_TEMPLATE_COUNT = 10;
    const WALL_ONLY_TEMPLATE_SLOT = 10;
    const Q_WALL_ONLY_20 = new Array(20).fill('13');
    const MAX_HIDE_LEVEL = 10;
    const MAX_MARKET_LEVEL = 25;
    const BOT_COOLDOWN_MS = 20 * 60 * 1000;
    const BOT_VERIFY_INTERVAL_MS = 90 * 1000;
    const MAIN_HTML_CACHE_MS = 90000; // länger cachen → weniger Main-Requests
    const STEALTH_POLL_MULT = 1.0;      // Hintergrund-Polls skalieren damit (× slowFactor / Tab / Panel)

    const UNIT_ALIASES = {
        spear: 'spear', speer: 'spear', speerträger: 'spear', speertraeger: 'spear',
        sword: 'sword', schwert: 'sword', schwertkämpfer: 'sword', schwertkaempfer: 'sword',
        axe: 'axe', axt: 'axe', axtkaempfer: 'axe', axtkampfer: 'axe', axtkämpfer: 'axe',
        archer: 'archer', bogen: 'archer', bogenschütze: 'archer', bogenschuetze: 'archer',
        spy: 'spy', späher: 'spy', spaeher: 'spy',
        light: 'light', lk: 'light', lc: 'light', leichte: 'light', leichtekavallerie: 'light',
        marcher: 'marcher', berittener: 'marcher', bb: 'marcher',
        heavy: 'heavy', sk: 'heavy', schwere: 'heavy', schwerkavallerie: 'heavy',
        ram: 'ram', ramm: 'ram', rammbock: 'ram',
        catapult: 'catapult', katapult: 'catapult',
        knight: 'knight', paladin: 'knight',
        snob: 'snob', adel: 'snob', adelsgeschlecht: 'snob',
        militia: 'militia', miliz: 'militia'
    };

    const RECRUIT_GRID_COLS = [
        ['spear', 'sword', 'axe'],
        ['spy', 'light', 'heavy'],
        ['ram', 'catapult']
    ];
    const SMART_RECRUIT_BUILDINGS = ['barracks', 'stable', 'garage'];
    const SMART_RECRUIT_MIN_GAP_MS = 10 * 60 * 1000;
    const RECRUIT_UNIT_LABELS = {
        spear: 'Speer', sword: 'Schwert', axe: 'Axt',
        spy: 'Späher', light: 'LKav', heavy: 'SKav',
        ram: 'Ramm', catapult: 'Kata', snob: 'AG', knight: 'Pala', militia: 'Miliz'
    };
    // Volle, korrekte Einheiten-Bezeichnungen (Fallback: Kürzel bzw. englischer Key).
    const UNIT_NAMES = {
        spear: 'Speerträger', sword: 'Schwertkämpfer', axe: 'Axtkämpfer', archer: 'Bogenschütze',
        spy: 'Späher', light: 'Leichte Kavallerie', marcher: 'Berittener Bogenschütze',
        heavy: 'Schwere Kavallerie', ram: 'Rammbock', catapult: 'Katapult',
        knight: 'Paladin', snob: 'Adelsgeschlecht', militia: 'Miliz'
    };

    // Feste Werte (weltunabhängige Standardwelt): attack, defense, speed (Min/Feld), pop + Baukosten.
    const UNIT_COMBAT = {
        spear:    { attack: 10,  defense: 15,  speed: 18, pop: 1,   wood: 50,    stone: 30,    iron: 10 },
        sword:    { attack: 25,  defense: 50,  speed: 22, pop: 1,   wood: 30,    stone: 30,    iron: 70 },
        axe:      { attack: 40,  defense: 10,  speed: 18, pop: 1,   wood: 60,    stone: 30,    iron: 40 },
        archer:   { attack: 15,  defense: 50,  speed: 18, pop: 1,   wood: 100,   stone: 30,    iron: 60 },
        spy:      { attack: 0,   defense: 2,   speed: 9,  pop: 2,   wood: 50,    stone: 50,    iron: 20 },
        light:    { attack: 130, defense: 30,  speed: 10, pop: 4,   wood: 125,   stone: 100,   iron: 250 },
        marcher:  { attack: 120, defense: 40,  speed: 10, pop: 5,   wood: 250,   stone: 100,   iron: 150 },
        heavy:    { attack: 150, defense: 200, speed: 11, pop: 6,   wood: 200,   stone: 150,   iron: 600 },
        ram:      { attack: 2,   defense: 20,  speed: 30, pop: 5,   wood: 300,   stone: 200,   iron: 200 },
        catapult: { attack: 100, defense: 100, speed: 30, pop: 8,   wood: 320,   stone: 400,   iron: 100 },
        knight:   { attack: 150, defense: 250, speed: 10, pop: 10,  wood: 20,    stone: 20,    iron: 40 },
        snob:     { attack: 30,  defense: 100, speed: 35, pop: 100, wood: 40000, stone: 50000, iron: 50000 }
    };

    // Eingehende Angriffe: Erkennung + Umbenennung nur über diese Einheiten (Min/Feld, Anzeigename).
    const ATTACK_RENAME_UNITS = {
        snob:  { speed: 35, label: 'Adelsgeschlecht' },
        ram:   { speed: 30, label: 'Ram' },
        axe:   { speed: 18, label: 'Axt' },
        heavy: { speed: 11, label: 'SKav' },
        light: { speed: 10, label: 'LKav' },
        spy:   { speed: 9,  label: 'Spy' }
    };

    function getAttackRenameLabel(unit) {
        const u = ATTACK_RENAME_UNITS[unit];
        return u ? u.label : (RECRUIT_UNIT_LABELS[unit] || unit);
    }

    function attackRenameSpeed(unit) {
        const u = ATTACK_RENAME_UNITS[unit];
        return u ? u.speed : 0;
    }

    function expectedAttackRenameName(entry) {
        if (!entry || !entry.unit || !ATTACK_RENAME_UNITS[entry.unit]) return '';
        return getAttackRenameLabel(entry.unit) + (entry.origin ? ' ' + entry.origin : '');
    }

    function villageIdForCoord(coord) {
        const c = mapNormCoord(coord);
        if (!c) return null;
        const hit = readRegistry().find(t =>
            t.world === world && String(t.playerId) === String(gd.player.id) &&
            mapNormCoord(t.coord) === c
        );
        return hit ? hit.villageId : null;
    }

    function makeVillageKeys(vid) {
        const v = String(vid || villageId);
        return {
            queue: (tpl) => 'fmh.fetch.build.pinnedQueue.' + world + '.' + v + '.' + tpl,
            selectedTemplate: 'fmh.fetch.build.selectedTemplate.' + world + '.' + v,
            strategy: 'fmh.fetch.build.strategy.' + world + '.' + v,
            fuzz: 'fmh.fetch.build.fuzzFactor.' + world + '.' + v,
            delay: 'fmh.fetch.build.delayMs.' + world + '.' + v,
            initDone: 'fmh.fetch.build.initDone.' + world + '.' + v,
            recruitGoal: 'fmh.fetch.recruitGoal.' + world + '.' + v,
            recruitTickPlan: 'fmh.fetch.recruitTick.' + world + '.' + v,
            recruitIntervalMin: 'fmh.fetch.recruitIntervalMin.' + world + '.' + v,
            recruitLastOrderAt: 'fmh.lite.recruitLastOrderAt.' + world + '.' + v,
            smartRecruitLastAt: 'fmh.lite.smartRecruit.lastAt.' + world + '.' + v,
            smartRecruitEnabled: 'fmh.lite.smartRecruit.enabled.' + world + '.' + v,
            mineSync: 'fmh.lite.mineSync.' + world + '.' + v,
            recruitRemain: 'fmh.fetch.recruitRemain.' + world + '.' + v,
            recruitPlan: 'fmh.fetch.recruitPlan.' + world + '.' + v,
            buildRun: 'fmh.fetch.buildRun.' + world + '.' + v,
            recruitRun: 'fmh.fetch.recruitRun.' + world + '.' + v,
            researchRun: 'fmh.lite.researchRun.' + world + '.' + v,
            researchUnit: 'fmh.lite.researchUnit.' + world + '.' + v,
            researchIntervalMin: 'fmh.lite.researchIntervalMin.' + world + '.' + v,
            backgroundNet: 'fmh.lite.backgroundNet.' + world + '.' + v,
            buildWaitUntilStore: 'fmh.lite.buildWaitUntil.' + world + '.' + v,
            buildIntervalSec: 'fmh.lite.buildIntervalSec.' + world + '.' + gd.player.id,
            pendingBuildWait: 'fmh.lite.pendingBuildWait.' + world + '.' + v,
            logHistory: 'fmh.fetch.logHistory.' + world + '.' + v,
            migrated: 'fmh.fetch.build.migrated.' + world + '.' + v,
            queueState: 'fmh.fetch.build.queueState.' + world + '.' + v,
            villageGroups: vv => 'fmh.lite.villageGroups.' + world + '.' + (vv || v),
            villageGroup: 'fmh.fetch.villageGroup.' + world + '.' + v,
            wallLevel: 'fmh.lite.wallLevel.' + world + '.' + v,
            worldLimits: 'fmh.fetch.worldLimits.' + world,
            worldBuildings: 'fmh.lite.worldBuildings.' + world,
            inactiveBuildings: 'fmh.lite.inactiveBuildings.' + world,
            botPausedUntil: 'fmh.fetch.botPausedUntil.' + world + '.' + gd.player.id,
            botLastSeenTs: 'fmh.fetch.botLastSeenTs.' + world + '.' + gd.player.id,
            botRemotePause: 'fmh.fetch.botRemotePause.' + world + '.' + gd.player.id,
            fetchMasterEnabled: 'fmh.fetch.ui.masterEnabled.' + world + '.' + gd.player.id,
            accountMultiVillage: 'fmh.lite.accountMultiVillage.' + world + '.' + gd.player.id,
            accountVillageList: 'fmh.lite.accountVillageList.' + world + '.' + gd.player.id,
            accountVillageListAt: 'fmh.lite.accountVillageListAt.' + world + '.' + gd.player.id,
            claimRewards: 'fmh.fetch.claimRewards.' + world + '.' + gd.player.id,
            lastClaimRewards: 'fmh.fetch.lastClaimRewards.' + world + '.' + gd.player.id,
            accountQueue: (tpl) => 'fmh.lite.accountQueue.' + world + '.' + gd.player.id + '.' + tpl,
            accountSelectedTemplate: 'fmh.lite.accountTemplate.' + world + '.' + gd.player.id,
            accountStrategy: 'fmh.lite.accountStrategy.' + world + '.' + gd.player.id,
            accountFuzz: 'fmh.lite.accountFuzz.' + world + '.' + gd.player.id,
            mainBuildingCollapsed: 'fmh.lite.mainBuildingCollapsed.' + gd.player.id,
            accountInitDone: 'fmh.lite.accountInitDone.' + world + '.' + gd.player.id,
            accountBuildRun: 'fmh.lite.accountBuildRun.' + world + '.' + gd.player.id,
            accountRecruitRun: 'fmh.lite.accountRecruitRun.' + world + '.' + gd.player.id,
            ovMasterGroup: 'fmh.lite.ovMasterGroup.' + world + '.' + gd.player.id,
            unitInfo: 'fmh.lite.unitInfo.' + world,
            panelPos: 'fmh.lite.panelPos.' + gd.player.id,
            worldConfig: 'fmh.lite.worldConfig.' + world,
            incProcessed: 'fmh.lite.incProcessed.' + world,
            renameAttacks: 'fmh.lite.renameAttacks.' + world + '.' + gd.player.id,
            hubSort: 'fmh.lite.hubSort.' + gd.player.id
        };
    }
    let keys = makeVillageKeys(villageId);

    const ACCOUNT_VILLAGE_LIST_TTL_MS = 45 * 60 * 1000;
    const QUEST_TICK_MS = 28000;
    const QUEST_FAST_WATCH_MS = 14000;
    const QUEST_MIN_SUCCESS_MS = 15000;
    const QUEST_PROBE_MS = 20000;
    let questRewardBusy = false;
    let questRewardsLastProbe = 0;

    // ── Zentrale (browser-intern, über alle Tabs/Accounts geteilt) ────────────
    const TAB_ID = 'tab_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    const HUB_TAB_PREFIX = 'fmh.lite.hub.tab.';
    const HUB_COMMANDS = 'fmh.lite.hub.commands';
    const HUB_SUBTAB_KEY = 'fmh.lite.hub.subtab';
    const HUB_SUBTABS = ['villages', 'webhooks', 'commands', 'map'];
    const PANEL_DOM_VERSION = 4;
    const HUB_LOG = 'fmh.lite.hub.log';
    const HUB_UNITS_LOCK_KEY = 'fmh.lite.hubUnitsLock';
    const HUB_UNITS_REFRESH_BROADCAST = 'fmh.lite.hubUnitsRefreshAt';
    const HUB_UNITS_STORE_PREFIX = 'fmh.lite.hubUnits.';
    const HUB_INC_MAP = 'fmh.lite.hubIncMap';
    const HUB_BATCH_COMMANDS = 'fmh.lite.hub.batchCommands';
    const HUB_BATCH_BUSY = 'fmh.lite.hub.batchBusy';
    const HUB_BATCH_LOCK_KEY = 'fmh.lite.hubBatchLock';
    const HUB_DISABLE_MAP = 'fmh.lite.hub.disableMap';
    const HUB_DISABLE_INCOMINGS = 'fmh.lite.hub.disableIncomings';
    const HUB_DISABLE_BATCH = 'fmh.lite.hub.disableBatch';
    const HEARTBEAT_MS = 12000;
    const HEARTBEAT_IDLE_MS = 48000;
    const TAB_STALE_MS = 35000;
    const EXPORT_WAKE_KEY = 'fmh.lite.exportWakeUntil';
    const EXPORT_WAKE_MS = 120000;
    const EXPORT_TAB_MAX_AGE_MS = 600000;
    const DEFAULT_GROUPS = [
        { id: 'off', label: 'Off' },
        { id: 'deff', label: 'Deff' },
        { id: 'wallpush', label: 'Wallpush' },
    ];
    // Custom-Gruppen browserweit (alle Tabs, Accounts, Welten) – nicht pro Account.
    const CUSTOM_GROUPS_GLOBAL = 'fmh.lite.customGroups.global';
    const CUSTOM_GROUPS_SYNC = 'fmh.lite.customGroups.syncAt';
    const CUSTOM_GROUPS_MIGRATED = 'fmh.lite.customGroups.global.migrated';
    let lastCustomGroupsSyncAt = 0;
    const DEFAULT_RECRUIT_INTERVAL_MIN = 60;
    const DEFAULT_RESEARCH_INTERVAL_MIN = 45;
    const RESEARCH_UNITS = ['axe', 'spy', 'light', 'heavy', 'ram', 'catapult', 'archer', 'marcher'];
    const DEFAULT_RECRUIT_TEMPLATES = [
        {
            id: 'def',
            label: 'Def',
            goal: { spear: 10000, sword: 10000, spy: 200, ram: 10, catapult: 100 },
            tick: { spear: 5, sword: 5 },
            intervalMin: DEFAULT_RECRUIT_INTERVAL_MIN
        },
        {
            id: 'off',
            label: 'Off',
            goal: { axe: 6500, spy: 50, light: 3000, ram: 250, catapult: 52 },
            tick: { axe: 10, light: 5, ram: 1 },
            intervalMin: DEFAULT_RECRUIT_INTERVAL_MIN
        }
    ];
    const RECRUIT_TEMPLATES_GLOBAL = 'fmh.lite.recruitTemplates.global';
    const RECRUIT_TEMPLATES_SYNC = 'fmh.lite.recruitTemplates.syncAt';
    const RECRUIT_TEMPLATES_SELECTED = 'fmh.lite.recruitTemplates.selected';
    let lastRecruitTemplatesSyncAt = 0;
    const PANEL_LAYOUT_KEY = 'fmh.lite.panelLayout';
    const PANEL_VISIBLE_KEY = 'fmh.lite.panelVisible';
    const PANEL_TAB_KEY = 'fmh.lite.panelTab';
    const PANEL_MIN_W = 280;
    const PANEL_MIN_H = 220;
    const ACCOUNT_KEY = world + ':' + gd.player.id;
    const processedCmds = new Set();
    const processedBatchCmds = new Set();

    // Einheiten-Anzeige in der Zentrale: defensiv / offensiv
    const HUB_UNITS_DEF = ['spear', 'sword', 'spy', 'heavy'];
    const HUB_UNITS_OFF = ['axe', 'light', 'ram', 'catapult'];
    let homeUnitsCache = null;
    let homeUnitsAt = 0;
    let hubUnitsFetchInFlight = false;
    let lastHubUnitsNetworkAt = 0;
    let registryCache = null;
    let registryCacheAt = 0;
    const ownCmdProbeMem = {};
    const incVerifyMem = {};
    let passiveUnitsSnapTimer = null;
    let unitStatsCache = null;

    let buildTimer = null;
    let accountOrchestratorTimer = null;
    let accountOrchestratorVidIndex = 0;
    let accountOrchestratorBusy = false;
    let buildWaitUntil = 0;
    let buildQueueWakeAt = 0;
    let lastPendingBuildProbeAt = 0;
    const PENDING_BUILD_PROBE_MS = 20000;
    const BUILD_QUEUE_WAKE_PAD_MS = 2000;
    const BUILD_RESOURCE_WAIT_CAP_MS = 5 * 60 * 1000;
    const ORCHESTRATOR_VILLAGES_PER_TICK = 3;
    let buildQueueWakeRelevant = false;
    let lastBuildQueue = [];
    let buildQueueViewAt = 0;
    let overviewBuild = [];
    let overviewRecruit = [];
    let overviewTickTimer = null;
    let overviewDataTimer = null;
    let recruitTimer = null;
    let smartRecruitWakeTimer = null;
    let smartRecruitInFlight = false;
    let wasSmartSleepMode = false;
    let researchTimer = null;
    let cachedMainHtml = null;
    let cachedMainHtmlAt = 0;
    let botProtectionMarkedThisLoad = false;
    let ownIpCache = '';
    let ownIpAt = 0;
    let hubLiveTimer = null;
    let hubUnitsPollTimer = null;
    let uiPollTimer = null;
    let lastIncCounter = 0;
    let lastRegistrySnapshot = '';
    let lastRegistryWriteAt = 0;
    let heartbeatTimer = null;
    let botWatchDebounceTimer = null;
    let passiveMoDebounceTimer = null;

    // ── Helpers ─────────────────────────────────────────────────────────────

    function sleep(ms) {
        return new Promise(r => setTimeout(r, ms));
    }

    // ── Menschenähnliches Timing & Slow-Mode ──────────────────────────────────
    // Hintergrund: Uniforme Zufallszahlen (Math.random-Bereiche) bilden ein klares
    // Rechteck-Muster und sind als Bot leicht erkennbar. Menschen folgen eher einer
    // Log-Normal-Verteilung: viele Aktionen im typischen Bereich + seltene lange
    // Pausen ("Long Tail"). Zusätzlich: nachts langsamer, gelegentliche Pausen,
    // und ein globaler Request-Gate, der Bursts (mehrere Requests gleichzeitig)
    // in einen ruhigen, gleichmäßig verteilten Strom verwandelt.
    const SLOW_START_HOUR = 22;          // ab 22:00 …
    const SLOW_END_HOUR = 10;            // … bis 10:00 langsamer
    const ACTIVE_WINDOW_MS = 12 * 60 * 1000; // "aktive Nutzung" = Interaktion < 12 min her
    let lastUserInteraction = 0;
    function markUserActive() { lastUserInteraction = Date.now(); }
    function isUserEngaged() { return Date.now() - lastUserInteraction < ACTIVE_WINDOW_MS; }
    function isBotWorkActive() {
        if (!isFetchMasterEnabled()) return false;
        if (isAccountMultiVillageMode()) {
            return listAccountVillageIdsSync().some(vid => villageBotRunsEnabled(vid));
        }
        return isBuildRunEnabled() || isRecruitRunEnabled() || isResearchRunEnabled();
    }

    /** Hintergrund: Mail-/Angriffs-Polling & Discord (Standard: AUS). Quests & Botschutz-Probe separat. */
    function allowsBackgroundNetwork() {
        return !!GM_getValue(keys.backgroundNet, false);
    }

    function setBackgroundNetworkEnabled(on) {
        GM_setValue(keys.backgroundNet, !!on);
        syncSmartSleepState();
    }

    /** Smart Sleep: kein Mail/Angriffs-Hintergrund; Bau/Rekrut/Forsch-Timer + Quests (eigene Checkbox) laufen weiter. */
    function isSmartSleepMode() {
        return isFetchMasterEnabled() && !allowsBackgroundNetwork();
    }

    function hasScheduledBotWork() {
        if (isAccountMultiVillageMode()) {
            return listAccountVillageIdsSync().some(vid => hasScheduledBotWorkForVillage(vid));
        }
        return (isBuildRunEnabled() && getQueue().length > 0) ||
            isRecruitRunEnabled() ||
            (isResearchRunEnabled() && !!getResearchTargetUnit());
    }

    function loadBuildWaitUntilFromStore() {
        buildWaitUntil = parseInt(GM_getValue(keys.buildWaitUntilStore, '0'), 10) || 0;
        const cap = Date.now() + BUILD_RESOURCE_WAIT_CAP_MS;
        if (buildWaitUntil > cap) buildWaitUntil = cap;
        if (buildWaitUntil > 0 && buildWaitUntil <= Date.now()) {
            buildWaitUntil = 0;
            GM_deleteValue(keys.buildWaitUntilStore);
            clearPendingBuildWait();
        }
    }

    function persistBuildWaitUntil() {
        if (buildWaitUntil > Date.now()) GM_setValue(keys.buildWaitUntilStore, String(buildWaitUntil));
        else {
            GM_deleteValue(keys.buildWaitUntilStore);
            clearPendingBuildWait();
        }
    }

    function loadPendingBuildWait() {
        try {
            const p = JSON.parse(GM_getValue(keys.pendingBuildWait, 'null'));
            return p && p.name ? p : null;
        } catch (_) {
            return null;
        }
    }

    function savePendingBuildWait(next, bmainData, res) {
        if (!next || !next.name) return;
        const costs = buildCostsFromBdata(bmainData && bmainData[next.name]);
        GM_setValue(keys.pendingBuildWait, JSON.stringify({
            name: next.name,
            label: next.label || next.name,
            targetLevel: next.targetLevel || 0,
            code: next.code || '',
            queueIndex: next.queueIndex != null ? next.queueIndex : next.index,
            costs: costs || null,
            storageMax: res && res.storageMax ? res.storageMax : 0,
            savedAt: Date.now()
        }));
    }

    function clearPendingBuildWait() {
        try { GM_deleteValue(keys.pendingBuildWait); } catch (_) { /* */ }
    }

    function formatBuildCosts(costs) {
        if (!costs) return '?';
        return costs.wood + ' H / ' + costs.stone + ' L / ' + costs.iron + ' E';
    }

    function buildCostsFromBdata(bdata) {
        if (!bdata) return null;
        const cheap = bdata.cheap === true || bdata.cheap === 1 || bdata.cheap === '1';
        const pick = (a, b) => {
            const v = parseInt(cheap ? (a != null ? a : b) : b, 10);
            return isNaN(v) ? 0 : Math.max(0, v);
        };
        const costs = {
            wood: pick(bdata.wood_cheap, bdata.wood),
            stone: pick(bdata.stone_cheap, bdata.stone),
            iron: pick(bdata.iron_cheap, bdata.iron)
        };
        if (!costs.wood && !costs.stone && !costs.iron) return null;
        return costs;
    }

    function resourcesAffordCosts(res, costs) {
        if (!res || !costs) return false;
        return res.wood >= costs.wood && res.stone >= costs.stone && res.iron >= costs.iron;
    }

    function costsExceedStorage(costs, storageMax) {
        if (!costs || !storageMax || storageMax <= 0) return false;
        return costs.wood > storageMax || costs.stone > storageMax || costs.iron > storageMax;
    }

    function evaluateBuildResourceWait(next, bmainData, res) {
        const bdata = bmainData && next && bmainData[next.name];
        const costs = buildCostsFromBdata(bdata);
        if (costs && res && resourcesAffordCosts(res, costs)) {
            return { wait: false, costs: costs };
        }
        const fc = buildingResourceWait(bdata);
        if (fc.wait) return Object.assign({ costs: costs }, fc);
        if (bdata && typeof bdata.error === 'string' && /rohstoff/i.test(bdata.error)) {
            return { wait: true, when: 0, costs: costs };
        }
        return { wait: false, costs: costs };
    }

    function getBuildIntervalSec() {
        const el = document.getElementById('fmh-lite-build-interval');
        const raw = el ? el.value : GM_getValue(keys.buildIntervalSec, '10');
        return Math.max(5, parseInt(raw, 10) || 10);
    }

    function persistBuildIntervalSec() {
        const el = document.getElementById('fmh-lite-build-interval');
        if (el) GM_setValue(keys.buildIntervalSec, String(getBuildIntervalSec()));
    }

    function pendingBuildMatches(next) {
        if (!next) return false;
        const pending = loadPendingBuildWait();
        if (!pending) return false;
        return pending.name === next.name && (pending.targetLevel || 0) === (next.targetLevel || 0);
    }

    function clearStaleBuildWait(next) {
        if (pendingBuildMatches(next)) return;
        buildWaitUntil = 0;
        persistBuildWaitUntil();
    }

    function updateBuildQueueWakeAt(html, slotsFull) {
        buildQueueWakeRelevant = !!slotsFull;
        buildQueueWakeAt = slotsFull ? parseBuildQueueEarliestFinishMs(html) : 0;
    }

    function computeBuildLoopWaitMs() {
        const now = Date.now();
        const baseSec = getBuildIntervalSec();
        const waits = [];
        if (buildWaitUntil > now) {
            waits.push(Math.max(5000, Math.min(buildWaitUntil - now, PENDING_BUILD_PROBE_MS)));
        }
        if (buildQueueWakeRelevant && buildQueueWakeAt > now) {
            waits.push(Math.max(2500, buildQueueWakeAt - now + BUILD_QUEUE_WAKE_PAD_MS));
        }
        if (waits.length) return Math.min.apply(null, waits);
        return humanDelayMs(baseSec * 1000, { sigma: 0.28, min: baseSec * 600, max: baseSec * 1400 });
    }

    async function probePendingBuildAffordable() {
        if (buildWaitUntil <= Date.now()) return false;
        if (Date.now() - lastPendingBuildProbeAt < PENDING_BUILD_PROBE_MS) return false;
        lastPendingBuildProbeAt = Date.now();
        const pending = loadPendingBuildWait();
        if (!pending || !pending.costs) {
            buildWaitUntil = 0;
            persistBuildWaitUntil();
            return false;
        }
        let html;
        try {
            html = await fetchMainHtmlCached(true);
        } catch (_) {
            return false;
        }
        const res = parseResourcesFromMainHtml(html, gd.village);
        const qCount = parseBuildQueueCount(html);
        updateBuildQueueWakeAt(html, qCount >= premiumSlots);
        if (!resourcesAffordCosts(res, pending.costs)) return false;
        buildWaitUntil = 0;
        persistBuildWaitUntil();
        clearPendingBuildWait();
        log((pending.label || pending.name) + ' ' + (pending.targetLevel || '?') +
            ': Rohstoffe im Speicher (' + formatBuildCosts(pending.costs) + ') – baue', 'try', 'build');
        return true;
    }

    function stopQuestRoutine() {
        if (window.__fmhLiteQuestRoutine) {
            clearTimeout(window.__fmhLiteQuestRoutine);
            window.__fmhLiteQuestRoutine = null;
        }
        if (window.__fmhLiteQuestWatch) {
            clearTimeout(window.__fmhLiteQuestWatch);
            window.__fmhLiteQuestWatch = null;
        }
    }

    function stopWebhookBackgroundJobs() {
        if (window.__fmhPoll_sec) { clearTimeout(window.__fmhPoll_sec); window.__fmhPoll_sec = null; }
        if (window.__fmhLiteMailPoll) { clearInterval(window.__fmhLiteMailPoll); window.__fmhLiteMailPoll = null; }
    }

    function stopBotProtectionProbe() {
        if (botProbeTimer) { clearTimeout(botProbeTimer); botProbeTimer = null; }
    }

    function stopBackgroundNetwork() {
        stopWebhookBackgroundJobs();
    }

    function syncQuestRoutine() {
        stopQuestRoutine();
        if (!isFetchMasterEnabled() || !isClaimRewardsEnabled()) return;
        watchRewardCount();
        startQuestRoutine();
    }

    /** Angriffs-Polling (nicht Karte – die hat eigene Hub-Toggles). */
    function needsIncomingBackgroundPoll() {
        return isWebhookIncEnabled() || isRenameAttacksEnabled() || isHubIncomingsEnabled();
    }

    function startMailWebhookPoll() {
        if (!isWebhookMailEnabled() || window.__fmhLiteMailPoll) return;
        setTimeout(() => {
            if (isWebhookMailEnabled() && canSecurityPoll()) processMail().catch(() => { /* */ });
        }, 20000 + tabStaggerMs(60000));
        window.__fmhLiteMailPoll = setInterval(() => {
            if (isWebhookMailEnabled() && canSecurityPoll()) processMail().catch(() => { /* */ });
        }, pollIntervalMs(600000));
    }

    function startWebhookBackgroundJobs() {
        if (needsIncomingBackgroundPoll()) {
            scheduleSecurityPoll();
            if (!window.__fmhIncWatch) watchIncomingsCounter();
        }
        if (isWebhookMailEnabled()) {
            watchMailIcon();
            startMailWebhookPoll();
        }
    }

    function syncWebhookBackgroundJobs() {
        stopWebhookBackgroundJobs();
        if (!isFetchMasterEnabled() || !allowsBackgroundNetwork()) return;
        startWebhookBackgroundJobs();
    }

    function syncBotProtectionServices() {
        if (!isFetchMasterEnabled()) {
            stopBotProtectionProbe();
            return;
        }
        startBotProtectionProbe();
    }

    function startBackgroundNetworkIfAllowed() {
        if (!isFetchMasterEnabled() || !allowsBackgroundNetwork()) return;
        startWebhookBackgroundJobs();
        getWorldConfig().catch(() => { /* */ });
        fetchWorldActiveBuildings().catch(() => { /* */ });
    }

    function syncSmartSleepState() {
        if (!isFetchMasterEnabled()) {
            pauseTimers();
            stopBackgroundNetwork();
            stopBotProtectionProbe();
            stopQuestRoutine();
            return;
        }
        syncBotProtectionServices();
        syncQuestRoutine();
        if (isSmartSleepMode()) {
            stopBackgroundNetwork();
            if (!hasScheduledBotWork()) pauseTimers();
            else resumeIfEnabled();
        } else {
            startBackgroundNetworkIfAllowed();
            resumeIfEnabled();
        }
    }

    function isNightWindow() {
        const h = new Date().getHours();
        return SLOW_START_HOUR > SLOW_END_HOUR
            ? (h >= SLOW_START_HOUR || h < SLOW_END_HOUR)
            : (h >= SLOW_START_HOUR && h < SLOW_END_HOUR);
    }
    // Slow-Mode greift nachts – außer die Erweiterung wird gerade aktiv genutzt.
    function isSlowMode() {
        if (!isNightWindow()) return false;
        if (Date.now() - lastUserInteraction < ACTIVE_WINDOW_MS) return false;
        return true;
    }
    function slowFactor() { return isSlowMode() ? 3.5 : 1; }

    // ── Stealth: weniger Hintergrund-Requests, natürlicheres Verhalten ────────
    function isTabHidden() {
        return document.hidden || document.visibilityState === 'hidden';
    }
    let hubSubtabApplying = false;

    function panelTabStorageKey() {
        return PANEL_TAB_KEY;
    }

    function getStoredPanelTab() {
        let v = GM_getValue(PANEL_TAB_KEY, null);
        if (v != null && v !== '') return String(v);
        const legacy = GM_getValue(PANEL_TAB_KEY + '.' + gd.player.id, null);
        if (legacy != null && legacy !== '') {
            GM_setValue(PANEL_TAB_KEY, legacy);
            return String(legacy);
        }
        return 'overview';
    }

    function setStoredPanelTab(id) {
        GM_setValue(PANEL_TAB_KEY, id);
    }

    function isPanelOpen() {
        const p = document.getElementById('fmh-lite-panel');
        return !!(p && !p.hasAttribute('data-hidden'));
    }
    function isPaneActive(name) {
        const pane = document.querySelector('#fmh-lite-panel .fmhl-pane[data-pane="' + name + '"]');
        return !!(pane && pane.classList.contains('active'));
    }
    function isHubSubpaneActive(name) {
        const hubPane = document.querySelector('#fmh-lite-panel .fmhl-pane[data-pane="hub"]');
        if (!hubPane) return false;
        const pane = hubPane.querySelector('.fmhl-subpane[data-subpane="' + name + '"]');
        return !!(pane && pane.classList.contains('active'));
    }

    function showHubSubtab(target, opts) {
        opts = opts || {};
        try {
            if (HUB_SUBTABS.indexOf(target) < 0) target = 'villages';
            const hubPane = document.querySelector('#fmh-lite-panel .fmhl-pane[data-pane="hub"]');
            if (!hubPane) return;
            hubPane.querySelectorAll('.fmhl-subtab').forEach(b =>
                b.classList.toggle('active', b.getAttribute('data-subtab') === target));
            const subHost = hubPane.querySelector('.fmhl-hub-subpanes');
            const panes = subHost
                ? subHost.querySelectorAll('.fmhl-subpane')
                : hubPane.querySelectorAll('.fmhl-subpane');
            panes.forEach(p => p.classList.toggle('active', p.getAttribute('data-subpane') === target));
            if (!opts.fromSync) {
                try { GM_setValue(HUB_SUBTAB_KEY, target); } catch (_) { /* */ }
            }
            if (target === 'webhooks') {
                loadWebhookSettingsToDom();
                return;
            }
            if (target === 'map') {
                if (!isHubMapEnabled()) {
                    renderMapDisabledHint();
                    stopMapIncPoll();
                    return;
                }
                requestAnimationFrame(() => {
                    try {
                        invalidateMapVillagesCache();
                        writeOwnRegistry();
                        syncHubIncMap(loadIncProcessed());
                        renderMapLive(true);
                        startMapIncPoll();
                        fetchWorldActiveBuildings().then(() => scheduleMapLiveRender(600, true)).catch(() => { /* */ });
                    } catch (err) {
                        console.warn('[FMH] Karte:', err);
                    }
                });
                return;
            }
            stopMapIncPoll();
            if (isHubInUse()) renderHub();
        } catch (err) {
            console.warn('[FMH] Hub-Subtab:', err);
        }
    }

    function panelNeedsRebuild() {
        const p = document.getElementById('fmh-lite-panel');
        if (!p) return false;
        if (parseInt(p.getAttribute('data-dom-version') || '0', 10) < PANEL_DOM_VERSION) return true;
        return !p.querySelector('.fmhl-hub-subpanes .fmhl-subpane[data-subpane="webhooks"]');
    }

    function bindHubPanelUi(panel) {
        const hubPane = panel && panel.querySelector('.fmhl-pane[data-pane="hub"]');
        if (!hubPane) return;

        hubPane.addEventListener('click', e => {
            const subBtn = e.target.closest('.fmhl-subtab');
            if (subBtn && hubPane.contains(subBtn)) {
                e.preventDefault();
                showHubSubtab(subBtn.getAttribute('data-subtab'));
            }
        });

        const bindHubFeat = (id, readFn, writeFn, label) => {
            const btn = hubPane.querySelector('#' + id);
            if (!btn) return;
            btn.addEventListener('click', () => {
                const next = !readFn();
                writeFn(next);
                updateHubToggleButtons();
                hubLog(label + ': ' + (next ? 'AN' : 'AUS'));
                panelSettingOk(label + ': ' + (next ? 'AN' : 'AUS') + '.');
                if (id === 'fmh-lite-hub-toggle-map' && !next) {
                    stopMapIncPoll();
                    renderMapDisabledHint();
                }
            });
        };
        bindHubFeat('fmh-lite-hub-toggle-map', isHubMapEnabled, setHubMapEnabled, 'Karte');
        bindHubFeat('fmh-lite-hub-toggle-inc', isHubIncomingsEnabled, setHubIncomingsEnabled, 'Incomings');
        updateHubToggleButtons();

        const hubMasterGroup = hubPane.querySelector('#fmh-lite-hub-master-group');
        if (hubMasterGroup) {
            hubMasterGroup.value = getOverviewMasterGroup();
            hubMasterGroup.addEventListener('change', e => {
                GM_setValue(keys.ovMasterGroup, e.target.value);
                syncHubMasterControls();
                panelSettingOk('Ziel: „' + exportScopeLabel(e.target.value) + '“.');
            });
        }
        bindToggleSwitch('fmh-lite-hub-master-build', () => {
            const gid = (hubPane.querySelector('#fmh-lite-hub-master-group') || {}).value || 'alle_accounts';
            return isGroupBuildEnabled(gid);
        }, on => {
            const gid = (hubPane.querySelector('#fmh-lite-hub-master-group') || {}).value || 'alle_accounts';
            if (setGroupBuildEnabled(gid, on)) {
                panelSettingOk('Bau ' + (on ? 'AN' : 'AUS') + ' → „' + exportScopeLabel(gid) + '“.');
                syncHubMasterControls();
                return true;
            }
            return false;
        });
        bindToggleSwitch('fmh-lite-hub-master-recruit', () => {
            const gid = (hubPane.querySelector('#fmh-lite-hub-master-group') || {}).value || 'alle_accounts';
            return isGroupRecruitEnabled(gid);
        }, on => {
            const gid = (hubPane.querySelector('#fmh-lite-hub-master-group') || {}).value || 'alle_accounts';
            if (setGroupRecruitEnabled(gid, on)) {
                panelSettingOk('Rekrut ' + (on ? 'AN' : 'AUS') + ' → „' + exportScopeLabel(gid) + '“.');
                syncHubMasterControls();
                return true;
            }
            return false;
        });
        syncHubMasterControls();

        const coordInp = hubPane.querySelector('#fmh-lite-hub-coord');
        if (coordInp) {
            const applyCoord = () => { if (isHubInUse()) renderHub(); };
            coordInp.addEventListener('input', applyCoord);
            coordInp.addEventListener('change', applyCoord);
        }
        const coordReset = hubPane.querySelector('#fmh-lite-hub-coord-reset');
        if (coordReset) {
            coordReset.addEventListener('click', () => {
                if (coordInp) coordInp.value = gd.village.coord || '';
                if (isHubInUse()) renderHub();
            });
        }

        const sortSel = hubPane.querySelector('#fmh-lite-hub-sort');
        if (sortSel) {
            sortSel.value = String(GM_getValue(keys.hubSort, 'auto'));
            sortSel.addEventListener('change', e => {
                GM_setValue(keys.hubSort, e.target.value);
                if (isHubInUse()) renderHub();
                panelSettingOk('Sortierung gespeichert.');
            });
        }

        const renameChk = hubPane.querySelector('#fmh-lite-rename-attacks');
        if (renameChk) {
            renameChk.checked = isRenameAttacksEnabled();
            renameChk.addEventListener('change', e => {
                setRenameAttacksEnabled(e.target.checked);
                panelSettingOk('Angriffe umbenennen: ' + (e.target.checked ? 'AN' : 'AUS') + '.');
            });
        }

        const incBtn = hubPane.querySelector('#fmh-lite-inc-check');
        if (incBtn) {
            incBtn.addEventListener('click', () => {
                log('Eingehende Angriffe werden geprüft…', 'try', 'hub');
                processIncomings(true).catch(err => log('Angriff-Check Fehler: ' + err.message, 'fail', 'hub'));
            });
        }

        const exportBtn = hubPane.querySelector('#fmh-lite-hub-export-btn');
        if (exportBtn) {
            exportBtn.addEventListener('click', () => {
                saveWebhookSettingsFromDom();
                const sel = hubPane.querySelector('#fmh-lite-hub-export-group');
                runGroupExportToClipboard(sel ? sel.value : '');
            });
        }
        const exportCoordsBtn = hubPane.querySelector('#fmh-lite-hub-export-coords-btn');
        if (exportCoordsBtn) {
            exportCoordsBtn.addEventListener('click', () => {
                saveWebhookSettingsFromDom();
                const sel = hubPane.querySelector('#fmh-lite-hub-export-group');
                copyGroupCoordsToClipboard(sel ? sel.value : '');
            });
        }

        const importCoordsBtn = hubPane.querySelector('#fmh-lite-hub-import-coords-btn');
        const importCoordsTa = hubPane.querySelector('#fmh-lite-hub-import-coords');
        const importStatusEl = hubPane.querySelector('#fmh-lite-hub-import-status');
        if (importCoordsBtn) {
            importCoordsBtn.addEventListener('click', async () => {
                const sel = hubPane.querySelector('#fmh-lite-hub-import-group');
                const gid = sel ? sel.value : '';
                const text = importCoordsTa ? importCoordsTa.value : '';
                if (importCoordsBtn.disabled) return;
                importCoordsBtn.disabled = true;
                if (importStatusEl) importStatusEl.textContent = 'Import läuft…';
                try {
                    const r = await importCoordsToGroup(gid, text);
                    if (importStatusEl) {
                        importStatusEl.textContent = r.msg || '';
                        importStatusEl.style.color = r.ok ? '#5a4326' : '#a33';
                    }
                    if (!r.ok && r.msg) alert(r.msg);
                } finally {
                    importCoordsBtn.disabled = false;
                }
            });
        }

        loadWebhookSettingsToDom();
        syncWebhookBotRepostToggleButton();
        const webhookSaveBtn = hubPane.querySelector('#fmh-lite-webhook-save');
        if (webhookSaveBtn) webhookSaveBtn.addEventListener('click', () => saveWebhookSettingsFromDom());
        ['bot', 'mail', 'inc'].forEach(ch => {
            const chk = hubPane.querySelector('#fmh-lite-webhook-' + ch + '-en');
            if (chk) chk.addEventListener('change', () => saveWebhookSettingsFromDom());
        });
        const botPingChk = hubPane.querySelector('#fmh-lite-webhook-bot-ping');
        if (botPingChk) botPingChk.addEventListener('change', () => saveWebhookSettingsFromDom());
        const bridgeExportBtn = hubPane.querySelector('#fmh-lite-bridge-export');
        if (bridgeExportBtn) bridgeExportBtn.addEventListener('click', () => exportSettingsToBridge(false));
        const bridgeImportBtn = hubPane.querySelector('#fmh-lite-bridge-import');
        if (bridgeImportBtn) bridgeImportBtn.addEventListener('click', () => importSettingsFromBridge(false, false));
        const bridgeImportForceBtn = hubPane.querySelector('#fmh-lite-bridge-import-force');
        if (bridgeImportForceBtn) {
            bridgeImportForceBtn.addEventListener('click', () => {
                if (!confirm('Alle Brücken-Werte in diesen TM-Eintrag importieren und vorhandene überschreiben?\n\nEmpfohlen nur für einen leeren/neuen Eintrag.')) return;
                importSettingsFromBridge(true, false);
            });
        }
        updateSettingsBridgeStatusDom();
        const webhookTest = (ch, label) => {
            saveWebhookSettingsFromDom();
            if (!isWebhookEnabled(ch)) {
                panelSettingErr(label + ': aktivieren und URL speichern.');
                return;
            }
            notifyWebhook({
                channel: ch,
                title: '✅ Webhook-Test (' + label + ')',
                text: 'Verbindung erfolgreich.',
                color: 3066993
            });
            log(label + '-Webhook-Test gesendet', 'ok', 'hub');
        };
        const testBotBtn = hubPane.querySelector('#fmh-lite-webhook-test-bot');
        if (testBotBtn) testBotBtn.addEventListener('click', () => webhookTest('bot', 'Botschutz'));
        const botResetBtn = hubPane.querySelector('#fmh-lite-webhook-bot-reset');
        if (botResetBtn) {
            botResetBtn.addEventListener('click', () => {
                saveWebhookSettingsFromDom();
                if (!confirm('Botschutz-Live-Nachricht in Discord zurücksetzen?\n\nDie gespeicherte Nachrichten-ID wird gelöscht und eine neue Übersicht im Kanal angelegt (falls Webhook aktiv).')) return;
                republishBotProtectDiscordContainer();
                panelSettingOk('Botschutz-Discord: neue Live-Nachricht wird angelegt…');
            });
        }
        const testMailBtn = hubPane.querySelector('#fmh-lite-webhook-test-mail');
        if (testMailBtn) testMailBtn.addEventListener('click', () => webhookTest('mail', 'Nachrichten'));
        const testIncBtn = hubPane.querySelector('#fmh-lite-webhook-test-inc');
        if (testIncBtn) testIncBtn.addEventListener('click', () => webhookTest('inc', 'Angriffe'));
        const mailBtn = hubPane.querySelector('#fmh-lite-webhook-mailcheck');
        if (mailBtn) {
            mailBtn.addEventListener('click', () => {
                saveWebhookSettingsFromDom();
                if (!isWebhookMailEnabled()) {
                    panelSettingErr('Nachrichten-Webhook aktivieren und URL speichern.');
                    return;
                }
                log('Nachrichten werden geprüft…', 'try', 'hub');
                processMail(true).catch(err => log('Nachrichten-Check Fehler: ' + err.message, 'fail', 'hub'));
            });
        }
        const ipBtn = hubPane.querySelector('#fmh-lite-ip-check');
        if (ipBtn) {
            ipBtn.addEventListener('click', () => {
                log('Proxy-IP wird diskret geprüft…', 'try', 'hub');
                detectOwnIp(true).then(ip => {
                    if (ip) log('Eigene IP (Spielserver-Sicht): ' + ip, 'ok', 'hub');
                    else log('IP nicht ermittelbar', 'skip', 'hub');
                }).catch(err => log('IP-Check Fehler: ' + err.message, 'fail', 'hub'));
            });
        }

        const hubGroupSel = hubPane.querySelector('#fmh-lite-hub-group');
        const hubGroupVal = () => (hubGroupSel && hubGroupSel.value) || 'alle';
        const HUB_MODE_LABELS = { build: 'Nur Bau', recruit: 'Nur Truppen', both: 'Beides AN', off: 'Alles AUS' };
        const sendMode = mode => {
            postCommand({ type: 'group', value: hubGroupVal() }, 'mode', { mode });
            const label = HUB_MODE_LABELS[mode] || mode;
            hubLog('Befehl gesendet → ' + groupLabel(hubGroupVal()) + ': ' + label);
            panelSettingOk('Gruppen-Befehl gesendet: ' + label + '.');
        };
        const hubModeBuild = hubPane.querySelector('#fmh-lite-hub-mode-build');
        const hubModeRecruit = hubPane.querySelector('#fmh-lite-hub-mode-recruit');
        const hubModeBoth = hubPane.querySelector('#fmh-lite-hub-mode-both');
        const hubModeOff = hubPane.querySelector('#fmh-lite-hub-mode-off');
        if (hubModeBuild) hubModeBuild.addEventListener('click', () => sendMode('build'));
        if (hubModeRecruit) hubModeRecruit.addEventListener('click', () => sendMode('recruit'));
        if (hubModeBoth) hubModeBoth.addEventListener('click', () => sendMode('both'));
        if (hubModeOff) hubModeOff.addEventListener('click', () => sendMode('off'));

        const savedHubSub = String(GM_getValue(HUB_SUBTAB_KEY, 'villages') || 'villages');
        const initSub = HUB_SUBTABS.indexOf(savedHubSub) >= 0 ? savedHubSub : 'villages';
        if (!hubPane.querySelector('.fmhl-subpane.active')) showHubSubtab('villages');
        else showHubSubtab(initSub);
    }
    // Zentrale wird aktiv genutzt → Hub-Daten/Polls erlaubt.
    function isHubInUse() {
        return isPanelOpen() && isPaneActive('hub') && !isTabHidden();
    }
    // Security (Angriffe, Webhooks): Tab sichtbar = normal; versteckt = nur Leader, seltener.
    function canSecurityPoll() {
        if (isBotProtectionBlocking()) return false;
        if (!isTabHidden()) return true;
        return isBackgroundLeader();
    }
    /** Angriffe & alle Spiel-Requests: komplett stoppen solange Botschutz aktiv. */
    function isHubMapEnabled() { return !GM_getValue(HUB_DISABLE_MAP, true); }
    function isHubIncomingsEnabled() { return !GM_getValue(HUB_DISABLE_INCOMINGS, true); }
    function isHubBatchEnabled() { return !GM_getValue(HUB_DISABLE_BATCH, false); }
    function setHubMapEnabled(on) {
        GM_setValue(HUB_DISABLE_MAP, !on);
        syncWebhookBackgroundJobs();
    }
    function setHubIncomingsEnabled(on) {
        GM_setValue(HUB_DISABLE_INCOMINGS, !on);
        syncWebhookBackgroundJobs();
    }
    function setHubBatchEnabled(on) { GM_setValue(HUB_DISABLE_BATCH, !on); }

    function isBatchBusy() {
        try {
            const b = JSON.parse(GM_getValue(HUB_BATCH_BUSY, 'null'));
            if (!b) return false;
            const until = b.until || ((b.ts || 0) + 120000);
            return Date.now() < until;
        } catch (_) { return false; }
    }

    function markBatchWaveActive(ms) {
        const dur = Math.max(45000, ms || 120000);
        GM_setValue(HUB_BATCH_BUSY, JSON.stringify({ ts: Date.now(), until: Date.now() + dur }));
    }

    function clearBatchWaveIfIdle() {
        try {
            const lock = JSON.parse(GM_getValue(HUB_BATCH_LOCK_KEY, 'null'));
            if (lock && Date.now() - (lock.ts || 0) < 20000) return;
            GM_deleteValue(HUB_BATCH_BUSY);
        } catch (_) { /* */ }
    }

    function canIncomingPoll(manual) {
        if (isBotProtectionBlocking()) return false;
        if (manual) return isHubIncomingsEnabled();
        if (!isHubIncomingsEnabled()) return false;
        if (isBatchBusy()) return false;
        return true;
    }

    function canMapNetwork() {
        if (!isHubMapEnabled()) return false;
        if (isBatchBusy()) return false;
        return true;
    }
    // Nur ein Tab pro Account macht schwere Hintergrund-Polls (Multi-Container).
    function isBackgroundLeader() {
        const key = 'fmh.lite.leader.' + ACCOUNT_KEY;
        const now = Date.now();
        let cur = null;
        try { cur = JSON.parse(GM_getValue(key, 'null')); } catch (_) { cur = null; }
        if (!cur || !cur.tabId || (now - (cur.ts || 0)) > TAB_STALE_MS) {
            GM_setValue(key, JSON.stringify({ tabId: TAB_ID, ts: now }));
            return true;
        }
        if (cur.tabId === TAB_ID) {
            GM_setValue(key, JSON.stringify({ tabId: TAB_ID, ts: now }));
            return true;
        }
        return false;
    }
    // Tab-spezifischer Offset, damit nicht alle Container gleichzeitig feuern.
    function tabStaggerMs(maxMs) {
        let h = 0;
        for (let i = 0; i < TAB_ID.length; i++) h = ((h << 5) - h + TAB_ID.charCodeAt(i)) | 0;
        return Math.abs(h) % Math.max(1, maxMs || 60000);
    }
    function pollIntervalMs(baseMs, opts) {
        opts = opts || {};
        let mult = STEALTH_POLL_MULT * slowFactor();
        if (isTabHidden()) mult *= opts.hiddenMult != null ? opts.hiddenMult : 4;
        else if (!isPanelOpen()) mult *= opts.panelClosedMult != null ? opts.panelClosedMult : 2;
        else if (!opts.ignoreIdle && !isUserEngaged()) mult *= opts.idleMult != null ? opts.idleMult : 1.75;
        return Math.round(Math.max(baseMs, baseMs * mult));
    }

    // Standardnormal (Box-Muller).
    function gaussRand() {
        let u = 0, v = 0;
        while (u === 0) u = Math.random();
        while (v === 0) v = Math.random();
        return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }
    function lognormalMs(medianMs, sigma) {
        return Math.exp(Math.log(Math.max(1, medianMs)) + sigma * gaussRand());
    }
    // Menschliche Verzögerung in ms mit Long-Tail; skaliert im Slow-Mode.
    function humanDelayMs(medianMs, opts) {
        const o = opts || {};
        const sigma = o.sigma != null ? o.sigma : 0.55;
        let ms = lognormalMs(medianMs, sigma);
        if (Math.random() < 0.15) ms += lognormalMs(medianMs * 1.6, 0.5); // ~15% Denk-/Ablenkpause
        const min = o.min != null ? o.min : medianMs * 0.4;
        const max = o.max != null ? o.max : medianMs * 6;
        ms = Math.min(Math.max(ms, min), max);
        return Math.round(ms * slowFactor());
    }

    // Globaler Request-Deckel: max. 5 Spiel-Requests/Sekunde über ALLE Tabs/Accounts (Browser-weit).
    const GLOBAL_REQ_KEY = 'fmh.lite.globalReqTs';
    const GLOBAL_REQ_LOCK = 'fmh.lite.globalReqLock';
    const GLOBAL_REQ_MAX = 5;
    const GLOBAL_REQ_WINDOW_MS = 1000;

    async function acquireGlobalRequestSlot() {
        for (let spin = 0; spin < 80; spin++) {
            const lockAt = parseInt(GM_getValue(GLOBAL_REQ_LOCK, '0'), 10) || 0;
            if (lockAt && Date.now() - lockAt < 2500) {
                await sleep(40 + Math.floor(Math.random() * 60));
                continue;
            }
            GM_setValue(GLOBAL_REQ_LOCK, String(Date.now()));
            try {
                let ts = [];
                try { ts = JSON.parse(GM_getValue(GLOBAL_REQ_KEY, '[]')) || []; } catch (_) { ts = []; }
                const now = Date.now();
                ts = ts.filter(t => now - t < GLOBAL_REQ_WINDOW_MS);
                if (ts.length >= GLOBAL_REQ_MAX) {
                    const wait = GLOBAL_REQ_WINDOW_MS - (now - ts[0]) + 20 + Math.floor(Math.random() * 30);
                    await sleep(Math.max(60, Math.min(wait, 500)));
                    continue;
                }
                ts.push(now);
                GM_setValue(GLOBAL_REQ_KEY, JSON.stringify(ts.slice(-24)));
                return;
            } finally {
                try { GM_deleteValue(GLOBAL_REQ_LOCK); } catch (_) { /* */ }
            }
        }
    }

    // Globaler Request-Gate: serialisiert alle Spiel-Requests mit menschlichem
    // Mindestabstand + gelegentlichen "Kaffeepausen", damit nie Bursts entstehen.
    let gateChain = Promise.resolve();
    let hubGateChain = Promise.resolve();
    let lastRequestAt = 0;
    let lastHubRequestAt = 0;
    let reqSinceBreak = 0;
    let nextBreakAfter = 9 + Math.floor(Math.random() * 7);
    function requestGate(priority) {
        const isHub = priority === 'hub';
        const isProbe = priority === 'probe';
        const run = async () => {
            assertBotProtectionClear(isProbe);
            await acquireGlobalRequestSlot();
            const now = Date.now();
            const slow = isSlowMode();
            const core = priority === 'core';
            const sec = priority === 'security';
            const minGap = isHub
                ? humanDelayMs(900, { sigma: 0.35, min: 400, max: 2200 })
                : humanDelayMs(
                    core ? 1400 : (sec ? 2600 : (slow ? 9000 : 4200)),
                    {
                        sigma: core ? 0.35 : 0.45,
                        min: core ? 700 : (sec ? 1400 : (slow ? 5500 : 2800)),
                        max: core ? 4500 : (sec ? 10000 : (slow ? 28000 : 14000))
                    }
                );
            const lastAt = isHub ? lastHubRequestAt : lastRequestAt;
            const wait = Math.max(0, lastAt + minGap - now);
            if (wait > 0) await sleep(wait);
            // Kaffeepausen nur für Hub/Hintergrund – Core-Bot (Bau/Rekrut/Quest) bleibt flüssig.
            if (!isHub && !core && !sec && ++reqSinceBreak >= nextBreakAfter) {
                reqSinceBreak = 0;
                nextBreakAfter = 5 + Math.floor(Math.random() * 6);
                const brk = humanDelayMs(slow ? 90000 : 35000, {
                    sigma: 0.65, min: slow ? 25000 : 12000, max: slow ? 360000 : 180000
                });
                await sleep(brk);
            }
            assertBotProtectionClear(isProbe);
            if (isHub) lastHubRequestAt = Date.now();
            else lastRequestAt = Date.now();
        };
        if (isHub) {
            hubGateChain = hubGateChain.then(run, run);
            return hubGateChain;
        }
        gateChain = gateChain.then(run, run);
        return gateChain;
    }

    function parseMainDoc(html) {
        if (!html) return null;
        try {
            return new DOMParser().parseFromString(html, 'text/html');
        } catch (e) {
            return null;
        }
    }

    function normalizeQueue(arr) {
        if (!Array.isArray(arr)) return [];
        const out = [];
        for (let i = 0; i < arr.length; i++) {
            const code = String(arr[i]);
            if (code === '-' || code === '' || code === 'undefined') continue;
            if (NAME_BY_CODE[code] !== undefined) out.push(code);
        }
        return out;
    }

    function getUnitList() {
        return gd.units || ['spear', 'sword', 'axe', 'spy', 'light', 'heavy', 'ram', 'catapult', 'snob'];
    }

    function isMainScreen() {
        if (gd.screen === 'main') return true;
        return /(?:[?&])screen=main(?:&|$)/.test(location.search);
    }

    // ── Bot protection ───────────────────────────────────────────────────────

    const BOT_PROTECT_ATTR_ON = /^(?:forced|true|1|required|active|on|yes)$/i;

    function domBotProtectAttrActive(val) {
        return BOT_PROTECT_ATTR_ON.test(String(val || '').trim());
    }

    /** Nur sichtbare Bot-Check-UI zählt (versteckte Reste im DOM nach Lösung ignorieren). */
    function isBotProtectDomNodeVisible(el) {
        if (!el || !el.getBoundingClientRect) return false;
        try {
            const st = window.getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) < 0.05) return false;
            const r = el.getBoundingClientRect();
            if (r.width < 3 && r.height < 3) return false;
        } catch (_) { return true; }
        return true;
    }

    function runtimeBotProtectFlagActive(val) {
        if (val === true || val === 1 || val === '1' || val === 'forced') return true;
        if (val && typeof val === 'object') {
            if (val.active || val.forced || val.visible) return true;
            if (typeof val.isActive === 'function' && val.isActive()) return true;
        }
        return false;
    }

    /** Alle bekannten TW-DOM-Marker (Popup, versteckte Container, Captcha, Attribute). */
    function scanDomBotProtectionMarkers() {
        const quick = [
            '#bot_check',
            '#popup_box_bot_protection',
            '.popup_box_bot_protection',
            '.popup_box.bot_protect',
            'div.bot_protect'
        ];
        for (let i = 0; i < quick.length; i++) {
            const el = document.querySelector(quick[i]);
            if (el && isBotProtectDomNodeVisible(el)) return true;
        }
        const loose = ['[id*="bot_check"]', '[id*="bot_protect"]', '[class*="bot_protect"]'];
        for (let i = 0; i < loose.length; i++) {
            const nodes = document.querySelectorAll(loose[i]);
            for (let j = 0; j < nodes.length; j++) {
                if (isBotProtectDomNodeVisible(nodes[j])) return true;
            }
        }
        const popups = document.querySelectorAll('#bot_check, #popup_box_bot_protection, .popup_box_bot_protection');
        for (let i = 0; i < popups.length; i++) {
            const box = popups[i];
            if (!isBotProtectDomNodeVisible(box)) continue;
            if (box.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"]')) return true;
        }
        const attrNodes = document.querySelectorAll('[data-bot-protect]');
        for (let j = 0; j < attrNodes.length; j++) {
            const node = attrNodes[j];
            if (!domBotProtectAttrActive(node.getAttribute('data-bot-protect'))) continue;
            if (isBotProtectDomNodeVisible(node)) return true;
        }
        const bodyBp = document.body && document.body.getAttribute('data-bot-protect');
        if (domBotProtectAttrActive(bodyBp) && isBotProtectDomNodeVisible(document.body)) return true;
        return false;
    }

    /** Spiel-JS-Status (manchmal gesetzt bevor Popup sichtbar ist). */
    function gameRuntimeBotProtection() {
        try {
            if (typeof TribalWars !== 'undefined' && TribalWars) {
                const tw = TribalWars;
                const bp = tw.BotProtect || tw.botProtect || tw.bot_protect;
                if (runtimeBotProtectFlagActive(bp)) return true;
                if (tw.bot_check === true || tw.bot_check === 1 || tw.botCheck === true) return true;
            }
            if (typeof BotProtect !== 'undefined' && BotProtect) {
                if (runtimeBotProtectFlagActive(BotProtect)) return true;
            }
            if (typeof game_data !== 'undefined' && game_data) {
                const g = game_data.bot_protect || game_data.botProtect || game_data.bot_check;
                if (runtimeBotProtectFlagActive(g)) return true;
                if (g === true || g === 1 || g === '1') return true;
            }
        } catch (_) { /* */ }
        return false;
    }

    function isBotProtectionVisible() {
        if (scanDomBotProtectionMarkers()) return true;
        if (gameRuntimeBotProtection()) return true;
        return false;
    }

    function deepJsonIndicatesBotProtection(obj, depth, seen) {
        if (!obj || typeof obj !== 'object' || (depth || 0) > 8) return false;
        const d = depth || 0;
        const bag = seen || (seen = typeof WeakSet !== 'undefined' ? new WeakSet() : null);
        if (bag) {
            if (bag.has(obj)) return false;
            bag.add(obj);
        }
        const keys = Object.keys(obj);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            const v = obj[k];
            if (/^(bot_check|botprotection|bot_protect|show_bot_check|require_bot_check|bot_protect_forced|botprotection_active)$/i.test(k)) {
                if (v === true || v === 1 || v === '1' || v === 'true' || v === 'forced') return true;
            }
            if (k === 'error' || k === 'code' || k === 'type' || k === 'reason') {
                const sv = String(v || '').toLowerCase();
                if (/bot.?check|bot.?protect|botschutz/.test(sv)) return true;
            }
            if (v && typeof v === 'object' && deepJsonIndicatesBotProtection(v, d + 1, seen)) return true;
        }
        return false;
    }

    function jsonIndicatesBotProtection(obj) {
        return deepJsonIndicatesBotProtection(obj, 0, null);
    }

    function htmlIndicatesBotProtection(html) {
        if (!html) return false;
        const s = String(html).trim();
        const head = s.slice(0, 24000);
        const tail = s.length > 24000 ? s.slice(-8000) : '';
        const blob = head + tail;
        if (/ungültig|invalid request|bad request|anfrage.*(?:abgelehnt|ungültig)/i.test(blob)) return false;
        if (/id=["']bot_check|popup_box_bot_protection|data-bot-protect=["'](?:forced|true|1|required|active)/i.test(blob)) return true;
        if (/class=["'][^"']*bot[_-]?protect|show_bot_check|require_bot_check/i.test(blob)) return true;
        if (/botschutz.*(?:prüfung|pruefung|aktiv)|bot.?protection|TribalWars\.BotProtect|BotProtect\.show/i.test(blob)) return true;
        if (/"bot_check"\s*:\s*(?:true|1|"1"|"true"|"forced")|"show_bot_check"\s*:\s*true|"bot_protect"\s*:\s*(?:true|1|"forced")/i.test(blob)) return true;
        if (s.charAt(0) === '{' || s.charAt(0) === '[') {
            try {
                if (jsonIndicatesBotProtection(JSON.parse(s))) return true;
            } catch (_) { /* HTML */ }
        }
        const jm = blob.match(/\{[\s\S]{0,12000}?"(?:bot_check|show_bot_check|bot_protect)"[\s\S]{0,4000}?\}/);
        if (jm) {
            try {
                if (jsonIndicatesBotProtection(JSON.parse(jm[0]))) return true;
            } catch (_) { /* */ }
        }
        return false;
    }

    function isRemoteBotPauseSource(source) {
        return /AJAX|HTML|Probe|Game-AJAX|Page-Net/i.test(String(source || ''));
    }

    function isBotProtectionStoredPauseActive() {
        const until = parseInt(GM_getValue(keys.botPausedUntil, '0'), 10) || 0;
        if (until > Date.now()) return true;
        if (GM_getValue(keys.botRemotePause, '0') === '1') return true;
        return !!loadBotProtectHub().accounts[botProtectAccountKey()];
    }

    let botProtectClearInProgress = false;

    function clearBotProtectionPause(reason) {
        if (botProtectClearInProgress) return;
        if (!botProtectionMarkedThisLoad && !isBotProtectionStoredPauseActive()) return;
        botProtectClearInProgress = true;
        try {
            GM_setValue(keys.botPausedUntil, 0);
            GM_setValue(keys.botRemotePause, '0');
            botProtectionMarkedThisLoad = false;
            GM_setValue('fmh.lite.botProtectWebhook.ignoreDetectUntil', String(Date.now() + 20000));
            removeBotProtectHubAccount();
            resumeIfEnabled();
            if (reason) log('Botschutz aufgehoben (' + reason + ')', 'ok', 'botschutz');
        } finally {
            botProtectClearInProgress = false;
        }
    }

    function markBotProtectionDetected(source) {
        const ignoreUntil = parseInt(GM_getValue('fmh.lite.botProtectWebhook.ignoreDetectUntil', '0'), 10) || 0;
        if (ignoreUntil > Date.now()) return;
        const until = Date.now() + BOT_COOLDOWN_MS;
        GM_setValue(keys.botPausedUntil, until);
        GM_setValue(keys.botLastSeenTs, Date.now());
        GM_setValue(keys.botRemotePause, isRemoteBotPauseSource(source) ? '1' : '0');
        pauseTimers();
        botProtectionMarkedThisLoad = true;
        const visible = isBotProtectionVisible();
        const mode = visible ? 'sichtbar' : 'unsichtbar';
        log('Botschutz (' + mode + ', ' + source + ') – pausiert bis ' + new Date(until).toLocaleTimeString(), 'fail', 'botschutz');
        upsertBotProtectHubAccount({ source: source, visible: visible, until: until });
    }

    function inspectBotProtectionPayload(text, source) {
        if (!text || !htmlIndicatesBotProtection(text)) return false;
        markBotProtectionDetected(source);
        return true;
    }

    function hookPageNetworkForBotProtection() {
        if (window.__fmhPageNetHookBound) return;
        window.__fmhPageNetHookBound = true;
        document.addEventListener('fmh-bot-payload', e => {
            try {
                const text = e && e.detail;
                if (text) inspectBotProtectionPayload(String(text), 'Page-Net');
            } catch (_) { /* */ }
        }, false);
        const script = document.createElement('script');
        script.textContent = '(function(){if(window.__fmhPageNetHook)return;window.__fmhPageNetHook=1;' +
            'var n=function(t){try{document.dispatchEvent(new CustomEvent("fmh-bot-payload",{detail:t}));}catch(e){}};' +
            'var xo=XMLHttpRequest.prototype.open,xs=XMLHttpRequest.prototype.send;' +
            'XMLHttpRequest.prototype.open=function(){this.__fmhUrl=arguments[1];return xo.apply(this,arguments);};' +
            'XMLHttpRequest.prototype.send=function(){this.addEventListener("load",function(){try{if(this.responseText)n(this.responseText);}catch(e){}});return xs.apply(this,arguments);};' +
            'if(window.fetch){var pf=window.fetch;window.fetch=function(){return pf.apply(this,arguments).then(function(r){try{var c=r.clone();c.text().then(n).catch(function(){});}catch(e){}return r;});};}' +
            '})();';
        (document.head || document.documentElement).appendChild(script);
        script.remove();
    }

    // Eigenständiger Botschutz-Watcher: DOM, Spiel-JS, jQuery-AJAX + Page fetch/XHR.
    function startBotProtectionWatcher() {
        if (window.__fmhBotWatch) return;
        window.__fmhBotWatch = true;
        hookPageNetworkForBotProtection();
        const check = () => {
            let src = null;
            if (scanDomBotProtectionMarkers()) src = 'Watcher-DOM';
            else if (gameRuntimeBotProtection()) src = 'Watcher-JS';
            if (!src) return;
            GM_setValue(keys.botLastSeenTs, Date.now());
            GM_setValue(keys.botRemotePause, '0');
            if (!botProtectionMarkedThisLoad) markBotProtectionDetected(src);
        };
        const scheduleCheck = () => {
            if (botWatchDebounceTimer) return;
            const wait = isTabHidden() ? 4000 : 1200;
            botWatchDebounceTimer = setTimeout(() => {
                botWatchDebounceTimer = null;
                check();
            }, wait);
        };
        check();
        setInterval(scheduleCheck, pollIntervalMs(isTabHidden() ? 28000 : 14000, { ignoreIdle: true }));
        try {
            const obs = new MutationObserver(scheduleCheck);
            obs.observe(document.documentElement, {
                childList: true, subtree: true,
                attributes: true, attributeFilter: ['data-bot-protect', 'id', 'class', 'style', 'data-sitekey']
            });
        } catch (_) { /* */ }
        try {
            if (typeof $ !== 'undefined' && $.fn && !window.__fmhGameAjaxHook) {
                window.__fmhGameAjaxHook = true;
                $(document).ajaxComplete((_ev, xhr) => {
                    try {
                        const text = xhr && xhr.responseText;
                        if (text) inspectBotProtectionPayload(text, 'Game-AJAX');
                    } catch (_) { /* */ }
                });
            }
        } catch (_) { /* */ }
    }

    let botProbeTimer = null;
    let botProtectReconcileTimer = null;

    async function verifyBotProtectionClearedByProbe() {
        if (!isFetchMasterEnabled() || isBotProtectionVisible()) return false;
        try {
            const text = await fetchDocumentHtml(
                baseUrl + '?village=' + villageId + '&screen=overview', 'probe', { allowProbe: true });
            return !htmlIndicatesBotProtection(text) && !isBotProtectionVisible();
        } catch (_) {
            return false;
        }
    }

    function scheduleBotProtectionReconcile(delayMs) {
        if (botProtectReconcileTimer) clearTimeout(botProtectReconcileTimer);
        botProtectReconcileTimer = setTimeout(() => {
            botProtectReconcileTimer = null;
            reconcileBotProtectionState('Hintergrund').catch(() => { /* */ });
        }, delayMs != null ? delayMs : 2500);
    }

    /** Hub, Pause-Keys und Discord wenn Botschutz wirklich weg ist – auch nach Reload/Logout. */
    async function reconcileBotProtectionState(reason) {
        if (!isFetchMasterEnabled()) return;
        if (isBotProtectionVisible()) return;

        const until = parseInt(GM_getValue(keys.botPausedUntil, '0'), 10) || 0;
        const remote = GM_getValue(keys.botRemotePause, '0') === '1';

        if (until <= Date.now()) {
            clearBotProtectionPause(reason || 'Abgelaufen');
            return;
        }

        if (remote) {
            const ok = await verifyBotProtectionClearedByProbe();
            if (ok) clearBotProtectionPause(reason || 'Probe');
            return;
        }

        const lastSeen = parseInt(GM_getValue(keys.botLastSeenTs, '0'), 10) || 0;
        if (lastSeen && (Date.now() - lastSeen) > 8000) {
            clearBotProtectionPause(reason || 'DOM weg');
        }
    }

    function reconcileBotProtectHubLocal() {
        if (isBotProtectionVisible()) return;
        if (!isBotProtectionStoredPauseActive() && !botProtectionMarkedThisLoad) return;
        const id = botProtectAccountKey();
        const hub = loadBotProtectHub();
        if (!hub.accounts[id]) {
            if (botProtectionMarkedThisLoad || GM_getValue(keys.botRemotePause, '0') === '1' ||
                (parseInt(GM_getValue(keys.botPausedUntil, '0'), 10) || 0) > Date.now()) {
                clearBotProtectionPause('Hub-Sync');
            }
            return;
        }
        const until = parseInt(GM_getValue(keys.botPausedUntil, '0'), 10) || 0;
        if (until <= Date.now()) {
            clearBotProtectionPause('Hub-Sync');
            return;
        }
        if (GM_getValue(keys.botRemotePause, '0') === '1') {
            scheduleBotProtectionReconcile(1500);
            return;
        }
        const lastSeen = parseInt(GM_getValue(keys.botLastSeenTs, '0'), 10) || 0;
        if (!lastSeen || (Date.now() - lastSeen) > 8000) clearBotProtectionPause('Hub-Sync');
    }

    /** Leichter Check: erkennt Botschutz auch ohne Reload (läuft immer bei Master AN). */
    function startBotProtectionProbe() {
        if (botProbeTimer) return;
        const schedule = () => {
            const remote = GM_getValue(keys.botRemotePause, '0') === '1';
            const blocking = parseInt(GM_getValue(keys.botPausedUntil, '0'), 10) > Date.now();
            const wait = remote || blocking
                ? pollIntervalMs(45000, { ignoreIdle: true })
                : pollIntervalMs(isBotProtectionBlocking() ? 120000 : 90000);
            botProbeTimer = setTimeout(run, wait);
        };
        const run = async () => {
            schedule();
            if (!isFetchMasterEnabled()) return;
            if (isBotProtectionVisible()) {
                GM_setValue(keys.botLastSeenTs, Date.now());
                GM_setValue(keys.botRemotePause, '0');
                if (!botProtectionMarkedThisLoad) markBotProtectionDetected('Probe-DOM');
                return;
            }
            await reconcileBotProtectionState('Probe');
            reconcileBotProtectHubAccounts(false);
        };
        schedule();
        setTimeout(run, pollIntervalMs(15000));
        scheduleBotProtectionReconcile(8000);
    }

    // Erfasst echte Nutzer-Interaktion mit dem Panel → hält den Standardmodus aktiv,
    // auch nachts, solange der Nutzer die Erweiterung gerade bedient.
    function bindUserActivity() {
        if (window.__fmhActivityBound) return;
        const panel = document.getElementById('fmh-lite-panel');
        if (!panel) { setTimeout(bindUserActivity, 1500); return; }
        window.__fmhActivityBound = true;
        ['pointerdown', 'keydown', 'input', 'change', 'wheel'].forEach(ev =>
            panel.addEventListener(ev, markUserActive, true));
        document.addEventListener('visibilitychange', () => {
            if (!isTabHidden()) markUserActive();
        }, true);
    }

    function isBotProtectionBlocking() {
        if (isBotProtectionVisible()) {
            GM_setValue(keys.botLastSeenTs, Date.now());
            GM_setValue(keys.botRemotePause, '0');
            if (!botProtectionMarkedThisLoad) markBotProtectionDetected('DOM');
            return true;
        }
        const until = parseInt(GM_getValue(keys.botPausedUntil, '0'), 10) || 0;
        if (until <= Date.now()) {
            if (botProtectionMarkedThisLoad || isBotProtectionStoredPauseActive()) {
                clearBotProtectionPause('Freigabe');
            }
            return false;
        }

        // Nur bei sichtbarem Captcha (DOM): nach 8s ohne UI wieder freigeben (Nutzer hat gelöst).
        // Bei AJAX/HTML/Probe-Pause: Verifikation per Overview-Request (jeder Tab, nicht nur Leader).
        const remote = GM_getValue(keys.botRemotePause, '0') === '1';
        const lastSeen = parseInt(GM_getValue(keys.botLastSeenTs, '0'), 10) || 0;
        if (!remote && lastSeen && (Date.now() - lastSeen) > 8000) {
            clearBotProtectionPause('DOM weg');
            return false;
        }
        if (remote && !isBotProtectionVisible() && isBotProtectionStoredPauseActive()) {
            scheduleBotProtectionReconcile(3000);
        }
        return true;
    }

    /** Vor jedem Spiel-Request: blockieren solange Botschutz aktiv (Ausnahme: Probe zum Freigabe-Check). */
    function assertBotProtectionClear(allowProbe) {
        if (allowProbe) return;
        if (isBotProtectionBlocking()) throw new Error('Botschutz aktiv');
    }

    async function readGameResponse(r, source) {
        const text = await r.text();
        if (inspectBotProtectionPayload(text, source)) throw new Error('Botschutz in Antwort');
        return text;
    }

    async function botDelay(minMs, maxMs) {
        if (isBotProtectionBlocking()) return;
        const lo = minMs != null ? minMs : 3000;
        const hi = maxMs != null ? maxMs : 7000;
        // Log-Normal um die Mitte des Bereichs statt uniform (menschenähnlich).
        const median = (lo + hi) / 2;
        await sleep(humanDelayMs(median, { sigma: 0.5, min: lo, max: hi * 3 }));
    }

    // ── HTTP ─────────────────────────────────────────────────────────────────

    function twFetch(url, options) {
        const opts = Object.assign({
            method: 'GET',
            credentials: 'include',
            headers: {
                Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
            }
        }, options || {});
        const gatePriority = opts.priority || (opts.method === 'POST' || /ajax/i.test(url) ? 'core' : 'background');
        delete opts.priority;
        assertBotProtectionClear();
        // AJAX-Header nur bei echten Spiel-Aktionen (POST/AJAX), nicht bei Seitenabruf.
        if (opts.ajax !== false && (opts.method === 'POST' || /ajax/i.test(url))) {
            opts.headers = Object.assign({}, opts.headers, {
                'X-Requested-With': 'XMLHttpRequest',
                'tribalwars-ajax': '1',
                Accept: opts.headers.Accept || 'application/json, text/javascript, */*; q=0.01'
            });
        }
        return requestGate(gatePriority).then(() => {
            assertBotProtectionClear();
            return fetch(url, opts);
        }).then(async r => {
            const text = await readGameResponse(r, 'AJAX');
            return new Response(text, { status: r.status, statusText: r.statusText, headers: r.headers });
        });
    }

    async function fetchDocumentHtml(url, priority, opts) {
        const o = opts || {};
        const isProbe = priority === 'probe' || o.allowProbe;
        assertBotProtectionClear(isProbe);
        await requestGate(priority || 'background');
        assertBotProtectionClear(isProbe);
        const r = await fetch(url, {
            method: 'GET',
            credentials: 'include',
            headers: {
                Accept: isProbe
                    ? 'text/html,application/xhtml+xml,application/json,text/javascript,*/*;q=0.01'
                    : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                ...(isProbe ? { 'X-Requested-With': 'XMLHttpRequest', 'tribalwars-ajax': '1' } : {})
            }
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const text = await readGameResponse(r, isProbe ? 'Probe' : 'HTML');
        return text;
    }

    async function fetchMainHtmlCached(force) {
        if (!force && cachedMainHtml && (Date.now() - cachedMainHtmlAt) < MAIN_HTML_CACHE_MS) {
            return cachedMainHtml;
        }
        const html = await fetchDocumentHtml(baseUrl + '?village=' + villageId + '&screen=main', 'core');
        cachedMainHtml = html;
        cachedMainHtmlAt = Date.now();
        return html;
    }

    function parseGameDataFromHtml(html) {
        const m = html.match(/TribalWars\.updateGameData\((\{[\s\S]*?\})\);/);
        if (!m) return null;
        try { return JSON.parse(m[1]); } catch (e) { return null; }
    }

    /** Code im Seiten-Kontext ausführen (Zugriff auf TribalWars, RewardSystem). */
    function runInPageContext(fnBody) {
        return new Promise(resolve => {
            const marker = 'data-fmh-pc-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
            const script = document.createElement('script');
            script.textContent = '(function(){var out=null;try{out=(function(){' + fnBody +
                '})();}catch(e){out={__err:String(e)};}document.documentElement.setAttribute(' +
                JSON.stringify(marker) + ',JSON.stringify(out));})();';
            (document.head || document.documentElement).appendChild(script);
            script.remove();
            setTimeout(() => {
                const raw = document.documentElement.getAttribute(marker);
                document.documentElement.removeAttribute(marker);
                if (raw == null) { resolve(null); return; }
                try { resolve(JSON.parse(raw)); } catch (e) { resolve(null); }
            }, 0);
        });
    }

    /** finish(result) im Seiten-Kontext – für TribalWars.post/get mit Callback. */
    function runInPageContextAsync(fnBody, timeoutMs) {
        const wait = Math.max(2000, timeoutMs || 14000);
        return new Promise(resolve => {
            const marker = 'data-fmh-pca-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
            const script = document.createElement('script');
            script.textContent =
                '(function(){var finish=function(v){try{document.documentElement.setAttribute(' +
                JSON.stringify(marker) + ',JSON.stringify(v));}catch(e){}};' +
                'try{(function(finish){' + fnBody + '})(finish);}catch(e){finish({ok:false,err:String(e)});}})();';
            (document.head || document.documentElement).appendChild(script);
            script.remove();
            const tmo = setTimeout(() => {
                clearInterval(poll);
                document.documentElement.removeAttribute(marker);
                resolve(null);
            }, wait);
            const poll = setInterval(() => {
                const raw = document.documentElement.getAttribute(marker);
                if (raw == null) return;
                clearInterval(poll);
                clearTimeout(tmo);
                document.documentElement.removeAttribute(marker);
                try { resolve(JSON.parse(raw)); } catch (e) { resolve(null); }
            }, 50);
        });
    }

    // ── Logging (lokal, kein Relay) ──────────────────────────────────────────

    function loadLog() {
        try { return JSON.parse(GM_getValue(keys.logHistory, '[]')); } catch (e) { return []; }
    }

    function saveLog(entries) {
        GM_setValue(keys.logHistory, JSON.stringify(entries.slice(-120)));
    }

    function log(message, status, category) {
        const entry = {
            ts: Date.now(),
            status: status || 'info',
            category: category || 'system',
            message: String(message || '')
        };
        const list = loadLog();
        list.push(entry);
        saveLog(list);
        console.log('[FMH]', entry.status, entry.category, entry.message);
        renderLog();
    }

    function renderLog() {
        const el = document.getElementById('fmh-lite-log');
        if (!el) return;
        const filter = document.getElementById('fmh-lite-log-filter');
        const f = filter ? filter.value : 'all';
        const color = st => {
            if (st === 'ok' || st === 'done') return '#2a6b2a';
            if (st === 'try') return '#886600';
            if (st === 'fail') return '#b00';
            if (st === 'skip') return '#666';
            return '#333';
        };
        const items = loadLog().slice().reverse();
        const filtered = f === 'all' ? items : items.filter(e => e.status === f || e.category === f);
        el.innerHTML = filtered.slice(0, 80).map(e => {
            const t = new Date(e.ts).toLocaleTimeString();
            return '<div style="border-left:3px solid ' + color(e.status) + ';padding:2px 5px;margin:2px 0;font-size:11px;">' +
                '<span style="color:#888;">' + t + '</span> ' +
                '<b style="color:' + color(e.status) + '">[' + e.status.toUpperCase() + ']</b> ' +
                e.message + '</div>';
        }).join('') || '<div style="color:#888;padding:4px;">Noch keine Einträge.</div>';
    }

    // ── Master / timers ──────────────────────────────────────────────────────

    function gmValueIsEmpty(v) {
        return v === undefined || v === null || v === '';
    }

    /** Tampermonkey: Booleans als '1'/'0' speichern – echte false-Werte gehen sonst oft verloren. */
    function readGmBool(key, defaultOn) {
        const v = GM_getValue(key);
        if (gmValueIsEmpty(v)) return !!defaultOn;
        if (v === true || v === 1 || v === '1' || v === 'true' || v === 'on') return true;
        if (v === false || v === 0 || v === '0' || v === 'false' || v === 'off') return false;
        return !!defaultOn;
    }

    function writeGmBool(key, on) {
        GM_setValue(key, on ? '1' : '0');
    }

    function migrateGmBoolKey(key, defaultOn) {
        const v = GM_getValue(key);
        if (gmValueIsEmpty(v)) return;
        if (v === '1' || v === '0') return;
        writeGmBool(key, readGmBool(key, defaultOn));
    }

    function migrateAccountMasterStorage() {
        migrateGmBoolKey(keys.fetchMasterEnabled, true);
        migrateGmBoolKey(keys.accountBuildRun, true);
        migrateGmBoolKey(keys.accountRecruitRun, false);
    }

    function isFetchMasterEnabled() {
        return readGmBool(keys.fetchMasterEnabled, true);
    }

    function isBuildRunEnabled() {
        return readGmBool(keys.buildRun, true);
    }

    function isRecruitRunEnabled() {
        return readGmBool(keys.recruitRun, false);
    }

    function getRecruitIntervalMin() {
        return Math.max(1, parseInt(
            document.getElementById('fmh-lite-recruit-interval')?.value ||
            GM_getValue(keys.recruitIntervalMin, String(DEFAULT_RECRUIT_INTERVAL_MIN)), 10
        ) || DEFAULT_RECRUIT_INTERVAL_MIN);
    }

    function getRecruitIntervalMs() {
        return Math.max(60000, getRecruitIntervalMin() * 60 * 1000);
    }

    function isSmartRecruitEnabled() {
        const chk = document.getElementById('fmh-lite-recruit-smart');
        if (chk) return !!chk.checked;
        return GM_getValue(keys.smartRecruitEnabled, '1') !== '0';
    }

    function persistRecruitIntervalSettings() {
        const iv = document.getElementById('fmh-lite-recruit-interval');
        if (iv) GM_setValue(keys.recruitIntervalMin, String(parseInt(iv.value, 10) || DEFAULT_RECRUIT_INTERVAL_MIN));
        const smartChk = document.getElementById('fmh-lite-recruit-smart');
        if (smartChk) GM_setValue(keys.smartRecruitEnabled, smartChk.checked ? '1' : '0');
    }

    function getRecruitLastOrderAt() {
        return parseInt(GM_getValue(keys.recruitLastOrderAt, '0'), 10) || 0;
    }

    function getRecruitCooldownRemainingMs() {
        const last = getRecruitLastOrderAt();
        if (!last) return 0;
        return Math.max(0, getRecruitIntervalMs() - (Date.now() - last));
    }

    function formatRecruitCooldownHint() {
        const rem = getRecruitCooldownRemainingMs();
        if (!rem) return '';
        return 'Nächster Auftrag frühestens in ~' + Math.ceil(rem / 60000) + ' Min';
    }

    function markRecruitOrderPlaced() {
        GM_setValue(keys.recruitLastOrderAt, String(Date.now()));
        const progEl = document.getElementById('fmh-lite-recruit-progress');
        if (progEl) {
            const hint = formatRecruitCooldownHint();
            if (hint) progEl.textContent = hint;
        }
        writeOwnRegistry(true);
    }

    function setBuildRunEnabled(on) {
        writeGmBool(keys.buildRun, !!on);
        updateStatusPills();
    }

    function setRecruitRunEnabled(on) {
        writeGmBool(keys.recruitRun, !!on);
        updateStatusPills();
    }

    function isResearchRunEnabled() {
        return readGmBool(keys.researchRun, false);
    }

    function getResearchTargetUnit() {
        const u = String(GM_getValue(keys.researchUnit, '') || '').trim();
        return RESEARCH_UNITS.includes(u) ? u : '';
    }

    function setResearchRunEnabled(on) {
        writeGmBool(keys.researchRun, !!on);
        updateStatusPills();
    }

    function isClaimRewardsEnabled() {
        const v = GM_getValue(keys.claimRewards);
        return v === undefined ? true : !!v;
    }

    function setClaimRewardsEnabled(on) {
        GM_setValue(keys.claimRewards, !!on);
        updateStatusPills();
    }

    function pauseTimers() {
        if (buildTimer) { clearTimeout(buildTimer); clearInterval(buildTimer); buildTimer = null; }
        if (recruitTimer) { clearTimeout(recruitTimer); clearInterval(recruitTimer); recruitTimer = null; }
        if (smartRecruitWakeTimer) { clearTimeout(smartRecruitWakeTimer); smartRecruitWakeTimer = null; }
        if (researchTimer) { clearTimeout(researchTimer); clearInterval(researchTimer); researchTimer = null; }
        if (accountOrchestratorTimer) { clearTimeout(accountOrchestratorTimer); accountOrchestratorTimer = null; }
    }

    function resumeIfEnabled() {
        if (!isFetchMasterEnabled()) return;
        if (isAccountMultiVillageMode()) {
            syncMultiVillageOrchestrator();
            return;
        }
        loadBuildWaitUntilFromStore();
        scheduleBuildLoop();
        if (isRecruitRunEnabled()) {
            scheduleRecruitLoop(false);
            scheduleSmartRecruitWake('resume', 3500);
        }
        if (isResearchRunEnabled() && getResearchTargetUnit()) scheduleResearchLoop();
    }

    // ── Multi-village (1 Tab pro Account) ────────────────────────────────────

    const OVERVIEW_VID_ROW_SEL =
        '#buildings_table tbody tr, #buildings_table tr, #overview_table tbody tr, #overview_table tr, ' +
        '#units_table tbody tr, #units_table tr, #tech_table tbody tr, #tech_table tr';

    function isAccountMultiVillageMode() {
        return !!GM_getValue(keys.accountMultiVillage, false);
    }

    function setAccountMultiVillageMode(on) {
        GM_setValue(keys.accountMultiVillage, !!on);
        pauseTimers();
        syncMultiVillageOrchestrator();
        updateStatusPills();
    }

    function shouldUseAccountOrchestrator() {
        return isAccountMultiVillageMode() && isFetchMasterEnabled() && isBackgroundLeader();
    }

    function applyVillageContext(vid) {
        villageId = String(vid);
        keys = makeVillageKeys(villageId);
        cachedMainHtml = null;
        cachedMainHtmlAt = 0;
        loadBuildWaitUntilFromStore();
    }

    async function withVillageContext(vid, fn) {
        const target = String(vid);
        const needSwitch = target !== villageId;
        if (needSwitch) applyVillageContext(target);
        try {
            return await fn();
        } finally {
            if (needSwitch) applyVillageContext(pageVillageId);
        }
    }

    function scanStoredAccountVillageIds() {
        const ids = new Set([pageVillageId]);
        const worldDot = world + '.';
        const specs = [
            { prefix: 'fmh.fetch.buildRun.' + worldDot },
            { prefix: 'fmh.fetch.recruitRun.' + worldDot },
            { prefix: 'fmh.lite.researchRun.' + worldDot },
            { prefix: 'fmh.lite.villageGroups.' + worldDot },
            { prefix: 'fmh.fetch.recruitGoal.' + worldDot },
            { prefix: 'fmh.lite.mineSync.' + worldDot },
            { prefix: 'fmh.fetch.build.pinnedQueue.' + worldDot, split: true }
        ];
        try {
            (GM_listValues() || []).forEach(key => {
                specs.forEach(spec => {
                    if (key.indexOf(spec.prefix) !== 0) return;
                    let vid = key.slice(spec.prefix.length);
                    if (spec.split) {
                        const dot = vid.indexOf('.');
                        if (dot > 0) vid = vid.slice(0, dot);
                    }
                    if (/^\d+$/.test(vid)) ids.add(vid);
                });
            });
        } catch (_) { /* */ }
        return Array.from(ids).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    }

    function getCachedAccountVillageList() {
        try {
            const arr = JSON.parse(GM_getValue(keys.accountVillageList, '[]'));
            return Array.isArray(arr) ? arr.map(v => String(v)).filter(v => /^\d+$/.test(v)) : [];
        } catch (_) {
            return [];
        }
    }

    function listAccountVillageIdsSync() {
        const merged = new Set([pageVillageId, ...getCachedAccountVillageList(), ...scanStoredAccountVillageIds()]);
        return Array.from(merged).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    }

    function isAccountBuildEnabled() {
        return readGmBool(keys.accountBuildRun, true);
    }

    function isAccountRecruitEnabled() {
        return readGmBool(keys.accountRecruitRun, false);
    }

    function clearAccountMineSyncForVillage(vid) {
        const vk = makeVillageKeys(vid);
        try {
            const raw = JSON.parse(GM_getValue(vk.mineSync, 'null'));
            if (!raw || !raw.active) return;
            const tpl = mineSyncTemplateSlot(raw, parseInt(GM_getValue(vk.selectedTemplate, '1'), 10) || 1);
            if (raw.savedQueue) GM_setValue(vk.queue(tpl), JSON.stringify(normalizeQueue(raw.savedQueue)));
            GM_deleteValue(vk.mineSync);
        } catch (_) { /* */ }
    }

    function getOverviewMasterGroup() {
        return String(GM_getValue(keys.ovMasterGroup, 'alle_accounts') || 'alle_accounts');
    }

    function isGroupBuildEnabled(groupId) {
        const gid = String(groupId || 'alle_accounts');
        if (gid === 'alle') return isAccountBuildEnabled();
        const vids = listGroupVillageIds(gid);
        if (!vids.length) return false;
        return vids.every(vid => readGmBool(makeVillageKeys(vid).buildRun, true));
    }

    function isGroupRecruitEnabled(groupId) {
        const gid = String(groupId || 'alle_accounts');
        if (gid === 'alle') return isAccountRecruitEnabled();
        const vids = listGroupVillageIds(gid);
        if (!vids.length) return false;
        return vids.every(vid => readGmBool(makeVillageKeys(vid).recruitRun, false));
    }

    function villageMatchesGroupFilter(groupId, vid) {
        if (!groupId || groupId === 'alle') return true;
        if (groupId === 'alle_accounts') return true;
        if (groupId === 'ohne') return getVillageGroups(vid).length === 0;
        return getVillageGroups(vid).indexOf(groupId) >= 0;
    }

    function listGroupVillageIds(groupId) {
        const gid = String(groupId || 'alle');
        if (gid === 'alle') return listAccountVillageIdsSync();
        const seen = new Set();
        listBuildGroupTargets(gid).forEach(e => {
            if (e && e.villageId) seen.add(String(e.villageId));
        });
        return Array.from(seen).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    }

    function postGroupRunStateCommand(groupId, payload) {
        const gid = String(groupId || 'alle');
        const p = Object.assign({ groupId: gid }, payload || {});
        if (gid === 'alle_accounts') {
            postCommand({ type: 'all' }, 'groupRunState', p);
        } else if (gid === 'alle') {
            postCommand({ type: 'account', value: ACCOUNT_KEY }, 'groupRunState', p);
        } else {
            postCommand({ type: 'group', value: gid }, 'groupRunState', p);
        }
    }

    function applyGroupBuildEnabled(groupId, on, vids) {
        const gid = String(groupId || 'alle');
        const list = vids || [];
        list.forEach(vid => {
            if (!villageMatchesGroupFilter(gid, vid)) return;
            const vk = makeVillageKeys(vid);
            writeGmBool(vk.buildRun, !!on);
            if (!on) clearAccountMineSyncForVillage(vid);
        });
        if (gid === 'alle') writeGmBool(keys.accountBuildRun, !!on);
        postGroupRunStateCommand(gid, { build: !!on });
        if (!on) {
            if (villageMatchesGroupFilter(gid, pageVillageId)) {
                buildWaitUntil = 0;
                persistBuildWaitUntil();
            }
            if (buildTimer) { clearTimeout(buildTimer); clearInterval(buildTimer); buildTimer = null; }
        }
        updateStatusPills();
        if (on && isFetchMasterEnabled()) {
            if (isAccountMultiVillageMode()) syncMultiVillageOrchestrator();
            else if (villageMatchesGroupFilter(gid, pageVillageId)) scheduleBuildLoop();
        } else {
            syncSmartSleepState();
        }
        writeOwnRegistry(true);
        log('Bau ' + (on ? 'AN' : 'AUS') + ' → ' + exportScopeLabel(gid) +
            ' (' + list.length + ' Dorf/Dörfer)', on ? 'ok' : 'skip', 'build');
        hubLog('Bau ' + (on ? 'AN' : 'AUS') + ' → ' + exportScopeLabel(gid));
    }

    function applyGroupRecruitEnabled(groupId, on, vids) {
        const gid = String(groupId || 'alle');
        const list = vids || [];
        list.forEach(vid => {
            if (!villageMatchesGroupFilter(gid, vid)) return;
            writeGmBool(makeVillageKeys(vid).recruitRun, !!on);
        });
        if (gid === 'alle') writeGmBool(keys.accountRecruitRun, !!on);
        postGroupRunStateCommand(gid, { recruit: !!on });
        if (!on && recruitTimer) { clearTimeout(recruitTimer); clearInterval(recruitTimer); recruitTimer = null; }
        updateStatusPills();
        if (on && isFetchMasterEnabled()) {
            if (isAccountMultiVillageMode()) syncMultiVillageOrchestrator();
            else if (villageMatchesGroupFilter(gid, pageVillageId)) scheduleRecruitLoop(true);
        } else {
            syncSmartSleepState();
        }
        writeOwnRegistry(true);
        log('Rekrut ' + (on ? 'AN' : 'AUS') + ' → ' + exportScopeLabel(gid) +
            ' (' + list.length + ' Dorf/Dörfer)', on ? 'ok' : 'skip', 'recruit');
        hubLog('Rekrut ' + (on ? 'AN' : 'AUS') + ' → ' + exportScopeLabel(gid));
    }

    function setGroupBuildEnabled(groupId, on) {
        if (!isFetchMasterEnabled() && on) {
            alert('Bot ist AUS (Master-Schalter oben).');
            return false;
        }
        const gid = String(groupId || 'alle');
        let vids = listGroupVillageIds(gid);
        if (!vids.length) {
            panelSettingErr('Keine Dörfer in „' + exportScopeLabel(gid) + '“.');
            return false;
        }
        if (gid === 'alle') {
            refreshAccountVillageList(false).then(fresh => {
                if (fresh && fresh.length) vids = fresh;
                applyGroupBuildEnabled(gid, on, vids);
            }).catch(() => applyGroupBuildEnabled(gid, on, vids));
            return true;
        }
        applyGroupBuildEnabled(gid, on, vids);
        return true;
    }

    function setGroupRecruitEnabled(groupId, on) {
        if (!isFetchMasterEnabled() && on) {
            alert('Bot ist AUS (Master-Schalter oben).');
            return false;
        }
        const gid = String(groupId || 'alle');
        let vids = listGroupVillageIds(gid);
        if (!vids.length) {
            panelSettingErr('Keine Dörfer in „' + exportScopeLabel(gid) + '“.');
            return false;
        }
        if (gid === 'alle') {
            refreshAccountVillageList(false).then(fresh => {
                if (fresh && fresh.length) vids = fresh;
                applyGroupRecruitEnabled(gid, on, vids);
            }).catch(() => applyGroupRecruitEnabled(gid, on, vids));
            return true;
        }
        applyGroupRecruitEnabled(gid, on, vids);
        return true;
    }

    function setAccountBuildEnabled(on) {
        setGroupBuildEnabled('alle', on);
    }

    function setAccountRecruitEnabled(on) {
        setGroupRecruitEnabled('alle', on);
    }

    function syncHubMasterControls() {
        const sel = document.getElementById('fmh-lite-hub-master-group');
        const gid = getOverviewMasterGroup();
        if (sel && sel !== document.activeElement) {
            if ([...sel.options].some(o => o.value === gid)) sel.value = gid;
            else sel.value = 'alle_accounts';
        }
        const activeGid = (sel && sel.value) || gid;
        setToggleSwitch('fmh-lite-hub-master-build', isGroupBuildEnabled(activeGid));
        setToggleSwitch('fmh-lite-hub-master-recruit', isGroupRecruitEnabled(activeGid));
    }

    function syncOverviewVillageControls() {
        setToggleSwitch('fmh-lite-ov-village-build', isBuildRunEnabled());
        setToggleSwitch('fmh-lite-ov-village-recruit', isRecruitRunEnabled());
    }

    function syncPanelRunControls() {
        syncHubMasterControls();
        syncOverviewVillageControls();
    }

    function applyVillageBuildRun(on) {
        if (!isFetchMasterEnabled() && on) {
            alert('Bot ist AUS (Master-Schalter oben).');
            return false;
        }
        if (!on && loadMineSyncState()) clearMineSyncState(true);
        setBuildRunEnabled(on);
        if (on) {
            buildWaitUntil = 0;
            persistBuildWaitUntil();
            scheduleBuildLoop();
        } else if (buildTimer) {
            clearTimeout(buildTimer);
            clearInterval(buildTimer);
            buildTimer = null;
        }
        syncSmartSleepState();
        updateStatusPills();
        writeOwnRegistry(true);
        return true;
    }

    function applyVillageRecruitRun(on) {
        if (!isFetchMasterEnabled() && on) {
            alert('Bot ist AUS (Master-Schalter oben).');
            return false;
        }
        setRecruitRunEnabled(on);
        if (on) scheduleRecruitLoop(true);
        else if (recruitTimer) {
            clearTimeout(recruitTimer);
            clearInterval(recruitTimer);
            recruitTimer = null;
        }
        syncSmartSleepState();
        updateStatusPills();
        writeOwnRegistry(true);
        return true;
    }

    function parseOverviewVillageIds(html) {
        const ids = new Set();
        try {
            const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
            doc.querySelectorAll(OVERVIEW_VID_ROW_SEL).forEach(tr => {
                let id = tr.getAttribute('data-id') || tr.getAttribute('data-village-id');
                if (!id && tr.id) {
                    const m = String(tr.id).match(/^village_(\d+)$/);
                    if (m) id = m[1];
                }
                if (!id) {
                    const link = tr.querySelector('a[href*="village="]');
                    if (link) {
                        const hm = (link.getAttribute('href') || '').match(/[?&]village=(\d+)/);
                        if (hm) id = hm[1];
                    }
                }
                if (id) ids.add(String(id));
            });
        } catch (_) { /* */ }
        return Array.from(ids);
    }

    async function refreshAccountVillageList(force) {
        const at = parseInt(GM_getValue(keys.accountVillageListAt, '0'), 10) || 0;
        if (!force && at && Date.now() - at < ACCOUNT_VILLAGE_LIST_TTL_MS) {
            const cached = getCachedAccountVillageList();
            if (cached.length) return cached;
        }
        const merged = new Set([pageVillageId, ...scanStoredAccountVillageIds(), ...getCachedAccountVillageList()]);
        const prevVid = villageId;
        try {
            if (villageId !== pageVillageId) applyVillageContext(pageVillageId);
            const html = await fetchOverviewVillagesHtml('combined');
            parseOverviewVillageIds(html).forEach(id => merged.add(id));
        } catch (_) { /* */ }
        finally {
            if (villageId !== prevVid) applyVillageContext(prevVid);
        }
        const list = Array.from(merged).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
        GM_setValue(keys.accountVillageList, JSON.stringify(list));
        GM_setValue(keys.accountVillageListAt, String(Date.now()));
        return list.length ? list : [pageVillageId];
    }

    function villageBotRunsEnabled(vid) {
        const vk = makeVillageKeys(vid);
        return readGmBool(vk.buildRun, true) ||
            readGmBool(vk.recruitRun, false) ||
            readGmBool(vk.researchRun, false);
    }

    function hasScheduledBotWorkForVillage(vid) {
        const vk = makeVillageKeys(vid);
        if (readGmBool(vk.buildRun, true)) {
            const tpl = resolveBuildTemplateForVillage(vid);
            try {
                const q = JSON.parse(GM_getValue(vk.queue(tpl), '[]'));
                if (q && q.length) return true;
            } catch (_) { /* */ }
            try {
                const ms = JSON.parse(GM_getValue(vk.mineSync, 'null'));
                if (ms && ms.active) return true;
            } catch (_) { /* */ }
        }
        if (readGmBool(vk.recruitRun, false)) return true;
        const ru = String(GM_getValue(vk.researchUnit, '') || '').trim();
        if (readGmBool(vk.researchRun, false) && RESEARCH_UNITS.includes(ru)) return true;
        return false;
    }

    function clearPerVillageBotTimers() {
        if (buildTimer) { clearTimeout(buildTimer); clearInterval(buildTimer); buildTimer = null; }
        if (recruitTimer) { clearTimeout(recruitTimer); clearInterval(recruitTimer); recruitTimer = null; }
        if (researchTimer) { clearTimeout(researchTimer); clearInterval(researchTimer); researchTimer = null; }
    }

    function syncMultiVillageOrchestrator() {
        if (accountOrchestratorTimer) {
            clearTimeout(accountOrchestratorTimer);
            accountOrchestratorTimer = null;
        }
        if (!isAccountMultiVillageMode()) return;
        clearPerVillageBotTimers();
        if (!shouldUseAccountOrchestrator() || !hasScheduledBotWork()) return;
        scheduleAccountOrchestrator();
    }

    function scheduleAccountOrchestrator() {
        if (accountOrchestratorTimer) {
            clearTimeout(accountOrchestratorTimer);
            accountOrchestratorTimer = null;
        }
        const loop = async () => {
            if (!shouldUseAccountOrchestrator()) return;
            try { await accountOrchestratorTick(); } catch (_) { /* */ }
            if (!shouldUseAccountOrchestrator() || !hasScheduledBotWork()) return;
            accountOrchestratorTimer = setTimeout(loop, humanDelayMs(4500, { min: 2500, max: 9000 }));
        };
        accountOrchestratorTimer = setTimeout(loop, humanDelayMs(1500, { min: 500, max: 4000 }));
    }

    async function accountOrchestratorTick() {
        if (accountOrchestratorBusy || !shouldUseAccountOrchestrator()) return;
        if (isBotProtectionBlocking()) return;
        accountOrchestratorBusy = true;
        try {
            let vids = listAccountVillageIdsSync();
            if (vids.length <= 1) {
                try { vids = await refreshAccountVillageList(false); } catch (_) { /* */ }
            }
            if (!vids.length) vids = [pageVillageId];
            const at = parseInt(GM_getValue(keys.accountVillageListAt, '0'), 10) || 0;
            if (!at || Date.now() - at > ACCOUNT_VILLAGE_LIST_TTL_MS) {
                refreshAccountVillageList(true).catch(() => { /* */ });
            }
            const start = accountOrchestratorVidIndex % vids.length;
            let processed = 0;
            for (let i = 0; i < vids.length && processed < ORCHESTRATOR_VILLAGES_PER_TICK; i++) {
                const vid = vids[(start + i) % vids.length];
                if (!hasScheduledBotWorkForVillage(vid)) continue;
                await withVillageContext(vid, async () => {
                    const tpl = resolveBuildTemplateForVillage(vid);
                    const queue = getQueue(tpl);
                    const mineSync = loadMineSyncState();
                    if (isBuildRunEnabled() && (queue.length > 0 || (mineSync && mineSync.active))) {
                        await buildTick();
                    }
                    if (isRecruitRunEnabled()) {
                        await recruitTick();
                        if (isSmartRecruitEnabled()) await smartRecruitCheck({ wake: false });
                    }
                    if (isResearchRunEnabled() && getResearchTargetUnit()) {
                        await researchTick();
                    }
                });
                processed++;
                accountOrchestratorVidIndex = (start + i + 1) % vids.length;
                if (processed < ORCHESTRATOR_VILLAGES_PER_TICK && i + 1 < vids.length) {
                    await sleep(humanDelayMs(1200, { min: 600, max: 2500 }));
                }
            }
            if (!processed && vids.length) accountOrchestratorVidIndex = (start + 1) % vids.length;
        } finally {
            accountOrchestratorBusy = false;
        }
    }

    // ── Queue / templates ────────────────────────────────────────────────────

    function clampBuildTemplateSlot(tpl) {
        return Math.min(BUILD_TEMPLATE_COUNT, Math.max(1, parseInt(tpl, 10) || 1));
    }

    function migrateLegacyBuildKeys() {
        if (GM_getValue(keys.migrated, false)) return;
        const copy = (from, to) => {
            const v = GM_getValue(from);
            if (v !== undefined && v !== null && v !== '' && GM_getValue(to) === undefined) {
                GM_setValue(to, v);
            }
        };
        copy('fmh.build.selectedTemplate.' + world + '.' + villageId, keys.selectedTemplate);
        copy('fmh.build.strategy.' + world + '.' + villageId, keys.strategy);
        copy('fmh.build.fuzzFactor.' + world + '.' + villageId, keys.fuzz);
        copy('fmh.build.delayMs.' + world + '.' + villageId, keys.delay);
        for (let i = 1; i <= BUILD_TEMPLATE_COUNT; i++) {
            copy('fmh.build.pinnedQueue.' + world + '.' + villageId + '.' + i, keys.queue(i));
        }
        GM_setValue(keys.migrated, true);
    }
    migrateLegacyBuildKeys();

    function getStoredWorldLimits() {
        try { return JSON.parse(GM_getValue(keys.worldLimits, '{}')); } catch (e) { return {}; }
    }

    function parseBuildingLimitsFromMain(html) {
        const limits = {};
        const data = parseBuildingMainData(html);
        if (!data) return limits;
        Object.keys(data).forEach(name => {
            const ml = data[name] && data[name].max_level;
            if (ml != null) limits[name] = parseInt(ml, 10);
        });
        // Fehlt ein Gebäude in BuildingMain → auf dieser Welt nicht baubar (max 0).
        BUILDINGS.forEach(b => {
            if (!(b.name in data)) limits[b.name] = 0;
        });
        return limits;
    }

    /** Korrigiert veraltete/kaputte worldLimits (Regex-Parse markierte früher fast alles als 0). */
    function sanitizeWorldLimits(limits, bmainData) {
        if (!bmainData || typeof bmainData !== 'object') return limits || {};
        const out = Object.assign({}, limits || {});
        const inMain = Object.keys(bmainData).filter(n => {
            const ml = bmainData[n] && bmainData[n].max_level;
            return ml != null && parseInt(ml, 10) > 0;
        }).length;
        const withCap = Object.keys(out).filter(n => (parseInt(out[n], 10) || 0) > 0).length;
        if (inMain >= 5 && withCap <= 2) {
            const fresh = {};
            Object.keys(bmainData).forEach(name => {
                const ml = bmainData[name] && bmainData[name].max_level;
                if (ml != null) fresh[name] = parseInt(ml, 10);
            });
            BUILDINGS.forEach(b => {
                if (!(b.name in bmainData)) fresh[b.name] = 0;
            });
            try { log('Welt-Limits neu aus Hauptgebäude (alter Cache unvollständig – Markt-only-Bau vermieden)', 'skip', 'build'); } catch (_) { /* */ }
            return fresh;
        }
        return out;
    }

    function getInactiveBuildings() {
        try { return JSON.parse(GM_getValue(keys.inactiveBuildings, '{}')) || {}; } catch (_) { return {}; }
    }

    function markBuildingInactive(name, reason) {
        const o = getInactiveBuildings();
        if (o[name]) return;
        o[name] = { ts: Date.now(), reason: reason || '' };
        GM_setValue(keys.inactiveBuildings, JSON.stringify(o));
        const label = LABEL_BY_CODE[BUILDINGS.find(b => b.name === name)?.code] || name;
        log(label + ' auf dieser Welt nicht baubar – übersprungen', 'skip', 'build');
    }

    function isBuildErrorInactive(err) {
        const s = String(err || '').toLowerCase();
        return /existiert|nicht verfügbar|nicht verfuegbar|cannot|not available|nicht baubar|kann nicht gebaut|max_level.*0|unbekanntes gebäude/i.test(s);
    }

    /** Weltdaten get_building_info: nur auf der Welt vorhandene Gebäude sind gelistet. */
    function getCachedWorldActiveBuildings() {
        try {
            const cached = JSON.parse(GM_getValue(keys.worldBuildings, 'null'));
            if (cached && cached.set) return cached.set;
        } catch (_) { /* */ }
        return null;
    }

    async function fetchWorldActiveBuildings() {
        try {
            const cached = JSON.parse(GM_getValue(keys.worldBuildings, 'null'));
            if (cached && cached.set && cached.ts > Date.now() - 7 * 24 * 3600 * 1000) return cached.set;
        } catch (_) { /* */ }
        try {
            assertBotProtectionClear();
            await requestGate('background');
            assertBotProtectionClear();
            const r = await fetch('https://' + host + '/interface.php?func=get_building_info', { credentials: 'include' });
            const text = await readGameResponse(r, 'AJAX');
            const doc = new DOMParser().parseFromString(text, 'text/xml');
            const set = {};
            const root = doc.querySelector('config') || doc.documentElement;
            Array.from(root.children || []).forEach(node => {
                if (node.tagName) set[node.tagName.toLowerCase()] = true;
            });
            GM_setValue(keys.worldBuildings, JSON.stringify({ set, ts: Date.now() }));
            return set;
        } catch (_) {
            return null;
        }
    }

    function mergeWorldLimits(limits, worldActive) {
        const out = Object.assign({}, limits || {});
        const activeCount = worldActive ? Object.keys(worldActive).length : 0;
        // Leerer/fehlerhafter get_building_info-Cache darf nicht alle Gebäude deaktivieren.
        if (worldActive && activeCount >= 5) {
            BUILDINGS.forEach(b => {
                if (!worldActive[b.name]) out[b.name] = 0;
            });
        }
        const inactive = getInactiveBuildings();
        Object.keys(inactive).forEach(name => { out[name] = 0; });
        return out;
    }

    function isBuildingWorldActive(name, worldLimits, bmainData, worldActive) {
        if (getInactiveBuildings()[name]) return false;
        const wl = worldLimits || {};
        if (wl[name] === 0) return false;
        if (worldActive && !worldActive[name]) return false;
        if (bmainData && !(name in bmainData)) return false;
        if (bmainData && bmainData[name] && bmainData[name].max_level != null &&
            parseInt(bmainData[name].max_level, 10) === 0) return false;
        return true;
    }

    function getMaxLevelForBuilding(name, code, worldLimits) {
        const codeNum = parseInt(code, 10);
        const def = BUILDINGS.find(x => x.name === name);
        let cap = def ? def.levels : 30;
        if (codeNum === 14) cap = MAX_HIDE_LEVEL;
        if (codeNum === 12) cap = MAX_MARKET_LEVEL;
        if (worldLimits && worldLimits[name] !== undefined) {
            const wl = parseInt(worldLimits[name], 10);
            if (wl === 0) return 0;
            if (wl > 0 && wl < cap) cap = wl;
        }
        return cap;
    }

    function checkPrereqs(code, levels) {
        const prereqs = {
            0: {5:1}, 1: {5:1}, 2: {5:1}, 3: {5:1}, 4: {5:1},
            7: {6:1}, 8: {5:5,9:1}, 9: {5:3}, 10: {5:10,9:5,8:5},
            11: {5:10,8:10}, 12: {5:2,4:2}, 13: {9:1}, 15: {5:20,8:20,12:10}, 16: {5:15}, 17: {5:10}
        };
        const reqs = prereqs[parseInt(code, 10)] || {};
        for (const dep in reqs) {
            if ((levels[dep] || 0) < reqs[dep]) return false;
        }
        return true;
    }

    function simulatedLevelsAt(arr, pos) {
        const simulated = {};
        BUILDINGS.forEach(b => { simulated[b.code] = 0; });
        for (let i = 0; i < pos && i < arr.length; i++) {
            const c = arr[i];
            if (simulated[c] !== undefined) simulated[c]++;
        }
        return simulated;
    }

    function countInQueue(arr, codeStr) {
        let n = 0;
        for (let i = 0; i < arr.length; i++) if (arr[i] === codeStr) n++;
        return n;
    }

    function insertFuzzBuilding(arr, what, minIndex, worldLimits) {
        const code = parseInt(what, 10);
        const b = BUILDINGS[code];
        if (!b) return false;
        const maxLevel = getMaxLevelForBuilding(b.name, what, worldLimits);
        if (maxLevel <= 0 || countInQueue(arr, what) >= maxLevel) return false;
        const valid = [];
        for (let pos = Math.max(minIndex, 0); pos <= arr.length; pos++) {
            if (checkPrereqs(what, simulatedLevelsAt(arr, pos))) valid.push(pos);
        }
        if (!valid.length) return false;
        arr.splice(valid[Math.floor(Math.random() * valid.length)], 0, what);
        return true;
    }

    function applyFuzzInjections(baseQueue, factor, strategy, worldLimits) {
        const copy = baseQueue.slice();
        const f = Math.max(0, Math.min(10, parseInt(factor, 10) || 0));
        if (f === 0) return copy;
        let total = f * 2;
        if (strategy === 2 && f >= 4) total += Math.floor(f * 1.5);
        for (let i = 0; i < total; i++) {
            const choices = [];
            const wl = worldLimits || getStoredWorldLimits();
            if (countInQueue(copy, '14') < getMaxLevelForBuilding('hide', '14', wl)) choices.push('14');
            if (countInQueue(copy, '12') < getMaxLevelForBuilding('market', '12', wl)) choices.push('12');
            if (strategy === 2 && f >= 4) {
                ['4', '9', '10'].forEach(c => {
                    const bn = BUILDINGS[parseInt(c, 10)];
                    if (bn && countInQueue(copy, c) < getMaxLevelForBuilding(bn.name, c, wl)) choices.push(c);
                });
                if (f >= 6 && countInQueue(copy, '8') < getMaxLevelForBuilding('smith', '8', wl)) choices.push('8');
                if (f >= 8 && countInQueue(copy, '11') < getMaxLevelForBuilding('garage', '11', wl)) choices.push('11');
            }
            if (!choices.length) break;
            if (!insertFuzzBuilding(copy, choices[Math.floor(Math.random() * choices.length)], FUZZ_MIN_INDEX, wl)) break;
        }
        return copy;
    }

    function buildTemplateQueue(strategy, fuzz, worldLimits) {
        const base = strategy === 1 ? Q_MINEN.slice() : Q_BALANCED.slice();
        return applyFuzzInjections(base, fuzz, strategy === 1 ? 1 : 2, worldLimits);
    }

    function getTemplateDisplayName(tpl) {
        const t = clampBuildTemplateSlot(tpl);
        if (t === WALL_ONLY_TEMPLATE_SLOT) return 'Wall 20 (Vorlage 10)';
        return t === ZUFALLSSTART_TPL ? 'Zufallsstart (Vorlage 1)' : ('Vorlage ' + t);
    }

    function initVillageZufallsstart(wl) {
        const q = buildTemplateQueue(1, MAX_FUZZ, wl || getStoredWorldLimits());
        saveQueue(ZUFALLSSTART_TPL, q);
        setActiveTemplate(ZUFALLSSTART_TPL);
        GM_setValue(keys.strategy, 1);
        GM_setValue(keys.fuzz, MAX_FUZZ);
        GM_setValue(keys.initDone, true);
        return q;
    }

    function getActiveTemplate() {
        const el = document.getElementById('fmh-lite-template');
        if (el && el.value) {
            return clampBuildTemplateSlot(el.value);
        }
        return clampBuildTemplateSlot(GM_getValue(keys.selectedTemplate, '1'));
    }

    function resolveBuildTemplateMeta(vid) {
        const v = vid != null ? String(vid) : villageId;
        const groups = getVillageGroups(v);
        for (let i = 0; i < groups.length; i++) {
            const g = getAllGroupDefs().find(x => x.id === groups[i]);
            if (g && g.buildTemplate) {
                return {
                    tpl: clampBuildTemplateSlot(g.buildTemplate),
                    source: 'group',
                    groupId: g.id,
                    groupLabel: g.label || g.id
                };
            }
        }
        if (v !== villageId) {
            const vk = makeVillageKeys(v);
            return {
                tpl: clampBuildTemplateSlot(GM_getValue(vk.selectedTemplate, '1')),
                source: 'village'
            };
        }
        return { tpl: getActiveTemplate(), source: 'selected' };
    }

    function formatBuildTemplateSource(meta) {
        if (!meta || meta.source !== 'group') return '';
        return ' (Gruppe „' + meta.groupLabel + '“ → ' + getTemplateDisplayName(meta.tpl) + ')';
    }

    function resolveBuildTemplateForVillage(vid) {
        return resolveBuildTemplateMeta(vid).tpl;
    }

    function setActiveTemplate(tpl, opts) {
        opts = opts || {};
        const t = clampBuildTemplateSlot(tpl);
        GM_setValue(keys.selectedTemplate, t);
        const el = document.getElementById('fmh-lite-template');
        if (el) el.value = String(t);
        if (!opts.skipMainRefresh) refreshMainBuildingQueueEditor(t);
        if (!opts.skipPreview) refreshQueuePreview({ skipMainSync: true });
        return t;
    }

    function getQueue(tpl) {
        const t = tpl || getActiveTemplate();
        try {
            return normalizeQueue(JSON.parse(GM_getValue(keys.queue(t), '[]')));
        } catch (e) {
            return [];
        }
    }

    function saveQueue(tpl, q, opts) {
        opts = opts || {};
        const t = tpl || getActiveTemplate();
        GM_setValue(keys.queue(t), JSON.stringify(normalizeQueue(q)));
        if (!opts.skipMainRefresh) refreshMainBuildingQueueEditor(t);
        refreshQueuePreview({ skipMainSync: true });
        writeOwnRegistry();
    }

    function getAccountQueue(tpl) {
        const t = tpl || getActiveTemplate();
        try {
            return normalizeQueue(JSON.parse(GM_getValue(keys.accountQueue(t), '[]')));
        } catch (e) {
            return [];
        }
    }

    function saveAccountQueue(tpl, q) {
        GM_setValue(keys.accountQueue(tpl || getActiveTemplate()), JSON.stringify(normalizeQueue(q)));
    }

    // ── Account-Manager Vorlagen (Base64-Export / DOM) ───────────────────────
    // Binär-IDs aus Accountmanager.e54082.js_ / AM-Export (≠ FMH 0–17).
    const AM_BLOB_BUILDING = {
        0: 'main', 9: 'main', 1: 'barracks', 2: 'stable', 3: 'garage', 7: 'snob', 8: 'smith',
        10: 'place', 11: 'market', 12: 'wood', 13: 'stone', 14: 'iron', 15: 'farm',
        16: 'storage', 17: 'hide', 18: 'wall'
    };
    const AM_NAME_TO_BLOB = {
        main: 0, barracks: 1, stable: 2, garage: 3, snob: 7, smith: 8,
        place: 10, market: 11, wood: 12, stone: 13, iron: 14, farm: 15,
        storage: 16, hide: 17, wall: 18
    };

    function amBuildingNameToCode(name) {
        const n = String(name || '').toLowerCase();
        for (let i = 0; i < BUILDINGS.length; i++) {
            if (BUILDINGS[i].name === n) return BUILDINGS[i].code;
        }
        return null;
    }

    function expandAmBuildingSteps(buildingName, levels) {
        const code = amBuildingNameToCode(buildingName);
        if (!code || levels < 1) return [];
        const out = [];
        for (let i = 0; i < levels; i++) out.push(code);
        return out;
    }

    function parseAccountManagerQueueFromDom(root) {
        const ul = (root || document).querySelector('#template_queue');
        if (!ul) return null;
        const queue = [];
        ul.querySelectorAll('li.sortable_row').forEach(li => {
            const building = li.getAttribute('data-building') || (li.dataset && li.dataset.building);
            const rel = li.querySelector('.level_relative');
            const m = rel && rel.textContent.match(/(\d+)/);
            const levels = m ? parseInt(m[1], 10) : 0;
            if (building && levels > 0) queue.push.apply(queue, expandAmBuildingSteps(building, levels));
        });
        return queue.length ? normalizeQueue(queue) : null;
    }

    function importAccountManagerQueueToSlot(queue, tpl, opts, label) {
        if (!queue || !queue.length) return { ok: false, error: 'Keine Gebäude in Vorlage erkannt', queue: [] };
        const slot = clampBuildTemplateSlot(tpl || getActiveTemplate());
        saveQueue(slot, queue);
        if (opts && opts.saveAccount) saveAccountQueue(slot, queue);
        if (opts && opts.setActive) setActiveTemplate(slot, { skipMainRefresh: true });
        GM_setValue(keys.initDone, true);
        log((label || 'AM-Import') + ' → Vorlage ' + slot + ' (' + queue.length + ' Schritte)', 'ok', 'build');
        return { ok: true, slot, queue };
    }

    function accountManagerBytesFromBase64(b64) {
        const s = String(b64 || '').replace(/\s+/g, '');
        if (!s) return null;
        try {
            const bin = atob(s);
            const out = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
            return out;
        } catch (_) {
            return null;
        }
    }

    function splitAccountManagerBuffer(buf) {
        const marker = [0xf4, 0x80, 0x80, 0x80];
        let nameStart = -1, nameEnd = -1, dataEnd = buf.length;
        for (let i = 0; i <= buf.length - 4; i++) {
            if (buf[i] === marker[0] && buf[i + 1] === marker[1] &&
                buf[i + 2] === marker[2] && buf[i + 3] === marker[3]) {
                if (nameStart < 0) {
                    nameStart = i + 4;
                    dataEnd = i;
                } else {
                    nameEnd = i;
                    break;
                }
            }
        }
        let name = '';
        if (nameStart >= 0 && nameEnd > nameStart) {
            name = new TextDecoder('utf-8').decode(buf.slice(nameStart, nameEnd))
                .replace(/^[^\x20-\x7E\u00C0-\u024F]+/, '').trim();
        }
        return { data: buf.slice(0, dataEnd), name };
    }

    function decodeAccountManagerTemplate(b64) {
        const buf = accountManagerBytesFromBase64(b64);
        if (!buf || !buf.length) {
            return { ok: false, error: 'Ungültiger Base64-String', name: '', queue: [] };
        }
        const { data, name } = splitAccountManagerBuffer(buf);
        const queue = [];
        let i = (data.length >= 4 && data[1] === 1 && data[2] === 0 && data[3] === 1) ? 4 : 0;
        while (i < data.length - 1) {
            const blobId = data[i], levels = data[i + 1];
            const building = AM_BLOB_BUILDING[blobId];
            if (building && levels >= 1 && levels <= 30) {
                queue.push.apply(queue, expandAmBuildingSteps(building, levels));
                i += 2;
            } else {
                i += 1;
            }
        }
        const q = normalizeQueue(queue);
        if (!q.length) {
            return { ok: false, error: 'Keine Gebäude in Vorlage erkannt', name, queue: [] };
        }
        return { ok: true, name, queue: q };
    }

    function compressQueueToAmEntries(queue) {
        const entries = [];
        normalizeQueue(queue).forEach(code => {
            const name = NAME_BY_CODE[code];
            if (!name || AM_NAME_TO_BLOB[name] == null) return;
            const last = entries[entries.length - 1];
            if (last && last.name === name) last.levels++;
            else entries.push({ name, levels: 1 });
        });
        return entries;
    }

    function encodeAccountManagerTemplate(queue, templateName) {
        const entries = compressQueueToAmEntries(queue);
        if (!entries.length) return { ok: false, error: 'Queue leer oder nicht AM-fähig', b64: '' };
        const parts = [0x50, 0x01, 0x00, 0x01];
        entries.forEach(e => parts.push(AM_NAME_TO_BLOB[e.name], e.levels));
        const marker = [0xf4, 0x80, 0x80, 0x80];
        const name = String(templateName || 'FMH Export').trim() || 'FMH Export';
        const nameBytes = new TextEncoder().encode(name);
        parts.push.apply(parts, marker);
        for (let i = 0; i < nameBytes.length; i++) parts.push(nameBytes[i]);
        parts.push.apply(parts, marker);
        parts.push(0x34);
        let bin = '';
        for (let i = 0; i < parts.length; i++) bin += String.fromCharCode(parts[i]);
        return { ok: true, name, b64: btoa(bin), steps: queue.length, entries: entries.length };
    }

    function copyTextToClipboardDom(text) {
        const s = String(text || '');
        if (!s) return false;
        const panel = document.getElementById('fmh-lite-panel');
        const ta = document.createElement('textarea');
        ta.value = s;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;z-index:2147483647;';
        (panel || document.body).appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, s.length);
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
        ta.remove();
        return ok;
    }

    /** Clipboard: GM_setClipboard (auch nach langem Export ohne Klick-Geste), sonst DOM-Fallback. */
    function copyTextToClipboard(text) {
        const s = String(text || '');
        if (!s) return Promise.resolve(false);
        if (typeof GM_setClipboard === 'function') {
            try {
                GM_setClipboard(s, { type: 'text', mimetype: 'text/plain' });
                return Promise.resolve(true);
            } catch (_) {
                try {
                    GM_setClipboard(s);
                    return Promise.resolve(true);
                } catch (_2) { /* DOM-Fallback */ }
            }
        }
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(s).then(() => true).catch(() => copyTextToClipboardDom(s));
        }
        return Promise.resolve(copyTextToClipboardDom(s));
    }

    function showGroupExportFallback(text) {
        const ta = document.getElementById('fmh-lite-hub-export-out');
        if (!ta) return;
        ta.value = String(text || '');
        ta.style.display = ta.value ? 'block' : 'none';
        if (ta.value) {
            ta.focus();
            ta.select();
        }
    }

    function exportAccountManagerTemplateToClipboard(queue, templateName) {
        const enc = encodeAccountManagerTemplate(queue, templateName);
        if (!enc.ok) return Promise.resolve(enc);
        return copyTextToClipboard(enc.b64).then(copied => Object.assign({}, enc, { copied }));
    }

    function extractAccountManagerBase64Blocks(text) {
        return (String(text || '').match(/[A-Za-z0-9+/]{40,}={0,2}/g) || []).filter(Boolean);
    }

    function formatAccountManagerPreview(decoded, maxSteps) {
        if (!decoded || !decoded.ok) return decoded && decoded.error ? decoded.error : 'Import fehlgeschlagen';
        const limit = maxSteps || 12;
        const counts = {};
        const parts = [];
        for (let i = 0; i < decoded.queue.length && parts.length < limit; i++) {
            const code = decoded.queue[i];
            counts[code] = (counts[code] || 0) + 1;
            parts.push((LABEL_BY_CODE[code] || NAME_BY_CODE[code] || code) + ' ' + counts[code]);
        }
        let text = (decoded.name ? '„' + decoded.name + '“ · ' : '') + decoded.queue.length + ' Schritte';
        text += '\n' + parts.join(' · ');
        if (decoded.queue.length > limit) text += ' · …';
        return text;
    }

    function importAccountManagerTemplateToSlot(b64, tpl, opts) {
        const decoded = decodeAccountManagerTemplate(b64);
        if (!decoded.ok) return decoded;
        const label = decoded.name ? ('AM „' + decoded.name + '“') : 'AM-Import';
        return Object.assign({ name: decoded.name },
            importAccountManagerQueueToSlot(decoded.queue, tpl, opts, label));
    }

    function importAccountManagerPageQueueToSlot(tpl, opts) {
        const queue = parseAccountManagerQueueFromDom();
        if (!queue) return { ok: false, error: 'Keine #template_queue auf dieser Seite gefunden', queue: [] };
        const title = document.querySelector('h3');
        const m = title && title.textContent.match(/Vorlage bearbeiten:\s*(.+)/i);
        const label = m ? ('AM „' + m[1].trim() + '“ (Seite)') : 'AM-Seite';
        return importAccountManagerQueueToSlot(queue, tpl, opts, label);
    }

    function importAccountManagerTemplatesFromText(text, startSlot, opts) {
        const blocks = extractAccountManagerBase64Blocks(text);
        if (!blocks.length) return { ok: false, error: 'Kein Base64-Block gefunden', results: [] };
        let slot = clampBuildTemplateSlot(startSlot || 3);
        const results = [];
        for (let i = 0; i < blocks.length && slot <= BUILD_TEMPLATE_COUNT; i++, slot++) {
            const r = importAccountManagerTemplateToSlot(blocks[i], slot, Object.assign({}, opts, { setActive: i === 0 && !!(opts && opts.setActive) }));
            results.push(r);
            if (!r.ok) break;
        }
        return { ok: results.length > 0 && results.every(r => r.ok), results };
    }

    function previewAccountManagerImport(text) {
        const blocks = extractAccountManagerBase64Blocks(text);
        if (!blocks.length) return 'Kein Base64-Block erkannt.';
        if (blocks.length === 1) return formatAccountManagerPreview(decodeAccountManagerTemplate(blocks[0]), 14);
        return blocks.map((b, i) => {
            const d = decodeAccountManagerTemplate(b);
            return 'Vorlage ' + (i + 1) + ': ' + formatAccountManagerPreview(d, 8);
        }).join('\n\n');
    }

    function getAccountActiveTemplate() {
        return clampBuildTemplateSlot(GM_getValue(keys.accountSelectedTemplate, '1'));
    }

    function setAccountActiveTemplate(tpl) {
        GM_setValue(keys.accountSelectedTemplate, clampBuildTemplateSlot(tpl));
    }

    function getDefaultFuzz() {
        if (GM_getValue(keys.fuzz) !== undefined) {
            return Math.max(0, Math.min(10, parseInt(GM_getValue(keys.fuzz, String(DEFAULT_FUZZ)), 10) || DEFAULT_FUZZ));
        }
        const af = parseInt(GM_getValue(keys.accountFuzz, String(DEFAULT_FUZZ)), 10);
        return Math.max(0, Math.min(10, isNaN(af) ? DEFAULT_FUZZ : af));
    }

    function ensureAccountDefaultTemplates() {
        if (!GM_getValue(keys.accountInitDone, false)) {
            GM_setValue(keys.accountStrategy, 1);
            GM_setValue(keys.accountFuzz, MAX_FUZZ);
            setAccountActiveTemplate(ZUFALLSSTART_TPL);
            GM_setValue(keys.accountInitDone, true);
        }
    }

    function ensureDefaultTemplates() {
        ensureAccountDefaultTemplates();
        const wl = getStoredWorldLimits();
        if (!GM_getValue(keys.initDone, false) && !getQueue(ZUFALLSSTART_TPL).length) {
            const q = initVillageZufallsstart(wl);
            log('Zufallsstart: Minen + Fuzz ' + MAX_FUZZ + ' (' + q.length + ' Schritte)', 'ok', 'build');
        } else {
            const fuzz = getDefaultFuzz();
            if (GM_getValue(keys.fuzz) === undefined) GM_setValue(keys.fuzz, fuzz);
            if (GM_getValue(keys.strategy) === undefined) {
                GM_setValue(keys.strategy, parseInt(GM_getValue(keys.accountStrategy, '1'), 10) || 1);
            }
            for (let i = 2; i <= 2; i++) {
                if (!getQueue(i).length) {
                    const aq = getAccountQueue(i);
                    if (aq.length) saveQueue(i, aq.slice());
                    else saveQueue(i, buildTemplateQueue(2, fuzz, wl));
                }
            }
        }
        if (GM_getValue(keys.selectedTemplate) === undefined) {
            setActiveTemplate(getAccountActiveTemplate());
        }
        if (!getQueue(WALL_ONLY_TEMPLATE_SLOT).length) {
            saveQueue(WALL_ONLY_TEMPLATE_SLOT, Q_WALL_ONLY_20.slice());
        }
    }

    function saveCurrentAsAccountTemplate(tpl) {
        const t = tpl || getActiveTemplate();
        syncQueueFromMainEditorIfOpen();
        const q = getQueue(t);
        if (!q.length) {
            alert('Vorlage ' + t + ' ist leer – nichts zu speichern.');
            return false;
        }
        saveAccountQueue(t, q);
        GM_setValue(keys.accountStrategy, parseInt(GM_getValue(keys.strategy, '2'), 10) || 2);
        GM_setValue(keys.accountFuzz, getDefaultFuzz());
        setAccountActiveTemplate(t);
        hubLog('Account-Vorlage ' + t + ' gespeichert (' + q.length + ' Schritte)');
        return true;
    }

    function loadAccountTemplateToVillage(tpl) {
        const t = tpl || getAccountActiveTemplate();
        const q = getAccountQueue(t);
        if (!q.length) {
            alert('Account-Vorlage ' + t + ' ist leer.');
            return false;
        }
        saveQueue(t, q.slice());
        setActiveTemplate(t, { skipMainRefresh: true });
        const strat = parseInt(GM_getValue(keys.accountStrategy, '2'), 10) || 2;
        const fuzz = parseInt(GM_getValue(keys.accountFuzz, String(DEFAULT_FUZZ)), 10) || DEFAULT_FUZZ;
        GM_setValue(keys.strategy, strat);
        GM_setValue(keys.fuzz, fuzz);
        GM_setValue(keys.initDone, true);
        syncSetupFromStorage();
        hubLog('Account-Vorlage ' + t + ' geladen (' + q.length + ' Schritte)');
        return true;
    }

    function broadcastAccountTemplate(tpl) {
        const t = tpl || getActiveTemplate();
        if (!saveCurrentAsAccountTemplate(t)) return false;
        postCommand({ type: 'account', value: ACCOUNT_KEY }, 'applyAccountTemplate', { tpl: t });
        hubLog('Account-Vorlage ' + t + ' an alle Dörfer dieses Accounts gesendet');
        return true;
    }

    function applyAccountTemplatePayload(payload) {
        const t = clampBuildTemplateSlot((payload && payload.tpl) || getAccountActiveTemplate());
        loadAccountTemplateToVillage(t);
    }

    function buildBuildQueuePayload(tpl) {
        const t = tpl || getActiveTemplate();
        syncQueueFromMainEditorIfOpen();
        const q = getQueue(t);
        if (!q.length) return null;
        return {
            tpl: t,
            queue: q.slice(),
            strategy: parseInt(GM_getValue(keys.strategy, '2'), 10) || 2,
            fuzz: getDefaultFuzz()
        };
    }

    function buildQueueAppliesToThisVillage(payload) {
        const gid = payload && payload.groupId;
        if (!gid) return true;
        return villageMatchesGroupCommand(gid);
    }

    function entryInBuildGroup(entry, groupId) {
        if (!entry) return false;
        if (!groupId || groupId === 'alle' || groupId === 'alle_accounts') return true;
        if (groupId === 'ohne') return !getEntryGroups(entry).length;
        return getEntryGroups(entry).indexOf(groupId) >= 0;
    }

    function listBuildGroupTargets(groupId) {
        const out = [];
        const seen = new Set();
        const pushEntry = (entry) => {
            const vid = String((entry && entry.villageId) || '');
            if (!vid || seen.has(vid)) return;
            if (!entryInBuildGroup(entry, groupId)) return;
            seen.add(vid);
            out.push(entry);
        };
        readRegistry(true).forEach(t => {
            if (!t || !t.villageId) return;
            if (groupId === 'alle_accounts') { pushEntry(t); return; }
            if (groupId === 'alle') {
                if (t.world === world && String(t.playerId) === String(gd.player.id)) pushEntry(t);
                return;
            }
            pushEntry(t);
        });
        if (groupId !== 'alle_accounts') {
            try {
                const prefix = 'fmh.lite.villageGroups.' + world + '.';
                (GM_listValues() || []).forEach(key => {
                    if (!key.startsWith(prefix) || key.endsWith('.migrated')) return;
                    const vid = key.slice(prefix.length);
                    pushEntry({
                        villageId: vid,
                        world: world,
                        playerId: gd.player.id,
                        groups: getVillageGroups(vid)
                    });
                });
            } catch (_) { /* */ }
        }
        return out;
    }

    function postBuildQueueCommands(groupId, payload) {
        if (groupId === 'alle_accounts') {
            postCommand({ type: 'all' }, 'applyBuildQueue', payload);
        } else if (groupId === 'alle') {
            postCommand({ type: 'account', value: ACCOUNT_KEY }, 'applyBuildQueue', payload);
        } else if (groupId) {
            postCommand({ type: 'group', value: groupId }, 'applyBuildQueue', payload);
        }
        return listBuildGroupTargets(groupId);
    }

    function refreshMainBuildingQueueEditor(tpl) {
        const bridge = window.__fmhMainBuildingSync;
        if (bridge && bridge.reloadFromStorage && document.getElementById('fmh-queue')) {
            bridge.reloadFromStorage(tpl != null ? tpl : getActiveTemplate());
            return;
        }
        if (!window.jQuery || !document.getElementById('fmh-queue')) return;
        const $ = window.jQuery;
        const sel = document.getElementById('fmh-template');
        if (!sel) return;
        const t = String(tpl != null ? clampBuildTemplateSlot(tpl) : getActiveTemplate());
        sel.value = t;
        $(sel).trigger('change');
    }

    function applyBuildQueuePayload(payload) {
        if (!buildQueueAppliesToThisVillage(payload)) return;
        const p = payload || {};
        const t = clampBuildTemplateSlot(p.tpl || getActiveTemplate());
        const q = normalizeQueue(p.queue);
        if (!q.length) {
            loadAccountTemplateToVillage(t);
            refreshMainBuildingQueueEditor();
            return;
        }
        saveQueue(t, q.slice());
        saveAccountQueue(t, q.slice());
        setActiveTemplate(t, { skipMainRefresh: true });
        if (p.strategy != null) GM_setValue(keys.strategy, parseInt(p.strategy, 10) || 2);
        if (p.fuzz != null) GM_setValue(keys.fuzz, parseInt(p.fuzz, 10) || DEFAULT_FUZZ);
        GM_setValue(keys.accountStrategy, parseInt(p.strategy, 10) || parseInt(GM_getValue(keys.strategy, '2'), 10) || 2);
        GM_setValue(keys.accountFuzz, parseInt(p.fuzz, 10) || getDefaultFuzz());
        setAccountActiveTemplate(t);
        GM_setValue(keys.initDone, true);
        syncSetupFromStorage();
        log('Bau-Queue empfangen (Vorlage ' + t + ', ' + q.length + ' Schritte)', 'ok', 'build');
        hubLog('Bau-Queue → ' + gd.village.name + ' (V' + t + ', ' + q.length + ' Schritte)');
    }

    function sendBuildQueueToGroup(groupId, tpl) {
        if (!groupId) return false;
        const payload = buildBuildQueuePayload(tpl);
        if (!payload) {
            alert('Aktuelle Vorlage ist leer – nichts zu senden.');
            return false;
        }
        payload.groupId = groupId;
        saveAccountQueue(payload.tpl, payload.queue);
        GM_setValue(keys.accountStrategy, payload.strategy);
        GM_setValue(keys.accountFuzz, payload.fuzz);
        setAccountActiveTemplate(payload.tpl);
        const targets = postBuildQueueCommands(groupId, payload);
        const openTabs = readRegistry(true).filter(t => t && t.villageId && entryInBuildGroup(t, groupId)).length;
        hubLog('Bau-Queue gesendet → ' + exportScopeLabel(groupId) +
            ' (V' + payload.tpl + ', ' + payload.queue.length + ' Schritte, ' +
            targets.length + ' Dörfer' + (openTabs !== targets.length ? ', ' + openTabs + ' Tabs offen' : '') + ')');
        if (!openTabs && groupId !== 'alle' && groupId !== 'alle_accounts') {
            hubLog('⚠ Kein offener Bot-Tab in „' + exportScopeLabel(groupId) + '“ – Befehl wird bei Tab-Start ausgeführt');
        }
        panelSettingOk('Bau-Queue an „' + exportScopeLabel(groupId) + '“ gesendet.');
        return true;
    }

    function syncQueueFromMainEditorIfOpen() {
        const bridge = window.__fmhMainBuildingSync;
        if (bridge && bridge.persistFromDom && document.getElementById('fmh-queue')) {
            bridge.persistFromDom();
            return;
        }
        if (!document.getElementById('fmh-queue') || !window.jQuery) return;
        const $ = window.jQuery;
        const data = [];
        $('td[role="fmh-element"]').each(function() {
            const raw = $(this).attr('data-code');
            const code = raw != null && raw !== '' ? parseInt(raw, 10) : NaN;
            data.push(isNaN(code) ? '-' : String(code));
        });
        while (data.length > 0 && data[data.length - 1] === '-') data.pop();
        saveQueue(getActiveTemplate(), data, { skipMainRefresh: true });
    }

    function readVillageLevels(buildings) {
        const src = buildings || (gd.village && gd.village.buildings) || {};
        const levels = {};
        BUILDINGS.forEach(b => { levels[b.name] = parseInt(src[b.name], 10) || 0; });
        return levels;
    }

    const MINE_BUILDING_NAMES = ['wood', 'stone', 'iron'];
    const MINE_BUILDING_CODES = ['0', '1', '2'];

    function getMineLevelsFromBuildings(buildings) {
        const v = readVillageLevels(buildings);
        return { wood: v.wood || 0, stone: v.stone || 0, iron: v.iron || 0 };
    }

    function computeMineBalanceTarget(levels) {
        return Math.max(levels.wood || 0, levels.stone || 0, levels.iron || 0);
    }

    function readMineSyncTargetFromUi() {
        const el = document.getElementById('fmh-lite-mine-sync-target');
        if (!el) return 0;
        return parseInt(el.value, 10) || 0;
    }

    /** Ziel-Stufe: UI → Parameter → Prompt (Vorschlag = höchste aktuelle Mine). */
    function resolveMineSyncTargetInput(levels, explicitTarget) {
        let n = parseInt(explicitTarget, 10) || 0;
        if (n > 0 && n <= 30) return n;
        n = readMineSyncTargetFromUi();
        if (n > 0 && n <= 30) return n;
        const suggested = computeMineBalanceTarget(levels);
        const ans = prompt(
            'Ziel-Stufe für Holz, Lehm und Eisen (1–30):\n\nAktuell: ' + formatMineLevelsShort(levels),
            String(suggested)
        );
        if (ans === null) return 0;
        n = parseInt(String(ans).trim(), 10);
        if (n < 1 || n > 30) {
            alert('Ungültige Ziel-Stufe (1–30).');
            return 0;
        }
        const inp = document.getElementById('fmh-lite-mine-sync-target');
        if (inp) inp.value = String(n);
        return n;
    }

    /**
     * Volle Minen-Vorlage Stufe 1…Ziel (je Runde Holz/Lehm/Eisen).
     * findNextQueueStep zählt pro Code mit: 1. Eintrag = Stufe 1, 2. = Stufe 2, …
     * → bereits gebaute Stufen müssen in der Queue stehen, sonst baut er nur die letzten Schritte.
     */
    function buildMineBalanceQueue(target) {
        const tgt = parseInt(target, 10) || 0;
        const q = [];
        for (let lv = 1; lv <= tgt; lv++) {
            for (let i = 0; i < 3; i++) q.push(MINE_BUILDING_CODES[i]);
        }
        return q;
    }

    function parseMineTargetLevelFromQueueLabel(label) {
        const txt = String(label || '');
        const m = txt.match(/(?:stufe|level|lvl)\s*(\d{1,2})/i) || txt.match(/(\d{1,2})\s*$/);
        return m ? (parseInt(m[1], 10) || 0) : 0;
    }

    /** Aktuelle Minen + bereits in der Bauschleife geplante Stufen. */
    function getEffectiveMineLevels(buildings, html) {
        const levels = getMineLevelsFromBuildings(buildings);
        if (!html) return levels;
        parseBuildQueue(html).forEach(item => {
            const n = item && item.name;
            if (MINE_BUILDING_NAMES.indexOf(n) < 0) return;
            const lv = item.targetLevel || parseMineTargetLevelFromQueueLabel(item.label);
            if (lv > 0) levels[n] = Math.max(levels[n] || 0, lv);
        });
        return levels;
    }

    function isMineBalanceComplete(levelsOrBuildings, target) {
        const levels = levelsOrBuildings && levelsOrBuildings.wood != null
            ? levelsOrBuildings
            : getMineLevelsFromBuildings(levelsOrBuildings);
        const tgt = parseInt(target, 10) || 0;
        return (levels.wood || 0) >= tgt && (levels.stone || 0) >= tgt && (levels.iron || 0) >= tgt;
    }

    /** Ziel aus gespeichertem Wert, UI-Feld oder Queue-Länge (manuell verlängerte Vorlage). */
    function inferMineBalanceTargetFromQueue(queue) {
        const q = normalizeQueue(queue || []);
        let max = 0;
        MINE_BUILDING_CODES.forEach(code => {
            const n = q.filter(x => String(x) === String(code)).length;
            if (n > max) max = n;
        });
        return max;
    }

    function resolveMineSyncTarget(mineSync, queue) {
        const stored = parseInt(mineSync && mineSync.target, 10) || 0;
        const inferred = inferMineBalanceTargetFromQueue(queue);
        const ui = readMineSyncTargetFromUi();
        return Math.max(stored, inferred, ui);
    }

    function remainingMineUpgradeOrders(levels, target) {
        const tgt = parseInt(target, 10) || 0;
        let sum = 0;
        MINE_BUILDING_NAMES.forEach(m => {
            const cur = parseInt(levels[m], 10) || 0;
            if (cur < tgt) sum += (tgt - cur);
        });
        return sum;
    }

    function isMineBuildStep(next) {
        return !!(next && MINE_BUILDING_NAMES.indexOf(next.name) >= 0);
    }

    function syncMineSyncTargetFromQueue(mineSync, queue) {
        const resolved = resolveMineSyncTarget(mineSync, queue);
        if (resolved >= 1 && resolved <= 30 && mineSync && resolved !== mineSync.target) {
            mineSync.target = resolved;
            saveMineSyncState(mineSync);
        }
        return resolved;
    }

    function shouldCompleteMineSyncActual(buildings, mineSync) {
        const target = parseInt(mineSync && mineSync.target, 10) || 0;
        if (target < 1) return false;
        return isMineBalanceComplete(getMineLevelsFromBuildings(buildings), target);
    }

    function finishMineSyncRun(mineSync, target, reason) {
        if (!mineSync || mineSync.notified) return;
        mineSync.notified = true;
        saveMineSyncState(mineSync);
        postMineRestartReadyPing(mineSync.playerName || gd.player.name, mineSync.villageName || gd.village.name);
        log('Minen-Ausgleich fertig (Ziel ' + target + (reason ? ', ' + reason : '') + ')', 'done', 'build');
        hubLog('Minen fertig → ' + (mineSync.villageName || gd.village.name) + ' (Neustart-Ping)');
        clearMineSyncState(true);
        setBuildRunEnabled(false);
        if (buildTimer) { clearTimeout(buildTimer); clearInterval(buildTimer); buildTimer = null; }
        syncSmartSleepState();
        updateStatusPills();
    }

    function mineSyncTemplateSlot(st, fallbackTpl) {
        return (st && (st.tpl != null ? st.tpl : st.savedTpl)) || fallbackTpl || getActiveTemplate();
    }

    /** Vorlage leeren und volle Minen-Queue (Stufe 1…Ziel) schreiben. */
    function applyMineBalanceToTemplate(buildings, html, tpl, targetLevel) {
        const levels = getEffectiveMineLevels(buildings, html);
        const tgt = parseInt(targetLevel, 10) || 0;
        const queue = buildMineBalanceQueue(tgt);
        saveQueue(tpl || getActiveTemplate(), queue);
        return { levels: levels, target: tgt, queue: queue };
    }

    function loadMineSyncState() {
        try {
            const raw = JSON.parse(GM_getValue(keys.mineSync, 'null'));
            if (!raw || !raw.active) return null;
            return raw;
        } catch (_) {
            return null;
        }
    }

    function saveMineSyncState(st) {
        if (!st || !st.active) {
            GM_deleteValue(keys.mineSync);
            return;
        }
        GM_setValue(keys.mineSync, JSON.stringify(st));
        writeOwnRegistry(true);
    }

    function clearMineSyncState(restoreQueue) {
        const st = loadMineSyncState();
        if (st && restoreQueue) {
            const tpl = mineSyncTemplateSlot(st, getActiveTemplate());
            saveQueue(tpl, st.savedQueue || []);
        }
        GM_deleteValue(keys.mineSync);
        writeOwnRegistry(true);
        refreshQueuePreview();
    }

    function formatMineLevelsShort(levels) {
        return 'Holz ' + (levels.wood || 0) + ' · Lehm ' + (levels.stone || 0) + ' · Eisen ' + (levels.iron || 0);
    }

    function startMineSyncWithLevels(buildings, html, targetLevel) {
        const tpl = resolveBuildTemplateForVillage();
        const savedQueue = getQueue(tpl).slice();
        const levels = getEffectiveMineLevels(buildings, html);
        const target = parseInt(targetLevel, 10) || 0;
        if (target < 1 || target > 30) {
            return { ok: false, error: 'Keine gültige Ziel-Stufe (1–30).' };
        }
        if (isMineBalanceComplete(getMineLevelsFromBuildings(buildings), target)) {
            return { ok: false, error: 'Minen bereits auf Stufe ' + target + ' (' +
                formatMineLevelsShort(getMineLevelsFromBuildings(buildings)) + ')' };
        }
        const applied = applyMineBalanceToTemplate(buildings, html, tpl, target);
        const queue = applied.queue;
        if (!queue.length) {
            saveQueue(tpl, savedQueue);
            return { ok: false, error: 'Keine Minen-Schritte nötig' };
        }
        const st = {
            active: true,
            target: target,
            startLevels: levels,
            tpl: tpl,
            savedTpl: tpl,
            savedQueue: savedQueue,
            playerName: gd.player.name,
            villageName: gd.village.name,
            notified: false,
            startedAt: Date.now()
        };
        saveMineSyncState(st);
        setBuildRunEnabled(true);
        buildWaitUntil = 0;
        persistBuildWaitUntil();
        scheduleBuildLoop();
        syncSmartSleepState();
        refreshQueuePreview();
        log('Minen-Ausgleich → Stufe ' + target + ' (' + formatMineLevelsShort(levels) + ', Vorlage ' +
            tpl + ' mit ' + queue.length + ' Schritten)', 'ok', 'build');
        hubLog('Minen-Ausgleich → ' + gd.village.name + ': Ziel ' + target + ' (' + formatMineLevelsShort(levels) + ')');
        return { ok: true, target: target, levels: levels, steps: queue.length, tpl: tpl };
    }

    function refreshMineSyncTemplateQueue(buildings, html, mineSync) {
        if (!mineSync || !mineSync.active) return null;
        const tpl = mineSyncTemplateSlot(mineSync, getActiveTemplate());
        const target = syncMineSyncTargetFromQueue(mineSync, getQueue(tpl));
        if (target < 1 || target > 30) return { target: 0, tpl: tpl, ordersLeft: -1 };
        const queue = buildMineBalanceQueue(target);
        saveQueue(tpl, queue);
        refreshQueuePreview();
        const actual = getMineLevelsFromBuildings(buildings);
        return {
            target: target,
            actual: actual,
            steps: queue.length,
            tpl: tpl,
            ordersLeft: remainingMineUpgradeOrders(actual, target)
        };
    }

    async function applyMineSyncFromCommand(cmdTarget) {
        if (isBotProtectionBlocking()) {
            log('Minen-Ausgleich: Botschutz aktiv', 'skip', 'build');
            return;
        }
        let html;
        try {
            html = await fetchMainHtmlCached(true);
        } catch (e) {
            log('Minen-Ausgleich: ' + e.message, 'fail', 'build');
            return;
        }
        const data = parseGameDataFromHtml(html) || gd;
        const buildings = (data.village && data.village.buildings) || gd.village.buildings;
        const levels = getEffectiveMineLevels(buildings, html);
        const target = parseInt(cmdTarget, 10) || 0;
        if (!target) {
            log('Minen-Ausgleich: keine Ziel-Stufe im Befehl', 'skip', 'build');
            return;
        }
        const r = startMineSyncWithLevels(buildings, html, target);
        if (!r.ok) log('Minen-Ausgleich: ' + (r.error || 'abgebrochen'), 'skip', 'build');
    }

    function postMineSyncCommands(groupId, targetLevel) {
        const payload = { groupId: groupId || 'alle', target: parseInt(targetLevel, 10) || 0 };
        const targets = listRegistryTargetsForGroup(groupId);
        if (targets.length) {
            targets.forEach(t => {
                postCommand(
                    { type: 'village', value: String(t.villageId), world: t.world },
                    'mineSync',
                    payload
                );
            });
            return targets;
        }
        if (groupId && groupId !== 'alle' && groupId !== 'alle_accounts') {
            postCommand({ type: 'group', value: groupId }, 'mineSync', payload);
        }
        return targets;
    }

    function sendMineSyncToGroup(groupId) {
        if (!groupId || groupId === 'alle' || groupId === 'alle_accounts') {
            alert('Bitte eine konkrete Gruppe wählen (nicht „Alle“ / „Alle Accounts“).');
            return false;
        }
        if (!isFetchMasterEnabled()) {
            alert('Bot ist AUS (Master-Schalter).');
            return false;
        }
        const levels = getMineLevelsFromBuildings(gd.village && gd.village.buildings);
        const target = resolveMineSyncTargetInput(levels, 0);
        if (!target) return false;
        const targets = postMineSyncCommands(groupId, target);
        hubLog('Minen-Ausgleich-Befehl → ' + groupLabel(groupId) + ' Stufe ' + target +
            ' (' + (targets.length || '?') + ' Dörfer)');
        panelSettingOk('Minen-Ausgleich Stufe ' + target + ' an Gruppe „' + groupLabel(groupId) + '“ gesendet.');
        return true;
    }

    function hasMainBuildLink(doc, name, targetLevel) {
        return !!(doc && doc.querySelector('a#main_buildlink_' + name + '_' + targetLevel));
    }

    function hasUnmetPrereq(doc, name) {
        return !!(doc && doc.querySelector('table#buildings_unmet a[href$="' + name + '"]'));
    }

    function findNextQueueStep(queue, buildings, worldLimits, html, worldActive, bmainData) {
        const village = readVillageLevels(buildings);
        const counts = {};
        const wl = worldLimits || getStoredWorldLimits();
        const q = normalizeQueue(queue);
        const doc = parseMainDoc(html);
        const bmd = bmainData || (html ? parseBuildingMainData(html) : null);

        for (let i = 0; i < q.length; i++) {
            const code = String(q[i]);
            const name = NAME_BY_CODE[code];
            if (!name) continue;
            const maxLv = getMaxLevelForBuilding(name, code, wl);
            const targetLevel = counts[code] || 1;
            if (maxLv <= 0 || targetLevel > maxLv) {
                counts[code] = targetLevel + 1;
                continue;
            }
            if (!isBuildingWorldActive(name, wl, bmd, worldActive)) {
                counts[code] = targetLevel + 1;
                continue;
            }
            const current = village[name] || 0;
            const effective = html ? effectiveBuildingLevel(buildings, html, name) : current;
            if (html && isBuildOrderQueued(html, name, targetLevel)) {
                counts[code] = targetLevel + 1;
                continue;
            }
            if (effective >= targetLevel) {
                counts[code] = targetLevel + 1;
                continue;
            }
            const slot = { index: i, code, name, label: LABEL_BY_CODE[code] || name, targetLevel, current, maxLv };

            if (doc) {
                if (hasMainBuildLink(doc, name, targetLevel)) return slot;
                if (effective < targetLevel) {
                    const raw = (buildings || {})[name];
                    const isZero = raw === '0' || raw === 0 || current === 0;
                    if (isZero && hasUnmetPrereq(doc, name)) return Object.assign({ wait: true }, slot);
                    // Kein Bau-Link und Gebäude nicht (mehr) auf Welt → nächster Queue-Eintrag
                    if (!hasMainBuildLink(doc, name, targetLevel) && (bmd && !(name in bmd))) {
                        counts[code] = targetLevel + 1;
                        continue;
                    }
                    return slot;
                }
                counts[code] = targetLevel + 1;
                continue;
            }
            if (effective < targetLevel) return slot;
            counts[code] = targetLevel + 1;
        }
        return null;
    }

    // Echte Spieldaten aus dem Main-HTML: BuildingMain.buildings = {...};
    function parseBuildingMainData(html) {
        const idx = html.indexOf('BuildingMain.buildings');
        if (idx < 0) return null;
        const start = html.indexOf('{', idx);
        if (start < 0) return null;
        let depth = 0, inStr = false, esc = false, end = -1;
        for (let i = start; i < html.length; i++) {
            const ch = html[i];
            if (inStr) {
                if (esc) esc = false;
                else if (ch === '\\') esc = true;
                else if (ch === '"') inStr = false;
            } else if (ch === '"') inStr = true;
            else if (ch === '{') depth++;
            else if (ch === '}') { depth--; if (depth === 0) { end = i; break; } }
        }
        if (end < 0) return null;
        try { return JSON.parse(html.slice(start, end + 1)); } catch (_) { return null; }
    }

    // true, wenn das Gebäude jetzt NICHT leistbar ist (Rohstoffe fehlen)
    function buildingResourceWait(bdata) {
        if (!bdata) return { wait: false };
        const fc = bdata.forecast;
        const insufficient = (fc && fc.available === 'future') ||
            (typeof bdata.error === 'string' && /rohstoff/i.test(bdata.error));
        if (!insufficient) return { wait: false };
        const when = (fc && fc.when) ? fc.when * 1000 : 0;
        return { wait: true, when };
    }

    // Freie Bauernhof-Kapazität ≤15 % → dynamisch eine Stufe nachziehen (vor Queue).
    const FARM_FREE_CAPACITY_THRESHOLD = 0.15;
    /** Holz/Lehm/Eisen ≥85 % der Speicherkapazität → dynamisch Speicher +1 (vor Queue, unabhängig von Vorlage). */
    const STORAGE_FILL_THRESHOLD = 0.85;

    function parseResourcesFromMainHtml(html, fallbackVillage) {
        const data = parseGameDataFromHtml(html);
        const v = (data && data.village) || fallbackVillage || gd.village || {};
        let wood = v.wood != null ? parseInt(v.wood, 10) : 0;
        let stone = v.stone != null ? parseInt(v.stone, 10) : 0;
        let iron = v.iron != null ? parseInt(v.iron, 10) : 0;
        let storageMax = v.storage_max != null ? parseInt(v.storage_max, 10) : 0;
        const doc = parseMainDoc(html);
        if (doc) {
            const num = el => {
                if (!el) return null;
                const n = parseInt(String(el.textContent || '').replace(/\D/g, ''), 10);
                return isNaN(n) ? null : n;
            };
            const w = num(doc.querySelector('#wood'));
            const s = num(doc.querySelector('#stone'));
            const i = num(doc.querySelector('#iron'));
            const smax = num(doc.querySelector('#storage'));
            if (w != null) wood = w;
            if (s != null) stone = s;
            if (i != null) iron = i;
            if (smax != null && smax > 10) storageMax = smax;
        }
        return { wood, stone, iron, storageMax };
    }

    function needsDynamicStorageUpgrade(res) {
        const smax = res && res.storageMax;
        if (!smax || smax <= 0) return false;
        const limit = smax * STORAGE_FILL_THRESHOLD;
        return (res.wood >= limit) || (res.stone >= limit) || (res.iron >= limit);
    }

    function isStorageInBuildQueue(html, targetLevel) {
        const lvl = parseInt(targetLevel, 10) || 0;
        if (lvl > 0 && isBuildOrderQueued(html, 'storage', lvl)) return true;
        return getBuildQueueOrders(html).some(it => it.name === 'storage');
    }

    function findDynamicStorageBuild(buildings, worldLimits, html, worldActive, bmainData) {
        const res = parseResourcesFromMainHtml(html, gd.village);
        if (!needsDynamicStorageUpgrade(res)) return null;

        const wl = worldLimits || getStoredWorldLimits();
        const doc = parseMainDoc(html);
        const bmd = bmainData || (html ? parseBuildingMainData(html) : null);
        const name = 'storage';
        const code = '4';
        if (!isBuildingWorldActive(name, wl, bmd, worldActive)) return null;

        const village = readVillageLevels(buildings);
        const current = village[name] || 0;
        const maxLv = getMaxLevelForBuilding(name, code, wl);
        const targetLevel = current + 1;
        if (targetLevel > maxLv) return null;
        if (isStorageInBuildQueue(html, targetLevel)) return null;

        const slot = {
            name,
            targetLevel,
            code,
            queueIndex: -1,
            label: LABEL_BY_CODE[code] || name,
            current,
            maxLv,
            wait: false,
            dynamic: true,
            dynamicKind: 'storage',
            wood: res.wood,
            stone: res.stone,
            iron: res.iron,
            storageMax: res.storageMax
        };

        if (doc && hasUnmetPrereq(doc, name)) return Object.assign({ wait: true }, slot);
        if (doc && !hasMainBuildLink(doc, name, targetLevel)) {
            if (bmd && !(name in bmd)) return null;
            return null;
        }
        return slot;
    }

    function parsePopulationFromMainHtml(html, fallbackVillage) {
        const data = parseGameDataFromHtml(html);
        const v = (data && data.village) || fallbackVillage || gd.village || {};
        let pop = v.pop != null ? parseInt(v.pop, 10) : null;
        let popMax = v.pop_max != null ? parseInt(v.pop_max, 10) : null;
        const doc = parseMainDoc(html);
        if (doc) {
            const num = el => {
                if (!el) return null;
                const n = parseInt(String(el.textContent || '').replace(/\D/g, ''), 10);
                return isNaN(n) ? null : n;
            };
            const domPopMax = num(doc.querySelector('#pop_max_label'));
            const domPop = num(doc.querySelector('#pop_current_label'));
            if (domPopMax != null && domPopMax > 0) popMax = domPopMax;
            if (domPop != null && popMax != null && domPop >= 0 && domPop <= popMax) pop = domPop;
        }
        return { pop, popMax };
    }

    function needsDynamicFarmUpgrade(pop, popMax) {
        if (popMax == null || popMax <= 0 || pop == null || pop < 0) return false;
        return ((popMax - pop) / popMax) <= FARM_FREE_CAPACITY_THRESHOLD;
    }

    function isFarmInBuildQueue(html, targetLevel) {
        const lvl = parseInt(targetLevel, 10) || 0;
        if (lvl > 0 && isBuildOrderQueued(html, 'farm', lvl)) return true;
        return getBuildQueueOrders(html).some(it => it.name === 'farm');
    }

    function findDynamicFarmBuild(buildings, worldLimits, html, worldActive, bmainData) {
        const popInfo = parsePopulationFromMainHtml(html, gd.village);
        if (!needsDynamicFarmUpgrade(popInfo.pop, popInfo.popMax)) return null;

        const wl = worldLimits || getStoredWorldLimits();
        const doc = parseMainDoc(html);
        const bmd = bmainData || (html ? parseBuildingMainData(html) : null);
        const name = 'farm';
        const code = '3';
        if (!isBuildingWorldActive(name, wl, bmd, worldActive)) return null;

        const village = readVillageLevels(buildings);
        const current = village[name] || 0;
        const maxLv = getMaxLevelForBuilding(name, code, wl);
        const targetLevel = current + 1;
        if (targetLevel > maxLv) return null;
        if (isFarmInBuildQueue(html, targetLevel)) return null;

        const slot = {
            name,
            targetLevel,
            code,
            queueIndex: -1,
            label: LABEL_BY_CODE[code] || name,
            current,
            maxLv,
            wait: false,
            dynamic: true,
            pop: popInfo.pop,
            popMax: popInfo.popMax
        };

        if (doc && hasUnmetPrereq(doc, name)) return Object.assign({ wait: true }, slot);
        if (doc && !hasMainBuildLink(doc, name, targetLevel)) {
            if (bmd && !(name in bmd)) return null;
            return null;
        }
        return slot;
    }

    function findNextBuild(queue, buildings, worldLimits, html, worldActive, bmainData) {
        const open = findNextQueueStep(queue, buildings, worldLimits, html, worldActive, bmainData);
        if (!open) return null;
        return {
            name: open.name,
            targetLevel: open.targetLevel,
            code: open.code,
            queueIndex: open.index,
            label: open.label,
            current: open.current,
            wait: !!open.wait
        };
    }

    function parseBuildQueueCount(html) {
        const doc = parseMainDoc(html);
        if (!doc) return 0;
        const table = doc.querySelector('#buildqueue');
        if (!table) return 0;
        return table.querySelectorAll('tr[class*="buildorder_"]').length;
    }

    function flashUiButton(btn) {
        if (!btn || btn.disabled) return;
        btn.classList.add('fmhl-btn-flash');
        setTimeout(() => btn.classList.remove('fmhl-btn-flash'), 280);
    }

    function ensurePanelToastStyles() {
        if (window.__fmhToastCss) return;
        window.__fmhToastCss = true;
        GM_addStyle(
            '#fmh-lite-toast{position:fixed;top:72px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
            'display:none;min-width:280px;max-width:420px;pointer-events:none;}' +
            '#fmh-lite-toast .fmh-lite-toast-box{background:linear-gradient(180deg,#f8f0e3 0%,#e8dcc8 100%);' +
            'border:2px solid #9a7b4f;border-radius:8px;box-shadow:0 6px 18px rgba(0,0,0,.35);padding:10px 14px 12px;}' +
            '#fmh-lite-toast .fmh-lite-toast-title{font-weight:700;font-size:13px;color:#2f6b28;margin:0 0 4px;}' +
            '#fmh-lite-toast .fmh-lite-toast-msg{font-size:12px;color:#3d2f1f;margin:0;line-height:1.35;}' +
            '#fmh-lite-toast.err .fmh-lite-toast-title{color:#8f3428;}' +
            '#fmh-lite-toast.err .fmh-lite-toast-box{border-color:#8f3428;background:linear-gradient(180deg,#fce8e4 0%,#f0d4cc 100%);}'
        );
    }

    function showPanelToast(message, isError) {
        ensurePanelToastStyles();
        let el = document.getElementById('fmh-lite-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'fmh-lite-toast';
            document.body.appendChild(el);
        }
        el.className = 'fmh-lite-toast' + (isError ? ' err' : '');
        el.innerHTML =
            '<div class="fmh-lite-toast-box">' +
                '<p class="fmh-lite-toast-title">FMH</p>' +
                '<p class="fmh-lite-toast-msg">' + escHtml(String(message || '')) + '</p>' +
            '</div>';
        el.style.display = 'block';
        if (el._hideT) clearTimeout(el._hideT);
        el._hideT = setTimeout(() => { el.style.display = 'none'; }, isError ? 4500 : 2800);
    }

    function panelSettingOk(message) {
        showPanelToast(message, false);
    }

    function panelSettingErr(message) {
        showPanelToast(message, true);
    }

    function bindUiClickFeedback(root) {
        if (!root || root._fmhlClickFb) return;
        root._fmhlClickFb = true;
        root.addEventListener('click', e => {
            const btn = e.target && e.target.closest && e.target.closest('button');
            if (btn && root.contains(btn)) flashUiButton(btn);
        }, true);
    }

    function escHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    }

    // Aktuelle Bauschleife (laufende Ausbauten) aus dem Main-HTML lesen.
    function parseBuildQueueRow(row) {
        const name = (row.className.match(/buildorder_([a-z_]+)/i) || [])[1] || '';
        if (!name) return null;
        const firstCell = row.querySelector('td');
        let label = firstCell ? firstCell.textContent.replace(/\s+/g, ' ').trim() : name;
        if (label.length > 42) label = label.slice(0, 42) + '…';
        const timer = row.querySelector('.timer, [id^="timer_"], span.tch');
        const time = timer ? timer.textContent.replace(/\s+/g, ' ').trim() : '';
        let targetLevel = null;
        const lvlM = (firstCell ? firstCell.textContent : label).match(/(?:Stufe|Level|Lvl\.?)\s*(\d+)/i);
        if (lvlM) targetLevel = parseInt(lvlM[1], 10) || null;
        if (targetLevel == null) {
            const link = row.querySelector('a[id^="main_buildlink_"]');
            if (link && link.id) {
                const lm = link.id.match(/main_buildlink_\w+_(\d+)$/);
                if (lm) targetLevel = parseInt(lm[1], 10) || null;
            }
        }
        return { name, label, time, targetLevel };
    }

    function getBuildQueueOrders(html) {
        const doc = parseMainDoc(html);
        if (!doc) return [];
        const table = doc.querySelector('#buildqueue');
        if (!table) return [];
        const out = [];
        table.querySelectorAll('tr[class*="buildorder_"]').forEach(row => {
            const item = parseBuildQueueRow(row);
            if (item) out.push(item);
        });
        return out;
    }

    function isBuildOrderQueued(html, name, targetLevel) {
        const lvl = parseInt(targetLevel, 10) || 0;
        if (!name || !lvl) return false;
        return getBuildQueueOrders(html).some(o => o.name === name && o.targetLevel === lvl);
    }

    function maxQueuedLevelForBuilding(html, name) {
        if (!name) return 0;
        let max = 0;
        getBuildQueueOrders(html).forEach(o => {
            if (o.name === name && o.targetLevel > max) max = o.targetLevel;
        });
        return max;
    }

    function effectiveBuildingLevel(buildings, html, name) {
        const current = (readVillageLevels(buildings)[name] || 0);
        const queued = html ? maxQueuedLevelForBuilding(html, name) : 0;
        return Math.max(current, queued);
    }

    function parseBuildQueue(html) {
        return getBuildQueueOrders(html);
    }

    function renderBuildQueueView(items) {
        lastBuildQueue = Array.isArray(items) ? items : [];
        buildQueueViewAt = Date.now();
        const el = document.getElementById('fmh-lite-buildqueue');
        if (!el) return;
        if (!lastBuildQueue.length) {
            el.innerHTML = '<div class="hint">Bauschleife leer.</div>';
            return;
        }
        el.innerHTML = '<div class="fmhl-bq-head">Im Bau (' + lastBuildQueue.length + '/' + premiumSlots + '):</div>' +
            lastBuildQueue.map((it, i) =>
                '<div class="fmhl-bq"><span class="fmhl-bq-n">' + (i + 1) + '.</span> ' + escHtml(it.label) +
                (it.time ? ' <span class="hint">' + escHtml(it.time) + '</span>' : '') + '</div>'
            ).join('');
    }

    // Bau-Queue-Anzeige unabhängig vom Bau-Bot aktualisieren (auch wenn pausiert).
    async function pollBuildQueue() {
        if (!isPanelOpen() || (!isPaneActive('build') && !isPaneActive('overview'))) return;
        try {
            if (isMainScreen()) {
                renderBuildQueueView(parseBuildQueue(document.documentElement.outerHTML));
                buildQueueViewAt = Date.now();
                return;
            }
            if (isBotProtectionBlocking()) return;
            renderBuildQueueView(parseBuildQueue(await fetchMainHtmlCached(false)));
        } catch (_) { /* */ }
    }

    // ── Zeit-Helfer für Endzeiten (Bau- & Rekrut-Queue) ───────────────────────
    function timerSecFromText(txt) {
        let m = (txt || '').match(/(\d{1,2}):(\d{2}):(\d{2})/);
        if (m) return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
        m = (txt || '').match(/(\d{1,2}):(\d{2})/);
        if (m) return (+m[1]) * 60 + (+m[2]);
        return 0;
    }
    // Absolute Uhrzeit ("heute um 13:37:26" / "morgen um …") aus einer Zelle → ms.
    function clockToMs(text) {
        const m = (text || '').match(/(\d{1,2}):(\d{2}):(\d{2})/);
        if (!m) return null;
        const now = new Date();
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), +m[1], +m[2], +m[3]);
        if (/\b(morgen|tomorrow)\b/i.test(text)) d.setDate(d.getDate() + 1);
        else if (d.getTime() < now.getTime() - 12 * 3600000) d.setDate(d.getDate() + 1);
        return d.getTime();
    }
    // Fertigstellungszelle erkennen (enthält "um"/"heute"/"at" + Uhrzeit).
    function absFinishFromRow(row) {
        const cells = row.querySelectorAll('td');
        for (const c of cells) {
            const txt = c.textContent || '';
            if (/\b(um|at|heute|morgen|today|tomorrow)\b/i.test(txt)) {
                const ms = clockToMs(txt);
                if (ms) return ms;
            }
        }
        return null;
    }
    // Reine Dauer (HH:MM:SS) aus einer Zelle OHNE Fertigstellungs-Schlüsselwort.
    function durationSecFromRow(row) {
        const timer = row.querySelector('.timer, span.timer');
        let s = timerSecFromText(timer ? timer.textContent : '');
        if (s) return s;
        const cells = row.querySelectorAll('td');
        for (const c of cells) {
            const txt = c.textContent || '';
            if (/\b(um|at|heute|morgen|today|tomorrow)\b/i.test(txt)) continue;
            s = timerSecFromText(txt);
            if (s) return s;
        }
        return 0;
    }
    // Endzeit einer Auftrags-Zeile: 1) data-endtime, 2) absolute Uhrzeit, 3) Dauer kumuliert.
    function resolveRowEnd(row, prev) {
        const el = row.querySelector('[data-endtime]');
        if (el) {
            let et = parseInt(el.getAttribute('data-endtime'), 10);
            if (et > 0 && et < 1e11) et *= 1000;
            if (et > 1e12) return et;
        }
        const abs = absFinishFromRow(row);
        if (abs) return abs;
        return (prev || Date.now()) + durationSecFromRow(row) * 1000;
    }

    // Bauschleife mit echten Endzeiten.
    function parseBuildQueueTimed(html) {
        const doc = parseMainDoc(html);
        if (!doc) return [];
        const table = doc.querySelector('#buildqueue');
        if (!table) return [];
        const out = [];
        let prev = null;
        table.querySelectorAll('tr[class*="buildorder_"]').forEach(row => {
            const name = (row.className.match(/buildorder_([a-z_]+)/i) || [])[1] || '';
            const firstCell = row.querySelector('td');
            let label = firstCell ? firstCell.textContent.replace(/\s+/g, ' ').trim() : name;
            if (label.length > 42) label = label.slice(0, 42) + '…';
            const end = resolveRowEnd(row, prev);
            prev = end || prev;
            out.push({ name, label, finishAt: end || null });
        });
        return out;
    }

    function parseBuildQueueEarliestFinishMs(html) {
        const now = Date.now();
        let earliest = 0;
        parseBuildQueueTimed(html).forEach(item => {
            const end = item && item.finishAt;
            if (end && end > now && (!earliest || end < earliest)) earliest = end;
        });
        return earliest;
    }

    // Rekrut-Queue: gemeinsamer DOM-Walk; Orders = Charges mit Endzeit, Detailed = Zeilen je Gebäude.
    function forEachRecruitQueueWrap(html, callback) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        doc.querySelectorAll('[id^="trainqueue_wrap_"], .trainqueue_wrap, #trainqueue').forEach(wrap => {
            let building = null;
            if (wrap.id) {
                const m = wrap.id.match(/trainqueue_wrap_(\w+)/);
                if (m) building = m[1];
            }
            let prev = null;
            const rows = [];
            wrap.querySelectorAll('tr.lit, tr.sortable_row, tr[id^="trainorder_"]').forEach(row => {
                const unit = parseUnitFromTrainRow(row);
                if (!unit) return;
                const count = parseCountFromTrainRow(row);
                const end = resolveRowEnd(row, prev);
                prev = end || prev;
                rows.push({ unit, count, building, end: end || 0 });
            });
            callback(rows, building);
        });
    }

    function parseRecruitQueueOrders(html) {
        const groups = [];
        forEachRecruitQueueWrap(html, rows => {
            let last = null;
            rows.forEach(r => {
                if (last && last.unit === r.unit) {
                    last.count += r.count;
                    if (r.end) last.end = r.end;
                } else {
                    last = { unit: r.unit, count: r.count, end: r.end || 0 };
                    groups.push(last);
                }
            });
        });
        groups.sort((a, b) => (a.end || 0) - (b.end || 0));
        return groups;
    }

    function formatQueueSteps(q, fromIndex, maxItems) {
        const counts = {};
        const parts = [];
        const limit = maxItems || 14;
        for (let i = fromIndex; i < q.length && parts.length < limit; i++) {
            const code = String(q[i]);
            if (!NAME_BY_CODE[code]) continue;
            counts[code] = (counts[code] || 0) + 1;
            parts.push((LABEL_BY_CODE[code] || NAME_BY_CODE[code]) + ' ' + counts[code]);
        }
        return parts.join(' · ');
    }

    function computeBuildTemplateStatus(levels) {
        const meta = resolveBuildTemplateMeta();
        const tpl = meta.tpl;
        const q = getQueue(tpl);
        const stratNum = parseInt(GM_getValue(keys.strategy, '2'), 10) || 2;
        const stratLabel = stratNum === 1 ? 'Minen' : 'Balanced';
        const bld = levels || (gd.village && gd.village.buildings) || {};
        const wl = mergeWorldLimits(getStoredWorldLimits(), getCachedWorldActiveBuildings());
        const open = q.length ? findNextQueueStep(q, bld, wl, null) : null;
        return {
            buildTemplate: tpl,
            buildTemplateSource: meta.source,
            buildTemplateGroup: meta.groupId || '',
            buildStrategy: stratLabel,
            buildQueueLen: q.length,
            buildNext: open
                ? open.label + ' ' + open.current + '→' + open.targetLevel + (open.wait ? ' [wartet]' : '')
                : (q.length ? '— (Queue durch)' : 'leer'),
            buildPlan: open ? formatQueueSteps(q, open.index, 8) : ''
        };
    }

    function formatQueuePreview(tpl, maxItems) {
        const meta = resolveBuildTemplateMeta();
        const t = tpl ? clampBuildTemplateSlot(tpl) : meta.tpl;
        const q = getQueue(t);
        const tplLabel = getTemplateDisplayName(t);
        const stratNum = parseInt(GM_getValue(keys.strategy, '2'), 10) || 2;
        const stratLabel = stratNum === 1 ? 'Minen' : 'Balanced';
        if (!q.length) {
            return tplLabel + ': leer (' + stratLabel + '). Minen/Balanced erzeugen oder im Hauptgebäude speichern.';
        }
        const wl = mergeWorldLimits(getStoredWorldLimits(), getCachedWorldActiveBuildings());
        const open = findNextQueueStep(q, gd.village.buildings, wl, null);
        let text = tplLabel + ' · ' + stratLabel + ' · ' + q.length + ' Queue-Schritte (sequentiell ab #1)';
        if (meta.source === 'group' && !tpl) {
            text += '\nAktiv durch Gruppe „' + meta.groupLabel + '“ (Dropdown: ' + getTemplateDisplayName(getActiveTemplate()) + ')';
        }
        if (open) {
            const waitHint = open.wait ? ' · wartet auf Voraussetzung' : '';
            text += '\nNächster: ' + open.label + ' ' + open.current + '→' + open.targetLevel + ' (Queue #' + (open.index + 1) + ')' + waitHint;
            text += '\nAblauf ab hier: ' + formatQueueSteps(q, open.index, maxItems || 16);
        } else {
            text += '\nNächster: — (Queue durch, Welt-Max oder leer)';
        }
        return text;
    }

    function syncSetupFromStorage() {
        const strat = parseInt(GM_getValue(keys.strategy, '2'), 10) || 2;
        const fuzz = getDefaultFuzz();
        const stratEl = document.getElementById('fmh-lite-strategy');
        const fuzzEl = document.getElementById('fmh-lite-fuzz');
        if (stratEl) stratEl.value = String(strat === 1 ? 1 : 2);
        if (fuzzEl) fuzzEl.value = String(fuzz);
        const mainStrat = document.getElementById('fmh-strategy');
        const mainFuzz = document.getElementById('fmh-fuzz');
        if (mainStrat) mainStrat.value = String(strat === 1 ? 1 : 2);
        if (mainFuzz) mainFuzz.value = String(fuzz);
    }

    function refreshQueuePreview(opts) {
        opts = opts || {};
        if (!opts.skipMainSync) syncQueueFromMainEditorIfOpen();
        const el = document.getElementById('fmh-lite-queue-preview');
        if (el) el.textContent = formatQueuePreview(getActiveTemplate(), 16);
        const hint = document.getElementById('fmh-lite-tpl-hint');
        if (hint) {
            const tpl = getActiveTemplate();
            hint.textContent = getQueue(tpl).length + ' Gebäude in ' + getTemplateDisplayName(tpl);
        }
        writeOwnRegistry();
    }

    function templateSelectHtml() {
        const sel = getActiveTemplate();
        let html = '';
        for (let i = 1; i <= BUILD_TEMPLATE_COUNT; i++) {
            const len = getQueue(i).length;
            html += '<option value="' + i + '"' + (i === sel ? ' selected' : '') + '>' +
                getTemplateDisplayName(i) + ' (' + (len || 'leer') + ')</option>';
        }
        return html;
    }

    // ── Build bot ────────────────────────────────────────────────────────────

    async function upgradeBuilding(buildingName) {
        const url = baseUrl + '?village=' + villageId + '&screen=main&ajaxaction=upgrade_building&type=main&h=' +
            encodeURIComponent(csrf) + '&client_time=' + Date.now();
        const body = 'id=' + encodeURIComponent(buildingName) + '&force=1&destroy=0&source=' + villageId;
        const r = await twFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'TribalWars-Ajax': '1' },
            body
        });
        const text = await r.text();
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* */ }
        cachedMainHtml = null;
        return { ok: r.ok, json, text };
    }

    async function buildTick() {
        if (!isFetchMasterEnabled() || isBotProtectionBlocking()) return;
        const tplMeta = resolveBuildTemplateMeta();
        const tpl = tplMeta.tpl;
        let mineSync = loadMineSyncState();
        const mineTpl = mineSync && mineSync.active ? mineSyncTemplateSlot(mineSync, tpl) : tpl;
        let queue = getQueue(mineTpl);
        const queueBuildActive = (isBuildRunEnabled() && queue.length > 0) ||
            !!(mineSync && mineSync.active);

        if (queueBuildActive) {
            log('Build-Tick ' + getTemplateDisplayName(tpl) + formatBuildTemplateSource(tplMeta), 'try', 'build');
        }
        if (queueBuildActive) await botDelay(800, 2200);

        let html;
        try {
            html = await fetchMainHtmlCached(true);
        } catch (e) {
            log('Main-HTML: ' + e.message, 'fail', 'build');
            return;
        }

        const data = parseGameDataFromHtml(html) || gd;
        const buildings = (data.village && data.village.buildings) || gd.village.buildings;
        const bmainData = parseBuildingMainData(html);
        let worldLimits = sanitizeWorldLimits(parseBuildingLimitsFromMain(html), bmainData);
        const worldActive = await fetchWorldActiveBuildings();
        worldLimits = mergeWorldLimits(worldLimits, worldActive);
        GM_setValue(keys.worldLimits, JSON.stringify(worldLimits));

        renderBuildQueueView(parseBuildQueue(html));

        const buildSlotsFull = parseBuildQueueCount(html) >= premiumSlots;
        updateBuildQueueWakeAt(html, buildSlotsFull);

        if (mineSync && mineSync.active) {
            refreshMineSyncTemplateQueue(buildings, html, mineSync);
            queue = getQueue(mineTpl);
        }

        let next = null;
        if (!(mineSync && mineSync.active)) {
            next = findDynamicStorageBuild(buildings, worldLimits, html, worldActive, bmainData);
            if (!next) next = findDynamicFarmBuild(buildings, worldLimits, html, worldActive, bmainData);
        }
        if (!next && queueBuildActive && !buildSlotsFull) {
            next = findNextBuild(queue, buildings, worldLimits, html, worldActive, bmainData);
        }
        if (!next) {
            if (mineSync && mineSync.active && shouldCompleteMineSyncActual(buildings, mineSync)) {
                finishMineSyncRun(mineSync, mineSync.target, 'alle Stufen erreicht');
                return;
            }
            if (buildSlotsFull && queueBuildActive) {
                log('Bauschleife voll (' + premiumSlots + ')' +
                    (buildQueueWakeAt > Date.now() ? ', nächster Slot ~' + new Date(buildQueueWakeAt).toLocaleTimeString() : ''),
                    'skip', 'build');
            }
            else if (queueBuildActive && !(mineSync && mineSync.active)) log('Queue abgearbeitet', 'done', 'build');
            else if (mineSync && mineSync.active) {
                log('Minen-Ausgleich: warte (Bauschleife voll oder Voraussetzungen)', 'skip', 'build');
            }
            return;
        }
        if (next.wait) {
            const qHint = next.dynamic ? ' (dynamisch)' : 'Queue #' + (next.queueIndex + 1) + ': ';
            log(qHint + next.label + ' – Voraussetzungen fehlen', 'skip', 'build');
            clearStaleBuildWait(next);
            return;
        }

        clearStaleBuildWait(next);

        // Rohstoff-Verfügbarkeit aus den echten Spieldaten prüfen → nicht blind hämmern
        const resNow = parseResourcesFromMainHtml(html, gd.village);
        const rw = evaluateBuildResourceWait(next, bmainData, resNow);
        if (rw.wait) {
            savePendingBuildWait(next, bmainData, resNow);
            const cap = Date.now() + BUILD_RESOURCE_WAIT_CAP_MS;
            buildWaitUntil = (rw.when && rw.when > Date.now()) ? Math.min(rw.when, cap) : Date.now() + 30000;
            persistBuildWaitUntil();
            const remMin = Math.ceil(Math.max(0, buildWaitUntil - Date.now()) / 60000);
            const t = rw.when ? new Date(buildWaitUntil).toLocaleTimeString() : '~1 Min';
            let msg = next.label + ' ' + next.current + '→' + next.targetLevel + ': warte auf Rohstoffe (bis ' + t + ')';
            if (remMin > 0) msg += ' [Recheck ~' + Math.min(remMin, Math.ceil(PENDING_BUILD_PROBE_MS / 60000)) + ' Min]';
            if (rw.costs) {
                msg += ' [' + formatBuildCosts(rw.costs) + ', Speicher ' + (resNow.storageMax || '?') + ']';
                if (costsExceedStorage(rw.costs, resNow.storageMax)) {
                    msg += ' – Kosten > Speicher, ggf. Speicher ausbauen';
                }
            }
            log(msg, 'skip', 'build');
            return;
        }
        clearPendingBuildWait();
        buildWaitUntil = 0;
        persistBuildWaitUntil();

        const mineLastOrder = !!(mineSync && mineSync.active && isMineBuildStep(next) &&
            remainingMineUpgradeOrders(getMineLevelsFromBuildings(buildings), mineSync.target) === 1);

        const delayMs = parseInt(GM_getValue(keys.delay, '0'), 10) || 0;
        if (delayMs > 0) await sleep(Math.floor(Math.random() * (delayMs + 1)));

        let farmHint = '';
        if (next.dynamic && next.dynamicKind === 'storage' && next.storageMax) {
            const sm = next.storageMax;
            const pct = v => Math.round((v / sm) * 100);
            farmHint = ' [Speicher ' + pct(next.wood) + '/' + pct(next.stone) + '/' + pct(next.iron) + ' %]';
        } else if (next.dynamic && next.popMax != null) {
            farmHint = ' [frei ' + Math.max(0, next.popMax - next.pop) + '/' + next.popMax + ']';
        }
        log((next.dynamic ? 'Dynamisch: ' : '') + next.label + ' ' + next.current + '→' + next.targetLevel + farmHint, 'try', 'build');
        if (html && isBuildOrderQueued(html, next.name, next.targetLevel)) {
            log(next.label + ' Stufe ' + next.targetLevel + ' bereits in Bauschleife', 'skip', 'build');
            updateBuildQueueWakeAt(html, buildSlotsFull);
            return;
        }
        await botDelay(2000, 5000);
        let res;
        try {
            res = await upgradeBuilding(next.name);
        } catch (e) {
            log(next.name + ': ' + e.message, 'fail', 'build');
            return;
        }

        if (res.json && res.json.error) {
            const err = res.json.error;
            if (isBuildErrorInactive(err)) markBuildingInactive(next.name, err);
            else log(next.name + ': ' + err, 'fail', 'build');
        } else {
            log(next.name + ' Stufe ' + next.targetLevel + ' angefordert', 'ok', 'build');
            buildQueueWakeAt = Date.now() + 4000;
            clearPendingBuildWait();
            if (mineSync && mineSync.active && !mineSync.notified) {
                if (mineLastOrder) {
                    finishMineSyncRun(mineSync, mineSync.target, 'letzter Auftrag');
                } else if (shouldCompleteMineSyncActual(buildings, mineSync)) {
                    finishMineSyncRun(mineSync, mineSync.target, 'alle Stufen erreicht');
                }
            }
        }
    }

    function scheduleBuildLoop() {
        if (!isFetchMasterEnabled()) return;
        if (isAccountMultiVillageMode()) {
            syncMultiVillageOrchestrator();
            return;
        }
        if (buildTimer) { clearTimeout(buildTimer); clearInterval(buildTimer); buildTimer = null; }
        loadBuildWaitUntilFromStore();
        persistBuildIntervalSec();
        const loop = async () => {
            try { await buildTick(); } catch (_) { /* */ }
            if (!isFetchMasterEnabled()) return;
            buildTimer = setTimeout(loop, computeBuildLoopWaitMs());
        };
        let firstWait = humanDelayMs(600, { min: 250, max: 2500 });
        if (buildWaitUntil > Date.now() || (buildQueueWakeRelevant && buildQueueWakeAt > Date.now())) {
            firstWait = Math.min(computeBuildLoopWaitMs(), PENDING_BUILD_PROBE_MS);
        }
        buildTimer = setTimeout(loop, firstWait);
    }

    // ── Recruit bot ──────────────────────────────────────────────────────────

    function loadRecruitCounts(storageKey) {
        try {
            const raw = GM_getValue(storageKey, '');
            if (!raw) return {};
            const o = JSON.parse(raw);
            return o && typeof o === 'object' ? o : {};
        } catch (e) {
            return {};
        }
    }

    function saveRecruitCounts(storageKey, obj) {
        const clean = {};
        RECRUIT_GRID_COLS.flat().forEach(u => {
            const n = parseInt(obj[u], 10) || 0;
            if (n > 0) clean[u] = n;
        });
        GM_setValue(storageKey, JSON.stringify(clean));
        return clean;
    }

    function parseRecruitPlan(text) {
        const targets = {};
        const re = /(\d+)\s*(?:x\s*)?([a-zäöüß]+)/gi;
        let m;
        while ((m = re.exec(text || '')) !== null) {
            const amount = parseInt(m[1], 10);
            const unit = UNIT_ALIASES[m[2].toLowerCase().replace(/\s+/g, '')];
            if (unit && amount > 0) targets[unit] = (targets[unit] || 0) + amount;
        }
        return targets;
    }

    function migrateLegacyRecruitGoal() {
        const existing = loadRecruitCounts(keys.recruitGoal);
        if (Object.keys(existing).length) return existing;
        const legacy = parseRecruitPlan(GM_getValue(keys.recruitPlan, ''));
        if (Object.keys(legacy).length) {
            saveRecruitCounts(keys.recruitGoal, legacy);
            return legacy;
        }
        return {};
    }

    function buildRecruitGridHtml(prefix, values) {
        const vals = values || {};
        let html = '<div class="fmh-lite-recruit-grid">';
        RECRUIT_GRID_COLS.forEach(col => {
            html += '<div class="fmh-lite-recruit-col">';
            col.forEach(unit => {
                const v = vals[unit] != null ? vals[unit] : '';
                const label = RECRUIT_UNIT_LABELS[unit] || unit;
                html += '<label title="' + label + '"><span class="fmh-lite-ulabel">' +
                    unitIconImg(unit, 'fmh-lite-ulabel-icon') + label + '</span>' +
                    '<input type="number" min="0" class="fmh-lite-recruit-inp" data-unit="' + unit +
                    '" data-prefix="' + prefix + '" value="' + (v === 0 ? '' : v) + '" placeholder="0"/></label>';
            });
            html += '</div>';
        });
        html += '</div>';
        return html;
    }

    function readRecruitGridFromDom(prefix) {
        const obj = {};
        document.querySelectorAll('input.fmh-lite-recruit-inp[data-prefix="' + prefix + '"]').forEach(inp => {
            const u = inp.getAttribute('data-unit');
            if (!u) return;
            const n = parseInt(inp.value, 10) || 0;
            if (n > 0) obj[u] = n;
        });
        return obj;
    }

    function sumRecruitQueueCounts(queueItems) {
        const sums = {};
        (queueItems || []).forEach(item => {
            if (!item || !item.unit) return;
            const n = parseInt(item.count, 10) || 1;
            sums[item.unit] = (sums[item.unit] || 0) + n;
        });
        return sums;
    }

    function computeRecruitBatch(goal, tickPlan, currentUnits, queuedUnits) {
        const batch = {};
        RECRUIT_GRID_COLS.flat().forEach(unit => {
            const cap = parseInt((goal || {})[unit], 10) || 0;
            const step = parseInt((tickPlan || {})[unit], 10) || 0;
            if (!cap || !step) return;
            const have = (parseInt((currentUnits || {})[unit], 10) || 0) + (parseInt((queuedUnits || {})[unit], 10) || 0);
            const n = Math.min(step, Math.max(0, cap - have));
            if (n > 0) batch[unit] = n;
        });
        return batch;
    }

    function unitRecruitBuilding(unit) {
        for (let i = 0; i < RECRUIT_GRID_COLS.length; i++) {
            if (RECRUIT_GRID_COLS[i].indexOf(unit) >= 0) return SMART_RECRUIT_BUILDINGS[i];
        }
        if (unit === 'archer') return 'barracks';
        if (unit === 'marcher') return 'stable';
        return null;
    }

    function getRecruitQueueCountByBuilding(html) {
        const counts = { barracks: 0, stable: 0, garage: 0 };
        parseRecruitQueueDetailed(html).forEach(it => {
            let b = it.building;
            if (!b || counts[b] === undefined) b = unitRecruitBuilding(it.unit);
            if (b && counts[b] !== undefined) counts[b] += parseInt(it.count, 10) || 1;
        });
        return counts;
    }

    function buildingHasRecruitWork(building, goal, tickPlan, currentUnits, queuedUnits, trainInfo) {
        const idx = SMART_RECRUIT_BUILDINGS.indexOf(building);
        if (idx < 0) return false;
        const col = RECRUIT_GRID_COLS[idx];
        return col.some(unit => {
            const cap = parseInt((goal || {})[unit], 10) || 0;
            const step = parseInt((tickPlan || {})[unit], 10) || 0;
            if (!cap || !step) return false;
            if (trainInfo && trainInfo.recruitable && !trainInfo.recruitable.has(unit)) return false;
            const have = (parseInt((currentUnits || {})[unit], 10) || 0) +
                (parseInt((queuedUnits || {})[unit], 10) || 0);
            return have < cap;
        });
    }

    function getIdleRecruitBuildings(trainHtml, trainInfo, goal, tickPlan) {
        const q = getRecruitQueueCountByBuilding(trainHtml);
        const current = trainInfo.units || {};
        const queued = sumRecruitQueueCounts(parseRecruitQueueDetailed(trainHtml));
        const idle = [];
        SMART_RECRUIT_BUILDINGS.forEach(b => {
            if ((q[b] || 0) > 0) return;
            if (buildingHasRecruitWork(b, goal, tickPlan, current, queued, trainInfo)) idle.push(b);
        });
        return idle;
    }

    function computeRecruitBatchForBuildings(goal, tickPlan, currentUnits, queuedUnits, buildings, trainInfo) {
        const allow = new Set(buildings || []);
        const batch = {};
        RECRUIT_GRID_COLS.forEach((col, idx) => {
            const b = SMART_RECRUIT_BUILDINGS[idx];
            if (!allow.has(b)) return;
            col.forEach(unit => {
                if (trainInfo && trainInfo.recruitable && !trainInfo.recruitable.has(unit)) return;
                const cap = parseInt((goal || {})[unit], 10) || 0;
                const step = parseInt((tickPlan || {})[unit], 10) || 0;
                if (!cap || !step) return;
                const have = (parseInt((currentUnits || {})[unit], 10) || 0) +
                    (parseInt((queuedUnits || {})[unit], 10) || 0);
                const n = Math.min(step, Math.max(0, cap - have));
                if (n > 0) batch[unit] = n;
            });
        });
        return batch;
    }

    function scheduleSmartRecruitWake(reason, delayMs) {
        if (isAccountMultiVillageMode()) return;
        if (!isSmartRecruitEnabled() || !isRecruitRunEnabled() || !isFetchMasterEnabled()) return;
        if (smartRecruitWakeTimer) clearTimeout(smartRecruitWakeTimer);
        smartRecruitWakeTimer = setTimeout(() => {
            smartRecruitWakeTimer = null;
            smartRecruitCheck({ wake: true, reason: reason || 'wake' }).catch(() => { /* */ });
        }, Math.max(800, delayMs || 2000));
    }

    async function smartRecruitCheck(opts) {
        opts = opts || {};
        if (smartRecruitInFlight) return;
        if (!isSmartRecruitEnabled() || !isFetchMasterEnabled() || !isRecruitRunEnabled() || isBotProtectionBlocking()) return;

        const lastAt = parseInt(GM_getValue(keys.smartRecruitLastAt, '0'), 10) || 0;
        if (!opts.wake && Date.now() - lastAt < SMART_RECRUIT_MIN_GAP_MS) return;

        const cooldownRem = getRecruitCooldownRemainingMs();
        if (!opts.wake && cooldownRem > 0) return;

        smartRecruitInFlight = true;
        try {
            await botDelay(opts.wake ? 1500 : 3500, opts.wake ? 4000 : 9000);
            if (!isFetchMasterEnabled() || !isRecruitRunEnabled() || isBotProtectionBlocking()) return;

            const goal = migrateLegacyRecruitGoal();
            const tickPlan = loadRecruitCounts(keys.recruitTickPlan);
            const hasGrid = Object.keys(goal).some(u => goal[u] > 0) &&
                Object.keys(tickPlan).some(u => tickPlan[u] > 0);
            if (!hasGrid) return;

            let trainHtml;
            let trainInfo;
            try {
                trainHtml = await fetchTrainHtml();
                trainInfo = parseTrainPage(trainHtml);
            } catch (e) {
                log('Smart-Rekrut: ' + e.message, 'fail', 'recruit');
                return;
            }

            const idleBuildings = getIdleRecruitBuildings(trainHtml, trainInfo, goal, tickPlan);
            if (!idleBuildings.length) return;

            if (!opts.wake && cooldownRem > 0) return;

            const current = trainInfo.units || {};
            const queued = sumRecruitQueueCounts(parseRecruitQueueDetailed(trainHtml));
            const progEl = document.getElementById('fmh-lite-recruit-progress');
            if (progEl) progEl.textContent = formatRecruitProgress(goal, current, queued);

            let counts = computeRecruitBatchForBuildings(goal, tickPlan, current, queued, idleBuildings, trainInfo);
            if (!Object.keys(counts).some(k => counts[k] > 0)) return;

            const res = recruitResources(trainHtml);
            const affordable = distributeBatch(counts, UNIT_COMBAT, res);
            if (!Object.keys(affordable).length) {
                log('Smart-Rekrut: 0 leistbar (' + idleBuildings.join(', ') + ' leer)', 'skip', 'recruit');
                return;
            }
            counts = affordable;

            const ok = await recruitUnits(counts, trainHtml, trainInfo);
            if (ok) {
                markRecruitOrderPlaced();
                GM_setValue(keys.smartRecruitLastAt, String(Date.now()));
                log('Smart-Rekrut (' + idleBuildings.join(', ') + '): ' +
                    Object.keys(counts).map(u => counts[u] + ' ' + (RECRUIT_UNIT_LABELS[u] || u)).join(', '), 'ok', 'recruit');
            }
        } finally {
            smartRecruitInFlight = false;
        }
    }

    function isRecruitGoalReached(goal, currentUnits, queuedUnits) {
        let anyGoal = false;
        for (const unit of RECRUIT_GRID_COLS.flat()) {
            const cap = parseInt((goal || {})[unit], 10) || 0;
            if (!cap) continue;
            anyGoal = true;
            const have = (parseInt((currentUnits || {})[unit], 10) || 0) + (parseInt((queuedUnits || {})[unit], 10) || 0);
            if (have < cap) return false;
        }
        return anyGoal;
    }

    function formatRecruitProgress(goal, currentUnits, queuedUnits) {
        const parts = [];
        RECRUIT_GRID_COLS.flat().forEach(unit => {
            const cap = parseInt((goal || {})[unit], 10) || 0;
            if (!cap) return;
            const have = (parseInt((currentUnits || {})[unit], 10) || 0) + (parseInt((queuedUnits || {})[unit], 10) || 0);
            parts.push((RECRUIT_UNIT_LABELS[unit] || unit) + ' ' + have + '/' + cap);
        });
        return parts.length ? parts.join(' · ') : 'Kein Ziel gesetzt';
    }

    function parseUnitFromTrainRow(row) {
        const sprite = row.querySelector('.unit_sprite');
        if (sprite) {
            const classes = (sprite.className || '').split(/\s+/);
            for (let i = 0; i < classes.length; i++) {
                const c = classes[i];
                if (c !== 'unit_sprite' && c !== 'unit_sprite_smaller' && /^[a-z_]+$/.test(c)) return c;
            }
        }
        const link = row.querySelector('[data-unit]');
        if (link) return link.getAttribute('data-unit');
        return null;
    }

    function parseCountFromTrainRow(row) {
        const m = (row.textContent || '').replace(/\s+/g, ' ').trim().match(/(\d+)\s+/);
        return m ? parseInt(m[1], 10) : 1;
    }

    function parseRecruitQueueDetailed(html) {
        const items = [];
        forEachRecruitQueueWrap(html, rows => {
            rows.forEach(r => items.push({ unit: r.unit, count: r.count, building: r.building }));
        });
        return items;
    }

    function parseTrainPage(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const unitList = getUnitList();
        const units = {};
        const recruitable = new Set();
        unitList.forEach(u => { units[u] = 0; });

        doc.querySelectorAll('form#train_form input.recruit_unit').forEach(inp => {
            const unit = inp.getAttribute('name');
            if (!unit) return;
            recruitable.add(unit);
            const row = inp.closest('tr');
            if (!row) return;
            const cells = row.querySelectorAll('td');
            if (cells.length >= 3) {
                const m = (cells[2].textContent || '').match(/(\d+)\s*\/\s*(\d+)/);
                if (m) units[unit] = parseInt(m[1], 10);
            } else {
                const m = (row.textContent || '').match(/(\d+)\s*\/\s*(\d+)/);
                if (m) units[unit] = parseInt(m[1], 10);
            }
        });

        unitList.forEach(u => {
            const re = new RegExp(u + '\\s*:\\s*\\{[\\s\\S]*?requirements_met:\\s*(true|false)', 'i');
            const m = html.match(re);
            if (m && m[1] === 'true') recruitable.add(u);
        });

        let ajaxTrainUrl = null;
        let trainCsrf = csrf;
        const linkMatch = html.match(/TrainOverview\.train_link\s*=\s*"([^"]+)"/);
        if (linkMatch) {
            ajaxTrainUrl = linkMatch[1].replace(/\\\//g, '/');
            if (!ajaxTrainUrl.startsWith('http')) ajaxTrainUrl = 'https://' + host + ajaxTrainUrl;
            const hm = ajaxTrainUrl.match(/[?&]h=([^&]+)/);
            if (hm) trainCsrf = decodeURIComponent(hm[1]);
        }

        const formUnits = [];
        doc.querySelectorAll('form#train_form input.recruit_unit').forEach(inp => {
            const unit = inp.getAttribute('name');
            if (unit) formUnits.push(unit);
        });

        return { doc, units, recruitable, ajaxTrainUrl, trainCsrf, formUnits };
    }

    function researchUnitLabel(unit) {
        return UNIT_NAMES[unit] || RECRUIT_UNIT_LABELS[unit] || unit;
    }

    function researchUnitSelectHtml(selected) {
        let html = '<option value="">— Einheit wählen —</option>';
        RESEARCH_UNITS.forEach(u => {
            html += '<option value="' + u + '"' + (u === selected ? ' selected' : '') + '>' +
                escHtml(researchUnitLabel(u)) + '</option>';
        });
        return html;
    }

    function smithTechState(available, unit) {
        const t = available && available[unit];
        if (!t) return 'missing';
        if (t.error_level) return 'done';
        if (t.error_buildings) return 'blocked';
        return 'ready';
    }

    function parseJsonAfterMarker(html, marker) {
        const start = html.indexOf(marker);
        if (start < 0) return null;
        const ob = html.indexOf('{', html.indexOf('=', start));
        if (ob < 0) return null;
        let depth = 0;
        for (let i = ob; i < html.length; i++) {
            const c = html[i];
            if (c === '{') depth++;
            else if (c === '}') {
                depth--;
                if (depth === 0) {
                    try { return JSON.parse(html.slice(ob, i + 1)); } catch (_) { return null; }
                }
            }
        }
        return null;
    }

    function parseSmithQueueBusy(html, doc) {
        const qm = html.match(/BuildingSmith\.queue\s*=\s*(\[[\s\S]*?\])\s*;/);
        if (qm) {
            try {
                const q = JSON.parse(qm[1]);
                if (Array.isArray(q) && q.length) return true;
            } catch (_) { /* */ }
        }
        if (doc.querySelector('#research_queue tr td, #tech_queue tr.countdown, .tech-queue-active')) return true;
        return /research_countdown|class=["'][^"']*tech-queue/i.test(html);
    }

    function parseSmithPage(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        let linkResearch = null;
        let smithCsrf = csrf;
        const lr = html.match(/BuildingSmith\.link_research\s*=\s*"([^"]+)"/);
        if (lr) {
            linkResearch = lr[1].replace(/\\\//g, '/');
            if (!linkResearch.startsWith('http')) linkResearch = 'https://' + host + linkResearch;
            const hm = linkResearch.match(/[?&]h=([^&]+)/);
            if (hm) smithCsrf = decodeURIComponent(hm[1]);
        }
        let available = {};
        const techs = parseJsonAfterMarker(html, 'BuildingSmith.techs');
        if (techs) available = techs.available || {};
        if (!Object.keys(available).length) {
            doc.querySelectorAll('#tech_list [data-unit]').forEach(el => {
                const unit = el.getAttribute('data-unit');
                if (!unit || available[unit]) return;
                const row = el.closest('tr');
                const txt = row ? (row.textContent || '') : '';
                if (/Erforscht/i.test(txt)) available[unit] = { id: unit, error_level: true };
                else if (/Voraussetzungen nicht erfüllt/i.test(txt)) available[unit] = { id: unit, error_buildings: true };
                else available[unit] = { id: unit };
            });
        }
        const smithLevel = parseInt((gd.village.buildings && gd.village.buildings.smith) || '0', 10) || 0;
        const data = parseGameDataFromHtml(html);
        const bSmith = data && data.village && data.village.buildings && data.village.buildings.smith;
        const smithLvl = bSmith != null ? (parseInt(bSmith, 10) || 0) : smithLevel;
        return {
            doc,
            linkResearch,
            smithCsrf,
            available,
            queueBusy: parseSmithQueueBusy(html, doc),
            smithLevel: smithLvl
        };
    }

    async function fetchSmithHtml() {
        return fetchDocumentHtml(baseUrl + '?village=' + villageId + '&screen=smith', 'core');
    }

    function isSmithAjaxSuccess(json, r) {
        if (extractAjaxError(json, '')) return false;
        if (json && json.response && (json.response.success || json.response.tech)) return true;
        if (json && json.success === true) return true;
        return !!(r && r.ok && (!json || json.success !== false));
    }

    async function researchUnitTech(unit, smithHtmlOptional, smithInfoOptional) {
        const label = researchUnitLabel(unit);
        log('Forschung: ' + label, 'try', 'research');

        let html = smithHtmlOptional;
        let info = smithInfoOptional;
        if (!html) html = await fetchSmithHtml();
        if (!info) info = parseSmithPage(html);

        if (info.smithLevel < 1) {
            log('Keine Schmiede', 'skip', 'research');
            return false;
        }
        if (info.queueBusy) {
            log('Forschung läuft bereits', 'skip', 'research');
            return false;
        }

        const state = smithTechState(info.available, unit);
        if (state === 'done') {
            log(label + ' bereits erforscht', 'done', 'research');
            return 'done';
        }
        if (state === 'blocked') {
            log(label + ': Voraussetzungen fehlen', 'skip', 'research');
            return false;
        }
        if (state === 'missing') {
            log(label + ': nicht in Schmiede-Liste', 'fail', 'research');
            return false;
        }

        const postUrl = info.linkResearch ||
            baseUrl + '?village=' + villageId + '&screen=smith&ajaxaction=research&h=' +
            encodeURIComponent(info.smithCsrf || csrf);
        const body = 'tech=' + encodeURIComponent(unit);

        const r = await twFetch(postUrl, {
            method: 'POST',
            priority: 'core',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                Accept: 'application/json, text/javascript, */*; q=0.01',
                'TribalWars-Ajax': '1'
            },
            body
        });
        const text = await r.text();
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* */ }

        const errMsg = extractAjaxError(json, text);
        if (errMsg) {
            log(errMsg, 'fail', 'research');
            return false;
        }
        if (isSmithAjaxSuccess(json, r)) {
            log(label + ' gestartet', 'ok', 'research');
            return true;
        }
        log('Forschung HTTP ' + r.status + ' – ' + text.slice(0, 200).replace(/\s+/g, ' '), 'fail', 'research');
        return false;
    }

    async function researchTick() {
        if (!isFetchMasterEnabled() || isBotProtectionBlocking() || !isResearchRunEnabled()) return;

        const unit = getResearchTargetUnit();
        if (!unit) {
            log('Keine Forschungs-Einheit gesetzt', 'skip', 'research');
            setResearchRunEnabled(false);
            return;
        }

        log('Forschungs-Tick: ' + researchUnitLabel(unit), 'try', 'research');
        await botDelay(5500, 12000);

        let smithHtml;
        let smithInfo;
        try {
            smithHtml = await fetchSmithHtml();
            smithInfo = parseSmithPage(smithHtml);
        } catch (e) {
            log('Schmiede-HTML: ' + e.message, 'fail', 'research');
            return;
        }

        const result = await researchUnitTech(unit, smithHtml, smithInfo);
        if (result === 'done') {
            setResearchRunEnabled(false);
            updateStatusPills();
            writeOwnRegistry();
        }
        await sleep(humanDelayMs(3500, { min: 2000, max: 8000 }));
    }

    function scheduleResearchLoop() {
        if (!isResearchRunEnabled() || !isFetchMasterEnabled() || !getResearchTargetUnit()) return;
        if (isAccountMultiVillageMode()) {
            syncMultiVillageOrchestrator();
            return;
        }
        if (researchTimer) { clearTimeout(researchTimer); clearInterval(researchTimer); researchTimer = null; }
        const min = Math.max(5, parseInt(
            document.getElementById('fmh-lite-research-interval')?.value ||
            GM_getValue(keys.researchIntervalMin, String(DEFAULT_RESEARCH_INTERVAL_MIN)), 10
        ) || DEFAULT_RESEARCH_INTERVAL_MIN);
        GM_setValue(keys.researchIntervalMin, String(min));
        const baseMs = Math.max(60, min * 60) * 1000;
        const loop = async () => {
            try { await researchTick(); } catch (_) { /* */ }
            if (!isResearchRunEnabled() || !isFetchMasterEnabled() || !getResearchTargetUnit()) return;
            researchTimer = setTimeout(loop, humanDelayMs(baseMs, { sigma: 0.25, min: baseMs * 0.8, max: baseMs * 1.8 }));
        };
        researchTimer = setTimeout(loop, humanDelayMs(3000, { min: 1000, max: 9000 }));
    }

    function parseUnitsInVillage(html) {
        const trainInfo = parseTrainPage(html);
        const hasTrainForm = !!trainInfo.doc.querySelector('form#train_form');
        if (hasTrainForm) {
            return { units: trainInfo.units, parsed: true };
        }

        const doc = new DOMParser().parseFromString(html, 'text/html');
        const unitList = getUnitList();
        const units = {};
        let parsed = false;
        unitList.forEach(u => { units[u] = 0; });

        unitList.forEach(u => {
            const selectors = [
                `#unit_value_${u}`,
                `#units_home .unit-item-${u} .unit_count`,
                `#units_home .unit-item-${u} b`,
                `.units-grid-cell[data-unit="${u}"] .unit_count`,
                `a.units-grid-cell[data-unit="${u}"]`,
                `#units_display .unit_snippet_${u}`,
                `tr.row_${u} td.unit_qty`,
                `#unit_list_${u}`
            ];
            for (let i = 0; i < selectors.length; i++) {
                const el = doc.querySelector(selectors[i]);
                if (!el) continue;
                const txt = (el.textContent || '').trim();
                const frac = txt.match(/(\d+)\s*\/\s*(\d+)/);
                const n = frac ? parseInt(frac[1], 10) : parseInt(txt.replace(/\D/g, ''), 10);
                if (!isNaN(n)) {
                    units[u] = n;
                    parsed = true;
                    break;
                }
            }
        });

        doc.querySelectorAll('[data-unit]').forEach(el => {
            const u = el.getAttribute('data-unit');
            if (!u || units[u] > 0) return;
            const row = el.closest('tr, .units_entry, .unit_box');
            if (!row) return;
            const m = (row.textContent || '').match(/(\d+)\s*\/\s*(\d+)/);
            if (m) {
                units[u] = parseInt(m[1], 10);
                parsed = true;
            }
        });

        return { units, parsed };
    }

    function unitsHaveCounts(u) {
        if (!validUnits(u)) return false;
        return Object.keys(u).some(k => (parseInt(u[k], 10) || 0) > 0);
    }

    function pickBestUnits(sources) {
        let best = null;
        (sources || []).forEach(s => {
            if (!s || !validUnits(s.units)) return;
            if (!best) { best = s; return; }
            const sHas = unitsHaveCounts(s.units);
            const bHas = unitsHaveCounts(best.units);
            if (sHas && !bHas) best = s;
            else if (sHas === bHas && (s.at || 0) > (best.at || 0)) best = s;
        });
        return best;
    }

    function snapUnitsFromLiveDom() {
        // Nur echte Truppen-Anzeigen – kein generisches [data-unit] (Karte etc.).
        const hasUnitUi = document.querySelector(
            '#units_home, #units_display, form#train_form, #unit_list, .units-grid'
        );
        if (!hasUnitUi) return null;
        const parsed = parseUnitsInVillage(document.documentElement.outerHTML);
        if (!parsed.parsed) return null;
        return parsed.units;
    }

    function unitsChanged(a, b) {
        if (!a || !b) return true;
        const list = getUnitList();
        for (let i = 0; i < list.length; i++) {
            const u = list[i];
            if ((parseInt(a[u], 10) || 0) !== (parseInt(b[u], 10) || 0)) return true;
        }
        return false;
    }

    function validUnits(u) {
        return u && typeof u === 'object';
    }

    function hubUnitsStoreKey(e) {
        const ak = e.accountKey || (e.world + ':' + e.playerId);
        return HUB_UNITS_STORE_PREFIX + ak + '.' + e.villageId;
    }

    function loadPersistedUnits(e) {
        if (!e || !e.villageId) return null;
        try {
            const c = JSON.parse(GM_getValue(hubUnitsStoreKey(e), 'null'));
            if (c && validUnits(c.units)) return c;
        } catch (_) { /* */ }
        return null;
    }

    function savePersistedUnits(e, units, at) {
        if (!e || !e.villageId || !validUnits(units)) return;
        if (!unitsHaveCounts(units)) {
            const prev = loadPersistedUnits(e);
            if (prev && unitsHaveCounts(prev.units)) return;
        }
        GM_setValue(hubUnitsStoreKey(e), JSON.stringify({ units, at: at || Date.now() }));
    }

    function readOwnRegistryEntry() {
        try { return JSON.parse(GM_getValue(HUB_TAB_PREFIX + TAB_ID, 'null')); } catch (_) { return null; }
    }

    function restoreHomeUnitsFromStorage() {
        if (validUnits(homeUnitsCache)) return;
        const prev = readOwnRegistryEntry();
        if (prev && validUnits(prev.units)) {
            homeUnitsCache = prev.units;
            homeUnitsAt = prev.unitsAt || 0;
            return;
        }
        const p = loadPersistedUnits({ accountKey: ACCOUNT_KEY, villageId, world, playerId: gd.player.id });
        if (p && validUnits(p.units)) {
            homeUnitsCache = p.units;
            homeUnitsAt = p.at || 0;
        }
    }

    /** Truppen aus Registry + persistentem Speicher – für alle Tabs/Accounts lesbar. */
    function enrichHubEntry(e, liveUnits) {
        const x = Object.assign({}, e);
        const persisted = loadPersistedUnits(x);
        const best = pickBestUnits([
            validUnits(liveUnits) ? { units: liveUnits, at: homeUnitsAt || 0 } : null,
            validUnits(x.units) ? { units: x.units, at: x.unitsAt || 0 } : null,
            persisted ? { units: persisted.units, at: persisted.at || 0 } : null
        ]);
        if (best) {
            x.units = best.units;
            x.unitsAt = best.at || 0;
            const str = computeStrengths(best.units);
            x.offStrength = str.off;
            x.defStrength = str.def;
        }
        x.groups = getEntryGroups(x);
        return x;
    }

    function applyHomeUnits(units, opts) {
        if (!validUnits(units)) return;
        const force = !!(opts && opts.force);
        if (!unitsHaveCounts(units) && !force) {
            if (unitsHaveCounts(homeUnitsCache)) return;
            const p = loadPersistedUnits({ accountKey: ACCOUNT_KEY, villageId, world, playerId: gd.player.id });
            if (p && unitsHaveCounts(p.units)) return;
        }
        homeUnitsCache = units;
        homeUnitsAt = Date.now();
        if (unitsHaveCounts(units) || force) {
            savePersistedUnits({ accountKey: ACCOUNT_KEY, villageId, world, playerId: gd.player.id }, units, homeUnitsAt);
        }
    }

    function schedulePassiveUnitsSnap() {
        if (isTabHidden() && !isBotWorkActive() && !isPanelOpen()) return;
        if (passiveUnitsSnapTimer) clearTimeout(passiveUnitsSnapTimer);
        let delay = 2800;
        if (isTabHidden()) delay = 9000;
        else if (!isPanelOpen()) delay = 5500;
        else if (!isUserEngaged()) delay = 4500;
        passiveUnitsSnapTimer = setTimeout(() => {
            passiveUnitsSnapTimer = null;
            const units = snapUnitsFromLiveDom();
            if (!units) return;
            if (!unitsChanged(units, homeUnitsCache)) return;
            applyHomeUnits(units);
            writeOwnRegistry();
            if (isHubInUse()) {
                if (isHubSubpaneActive('map')) scheduleMapLiveRender(1200);
                else renderHub();
            }
        }, delay);
    }

    /** Truppen passiv aus sichtbarer Spiel-Ansicht (ohne Extra-Requests). */
    function watchPassiveUnitsSnap() {
        if (window.__fmhPassiveUnits) return;
        window.__fmhPassiveUnits = true;
        const root = document.getElementById('content_value') || document.body;
        if (root) {
            try {
                new MutationObserver(() => {
                    if (passiveMoDebounceTimer) return;
                    const wait = isTabHidden() ? 5000 : 1500;
                    passiveMoDebounceTimer = setTimeout(() => {
                        passiveMoDebounceTimer = null;
                        schedulePassiveUnitsSnap();
                    }, wait);
                }).observe(root, { childList: true, subtree: true, characterData: true });
            } catch (_) { /* */ }
        }
        let lastScreen = gd.screen;
        setInterval(() => {
            if (typeof game_data !== 'undefined' && game_data.screen !== lastScreen) {
                lastScreen = game_data.screen;
                schedulePassiveUnitsSnap();
            }
        }, pollIntervalMs(8000, { ignoreIdle: isBotWorkActive() }));
        schedulePassiveUnitsSnap();
    }

    function hubUnitsStaggerMs() {
        return tabStaggerMs(4500);
    }

    async function waitHubUnitsSlot() {
        const myDelay = hubUnitsStaggerMs();
        await sleep(myDelay);
        const deadline = Date.now() + Math.max(400, 5000 - myDelay);
        while (Date.now() < deadline) {
            let lock = null;
            try { lock = JSON.parse(GM_getValue(HUB_UNITS_LOCK_KEY, 'null')); } catch (_) { /* */ }
            if (!lock || Date.now() - (lock.ts || 0) > 12000 || lock.tabId === TAB_ID) {
                GM_setValue(HUB_UNITS_LOCK_KEY, JSON.stringify({ tabId: TAB_ID, ts: Date.now() }));
                return;
            }
            await sleep(350 + Math.floor(Math.random() * 250));
        }
        GM_setValue(HUB_UNITS_LOCK_KEY, JSON.stringify({ tabId: TAB_ID, ts: Date.now() }));
    }

    function releaseHubUnitsSlot() {
        try {
            const lock = JSON.parse(GM_getValue(HUB_UNITS_LOCK_KEY, 'null'));
            if (lock && lock.tabId === TAB_ID) GM_deleteValue(HUB_UNITS_LOCK_KEY);
        } catch (_) { /* */ }
    }

    /** Batch-Rekrut: nur ein Tab gleichzeitig, gestaffelt – getrennt von Map/Incomings. */
    async function waitBatchSlot() {
        await sleep(tabStaggerMs(6000) + humanDelayMs(1800, { min: 800, max: 4500 }));
        const deadline = Date.now() + 90000;
        while (Date.now() < deadline) {
            let lock = null;
            try { lock = JSON.parse(GM_getValue(HUB_BATCH_LOCK_KEY, 'null')); } catch (_) { /* */ }
            if (!lock || Date.now() - (lock.ts || 0) > 22000 || lock.tabId === TAB_ID) {
                GM_setValue(HUB_BATCH_LOCK_KEY, JSON.stringify({ tabId: TAB_ID, ts: Date.now() }));
                markBatchWaveActive(90000);
                return;
            }
            await sleep(650 + Math.floor(Math.random() * 450));
        }
        GM_setValue(HUB_BATCH_LOCK_KEY, JSON.stringify({ tabId: TAB_ID, ts: Date.now() }));
    }

    function releaseBatchSlot() {
        try {
            const lock = JSON.parse(GM_getValue(HUB_BATCH_LOCK_KEY, 'null'));
            if (lock && lock.tabId === TAB_ID) GM_deleteValue(HUB_BATCH_LOCK_KEY);
        } catch (_) { /* */ }
        clearBatchWaveIfIdle();
    }

    function extractAjaxError(json, text) {
        if (json) {
            if (json.error) return Array.isArray(json.error) ? String(json.error[0]) : String(json.error);
            if (json.response && json.response.error) {
                const e = json.response.error;
                return Array.isArray(e) ? String(e[0]) : String(e);
            }
        }
        if (text && /mindestens eine Einheit|at least one unit/i.test(text)) {
            return 'Mindestens eine Einheit eintragen.';
        }
        return null;
    }

    function isTrainAjaxSuccess(json, r) {
        if (extractAjaxError(json, '')) return false;
        if (json && json.response && (json.response.success || json.response.unit || json.response.units)) return true;
        if (json && json.success === true) return true;
        return !!(r && r.ok && (!json || json.success !== false));
    }

    function buildTrainPostBody(info, counts) {
        const units = {};
        const formUnits = info.formUnits && info.formUnits.length ? info.formUnits : [];
        const addUnit = (unit, n) => {
            const amount = parseInt(n, 10) || 0;
            if (amount > 0) units[unit] = amount;
        };
        if (formUnits.length) formUnits.forEach(unit => addUnit(unit, counts[unit]));
        else Object.keys(counts).forEach(unit => addUnit(unit, counts[unit]));
        if (!Object.keys(units).length) return null;

        const trainH = info.trainCsrf || csrf;
        const $ = window.jQuery;
        if ($ && $.param) return { body: $.param({ units, h: trainH }), trainH, units };

        const params = new URLSearchParams();
        Object.keys(units).forEach(u => params.set('units[' + u + ']', String(units[u])));
        params.set('h', trainH);
        return { body: params.toString(), trainH, units };
    }

    async function fetchTrainHtml() {
        return fetchDocumentHtml(baseUrl + '?village=' + villageId + '&screen=train&mode=train', 'core');
    }

    async function recruitUnits(counts, trainHtmlOptional, trainInfoOptional) {
        const summary = Object.keys(counts).filter(k => counts[k]).map(k => counts[k] + ' ' + k).join(', ');
        log(summary, 'try', 'recruit');

        let html = trainHtmlOptional;
        let info = trainInfoOptional;
        if (!html) html = await fetchTrainHtml();
        if (!info) info = parseTrainPage(html);

        if (!info.recruitable.size) {
            log('Keine rekrutierbaren Einheiten', 'fail', 'recruit');
            return false;
        }

        const blocked = Object.keys(counts).filter(u => counts[u] > 0 && !info.recruitable.has(u));
        blocked.forEach(u => { delete counts[u]; });
        if (!Object.keys(counts).some(k => counts[k] > 0)) {
            log('Einheiten nicht verfügbar: ' + blocked.join(', '), 'skip', 'recruit');
            return false;
        }

        const postData = buildTrainPostBody(info, counts);
        if (!postData) {
            log('POST leer', 'fail', 'recruit');
            return false;
        }

        let postUrl = info.ajaxTrainUrl ||
            baseUrl + '?village=' + villageId + '&screen=train&ajaxaction=train&mode=train&h=' + encodeURIComponent(postData.trainH);
        if (postUrl.indexOf('h=') >= 0) postUrl = postUrl.replace(/&h=[^&]+/, '');

        const r = await twFetch(postUrl, {
            method: 'POST',
            priority: 'core',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                Accept: 'application/json, text/javascript, */*; q=0.01',
                'TribalWars-Ajax': '1'
            },
            body: postData.body
        });
        const text = await r.text();
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* */ }

        const errMsg = extractAjaxError(json, text);
        if (errMsg) {
            log(errMsg, 'fail', 'recruit');
            return false;
        }
        if (isTrainAjaxSuccess(json, r)) {
            log(summary, 'ok', 'recruit');
            return true;
        }
        // Manche Welten antworten mit einer Bestätigungsseite statt direkt zu rekrutieren.
        if (/(troop_confirm|am_confirm|confirmation|bestätig|sicher\?|<form)/i.test(text)) {
            log('Rekrut: Bestätigung nötig – Roh-Antwort: ' + text.slice(0, 220).replace(/\s+/g, ' '), 'fail', 'recruit');
        } else {
            log('Rekrut HTTP ' + r.status + ' – Antwort: ' + text.slice(0, 220).replace(/\s+/g, ' '), 'fail', 'recruit');
        }
        return false;
    }

    async function recruitTick() {
        if (!isFetchMasterEnabled() || isBotProtectionBlocking() || !isRecruitRunEnabled()) return;

        const cooldownRem = getRecruitCooldownRemainingMs();
        if (cooldownRem > 0) {
            log('Rekrut-Intervall: noch ~' + Math.ceil(cooldownRem / 60000) + ' Min', 'skip', 'recruit');
            const progEl = document.getElementById('fmh-lite-recruit-progress');
            if (progEl) progEl.textContent = formatRecruitCooldownHint();
            return;
        }

        const goal = migrateLegacyRecruitGoal();
        const tickPlan = loadRecruitCounts(keys.recruitTickPlan);
        const hasGrid = Object.keys(goal).some(u => goal[u] > 0) && Object.keys(tickPlan).some(u => tickPlan[u] > 0);

        log('Rekrut-Tick', 'try', 'recruit');
        await botDelay(5500, 12000);

        let trainHtml;
        let trainInfo;
        try {
            trainHtml = await fetchTrainHtml();
            trainInfo = parseTrainPage(trainHtml);
        } catch (e) {
            log(e.message, 'fail', 'recruit');
            return;
        }

        const current = trainInfo.units || {};
        const queued = sumRecruitQueueCounts(parseRecruitQueueDetailed(trainHtml));
        const progEl = document.getElementById('fmh-lite-recruit-progress');
        if (progEl) progEl.textContent = formatRecruitProgress(goal, current, queued);

        let counts = {};
        if (hasGrid) {
            if (isRecruitGoalReached(goal, current, queued)) {
                log('Ziel-Army erreicht', 'done', 'recruit');
                setRecruitRunEnabled(false);
                return;
            }
            counts = computeRecruitBatch(goal, tickPlan, current, queued);
        } else {
            let remain = JSON.parse(GM_getValue(keys.recruitRemain, '{}'));
            if (!Object.keys(remain).length) {
                remain = parseRecruitPlan(GM_getValue(keys.recruitPlan, ''));
                GM_setValue(keys.recruitRemain, JSON.stringify(remain));
            }
            const pending = Object.keys(remain).filter(u => remain[u] > 0);
            if (!pending.length) {
                log('Plan erfüllt', 'done', 'recruit');
                setRecruitRunEnabled(false);
                return;
            }
            pending.forEach(unit => {
                const n = Math.min(remain[unit], 25);
                if (n > 0) counts[unit] = n;
            });
        }

        if (!Object.keys(counts).some(k => counts[k] > 0)) {
            log('Nichts zu rekrutieren', 'skip', 'recruit');
            return;
        }

        // Wie bei Batches: reichen Rohstoffe/Pop nicht für die volle Tick-Menge,
        // wird die maximal leistbare Menge im selben Verhältnis (Round-Robin) rekrutiert.
        const desired = counts;
        const res = recruitResources(trainHtml);
        const affordable = distributeBatch(desired, UNIT_COMBAT, res);
        if (!Object.keys(affordable).length) {
            const popLeft = (res.popMax != null && res.pop != null) ? Math.max(0, res.popMax - res.pop) : '∞';
            const wish = Object.keys(desired).map(u => desired[u] + ' ' + (RECRUIT_UNIT_LABELS[u] || u)).join(', ');
            log('0 leistbar (' + wish + ') – Holz ' + res.wood + ' Lehm ' + res.stone + ' Eisen ' + res.iron + ' | frei Pop ' + popLeft, 'skip', 'recruit');
            return;
        }
        const reqSum = Object.keys(desired).reduce((s, u) => s + desired[u], 0);
        const gotSum = Object.keys(affordable).reduce((s, u) => s + affordable[u], 0);
        if (gotSum < reqSum) {
            log('Teil-Rekrut ' + gotSum + '/' + reqSum + ' (Rohstoffe knapp – optimales Verhältnis)', 'try', 'recruit');
        }
        counts = affordable;

        const ok = await recruitUnits(counts, trainHtml, trainInfo);
        if (ok) {
            markRecruitOrderPlaced();
            if (!hasGrid) {
                let remain = JSON.parse(GM_getValue(keys.recruitRemain, '{}'));
                Object.keys(counts).forEach(unit => {
                    remain[unit] -= counts[unit];
                    if (remain[unit] <= 0) delete remain[unit];
                });
                GM_setValue(keys.recruitRemain, JSON.stringify(remain));
            }
        }
        await sleep(humanDelayMs(3500, { min: 2000, max: 8000 }));
    }

    function scheduleRecruitLoop(runSoon) {
        if (!isRecruitRunEnabled() || !isFetchMasterEnabled()) return;
        if (isAccountMultiVillageMode()) {
            syncMultiVillageOrchestrator();
            return;
        }
        if (recruitTimer) { clearTimeout(recruitTimer); clearInterval(recruitTimer); recruitTimer = null; }
        GM_setValue(keys.recruitIntervalMin, String(getRecruitIntervalMin()));
        const loop = async () => {
            try { await recruitTick(); } catch (_) { /* */ }
            if (!isRecruitRunEnabled() || !isFetchMasterEnabled()) return;
            const wait = Math.max(10000, getRecruitCooldownRemainingMs() || getRecruitIntervalMs());
            recruitTimer = setTimeout(loop, wait);
        };
        const rem = getRecruitCooldownRemainingMs();
        let firstWait;
        if (rem > 0) firstWait = rem;
        else if (runSoon) firstWait = humanDelayMs(8000, { min: 5000, max: 15000 });
        else firstWait = getRecruitIntervalMs();
        recruitTimer = setTimeout(loop, firstWait);
    }

    function bindRecruitAutoSave() {
        let t = null;
        const save = () => {
            if (t) clearTimeout(t);
            t = setTimeout(() => {
                t = null;
                saveRecruitCounts(keys.recruitGoal, readRecruitGridFromDom('goal'));
                saveRecruitCounts(keys.recruitTickPlan, readRecruitGridFromDom('tick'));
                persistRecruitIntervalSettings();
            }, 400);
        };
        document.querySelectorAll('input.fmh-lite-recruit-inp').forEach(inp => {
            inp.addEventListener('input', save);
            inp.addEventListener('change', save);
        });
        const iv = document.getElementById('fmh-lite-recruit-interval');
        if (iv) {
            iv.addEventListener('input', save);
            iv.addEventListener('change', save);
        }
        const smartChk = document.getElementById('fmh-lite-recruit-smart');
        if (smartChk) smartChk.addEventListener('change', save);
    }

    // ── Rekrut-Vorlagen (browserweit, wie Gruppen) ───────────────────────────

    function normalizeRecruitTemplate(t) {
        if (!t || !t.id || !t.label) return null;
        const cleanCounts = obj => {
            const clean = {};
            RECRUIT_GRID_COLS.flat().forEach(u => {
                const n = parseInt(obj && obj[u], 10) || 0;
                if (n > 0) clean[u] = n;
            });
            return clean;
        };
        return {
            id: String(t.id),
            label: String(t.label).trim(),
            goal: cleanCounts(t.goal),
            tick: cleanCounts(t.tick),
            intervalMin: Math.max(1, parseInt(t.intervalMin, 10) || DEFAULT_RECRUIT_INTERVAL_MIN)
        };
    }

    function parseRecruitTemplatesJson(raw) {
        try {
            const arr = JSON.parse(raw || '[]');
            if (!Array.isArray(arr)) return [];
            return arr.map(normalizeRecruitTemplate).filter(Boolean);
        } catch (_) { return []; }
    }

    function mergeRecruitTemplateLists(into, list) {
        (list || []).forEach(t => {
            const n = normalizeRecruitTemplate(t);
            if (!n) return;
            if (DEFAULT_RECRUIT_TEMPLATES.some(d => d.id === n.id)) return;
            if (into.some(x => x.id === n.id)) return;
            into.push(n);
        });
        return into;
    }

    function getCustomRecruitTemplates() {
        return parseRecruitTemplatesJson(GM_getValue(RECRUIT_TEMPLATES_GLOBAL, '[]'));
    }

    function saveCustomRecruitTemplates(list) {
        const clean = mergeRecruitTemplateLists([], list || []);
        GM_setValue(RECRUIT_TEMPLATES_GLOBAL, JSON.stringify(clean));
        GM_setValue(RECRUIT_TEMPLATES_SYNC, String(Date.now()));
        lastRecruitTemplatesSyncAt = Date.now();
        refreshRecruitTemplateSelects();
    }

    function getAllRecruitTemplateDefs() {
        return DEFAULT_RECRUIT_TEMPLATES.concat(getCustomRecruitTemplates());
    }

    function getRecruitTemplateById(id) {
        return getAllRecruitTemplateDefs().find(t => t.id === id) || null;
    }

    function recruitTemplateSelectHtml(selectedId) {
        const sel = selectedId || GM_getValue(RECRUIT_TEMPLATES_SELECTED, 'def') || 'def';
        return getAllRecruitTemplateDefs().map(t =>
            '<option value="' + escHtml(t.id) + '"' + (t.id === sel ? ' selected' : '') + '>' + escHtml(t.label) + '</option>'
        ).join('');
    }

    function refreshRecruitTemplateSelects() {
        const sel = GM_getValue(RECRUIT_TEMPLATES_SELECTED, 'def') || 'def';
        ['fmh-lite-recruit-tpl', 'fmh-lite-recruit-tpl-ov'].forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.innerHTML = recruitTemplateSelectHtml(sel);
            if ([...el.options].some(o => o.value === sel)) el.value = sel;
        });
    }

    function syncRecruitTemplatesIfChanged() {
        const at = parseInt(GM_getValue(RECRUIT_TEMPLATES_SYNC, '0'), 10) || 0;
        if (at <= lastRecruitTemplatesSyncAt) return;
        lastRecruitTemplatesSyncAt = at;
        refreshRecruitTemplateSelects();
    }

    function setRecruitGridValues(prefix, values) {
        RECRUIT_GRID_COLS.flat().forEach(unit => {
            const inp = document.querySelector('input.fmh-lite-recruit-inp[data-prefix="' + prefix + '"][data-unit="' + unit + '"]');
            if (!inp) return;
            const n = values && values[unit] != null ? parseInt(values[unit], 10) || 0 : 0;
            inp.value = n > 0 ? String(n) : '';
        });
    }

    function readRecruitConfigFromDom() {
        const iv = document.getElementById('fmh-lite-recruit-interval');
        return {
            goal: readRecruitGridFromDom('goal'),
            tick: readRecruitGridFromDom('tick'),
            intervalMin: Math.max(1, parseInt(iv && iv.value, 10) || DEFAULT_RECRUIT_INTERVAL_MIN)
        };
    }

    function applyRecruitTemplateToDom(tpl) {
        if (!tpl) return;
        setRecruitGridValues('goal', tpl.goal);
        setRecruitGridValues('tick', tpl.tick);
        const iv = document.getElementById('fmh-lite-recruit-interval');
        if (iv) iv.value = String(tpl.intervalMin || DEFAULT_RECRUIT_INTERVAL_MIN);
        saveRecruitCounts(keys.recruitGoal, tpl.goal || {});
        saveRecruitCounts(keys.recruitTickPlan, tpl.tick || {});
        GM_setValue(keys.recruitIntervalMin, String(tpl.intervalMin || DEFAULT_RECRUIT_INTERVAL_MIN));
        GM_setValue(RECRUIT_TEMPLATES_SELECTED, tpl.id);
        refreshRecruitTemplateSelects();
        const progEl = document.getElementById('fmh-lite-recruit-progress');
        if (progEl) progEl.textContent = 'Vorlage „' + tpl.label + '“ geladen';
    }

    function onRecruitTemplateSelected(id) {
        const tpl = getRecruitTemplateById(id);
        if (tpl) applyRecruitTemplateToDom(tpl);
    }

    function saveCustomGroupWithRecruitTemplate(label, id, goal, tick, intervalMin) {
        const slug = id || slugGroupId(label);
        ensureCustomGroup(label, slug);
        const list = getCustomRecruitTemplates().filter(t => t.id !== slug);
        const tpl = normalizeRecruitTemplate({
            id: slug,
            label: String(label || slug).trim(),
            goal: goal,
            tick: tick,
            intervalMin: intervalMin
        });
        if (tpl) list.push(tpl);
        saveCustomRecruitTemplates(list);
        GM_setValue(RECRUIT_TEMPLATES_SELECTED, slug);
        refreshRecruitTemplateSelects();
        applyRecruitTemplateToDom(tpl);
        return slug;
    }

    function buildTemplateSelectOptionsHtml(selected) {
        const sel = clampBuildTemplateSlot(selected != null ? selected : getActiveTemplate());
        let html = '';
        for (let i = 1; i <= BUILD_TEMPLATE_COUNT; i++) {
            html += '<option value="' + i + '"' + (i === sel ? ' selected' : '') + '>' +
                escHtml(getTemplateDisplayName(i)) + '</option>';
        }
        return html;
    }

    function ensureGroupRecruitModal() {
        if (document.getElementById('fmh-lite-group-modal')) return;
        const el = document.createElement('div');
        el.id = 'fmh-lite-group-modal';
        el.className = 'fmhl-modal';
        el.style.display = 'none';
        el.innerHTML =
            '<div class="fmhl-modal-box">' +
                '<div class="fmhl-modal-hdr" id="fmh-lite-modal-title">Neue Gruppe</div>' +
                '<p class="hint" id="fmh-lite-modal-sub" style="margin:0 0 8px;">Vorlage für die Gruppe wählen (optional).</p>' +
                '<div id="fmh-lite-modal-step-0">' +
                    '<div class="fmhl-modal-step-lbl">Zuweisung</div>' +
                    '<label style="display:block;margin:4px 0;"><input type="radio" name="fmh-grp-assign" value="none" checked style="width:auto;"/> Nur Gruppe anlegen (keine Vorlage)</label>' +
                    '<label style="display:block;margin:4px 0;"><input type="radio" name="fmh-grp-assign" value="recruit" style="width:auto;"/> Rekrut-Vorlage einrichten</label>' +
                    '<label style="display:block;margin:4px 0;"><input type="radio" name="fmh-grp-assign" value="build" style="width:auto;"/> Bau-Vorlage zuweisen</label>' +
                    '<label style="display:block;margin:8px 0 0;">Bau-Vorlage-Slot</label>' +
                    '<select id="fmh-lite-modal-build-tpl" disabled style="width:100%;">' +
                        buildTemplateSelectOptionsHtml(WALL_ONLY_TEMPLATE_SLOT) +
                    '</select>' +
                '</div>' +
                '<div id="fmh-lite-modal-step-1" style="display:none;">' +
                    '<div class="fmhl-modal-step-lbl">Schritt 1 · Oberziel (max. Armee im Dorf)</div>' +
                    '<div id="fmh-lite-modal-goal-wrap"></div>' +
                '</div>' +
                '<div id="fmh-lite-modal-step-2" style="display:none;">' +
                    '<div class="fmhl-modal-step-lbl">Schritt 2 · Pro Intervall rekrutieren</div>' +
                    '<div id="fmh-lite-modal-tick-wrap"></div>' +
                    '<label style="margin-top:8px;">Intervall (Minuten)</label>' +
                    '<input type="number" id="fmh-lite-modal-interval" min="1" max="240" value="' + DEFAULT_RECRUIT_INTERVAL_MIN + '"/>' +
                '</div>' +
                '<div class="row" style="margin-top:10px;gap:6px;">' +
                    '<button type="button" class="danger" id="fmh-lite-modal-cancel" style="flex:0 0 auto;">Abbrechen</button>' +
                    '<button type="button" id="fmh-lite-modal-back" style="flex:0 0 auto;display:none;">Zurück</button>' +
                    '<span style="flex:1;"></span>' +
                    '<button type="button" class="primary" id="fmh-lite-modal-next">Weiter</button>' +
                    '<button type="button" class="primary" id="fmh-lite-modal-save" style="display:none;">Speichern</button>' +
                '</div>' +
            '</div>';
        document.body.appendChild(el);

        const showStep = n => {
            el.__step = n;
            const s0 = document.getElementById('fmh-lite-modal-step-0');
            const s1 = document.getElementById('fmh-lite-modal-step-1');
            const s2 = document.getElementById('fmh-lite-modal-step-2');
            if (s0) s0.style.display = n === 0 ? 'block' : 'none';
            if (s1) s1.style.display = n === 1 ? 'block' : 'none';
            if (s2) s2.style.display = n === 2 ? 'block' : 'none';
            document.getElementById('fmh-lite-modal-next').style.display = (n === 0 || n === 1) ? '' : 'none';
            document.getElementById('fmh-lite-modal-back').style.display = n >= 1 ? '' : 'none';
            document.getElementById('fmh-lite-modal-save').style.display = n === 2 ? '' : 'none';
            const nextBtn = document.getElementById('fmh-lite-modal-next');
            if (nextBtn) nextBtn.textContent = n === 0 ? 'Weiter' : 'Weiter';
        };

        el.querySelectorAll('input[name="fmh-grp-assign"]').forEach(radio => {
            radio.addEventListener('change', () => {
                const buildSel = document.getElementById('fmh-lite-modal-build-tpl');
                const isBuild = el.querySelector('input[name="fmh-grp-assign"]:checked')?.value === 'build';
                if (buildSel) buildSel.disabled = !isBuild;
            });
        });

        const closeModal = () => { el.style.display = 'none'; };

        document.getElementById('fmh-lite-modal-cancel').addEventListener('click', closeModal);
        el.addEventListener('click', e => { if (e.target === el) closeModal(); });

        document.getElementById('fmh-lite-modal-next').addEventListener('click', () => {
            if (el.__step === 0) {
                const assign = el.querySelector('input[name="fmh-grp-assign"]:checked')?.value || 'none';
                if (assign === 'none') {
                    ensureCustomGroup(el.__groupLabel, el.__groupId);
                    closeModal();
                    renderVillageGroupBar();
                    refreshHubGroupSelect();
                    refreshRecruitGroupSelect();
                    log('Gruppe „' + (el.__groupLabel || el.__groupId) + '“ angelegt (ohne Vorlage)', 'ok', 'hub');
                    hubLog('Gruppe angelegt: ' + (el.__groupLabel || el.__groupId));
                    return;
                }
                if (assign === 'build') {
                    const tpl = clampBuildTemplateSlot(
                        document.getElementById('fmh-lite-modal-build-tpl')?.value || WALL_ONLY_TEMPLATE_SLOT);
                    ensureCustomGroup(el.__groupLabel, el.__groupId, { buildTemplate: tpl });
                    closeModal();
                    renderVillageGroupBar();
                    refreshHubGroupSelect();
                    refreshRecruitGroupSelect();
                    log('Gruppe „' + (el.__groupLabel || el.__groupId) + '“ + Bau-Vorlage ' + tpl, 'ok', 'hub');
                    hubLog('Gruppe angelegt: ' + (el.__groupLabel || el.__groupId) + ' · ' + getTemplateDisplayName(tpl));
                    return;
                }
                document.getElementById('fmh-lite-modal-sub').textContent =
                    'Rekrut-Standard für „' + (el.__groupLabel || el.__groupId) + '“ festlegen.';
                showStep(1);
                return;
            }
            const goal = readRecruitGridFromDom('modal-goal');
            if (!Object.keys(goal).length) {
                alert('Schritt 1: Mindestens eine Einheit als Oberziel eintragen.');
                return;
            }
            showStep(2);
        });

        document.getElementById('fmh-lite-modal-back').addEventListener('click', () => {
            if (el.__step <= 1) showStep(0);
            else showStep(1);
        });

        document.getElementById('fmh-lite-modal-save').addEventListener('click', () => {
            const goal = readRecruitGridFromDom('modal-goal');
            const tick = readRecruitGridFromDom('modal-tick');
            if (!Object.keys(goal).length) {
                alert('Oberziel fehlt.');
                showStep(1);
                return;
            }
            if (!Object.keys(tick).length) {
                alert('Schritt 2: Mindestens eine Einheit pro Intervall eintragen.');
                return;
            }
            const intervalMin = Math.max(1, parseInt(document.getElementById('fmh-lite-modal-interval').value, 10) ||
                DEFAULT_RECRUIT_INTERVAL_MIN);
            const id = saveCustomGroupWithRecruitTemplate(el.__groupLabel, el.__groupId, goal, tick, intervalMin);
            closeModal();
            renderVillageGroupBar();
            refreshHubGroupSelect();
            refreshRecruitGroupSelect();
            log('Gruppe + Rekrut-Standard „' + (el.__groupLabel || id) + '“ gespeichert', 'ok', 'hub');
            hubLog('Gruppe angelegt: ' + (el.__groupLabel || id) + ' · ' + formatRecruitConfigSummary({ goal: goal, tick: tick, intervalMin: intervalMin }));
        });

        el.__showStep = showStep;
        el.__close = closeModal;
    }

    function openCustomGroupWizard(groupLabel) {
        const label = String(groupLabel || '').trim();
        if (!label) return false;
        const id = slugGroupId(label);
        if (DEFAULT_GROUPS.some(g => g.id === id)) {
            alert('„' + label + '“ ist eine reservierte Standard-Gruppe (Off/Deff/Wallpush).');
            return false;
        }
        ensureGroupRecruitModal();
        const modal = document.getElementById('fmh-lite-group-modal');
        modal.__groupLabel = label;
        modal.__groupId = id;
        document.getElementById('fmh-lite-modal-title').textContent = 'Neue Gruppe: ' + label;
        document.getElementById('fmh-lite-modal-sub').textContent =
            getCustomGroups().some(g => g.id === id)
                ? 'Gruppe bearbeiten – Vorlage zuweisen oder Rekrut-Standard aktualisieren.'
                : 'Gruppe anlegen – optional Rekrut- oder Bau-Vorlage zuweisen.';
        const noneRadio = modal.querySelector('input[name="fmh-grp-assign"][value="none"]');
        if (noneRadio) noneRadio.checked = true;
        const buildSel = document.getElementById('fmh-lite-modal-build-tpl');
        if (buildSel) {
            buildSel.disabled = true;
            buildSel.innerHTML = buildTemplateSelectOptionsHtml(getActiveTemplate());
        }
        const existing = getRecruitTemplateById(id);
        document.getElementById('fmh-lite-modal-goal-wrap').innerHTML =
            buildRecruitGridHtml('modal-goal', existing ? existing.goal : {});
        document.getElementById('fmh-lite-modal-tick-wrap').innerHTML =
            buildRecruitGridHtml('modal-tick', existing ? existing.tick : {});
        document.getElementById('fmh-lite-modal-interval').value = String(
            (existing && existing.intervalMin) || DEFAULT_RECRUIT_INTERVAL_MIN);
        modal.__showStep(0);
        modal.style.display = 'flex';
        return true;
    }

    function openCustomGroupRecruitWizard(groupLabel) {
        if (!openCustomGroupWizard(groupLabel)) return false;
        const modal = document.getElementById('fmh-lite-group-modal');
        const recruitRadio = modal.querySelector('input[name="fmh-grp-assign"][value="recruit"]');
        if (recruitRadio) recruitRadio.checked = true;
        document.getElementById('fmh-lite-modal-sub').textContent =
            'Rekrut-Standard für „' + (modal.__groupLabel || modal.__groupId) + '“ festlegen.';
        modal.__showStep(1);
        return true;
    }

    function applyRecruitConfigLocally(cfg, start) {
        const goal = saveRecruitCounts(keys.recruitGoal, (cfg && cfg.goal) || {});
        const tick = saveRecruitCounts(keys.recruitTickPlan, (cfg && cfg.tick) || {});
        const intervalMin = Math.max(1, parseInt(cfg && cfg.intervalMin, 10) || DEFAULT_RECRUIT_INTERVAL_MIN);
        GM_setValue(keys.recruitIntervalMin, String(intervalMin));
        GM_setValue(keys.recruitRemain, '{}');
        const iv = document.getElementById('fmh-lite-recruit-interval');
        if (iv) iv.value = String(intervalMin);
        setRecruitGridValues('goal', goal);
        setRecruitGridValues('tick', tick);
        if (start) {
            setRecruitRunEnabled(true);
            if (recruitTimer) { clearTimeout(recruitTimer); clearInterval(recruitTimer); recruitTimer = null; }
            if (isFetchMasterEnabled()) {
                scheduleRecruitLoop(true);
                if (isSmartRecruitEnabled()) scheduleSmartRecruitWake('group-start', 6000);
            }
        } else {
            setRecruitRunEnabled(false);
            if (recruitTimer) { clearTimeout(recruitTimer); clearInterval(recruitTimer); recruitTimer = null; }
        }
        updateStatusPills();
        writeOwnRegistry();
        syncSmartSleepState();
        return { goal, tick, intervalMin };
    }

    function formatRecruitConfigSummary(cfg) {
        const g = cfg && cfg.goal ? cfg.goal : {};
        const t = cfg && cfg.tick ? cfg.tick : {};
        const parts = Object.keys(g).map(u => (RECRUIT_UNIT_LABELS[u] || u) + ' ' + g[u] +
            (t[u] ? (' +' + t[u] + '/Int') : ''));
        return (parts.join(', ') || 'leer') + ' · ' + ((cfg && cfg.intervalMin) || DEFAULT_RECRUIT_INTERVAL_MIN) + ' Min';
    }

    function postRecruitConfigCommands(groupId, payload) {
        const targets = listRegistryTargetsForGroup(groupId);
        if (targets.length) {
            targets.forEach(t => {
                postCommand(
                    { type: 'village', value: String(t.villageId), world: t.world },
                    'recruitConfig',
                    payload
                );
            });
            return targets;
        }
        if (groupId && groupId !== 'alle') {
            postCommand({ type: 'group', value: groupId }, 'recruitConfig', payload);
        }
        return targets;
    }

    function sendRecruitConfigToGroup(groupId, start) {
        if (!groupId) return false;
        if (start && groupId === 'alle') {
            alert('Bitte eine konkrete Gruppe wählen (nicht „Alle Gruppen“).');
            return false;
        }
        const payload = start
            ? Object.assign(resolveRecruitConfigForGroup(groupId), { start: true, groupId: groupId })
            : { start: false, groupId: groupId };
        if (start && (!Object.keys(payload.goal).length || !Object.keys(payload.tick).length)) {
            alert('Ziel und Schritt/Intervall müssen gesetzt sein (Vorlage für „' + groupLabel(groupId) + '“).');
            return false;
        }
        const targets = postRecruitConfigCommands(groupId, payload);
        if (start) {
            hubLog('Rekrut-Bot gestartet → ' + groupLabel(groupId) +
                ' (' + targets.length + ' Dörfer): ' + formatRecruitConfigSummary(payload));
            if (!targets.length) hubLog('⚠ Kein Dorf in dieser Gruppe (offene Bot-Tabs?)');
        } else {
            hubLog('Rekrut-Bot gestoppt → ' + groupLabel(groupId) + ' (' + targets.length + ' Dörfer)');
            if (!targets.length) hubLog('⚠ Kein Dorf in dieser Gruppe (offene Bot-Tabs?)');
        }
        return true;
    }

    function readResearchConfigFromDom() {
        const unitEl = document.getElementById('fmh-lite-research-unit');
        const ivEl = document.getElementById('fmh-lite-research-interval');
        const unit = unitEl ? String(unitEl.value || '').trim() : '';
        const intervalMin = Math.max(5, parseInt(ivEl && ivEl.value, 10) || DEFAULT_RESEARCH_INTERVAL_MIN);
        return { unit: RESEARCH_UNITS.includes(unit) ? unit : '', intervalMin };
    }

    function formatResearchConfigSummary(cfg) {
        const u = cfg && cfg.unit ? cfg.unit : '';
        return (u ? researchUnitLabel(u) : '—') + ' · ' +
            ((cfg && cfg.intervalMin) || DEFAULT_RESEARCH_INTERVAL_MIN) + ' Min';
    }

    function applyResearchConfigLocally(cfg, start) {
        const unit = cfg && RESEARCH_UNITS.includes(cfg.unit) ? cfg.unit : '';
        const intervalMin = Math.max(5, parseInt(cfg && cfg.intervalMin, 10) || DEFAULT_RESEARCH_INTERVAL_MIN);
        if (unit) GM_setValue(keys.researchUnit, unit);
        GM_setValue(keys.researchIntervalMin, String(intervalMin));
        const unitSel = document.getElementById('fmh-lite-research-unit');
        if (unitSel && unit) unitSel.value = unit;
        const iv = document.getElementById('fmh-lite-research-interval');
        if (iv) iv.value = String(intervalMin);
        if (start) {
            if (!unit) return { unit: '', intervalMin };
            setResearchRunEnabled(true);
            if (researchTimer) { clearTimeout(researchTimer); clearInterval(researchTimer); researchTimer = null; }
            if (isFetchMasterEnabled()) scheduleResearchLoop();
        } else {
            setResearchRunEnabled(false);
            if (researchTimer) { clearTimeout(researchTimer); clearInterval(researchTimer); researchTimer = null; }
        }
        updateStatusPills();
        writeOwnRegistry();
        syncSmartSleepState();
        return { unit, intervalMin };
    }

    function postResearchConfigCommands(groupId, payload) {
        const targets = listRegistryTargetsForGroup(groupId);
        if (targets.length) {
            targets.forEach(t => {
                postCommand(
                    { type: 'village', value: String(t.villageId), world: t.world },
                    'researchConfig',
                    payload
                );
            });
            return targets;
        }
        if (groupId && groupId !== 'alle') {
            postCommand({ type: 'group', value: groupId }, 'researchConfig', payload);
        }
        return targets;
    }

    function sendResearchConfigToGroup(groupId, start) {
        if (!groupId) return false;
        if (start && groupId === 'alle') {
            alert('Bitte eine konkrete Gruppe wählen (nicht „Alle Gruppen“).');
            return false;
        }
        const cfg = readResearchConfigFromDom();
        const payload = start
            ? { unit: cfg.unit, intervalMin: cfg.intervalMin, start: true, groupId: groupId }
            : { start: false, groupId: groupId };
        if (start && !cfg.unit) {
            alert('Bitte eine Einheit für die Forschung wählen.');
            return false;
        }
        const targets = postResearchConfigCommands(groupId, payload);
        if (start) {
            hubLog('Forschung gestartet → ' + groupLabel(groupId) +
                ' (' + targets.length + ' Dörfer): ' + formatResearchConfigSummary(cfg));
            if (!targets.length) hubLog('⚠ Kein Dorf in dieser Gruppe (offene Bot-Tabs?)');
        } else {
            hubLog('Forschung gestoppt → ' + groupLabel(groupId) + ' (' + targets.length + ' Dörfer)');
            if (!targets.length) hubLog('⚠ Kein Dorf in dieser Gruppe (offene Bot-Tabs?)');
        }
        return true;
    }

    function refreshRecruitGroupSelect() {
        const html = hubGroupSelectHtml();
        ['fmh-lite-recruit-group', 'fmh-lite-research-group'].forEach(id => {
            const sel = document.getElementById(id);
            if (!sel) return;
            const cur = sel.value;
            sel.innerHTML = html;
            if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
        });
    }

    // ── Quest-Belohnungen (nur Rohstoffe, headless) ──────────────────────────

    function parseRewardBadgeCount(badgeEl) {
        if (!badgeEl) return 0;
        const raw = (badgeEl.innerHTML || badgeEl.textContent || '').trim();
        if (!raw) return 0;
        const m = raw.match(/\((\d+)\)/) || raw.match(/(\d+)/);
        return m ? parseInt(m[1], 10) || 0 : 0;
    }

    /** Hook auf RewardSystem.setUnlockableRewardsCount → data-fmh-reward-count. */
    function installRewardCountHook() {
        return runInPageContext(
            'try{' +
            'if(window.__fmhRewardCountHook)return;window.__fmhRewardCountHook=1;' +
            'var apply=function(n){try{document.documentElement.setAttribute("data-fmh-reward-count",String(Math.max(0,parseInt(n,10)||0)));}catch(e){}};' +
            'if(window.RewardSystem&&typeof RewardSystem.setUnlockableRewardsCount==="function"){' +
            'var o=RewardSystem.setUnlockableRewardsCount;' +
            'RewardSystem.setUnlockableRewardsCount=function(n){apply(n);return o.apply(RewardSystem,arguments);};}' +
            'var s=document.getElementsByTagName("script");' +
            'for(var i=0;i<s.length;i++){var m=(s[i].textContent||"").match(/RewardSystem\\.setUnlockableRewardsCount\\s*\\(\\s*(\\d+)\\s*\\)/);if(m){apply(m[1]);break;}}' +
            '}catch(e){}'
        );
    }

    function readCachedUnlockableRewardCount() {
        const raw = document.documentElement.getAttribute('data-fmh-reward-count');
        if (raw == null || raw === '') return 0;
        const n = parseInt(raw, 10);
        return (!isNaN(n) && n >= 0) ? n : 0;
    }

    function hasPendingResourceRewardIcon() {
        const q = document.querySelector('#new_quest');
        return !!(q && q.querySelector('.quest-storage-label'));
    }

    function getUnlockableResourceRewardCount() {
        const cached = readCachedUnlockableRewardCount();
        if (cached > 0) return cached;
        const popup = document.querySelector('#popup_box_quest');
        if (popup) {
            const badge = popup.querySelector('#reward-system-badge');
            const n = parseRewardBadgeCount(badge);
            if (n > 0) return n;
        }
        const tabs = document.querySelectorAll('#popup_box_quest a[data-tab="reward-tab"], a[data-tab="reward-tab"]');
        for (let i = 0; i < tabs.length; i++) {
            const m = (tabs[i].textContent || '').match(/Belohnung\s*\((\d+)\)/i)
                || (tabs[i].textContent || '').match(/\((\d+)\)/);
            if (m && parseInt(m[1], 10) > 0) return parseInt(m[1], 10);
        }
        const badge = document.querySelector('#reward-system-badge');
        const badgeN = parseRewardBadgeCount(badge);
        if (badgeN > 0) return badgeN;
        if (hasPendingResourceRewardIcon()) return 1;
        return 0;
    }

    function hasPendingResourceRewards() {
        return getUnlockableResourceRewardCount() > 0 || hasPendingResourceRewardIcon();
    }

    // reward_id aus einem Element/Teilbaum herausziehen (verschiedene Spielversionen)
    function rewardIdFrom(el) {
        if (!el) return 0;
        const attr = (e) => e && e.getAttribute && (e.getAttribute('data-reward-id') || e.getAttribute('data-id') || e.getAttribute('data-reward'));
        let v = parseInt(attr(el), 10);
        if (v) return v;
        const inner = el.querySelector && el.querySelector('[data-reward-id],[data-id],[data-reward]');
        if (inner) { v = parseInt(attr(inner), 10); if (v) return v; }
        const idAttr = (el.id || '');
        let m = idAttr.match(/reward[_-]?(\d+)/i) || idAttr.match(/(\d+)/);
        const region = el.outerHTML || el.innerHTML || '';
        m = region.match(/reward[_-]?id["'\s:=]+(\d+)/i)
            || region.match(/claimReward\(\s*(\d+)/i)
            || region.match(/data-reward-id=["'](\d+)/i)
            || region.match(/[?&]reward_id=(\d+)/i)
            || m;
        return m ? parseInt(m[1], 10) : 0;
    }

    function rewardFromRow(row) {
        const tds = row.querySelectorAll('td');
        const ci = tds.length >= 6 ? 2 : Math.max(0, tds.length - 4);
        return {
            wood: parseInt(tds[ci] && tds[ci].textContent, 10) || 0,
            stone: parseInt(tds[ci + 1] && tds[ci + 1].textContent, 10) || 0,
            iron: parseInt(tds[ci + 2] && tds[ci + 2].textContent, 10) || 0
        };
    }

    // Belohnungen aus dem Inline-Script RewardSystem.setRewards([...]) extrahieren.
    function rewardsFromSetRewards(html) {
        const idx = html.indexOf('setRewards(');
        if (idx < 0) return [];
        const start = html.indexOf('[', idx);
        if (start < 0) return [];
        let depth = 0, inStr = false, esc = false, end = -1;
        for (let i = start; i < html.length; i++) {
            const ch = html[i];
            if (inStr) {
                if (esc) esc = false;
                else if (ch === '\\') esc = true;
                else if (ch === '"') inStr = false;
            } else if (ch === '"') inStr = true;
            else if (ch === '[') depth++;
            else if (ch === ']') { depth--; if (depth === 0) { end = i; break; } }
        }
        if (end < 0) return [];
        let arr;
        try { arr = JSON.parse(html.slice(start, end + 1)); } catch (_) { return []; }
        if (!Array.isArray(arr)) return [];
        return arr
            .filter(r => r && r.id && (!r.status || r.status === 'unlocked'))
            .map(r => ({
                id: r.id,
                reward: {
                    wood: (r.reward && r.reward.wood) || 0,
                    stone: (r.reward && r.reward.stone) || 0,
                    iron: (r.reward && r.reward.iron) || 0
                }
            }));
    }

    function rewardsFromDialogHtml(html) {
        // Strategie 0: eingebettetes setRewards([...]) (Tabelle wird erst per JS gefüllt)
        const fromScript = rewardsFromSetRewards(html || '');
        if (fromScript.length) return fromScript;

        const doc = new DOMParser().parseFromString(html || '', 'text/html');
        const out = [];
        const seen = new Set();
        const push = (id, reward) => { if (id && !seen.has(id)) { seen.add(id); out.push({ id, reward }); } };

        // Strategie 1: explizite Claim-Buttons
        doc.querySelectorAll('.reward-system-claim-button[data-reward-id], [data-reward-id], a[href*="reward_id="], [onclick*="claimReward"]').forEach(a => {
            const id = rewardIdFrom(a);
            const row = a.closest('tr');
            push(id, row ? rewardFromRow(row) : { wood: 0, stone: 0, iron: 0 });
        });
        if (out.length) return out;

        // Strategie 2: Belohnungstabelle Zeile für Zeile
        const table = doc.querySelector('#reward-system-rewards');
        const rows = table ? table.querySelectorAll('tbody tr, tr') : [];
        rows.forEach(row => {
            if (row.querySelector('th')) return;
            const link = row.querySelector('td:nth-child(6) a') || row.querySelector('td:last-child a') || row.querySelector('a.btn, a');
            const id = rewardIdFrom(row) || rewardIdFrom(link);
            if (id) push(id, rewardFromRow(row));
        });
        return out;
    }

    // TribalWars-AJAX verpackt die Nutzlast oft in { response: {...}, game_data: {...} }.
    function unwrapTw(json) {
        if (!json || typeof json !== 'object') return json;
        if (json.rewards !== undefined || json.dialog !== undefined || json.claimed !== undefined) return json;
        if (json.response && typeof json.response === 'object') return json.response;
        return json;
    }

    async function questAjaxRaw(url, opts) {
        const r = await twFetch(url, Object.assign({ priority: 'core' }, opts || {}));
        const text = await r.text();
        let json = null;
        try { json = JSON.parse(text); } catch (_) { /* HTML o.ä. */ }
        return { status: r.status, text, json, data: unwrapTw(json) };
    }

    async function questAjaxJson(url, opts) {
        const res = await questAjaxRaw(url, opts);
        return res.data;
    }

    /**
     * Rohstoff-Belohnungen direkt per AJAX abholen (screen=new_quests).
     * Kein Page-Context/Popup → CSP-fest, wie Bau-/Rekrut-Bot.
     */
    async function claimResourceRewardsHeadless() {
        const base = baseUrl + '?village=' + villageId + '&screen=new_quests';
        const hq = '&h=' + encodeURIComponent(csrf);
        let raw;
        try {
            raw = await questAjaxRaw(base + '&ajax=quest_popup&tab=reward-tab&quest=0' + hq);
        } catch (e) {
            return { claimed: 0, ok: false, err: e.message };
        }
        const popup = raw.data;

        if (!popup) return { claimed: 0, ok: false, err: 'kein JSON (HTTP ' + raw.status + ')' };

        let list = Array.isArray(popup.rewards) ? popup.rewards.slice() : [];
        if (!list.length && popup.dialog) list = rewardsFromDialogHtml(popup.dialog);
        if (!list.length && Array.isArray(popup.unlocked_rewards)) list = popup.unlocked_rewards.slice();

        if (!list.length) return { claimed: 0, ok: true, empty: true };

        const res = liveResources();
        const smax = parseInt(gd.village.storage_max, 10) || 0;
        let wood = res.wood, stone = res.stone, iron = res.iron;
        const fits = (w, s, i) => !smax || (wood + w <= smax && stone + s <= smax && iron + i <= smax);

        let claimed = 0;
        let storageFull = false;
        for (let n = 0; n < 30 && list.length; n++) {
            const r = list[0];
            const rw = (r.reward && r.reward.wood) || 0;
            const rs = (r.reward && r.reward.stone) || 0;
            const ri = (r.reward && r.reward.iron) || 0;
            if (!fits(rw, rs, ri)) { storageFull = true; break; }

            let cl;
            try {
                cl = await questAjaxJson(base + '&ajax=claim_reward&h=' + encodeURIComponent(csrf), {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                        Accept: 'application/json, text/javascript, */*; q=0.01',
                        'TribalWars-Ajax': '1'
                    },
                    body: 'reward_id=' + encodeURIComponent(r.id)
                });
            } catch (e) { break; }
            if (!cl || cl.error) break;

            wood += rw; stone += rs; iron += ri; claimed++;
            list = list.slice(1); // volle Liste steht bereits, deterministisch abarbeiten
            await sleep(500 + Math.floor(Math.random() * 500));
        }
        return { claimed, ok: claimed > 0, empty: claimed === 0 && !storageFull, storageFull };
    }

    /** Fallback wie detectable Version: TribalWars.get/post im Seiten-Kontext. */
    async function claimResourceRewardsViaTwApi() {
        const api = await runInPageContextAsync(
            'if(!window.TribalWars||typeof TribalWars.get!=="function"||typeof TribalWars.post!=="function"){finish({ok:false,fallback:true});return;}' +
            'var gd=window.game_data,smax=gd.village.storage_max,wood=gd.village.wood,stone=gd.village.stone,iron=gd.village.iron;' +
            'var claimed=0,max=30,rs=window.RewardSystem;' +
            'function syncV(){wood=gd.village.wood;stone=gd.village.stone;iron=gd.village.iron;smax=gd.village.storage_max;}' +
            'function fits(w,s,i){return wood+w<=smax&&stone+s<=smax&&iron+i<=smax;}' +
            'function applyRs(resp){if(!resp)return[];if(rs&&resp.rewards&&typeof rs.setRewards==="function"){rs.setRewards(resp.rewards,resp.rewards_all||{},resp.rewards_html||[],resp.unlocked_rewards_count||0);}' +
            'if(rs&&resp.unlockable_rewards&&typeof rs.setUnlockableRewards==="function"){rs.setUnlockableRewards(resp.unlockable_rewards);}' +
            'if(rs&&resp.unlocked_rewards_count!=null&&typeof rs.setUnlockableRewardsCount==="function"){rs.setUnlockableRewardsCount(resp.unlocked_rewards_count);}' +
            'return resp.rewards||[];}' +
            'function rewardsFromDialogHtml(html){var out=[],host=document.getElementById("fmh-reward-scratch");' +
            'if(!host){host=document.createElement("div");host.id="fmh-reward-scratch";host.setAttribute("aria-hidden","true");' +
            'host.style.cssText="position:absolute;left:-99999px;top:0;width:1px;height:1px;overflow:hidden;";document.body.appendChild(host);}' +
            'host.innerHTML=html||"";host.querySelectorAll("script").forEach(function(oldS){var ns=document.createElement("script");ns.textContent=oldS.textContent;host.appendChild(ns);});' +
            'host.querySelectorAll(".reward-system-claim-button[data-reward-id]").forEach(function(a){var id=parseInt(a.getAttribute("data-reward-id"),10);if(!id)return;' +
            'var row=a.closest("tr"),tds=row?row.querySelectorAll("td"):[];var ci=tds.length>=6?2:Math.max(0,tds.length-4);' +
            'out.push({id:id,reward:{wood:parseInt(tds[ci]&&tds[ci].textContent,10)||0,stone:parseInt(tds[ci+1]&&tds[ci+1].textContent,10)||0,iron:parseInt(tds[ci+2]&&tds[ci+2].textContent,10)||0}});});' +
            'host.innerHTML="";return out;}' +
            'function afterClaim(resp){if(resp&&resp.claimed&&resp.claimed.reward){var c=resp.claimed.reward;wood+=c.wood||0;stone+=c.stone||0;iron+=c.iron||0;claimed++;}' +
            'if(resp&&resp.game_data&&window.TribalWars&&typeof TribalWars.updateGameData==="function"){TribalWars.updateGameData(resp.game_data);syncV();}return applyRs(resp);}' +
            'function done(extra){finish(Object.assign({ok:true,claimed:claimed},extra||{}));}' +
            'function claimLoop(rewards){' +
            'if(claimed>=max||!rewards||!rewards.length){done({empty:claimed===0});return;}' +
            'var r=rewards[0],rw=(r.reward&&r.reward.wood)||0,rs=(r.reward&&r.reward.stone)||0,ri=(r.reward&&r.reward.iron)||0;' +
            'if(!fits(rw,rs,ri)){done({storageFull:true,empty:claimed===0});return;}' +
            'TribalWars.post("new_quests",{ajax:"claim_reward"},{reward_id:r.id},function(resp){' +
            'if(resp&&resp.error){finish({ok:false,fallback:true,err:String(resp.error)});return;}' +
            'claimLoop(afterClaim(resp));},function(){finish({ok:false,fallback:true});},true);}' +
            'TribalWars.get("new_quests",{ajax:"quest_popup",tab:"reward-tab",quest:0},function(resp){' +
            'if(!resp){finish({ok:false,fallback:true});return;}' +
            'var rewards=resp.rewards||[];' +
            'if(!rewards.length&&resp.dialog){rewards=rewardsFromDialogHtml(resp.dialog);}' +
            'if(!rewards.length){done({empty:true});return;}' +
            'applyRs(resp);claimLoop(rewards);' +
            '},function(){finish({ok:false,fallback:true});},true);',
            65000
        );
        if (!api || api.fallback) return { claimed: 0, ok: false, fallback: true };
        const claimed = parseInt(api.claimed, 10) || 0;
        return {
            claimed,
            ok: claimed > 0,
            empty: !!(api.empty && claimed === 0),
            storageFull: !!api.storageFull,
            err: api.err || null,
            viaTw: true
        };
    }

    async function claimQuestRewards() {
        let res = await claimResourceRewardsHeadless();
        if (res.claimed > 0) return res;
        const needFallback = res.fallback || res.err || (res.empty && hasPendingResourceRewards());
        if (needFallback) {
            const tw = await claimResourceRewardsViaTwApi();
            if (tw && (tw.claimed > 0 || tw.storageFull || tw.err)) return tw;
        }
        return res;
    }

    function kickQuestRewardsCheck() {
        if (!isClaimRewardsEnabled() || !isFetchMasterEnabled() || questRewardBusy) return Promise.resolve();
        questRewardsLastProbe = 0;
        return claimQuestRewardsIfDue(true);
    }

    async function claimQuestRewardsIfDue(force) {
        if (!isClaimRewardsEnabled()) {
            if (force) log('Belohnungen abholen ist AUS', 'skip', 'quest');
            return;
        }
        if (!isFetchMasterEnabled()) {
            if (force) log('Master ist AUS – Belohnungen pausiert', 'skip', 'quest');
            return;
        }
        if (isBotProtectionBlocking()) {
            if (force) log('Botschutz aktiv – Belohnungen pausiert', 'skip', 'quest');
            return;
        }
        if (questRewardBusy) return;

        const now = Date.now();
        const pending = hasPendingResourceRewards();
        if (!force && !pending && (now - questRewardsLastProbe) < QUEST_PROBE_MS) return;

        const lastClaim = parseInt(GM_getValue(keys.lastClaimRewards, '0'), 10) || 0;
        if (!force && lastClaim > 0 && (now - lastClaim) < QUEST_MIN_SUCCESS_MS && !pending) return;

        questRewardBusy = true;
        try {
            questRewardsLastProbe = Date.now();
            const res = await claimQuestRewards();
            if (res.claimed > 0) {
                GM_setValue(keys.lastClaimRewards, Date.now());
                buildWaitUntil = 0;
                const via = res.viaTw ? ' (TW-API)' : '';
                log('Rohstoff-Belohnungen abgeholt (' + res.claimed + ')' + via, 'ok', 'quest');
                hubLog('Belohnungen abgeholt (' + res.claimed + '): ' + gd.village.name);
            } else if (res.storageFull) {
                log('Belohnung: Speicher voll', 'skip', 'quest');
            } else if (res.err) {
                log('Quest-Belohnungen Fehler: ' + res.err, 'fail', 'quest');
            } else if (force) {
                log('Belohnungen: aktuell keine verfügbar', 'skip', 'quest');
            }
        } catch (e) {
            log('Quest-Belohnungen: ' + e.message, 'fail', 'quest');
        } finally {
            questRewardBusy = false;
        }
    }

    function watchRewardCount() {
        if (window.__fmhLiteRewardWatch) return;
        const root = document.documentElement;
        let last = readCachedUnlockableRewardCount();
        window.__fmhLiteRewardWatch = new MutationObserver(() => {
            const n = readCachedUnlockableRewardCount();
            if (n > last && isClaimRewardsEnabled() && isFetchMasterEnabled()) {
                kickQuestRewardsCheck().catch(() => {});
            }
            last = n;
        });
        window.__fmhLiteRewardWatch.observe(root, { attributes: true, attributeFilter: ['data-fmh-reward-count'] });
    }

    function startQuestRoutine() {
        if (window.__fmhLiteQuestRoutine) return;
        log('Belohnungen abholen: ' + (isClaimRewardsEnabled() ? 'AN' : 'AUS'), isClaimRewardsEnabled() ? 'ok' : 'skip', 'quest');
        const questTickLoop = () => {
            if (isClaimRewardsEnabled() && isFetchMasterEnabled()) {
                claimQuestRewardsIfDue(false).catch(() => {});
            }
            window.__fmhLiteQuestRoutine = setTimeout(questTickLoop, pollIntervalMs(QUEST_TICK_MS, { ignoreIdle: true }));
        };
        questTickLoop();
        const questFastLoop = () => {
            if (isClaimRewardsEnabled() && isFetchMasterEnabled() && !questRewardBusy &&
                hasPendingResourceRewards()) {
                kickQuestRewardsCheck().catch(() => {});
            }
            window.__fmhLiteQuestWatch = setTimeout(questFastLoop, pollIntervalMs(QUEST_FAST_WATCH_MS, { ignoreIdle: true }));
        };
        questFastLoop();
        [8000, 20000].forEach(ms => {
            setTimeout(() => {
                if (hasPendingResourceRewards()) kickQuestRewardsCheck().catch(() => {});
                else claimQuestRewardsIfDue(false).catch(() => {});
            }, ms + tabStaggerMs(4000));
        });
        watchRewardCount();
    }

    // ── Gruppen (Mehrfach pro Dorf) ───────────────────────────────────────────

    function parseCustomGroupsJson(raw) {
        try {
            const arr = JSON.parse(raw || '[]');
            return Array.isArray(arr) ? arr.filter(g => g && g.id && g.label) : [];
        } catch (_) { return []; }
    }

    function mergeCustomGroupLists(into, list) {
        (list || []).forEach(g => {
            if (!g || !g.id || !g.label) return;
            if (DEFAULT_GROUPS.some(d => d.id === g.id)) return;
            if (into.some(x => x.id === g.id)) return;
            const entry = { id: g.id, label: String(g.label).trim() };
            if (g.buildTemplate) entry.buildTemplate = clampBuildTemplateSlot(g.buildTemplate);
            into.push(entry);
        });
        return into;
    }

    function migrateCustomGroupsGlobal() {
        if (GM_getValue(CUSTOM_GROUPS_MIGRATED)) return;
        let merged = parseCustomGroupsJson(GM_getValue(CUSTOM_GROUPS_GLOBAL, '[]'));
        const legacyKey = 'fmh.lite.customGroups.' + world + '.' + gd.player.id;
        merged = mergeCustomGroupLists(merged, parseCustomGroupsJson(GM_getValue(legacyKey, '[]')));
        try {
            if (typeof GM_listValues === 'function') {
                GM_listValues().forEach(k => {
                    if (!k || k === CUSTOM_GROUPS_GLOBAL || k.indexOf('fmh.lite.customGroups.') !== 0) return;
                    if (k.endsWith('.migrated') || k.endsWith('.syncAt') || k.endsWith('.global.migrated')) return;
                    merged = mergeCustomGroupLists(merged, parseCustomGroupsJson(GM_getValue(k, '[]')));
                });
            }
        } catch (_) { /* */ }
        GM_setValue(CUSTOM_GROUPS_GLOBAL, JSON.stringify(merged));
        GM_setValue(CUSTOM_GROUPS_MIGRATED, '1');
        GM_setValue(CUSTOM_GROUPS_SYNC, String(Date.now()));
    }

    function getCustomGroups() {
        migrateCustomGroupsGlobal();
        return parseCustomGroupsJson(GM_getValue(CUSTOM_GROUPS_GLOBAL, '[]'));
    }

    function saveCustomGroups(list) {
        const clean = mergeCustomGroupLists([], list || []);
        GM_setValue(CUSTOM_GROUPS_GLOBAL, JSON.stringify(clean));
        GM_setValue(CUSTOM_GROUPS_SYNC, String(Date.now()));
        lastCustomGroupsSyncAt = Date.now();
        refreshHubGroupSelect();
        refreshRecruitGroupSelect();
        renderVillageGroupBar();
    }

    function syncCustomGroupsIfChanged() {
        const at = parseInt(GM_getValue(CUSTOM_GROUPS_SYNC, '0'), 10) || 0;
        if (at <= lastCustomGroupsSyncAt) return;
        lastCustomGroupsSyncAt = at;
        refreshHubGroupSelect();
        refreshRecruitGroupSelect();
        renderVillageGroupBar();
        if (isHubInUse()) renderHub();
    }

    function slugGroupId(name) {
        return String(name || '').toLowerCase()
            .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
            .replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'gruppe';
    }

    function getAllGroupDefs() {
        return DEFAULT_GROUPS.concat(getCustomGroups());
    }

    function migrateVillageGroups(vid) {
        const k = keys.villageGroups(vid);
        const migKey = k + '.migrated';
        if (GM_getValue(migKey)) return;
        if (GM_getValue(k) !== undefined) {
            GM_setValue(migKey, '1');
            return;
        }
        const oldKey = 'fmh.fetch.villageGroup.' + world + '.' + (vid || villageId);
        const old = GM_getValue(oldKey, null);
        let groups = [];
        if (old && old !== 'off') {
            groups = [String(old)];
            if (old === 'minenproxy') ensureCustomGroup('Minenproxy', 'minenproxy');
        }
        GM_setValue(k, JSON.stringify(groups));
        GM_setValue(migKey, '1');
    }

    function getVillageGroups(vid) {
        migrateVillageGroups(vid);
        try {
            const arr = JSON.parse(GM_getValue(keys.villageGroups(vid), '[]'));
            return Array.isArray(arr) ? arr.filter(Boolean) : [];
        } catch (_) { return []; }
    }

    function setVillageGroups(groups, vid) {
        const uniq = [...new Set((groups || []).filter(Boolean))];
        GM_setValue(keys.villageGroups(vid), JSON.stringify(uniq));
        writeOwnRegistry();
    }

    function toggleVillageGroup(groupId) {
        const gs = getVillageGroups();
        const i = gs.indexOf(groupId);
        if (i >= 0) gs.splice(i, 1);
        else gs.push(groupId);
        setVillageGroups(gs);
    }

    function getEntryGroups(e) {
        if (e && e.groups && Array.isArray(e.groups)) return e.groups.filter(Boolean);
        if (e && e.group) return [String(e.group)];
        return [];
    }

    function villageInGroup(entry, groupId) {
        if (!groupId || groupId === 'alle') return true;
        return getEntryGroups(entry).indexOf(groupId) >= 0;
    }

    /** Rekrut-Vorlage passend zur Gruppe (deff ↔ def), sonst DOM. */
    function resolveRecruitConfigForGroup(groupId) {
        if (!groupId || groupId === 'alle') return readRecruitConfigFromDom();
        const tryIds = [groupId];
        if (groupId === 'deff') tryIds.push('def');
        if (groupId === 'def') tryIds.push('deff');
        if (groupId === 'off') tryIds.push('off');
        for (let i = 0; i < tryIds.length; i++) {
            const tpl = getRecruitTemplateById(tryIds[i]);
            if (tpl && (Object.keys(tpl.goal).length || Object.keys(tpl.tick).length)) {
                return {
                    goal: tpl.goal || {},
                    tick: tpl.tick || {},
                    intervalMin: tpl.intervalMin || DEFAULT_RECRUIT_INTERVAL_MIN
                };
            }
        }
        return readRecruitConfigFromDom();
    }

    function villageMatchesGroupCommand(groupId) {
        if (!groupId || groupId === 'alle' || groupId === 'alle_accounts') return true;
        if (groupId === 'ohne') return getVillageGroups().length === 0;
        return getVillageGroups().indexOf(groupId) >= 0;
    }

    function listRegistryTargetsForGroup(groupId) {
        return readRegistry().filter(t =>
            t &&
            t.world === world &&
            String(t.playerId) === String(gd.player.id) &&
            villageInGroup(t, groupId)
        );
    }

    const EXPORT_UNIT_ORDER = ['spear', 'sword', 'axe', 'spy', 'light', 'heavy', 'ram', 'catapult', 'archer', 'marcher', 'snob'];
    /** Angriffsplaner-CSV (ohne Bogenschütze/Berittener – wie TW-Standardimport). */
    const ATTACK_PLANNER_UNITS = ['spear', 'sword', 'axe', 'spy', 'light', 'heavy', 'ram', 'catapult', 'snob'];
    const EXPORT_BUILDING_ORDER = ['main', 'barracks', 'stable', 'garage', 'smith', 'place', 'market', 'wood', 'stone', 'iron', 'farm', 'storage', 'wall', 'hide', 'snob', 'church', 'watchtower', 'statue'];
    const EXPORT_BUILDING_LABELS = {
        main: 'HQ', barracks: 'Kaserne', stable: 'Stall', garage: 'Werkstatt', smith: 'Schmiede',
        place: 'Versammlungsplatz', market: 'Markt', wood: 'Holz', stone: 'Lehm', iron: 'Eisen',
        farm: 'Bauernhof', storage: 'Speicher', wall: 'Wall', hide: 'Versteck', snob: 'Adelshof',
        church: 'Kirche', watchtower: 'Wachturm', statue: 'Statue'
    };
    let groupExportBusy = false;

    function pickText(el) {
        return (el && (el.textContent || '').trim()) || '';
    }

    function unitKeyFromOverviewHeader(text) {
        const raw = String(text || '').trim().toLowerCase();
        if (!raw) return null;
        if (UNIT_ALIASES[raw]) return UNIT_ALIASES[raw];
        for (const u of EXPORT_UNIT_ORDER) {
            const labels = [u, RECRUIT_UNIT_LABELS[u], UNIT_NAMES[u]].filter(Boolean);
            for (let i = 0; i < labels.length; i++) {
                if (raw.indexOf(String(labels[i]).toLowerCase()) >= 0) return u;
            }
        }
        return null;
    }

    const OVERVIEW_DATA_ROW_SEL =
        '#buildings_table tbody tr, #buildings_table tr, #overview_table tbody tr, #overview_table tr, ' +
        '#units_table tbody tr, #units_table tr, #tech_table tbody tr, #tech_table tr';

    function villageIdFromOverviewRow(tr) {
        if (!tr) return null;
        let id = tr.getAttribute('data-id') || tr.getAttribute('data-village-id');
        if (!id && tr.id) {
            const m = String(tr.id).match(/^village_(\d+)$/);
            if (m) id = m[1];
        }
        if (!id) {
            const link = tr.querySelector('a[href*="village="]');
            if (link) {
                const hm = (link.getAttribute('href') || '').match(/[?&]village=(\d+)/);
                if (hm) id = hm[1];
            }
        }
        return id ? String(id) : null;
    }

    function parseVillageNameAndCoords(text) {
        const m = String(text || '').match(/(.+?)\s*\(?\s*(\d{1,3})\s*\|\s*(\d{1,3})\s*\)?/);
        if (!m) return null;
        return { name: m[1].trim(), x: parseInt(m[2], 10), y: parseInt(m[3], 10) };
    }

    function parseCoordsFromOverviewRow(tr) {
        const a = tr.querySelector('a[href*="village="]') || tr.querySelector('a');
        const fromA = parseVillageNameAndCoords(pickText(a));
        if (fromA && fromA.x != null) return mapNormCoord(fromA.x + '|' + fromA.y);
        for (const td of tr.querySelectorAll('td')) {
            const cm = pickText(td).match(/^(\d{1,3})\s*\|\s*(\d{1,3})$/);
            if (cm) return mapNormCoord(cm[1] + '|' + cm[2]);
        }
        const rowM = pickText(tr).match(/(\d{1,3})\s*\|\s*(\d{1,3})/);
        if (rowM) return mapNormCoord(rowM[1] + '|' + rowM[2]);
        return null;
    }

    function parseBuildingsFromOverviewRow(tr) {
        const buildings = {};
        tr.querySelectorAll('td').forEach(td => {
            const cls = String(td.className || '');
            const bm = cls.match(/\bb_([a-z_]+)\b/i) || cls.match(/\bbuilding_([a-z_]+)\b/i);
            if (bm) {
                const lv = parseInt(pickText(td), 10);
                if (!isNaN(lv)) buildings[bm[1].toLowerCase()] = lv;
                return;
            }
            const img = td.querySelector('img');
            if (!img) return;
            const lvlM = pickText(td).match(/\b(\d{1,2})\b/);
            if (!lvlM) return;
            const src = img.getAttribute('src') || '';
            const title = (img.getAttribute('title') || img.getAttribute('alt') || '').toLowerCase();
            let key = (src.match(/\/([a-z_]+)\.(?:png|webp)/i) || [])[1];
            if (!key && title) key = title.replace(/\s+/g, '_');
            if (key) buildings[key] = parseInt(lvlM[1], 10);
        });
        return buildings;
    }

    function parseOverviewIndexToVillageId(html) {
        const indexToVid = {};
        const m = String(html || '').match(/VillageOverview\.villages\s*=\s*(\[[\s\S]*?\]);/);
        if (m) {
            try {
                const list = JSON.parse(m[1]);
                (list || []).forEach((v, i) => {
                    if (v && v.id != null) indexToVid[i] = String(v.id);
                });
            } catch (_) { /* */ }
        }
        const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
        let rowIdx = 0;
        doc.querySelectorAll(OVERVIEW_DATA_ROW_SEL).forEach(tr => {
            if (tr.closest('thead')) return;
            const id = villageIdFromOverviewRow(tr);
            if (!id) return;
            if (!indexToVid[rowIdx]) indexToVid[rowIdx] = id;
            rowIdx++;
        });
        return indexToVid;
    }

    function parseOverviewEmbeddedUnits(html, indexToVid) {
        const out = {};
        const re = /VillageOverview\.units\[(\d+)\]\s*=\s*(\{[\s\S]*?\});/g;
        let m;
        while ((m = re.exec(String(html || '')))) {
            const vid = indexToVid[parseInt(m[1], 10)];
            if (!vid) continue;
            try {
                const data = JSON.parse(m[2]);
                const unitsTotal = {};
                Object.keys(data || {}).forEach(u => {
                    const entry = data[u];
                    if (!entry || typeof entry !== 'object') return;
                    const n = parseInt(entry.all_count, 10);
                    if (!isNaN(n) && n > 0) unitsTotal[u] = n;
                });
                if (Object.keys(unitsTotal).length) {
                    out[vid] = { villageId: vid, unitsTotal: unitsTotal };
                }
            } catch (_) { /* */ }
        }
        return out;
    }

    function mergeOverviewPatches(a, b) {
        const out = Object.assign({}, a || {});
        Object.keys(b || {}).forEach(id => {
            out[id] = Object.assign({}, out[id] || {}, b[id]);
        });
        return out;
    }

    function exportVillageKey(groupId, villageId, meta) {
        if (groupId !== 'alle_accounts') return String(villageId);
        const w = (meta && meta.world) || world;
        const pid = meta && meta.playerId != null ? String(meta.playerId) : String(gd.player.id);
        return String(w) + ':' + pid + ':' + String(villageId);
    }

    function exportVillageKeysForPatch(villages, patchVillageId, groupId) {
        const pid = String(patchVillageId);
        const keys = [];
        Object.keys(villages || {}).forEach(k => {
            if (String(villages[k].villageId) !== pid) return;
            if (groupId === 'alle_accounts' && !exportVillageOnCurrentAccount(villages[k])) return;
            keys.push(k);
        });
        if (groupId !== 'alle_accounts' && villages[pid]) keys.push(pid);
        return [...new Set(keys)];
    }

    function mergeExportOverviewPatch(villages, patch, groupId) {
        const byCoord = {};
        Object.keys(villages).forEach(k => {
            const c = mapNormCoord(villages[k].coord);
            if (c) byCoord[c] = k;
        });
        Object.keys(patch || {}).forEach(pid => {
            const p = patch[pid];
            let keys = exportVillageKeysForPatch(villages, pid, groupId);
            if (!keys.length && p.coord) {
                const c = mapNormCoord(p.coord);
                if (c && byCoord[c]) keys = [byCoord[c]];
            }
            keys.forEach(k => {
                const v = villages[k];
                if (!v) return;
                if (p.buildings && Object.keys(p.buildings).length) v.buildings = p.buildings;
                if (p.tech && Object.keys(p.tech).length) v.tech = p.tech;
                if (p.unitsTotal && Object.keys(p.unitsTotal).length) v.unitsTotal = p.unitsTotal;
                if (p.name && !v.name) v.name = p.name;
                if (p.coord && !v.coord) v.coord = p.coord;
            });
        });
    }

    function seedExportVillagesFromRegistry(villages, allAccounts, groupId) {
        const list = allAccounts ? readRegistryForExport() : readRegistry(true);
        list.forEach(t => {
            if (!t || !t.villageId) return;
            if (!allAccounts && (t.world !== world || String(t.playerId) !== String(gd.player.id))) return;
            const key = exportVillageKey(groupId || (allAccounts ? 'alle_accounts' : 'alle'), t.villageId, t);
            if (!villages[key]) return;
            const v = villages[key];
            if (!v.name && t.villageName) v.name = t.villageName;
            if (!v.coord && t.coord) v.coord = t.coord;
            if (!v.world && t.world) v.world = t.world;
            if (v.playerId == null && t.playerId != null) v.playerId = t.playerId;
            if (!v.playerName && t.playerName) v.playerName = t.playerName;
            if ((!v.buildings || !Object.keys(v.buildings).length) &&
                t.buildingLevels && Object.keys(t.buildingLevels).length) {
                v.buildings = Object.assign({}, t.buildingLevels);
            }
            const persisted = loadPersistedUnits(t);
            const units = (persisted && unitsHaveCounts(persisted.units)) ? persisted.units :
                (unitsHaveCounts(t.units) ? t.units : null);
            if (units && (!v.unitsHome || !Object.keys(v.unitsHome).length)) {
                v.unitsHome = Object.assign({}, units);
            }
        });
    }

    function collectHubUnitsStoreVillages(groupId, add) {
        if (groupId !== 'alle_accounts') return;
        try {
            (GM_listValues() || []).forEach(key => {
                if (key.indexOf(HUB_UNITS_STORE_PREFIX) !== 0) return;
                const rest = key.slice(HUB_UNITS_STORE_PREFIX.length);
                const dot = rest.lastIndexOf('.');
                if (dot < 0) return;
                const ak = rest.slice(0, dot);
                const vid = rest.slice(dot + 1);
                const sep = ak.indexOf(':');
                if (sep < 0 || !vid) return;
                add(vid, {
                    world: ak.slice(0, sep),
                    playerId: ak.slice(sep + 1),
                    playerName: ''
                });
            });
        } catch (_) { /* */ }
    }

    function exportPatchCount(villages, field) {
        return Object.keys(villages).filter(id => {
            const v = villages[id][field];
            return v && typeof v === 'object' && Object.keys(v).length > 0;
        }).length;
    }

    function parseOverviewVillagesTable(html, rowSelector, parseRowFn) {
        const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
        const out = {};
        doc.querySelectorAll(rowSelector).forEach(tr => {
            try {
                const v = parseRowFn(tr);
                if (v && v.villageId) out[String(v.villageId)] = v;
            } catch (_) { /* */ }
        });
        return out;
    }

    function villageHasNoGroup(vid, entry) {
        const gs = entry ? getEntryGroups(entry) : [];
        const vgs = getVillageGroups(vid);
        return gs.length === 0 && vgs.length === 0;
    }

    function villageMatchesExportScope(groupId, vid, entry) {
        if (!groupId || groupId === 'alle') return true;
        if (groupId === 'alle_accounts') return true;
        if (groupId === 'ohne') return villageHasNoGroup(vid, entry);
        if (entry && !villageInGroup(entry, groupId)) return false;
        return getVillageGroups(vid).indexOf(groupId) >= 0;
    }

    function collectVillagesInGroup(groupId) {
        const out = {};
        const allAccounts = groupId === 'alle_accounts';
        const add = (vid, meta) => {
            const id = String(vid || '');
            if (!id) return;
            if (!villageMatchesExportScope(groupId, id, meta && meta.entry)) return;
            const key = exportVillageKey(groupId, id, meta);
            const prev = out[key] || {};
            const next = Object.assign({ villageId: id }, prev, meta || {});
            delete next.entry;
            out[key] = next;
        };
        readRegistry(true).forEach(t => {
            if (!t || !t.villageId) return;
            if (!allAccounts && (t.world !== world || String(t.playerId) !== String(gd.player.id))) return;
            add(t.villageId, {
                entry: t,
                name: t.villageName,
                coord: t.coord,
                world: t.world,
                playerId: t.playerId,
                playerName: t.playerName,
                groups: getEntryGroups(t)
            });
        });
        collectHubUnitsStoreVillages(groupId, add);
        if (!allAccounts) {
            try {
                const prefix = 'fmh.lite.villageGroups.' + world + '.';
                (GM_listValues() || []).forEach(key => {
                    if (!key.startsWith(prefix) || key.endsWith('.migrated')) return;
                    const vid = key.slice(prefix.length);
                    add(vid, { world: world, playerId: gd.player.id, playerName: gd.player.name });
                });
            } catch (_) { /* */ }
        }
        return out;
    }

    function ensureExportVillagesFromOverviewPatch(villages, patch, groupId) {
        Object.keys(patch || {}).forEach(pid => {
            const p = patch[pid];
            const id = String(pid);
            if (!id) return;
            let keys = exportVillageKeysForPatch(villages, id, groupId);
            if (!keys.length && (groupId === 'alle' || groupId === 'ohne' || groupId === 'alle_accounts')) {
                if (!villageMatchesExportScope(groupId, id, null)) return;
                const key = exportVillageKey(groupId, id, {
                    world: world,
                    playerId: gd.player.id,
                    playerName: gd.player.name
                });
                villages[key] = {
                    villageId: id,
                    world: world,
                    playerId: gd.player.id,
                    playerName: gd.player.name,
                    name: p.name || '',
                    coord: p.coord || ''
                };
                keys = [key];
            }
            keys.forEach(k => {
                const v = villages[k];
                if (!v) return;
                if (p.name && !v.name) v.name = p.name;
                if (p.coord && !v.coord) v.coord = p.coord;
            });
        });
    }

    function exportVillageOnCurrentAccount(v) {
        return v && v.world === world && String(v.playerId) === String(gd.player.id);
    }

    async function fetchOverviewVillagesHtml(mode) {
        assertBotProtectionClear();
        markUserActive();
        await botDelay(2500, 6000);
        assertBotProtectionClear();
        const url = baseUrl + '?village=' + villageId + '&screen=overview_villages&mode=' +
            encodeURIComponent(mode) + '&page=-1';
        return fetchDocumentHtml(url, 'core');
    }

    function parseOverviewBuildingsTable(html) {
        const tablePatch = parseOverviewVillagesTable(html, OVERVIEW_DATA_ROW_SEL, tr => {
            if (tr.closest('thead')) return null;
            const id = villageIdFromOverviewRow(tr);
            if (!id) return null;
            const buildings = parseBuildingsFromOverviewRow(tr);
            if (!Object.keys(buildings).length) return null;
            return { villageId: id, buildings: buildings, coord: parseCoordsFromOverviewRow(tr) };
        });
        return tablePatch;
    }

    function parseOverviewUnitsTable(html) {
        const indexToVid = parseOverviewIndexToVillageId(html);
        const embedded = parseOverviewEmbeddedUnits(html, indexToVid);
        const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
        const table = doc.querySelector('#overview_table') || doc.querySelector('#units_table');
        if (!table) return embedded;
        const headers = Array.from(table.querySelectorAll('thead th')).map(pickText);
        const unitCols = [];
        headers.forEach((h, idx) => {
            const u = unitKeyFromOverviewHeader(h);
            if (u) unitCols.push({ idx, unit: u });
        });
        const tablePatch = parseOverviewVillagesTable(html, OVERVIEW_DATA_ROW_SEL, tr => {
            if (tr.closest('thead')) return null;
            const id = villageIdFromOverviewRow(tr);
            if (!id) return null;
            const tds = Array.from(tr.querySelectorAll('td'));
            const unitsTotal = {};
            if (unitCols.length) {
                unitCols.forEach(c => {
                    const td = tds[c.idx];
                    const n = td ? parseInt(pickText(td).replace(/[^\d]/g, ''), 10) : 0;
                    if (n > 0) unitsTotal[c.unit] = n;
                });
            } else {
                tr.querySelectorAll('[data-unit]').forEach(el => {
                    const u = el.getAttribute('data-unit');
                    const row = el.closest('td') || el.parentElement;
                    const n = parseInt(pickText(row).replace(/[^\d]/g, ''), 10);
                    if (u && n > 0) unitsTotal[u] = n;
                });
            }
            if (!Object.keys(unitsTotal).length) return null;
            return { villageId: id, unitsTotal: unitsTotal, coord: parseCoordsFromOverviewRow(tr) };
        });
        return mergeOverviewPatches(embedded, tablePatch);
    }

    function parseOverviewTechTable(html) {
        const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
        const table = doc.querySelector('#overview_table') || doc.querySelector('#tech_table');
        if (!table) {
            return parseOverviewVillagesTable(html, OVERVIEW_DATA_ROW_SEL, tr => {
                if (tr.closest('thead')) return null;
                const id = villageIdFromOverviewRow(tr);
                if (!id) return null;
                const tech = {};
                tr.querySelectorAll('[data-unit]').forEach(el => {
                    const u = el.getAttribute('data-unit');
                    const row = el.closest('td') || el.parentElement;
                    const m = pickText(row).match(/(\d+)/);
                    if (u && m) tech[u] = parseInt(m[1], 10);
                });
                return Object.keys(tech).length ?
                    { villageId: id, tech: tech, coord: parseCoordsFromOverviewRow(tr) } : null;
            });
        }
        const headers = Array.from(table.querySelectorAll('thead th')).map(pickText);
        const unitCols = [];
        headers.forEach((h, idx) => {
            const u = unitKeyFromOverviewHeader(h);
            if (u) unitCols.push({ idx, unit: u });
        });
        if (!unitCols.length) {
            return parseOverviewVillagesTable(html, OVERVIEW_DATA_ROW_SEL, tr => {
                if (tr.closest('thead')) return null;
                const id = villageIdFromOverviewRow(tr);
                if (!id) return null;
                const tech = {};
                tr.querySelectorAll('[data-unit]').forEach(el => {
                    const u = el.getAttribute('data-unit');
                    const row = el.closest('td') || el.parentElement;
                    const m = pickText(row).match(/(\d+)/);
                    if (u && m) tech[u] = parseInt(m[1], 10);
                });
                return Object.keys(tech).length ?
                    { villageId: id, tech: tech, coord: parseCoordsFromOverviewRow(tr) } : null;
            });
        }
        return parseOverviewVillagesTable(html, OVERVIEW_DATA_ROW_SEL, tr => {
            if (tr.closest('thead')) return null;
            const id = villageIdFromOverviewRow(tr);
            if (!id) return null;
            const tds = Array.from(tr.querySelectorAll('td'));
            const tech = {};
            unitCols.forEach(c => {
                const td = tds[c.idx];
                const m = pickText(td).match(/(\d+)/);
                if (m) tech[c.unit] = parseInt(m[1], 10);
            });
            return Object.keys(tech).length ?
                { villageId: id, tech: tech, coord: parseCoordsFromOverviewRow(tr) } : null;
        });
    }

    async function fetchHomeUnitsForVillageId(vid) {
        assertBotProtectionClear();
        const html = await fetchDocumentHtml(
            baseUrl + '?village=' + vid + '&screen=train&mode=train',
            'core'
        );
        const info = parseTrainPage(html);
        if (info.doc.querySelector('form#train_form')) return info.units || {};
        const pr = parseUnitsInVillage(html);
        if (pr.parsed && unitsHaveCounts(pr.units)) return pr.units || {};
        const placeHtml = await fetchDocumentHtml(baseUrl + '?village=' + vid + '&screen=place', 'core');
        const pr2 = parseUnitsInVillage(placeHtml);
        return pr2.parsed ? (pr2.units || {}) : {};
    }

    async function fetchHomeUnitsForExport(vid) {
        const reg = readRegistry(true).find(t => String(t.villageId) === String(vid));
        if (reg) {
            const persisted = loadPersistedUnits(reg);
            if (persisted && unitsHaveCounts(persisted.units)) return persisted.units;
            if (unitsHaveCounts(reg.units)) return reg.units;
        }
        if (String(vid) === String(villageId)) {
            const live = snapUnitsFromLiveDom();
            if (live && unitsHaveCounts(live)) return live;
        }
        return fetchHomeUnitsForVillageId(vid);
    }

    function formatBuildingsLine(buildings) {
        if (!buildings || typeof buildings !== 'object') return '—';
        const parts = [];
        EXPORT_BUILDING_ORDER.forEach(name => {
            const lv = parseInt(buildings[name], 10);
            if (lv > 0) parts.push((EXPORT_BUILDING_LABELS[name] || name) + ' ' + lv);
        });
        Object.keys(buildings).forEach(name => {
            if (EXPORT_BUILDING_ORDER.indexOf(name) >= 0) return;
            const lv = parseInt(buildings[name], 10);
            if (lv > 0) parts.push((EXPORT_BUILDING_LABELS[name] || name) + ' ' + lv);
        });
        return parts.length ? parts.join(', ') : '—';
    }

    function formatTechLine(tech) {
        if (!tech || typeof tech !== 'object') return '—';
        const parts = [];
        EXPORT_UNIT_ORDER.forEach(u => {
            if (tech[u] == null) return;
            const lv = parseInt(tech[u], 10);
            if (isNaN(lv)) return;
            parts.push((RECRUIT_UNIT_LABELS[u] || u) + ' ' + lv);
        });
        return parts.length ? parts.join(', ') : '—';
    }

    function formatUnitsReadableBlock(homeUnits, totalUnits) {
        const lines = [];
        ATTACK_PLANNER_UNITS.forEach(u => {
            const h = parseInt(homeUnits && homeUnits[u], 10) || 0;
            const t = parseInt(totalUnits && totalUnits[u], 10) || 0;
            if (!h && !t) return;
            const label = UNIT_NAMES[u] || RECRUIT_UNIT_LABELS[u] || u;
            let line = label + ': ' + fmtNum(h);
            if (t > h) line += ' (gesamt ' + fmtNum(t) + ')';
            lines.push(line);
        });
        EXPORT_UNIT_ORDER.forEach(u => {
            if (ATTACK_PLANNER_UNITS.indexOf(u) >= 0) return;
            const h = parseInt(homeUnits && homeUnits[u], 10) || 0;
            const t = parseInt(totalUnits && totalUnits[u], 10) || 0;
            if (!h && !t) return;
            const label = UNIT_NAMES[u] || RECRUIT_UNIT_LABELS[u] || u;
            let line = label + ': ' + fmtNum(h);
            if (t > h) line += ' (gesamt ' + fmtNum(t) + ')';
            lines.push(line);
        });
        return lines.length ? lines.join('\n') : '—';
    }

    function sortExportVillageIds(villages) {
        return Object.keys(villages || {}).sort((a, b) => {
            const ca = (villages[a].coord || '').replace(/\|/g, ' ');
            const cb = (villages[b].coord || '').replace(/\|/g, ' ');
            return ca.localeCompare(cb, 'de', { numeric: true });
        });
    }

    function exportPlayerNameForVillage(v, groupId) {
        if (groupId === 'alle_accounts' && v && v.playerName) return String(v.playerName).trim();
        return String(gd.player.name || '').trim();
    }

    function buildGroupCoordExportLine(villages) {
        const coords = Object.keys(villages || {}).map(id => mapNormCoord(villages[id].coord)).filter(Boolean);
        const uniq = [...new Set(coords)].sort((a, b) => {
            const pa = a.replace('|', ' ').split(' ');
            const pb = b.replace('|', ' ').split(' ');
            return (parseInt(pa[0], 10) - parseInt(pb[0], 10)) || (parseInt(pa[1], 10) - parseInt(pb[1], 10));
        });
        return uniq.join(';');
    }

    function buildAttackPlannerCsv(villages, groupId) {
        const ids = sortExportVillageIds(villages);
        let csv = 'Coords,Player,spear,sword,axe,spy,light,heavy,ram,catapult,snob,\n';
        ids.forEach(id => {
            const v = villages[id] || {};
            const coord = mapNormCoord(v.coord) || '';
            const player = exportPlayerNameForVillage(v, groupId);
            const home = v.unitsHome || {};
            const counts = ATTACK_PLANNER_UNITS.map(u => String(parseInt(home[u], 10) || 0));
            csv += coord + ',' + player + ',' + counts.join(',') + ',\n';
        });
        return csv;
    }

    function parseCoordImportList(text) {
        const raw = String(text || '').trim();
        if (!raw) return [];
        const found = [];
        const re = /(\d{1,3})\s*[|/x, ]\s*(\d{1,3})/g;
        let m;
        while ((m = re.exec(raw)) !== null) found.push(m[1] + '|' + m[2]);
        return [...new Set(found.map(mapNormCoord).filter(Boolean))];
    }

    function buildCoordToVillageIdMap() {
        const map = {};
        readRegistry().forEach(t => {
            if (!t || t.world !== world || String(t.playerId) !== String(gd.player.id)) return;
            const c = mapNormCoord(t.coord);
            if (c && t.villageId) map[c] = String(t.villageId);
        });
        return map;
    }

    function mergeCoordIndexFromOverviewHtml(html, map) {
        const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
        doc.querySelectorAll('#overview_table tbody tr, #overview_table tr').forEach(tr => {
            const id = villageIdFromOverviewRow(tr);
            if (!id) return;
            const rowText = pickText(tr);
            const cm = rowText.match(/(\d{1,3}\|\d{1,3})/);
            if (cm) map[mapNormCoord(cm[1])] = String(id);
        });
        return map;
    }

    async function resolveCoordToVillageIdMap(coords) {
        const map = buildCoordToVillageIdMap();
        const missing = coords.filter(c => !map[c]);
        if (!missing.length || isBotProtectionBlocking()) return map;
        try {
            const html = await fetchOverviewVillagesHtml('combined');
            mergeCoordIndexFromOverviewHtml(html, map);
        } catch (e) {
            hubLog('Koordinaten-Index: ' + e.message);
        }
        return map;
    }

    async function importCoordsToGroup(groupId, text) {
        if (!groupId || groupId === 'alle') {
            alert('Bitte eine konkrete Gruppe wählen (nicht „Alle Gruppen“).');
            return { ok: false, msg: 'Keine Ziel-Gruppe' };
        }
        const coords = parseCoordImportList(text);
        if (!coords.length) {
            return { ok: false, msg: 'Keine Koordinaten erkannt (Format: 546|438;547|439)' };
        }
        if (isBotProtectionBlocking()) {
            return { ok: false, msg: 'Botschutz aktiv' };
        }
        const map = await resolveCoordToVillageIdMap(coords);
        let assigned = 0;
        let already = 0;
        const unknown = [];
        coords.forEach(c => {
            const vid = map[c];
            if (!vid) { unknown.push(c); return; }
            const gs = getVillageGroups(vid);
            if (gs.indexOf(groupId) >= 0) { already++; return; }
            gs.push(groupId);
            setVillageGroups(gs, vid);
            assigned++;
        });
        refreshHubGroupSelect();
        renderVillageGroupBar();
        if (isHubInUse()) renderHub();
        let msg = assigned + ' neu, ' + already + ' schon in „' + groupLabel(groupId) + '“';
        if (unknown.length) msg += ' · ' + unknown.length + ' unbekannt: ' + unknown.slice(0, 8).join('; ') +
            (unknown.length > 8 ? '…' : '');
        hubLog('Koordinaten-Import → ' + groupLabel(groupId) + ': ' + msg);
        return { ok: true, msg, assigned, already, unknown };
    }

    function buildGroupCoordExportText(groupId, villages) {
        const line = buildGroupCoordExportLine(villages);
        if (!line) return '';
        return 'Umfang: ' + exportScopeLabel(groupId) + '\n' + line;
    }

    async function copyGroupCoordsToClipboard(groupId) {
        if (!groupId) groupId = 'alle';
        if (isBotProtectionBlocking()) {
            alert('Botschutz aktiv – Export erst nach Freigabe.');
            return;
        }
        setGroupExportStatus('Wecke alle Bot-Tabs (auch Smart-Sleep)…');
        const knownTabs = await wakeAllHubTabsForExport({ withUnits: false });
        await waitForExportRegistrySync(knownTabs.length || 1);
        const villages = collectVillagesInGroup(groupId, true);
        const text = buildGroupCoordExportText(groupId, villages);
        if (!text) {
            setGroupExportStatus('Keine Koordinaten in dieser Gruppe.', true);
            showGroupExportFallback('');
            return;
        }
        markUserActive();
        const title = 'FMH Koordinaten · ' + exportScopeLabel(groupId);
        if (isWebhookExportEnabled()) {
            postExportTextToDiscord(text, title, ok => {
                const n = text.split('\n').pop().split(';').filter(Boolean).length;
                if (ok) {
                    showGroupExportFallback('');
                    setGroupExportStatus('✓ Koordinaten an Discord (' + n + ', ' + exportScopeLabel(groupId) + ').');
                } else {
                    showGroupExportFallback(text);
                    setGroupExportStatus('Discord fehlgeschlagen – Text unten (Strg+C).', true);
                }
            });
        } else {
            const copied = await copyTextToClipboard(text);
            if (copied) showGroupExportFallback('');
            else showGroupExportFallback(text);
            const n = text.split('\n').pop().split(';').filter(Boolean).length;
            setGroupExportStatus(copied ? ('✓ Koordinaten kopiert (' + n + ', ' + exportScopeLabel(groupId) + ').') :
                'Kopieren fehlgeschlagen – Text unten markiert, Strg+C.', true);
        }
        hubLog('Koordinaten-Export → ' + exportScopeLabel(groupId));
    }

    function buildGroupExportText(groupId, villages, meta) {
        const ids = sortExportVillageIds(villages);
        const coordLine = buildGroupCoordExportLine(villages);
        const attackPlannerCsv = buildAttackPlannerCsv(villages, groupId);
        const now = new Date();
        const stamp = now.toLocaleString('de-DE');
        let text = '=== FMH · Gruppen-Export ===\n';
        text += 'Welt: ' + world + ' · Export: ' + gd.player.name + '\n';
        text += 'Umfang: ' + exportScopeLabel(groupId) + ' · ' + ids.length + ' Dörfer\n';
        text += 'Erstellt: ' + stamp + '\n';
        if (meta && meta.note) text += meta.note + '\n';

        text += '\n══════════════════════════════════════\n';
        text += 'TEIL 1 · Dörfer (lesbar)\n';
        text += '══════════════════════════════════════\n\n';
        ids.forEach(id => {
            const v = villages[id];
            let title = (v.name || 'Dorf') + (v.coord ? ' (' + v.coord + ')' : '') + ' #' + (v.villageId || id);
            if (groupId === 'alle_accounts' && (v.playerName || v.world)) {
                title += '\nSpieler: ' + (v.playerName || '?') + ' · Welt: ' + (v.world || '?');
            } else {
                title += '\nSpieler: ' + exportPlayerNameForVillage(v, groupId);
            }
            text += '--- ' + title + ' ---\n';
            text += 'Gebäude:\n' + formatBuildingsLine(v.buildings) + '\n';
            text += 'Forschung (Stufen):\n' + formatTechLine(v.tech) + '\n';
            text += 'Truppen zu Hause (lesbar):\n' + formatUnitsReadableBlock(v.unitsHome, v.unitsTotal) + '\n\n';
        });

        text += '══════════════════════════════════════\n';
        text += 'TEIL 2 · Angriffsplaner-Export (CSV)\n';
        text += '══════════════════════════════════════\n';
        text += 'Spalten: Coords, Player, spear, sword, axe, spy, light, heavy, ram, catapult, snob\n';
        text += 'Truppen = zu Hause im Dorf\n\n';
        text += attackPlannerCsv + '\n';

        text += '══════════════════════════════════════\n';
        text += 'TEIL 3 · Koordinatenliste (;)\n';
        text += '══════════════════════════════════════\n\n';
        text += (coordLine || '—') + '\n';
        if (coordLine) {
            text += '\n# FMH_LITE_COORDS ' + coordLine + '\n';
        }
        return text.trim() + '\n';
    }

    function setGroupExportStatus(msg, isErr) {
        const el = document.getElementById('fmh-lite-hub-export-status');
        if (!el) return;
        el.textContent = msg || '';
        el.style.color = isErr ? '#a33' : '#5a4326';
    }

    async function runGroupExportToClipboard(groupId) {
        if (groupExportBusy) return;
        if (!groupId) groupId = 'alle';
        if (isBotProtectionBlocking()) {
            alert('Botschutz aktiv – Export erst nach Freigabe.');
            return;
        }
        groupExportBusy = true;
        const btn = document.getElementById('fmh-lite-hub-export-btn');
        if (btn) btn.disabled = true;
        setGroupExportStatus('Lade Übersichten (Gebäude, Forschung, Truppen gesamt)…');
        hubLog('Gruppen-Export gestartet → ' + exportScopeLabel(groupId));

        try {
            const allAccounts = groupId === 'alle_accounts';
            setGroupExportStatus('Wecke alle Bot-Tabs (auch Smart-Sleep)…');
            const knownTabs = await wakeAllHubTabsForExport({ withUnits: allAccounts });
            await waitForExportRegistrySync(knownTabs.length || 1);
            const villages = collectVillagesInGroup(groupId, true);
            const ids = Object.keys(villages);
            if (!ids.length) {
                const hint = allAccounts
                    ? 'Keine Dörfer – offene Bot-Tabs in der Zentrale sichtbar?'
                    : 'Keine Dörfer in diesem Umfang (Gruppen-Zuordnung prüfen).';
                setGroupExportStatus(hint, true);
                hubLog('Export: keine Dörfer in „' + exportScopeLabel(groupId) + '“');
                return;
            }
            if (allAccounts) {
                hubLog('Export Alle Accounts: ' + ids.length + ' Dörfer aus Zentrale-Registry');
            }

            seedExportVillagesFromRegistry(villages, allAccounts, groupId);

            let buildingsPatch = {};
            let techPatch = {};
            let unitsPatch = {};
            try {
                const bHtml = await fetchOverviewVillagesHtml('buildings');
                buildingsPatch = parseOverviewBuildingsTable(bHtml);
                if (!Object.keys(buildingsPatch).length &&
                    !/#buildings_table|#overview_table/i.test(bHtml)) {
                    hubLog('Export Gebäude: Übersicht-Tabelle nicht erkannt');
                }
            } catch (e) {
                hubLog('Export Gebäude: ' + e.message);
            }
            if (groupId === 'alle' || groupId === 'ohne' || groupId === 'alle_accounts') {
                ensureExportVillagesFromOverviewPatch(villages, buildingsPatch, groupId);
            }
            mergeExportOverviewPatch(villages, buildingsPatch, groupId);

            setGroupExportStatus('Forschung… (' + ids.length + ' Dörfer in Gruppe)');
            try {
                techPatch = parseOverviewTechTable(await fetchOverviewVillagesHtml('tech'));
            } catch (e) {
                hubLog('Export Forschung: ' + e.message);
            }
            mergeExportOverviewPatch(villages, techPatch, groupId);

            setGroupExportStatus('Truppen gesamt…');
            try {
                unitsPatch = parseOverviewUnitsTable(await fetchOverviewVillagesHtml('units'));
            } catch (e) {
                hubLog('Export Truppen: ' + e.message);
            }
            mergeExportOverviewPatch(villages, unitsPatch, groupId);

            hubLog('Export Übersicht: Gebäude ' + exportPatchCount(villages, 'buildings') + '/' + ids.length +
                ', Forschung ' + exportPatchCount(villages, 'tech') + '/' + ids.length +
                ', Truppen gesamt ' + exportPatchCount(villages, 'unitsTotal') + '/' + ids.length);

            for (let i = 0; i < ids.length; i++) {
                const id = ids[i];
                if (!villages[id].unitsHome || !Object.keys(villages[id].unitsHome).length) {
                    setGroupExportStatus('Truppen zu Hause ' + (i + 1) + '/' + ids.length + '…');
                    if (isBotProtectionBlocking()) throw new Error('Botschutz');
                    if (allAccounts && !exportVillageOnCurrentAccount(villages[id])) {
                        hubLog('Export Home #' + id + ': nur Registry (anderer Account)');
                        continue;
                    }
                    try {
                        villages[id].unitsHome = await fetchHomeUnitsForExport(id);
                    } catch (e) {
                        villages[id].unitsHome = villages[id].unitsHome || {};
                        hubLog('Export Home #' + id + ': ' + e.message);
                    }
                    if (i < ids.length - 1) await botDelay(2800, 6500);
                }
            }

            const exportText = buildGroupExportText(groupId, villages, {
                note: 'Manueller Einmal-Export (3× Übersicht + Rekrut je Dorf der Gruppe).'
            });
            markUserActive();
            const exportTitle = 'FMH Export · ' + exportScopeLabel(groupId) + ' (' + ids.length + ' Dörfer)';
            if (isWebhookExportEnabled()) {
                postExportTextToDiscord(exportText, exportTitle, ok => {
                    if (ok) {
                        showGroupExportFallback('');
                        setGroupExportStatus('✓ ' + ids.length + ' Dörfer an Discord gesendet.');
                        hubLog('Export fertig → Discord · ' + exportScopeLabel(groupId));
                    } else {
                        showGroupExportFallback(exportText);
                        setGroupExportStatus('Discord fehlgeschlagen – Export unten (Strg+C).', true);
                        hubLog('Export Discord fehlgeschlagen → Textfeld');
                    }
                });
            } else {
                const copied = await copyTextToClipboard(exportText);
                if (copied) {
                    showGroupExportFallback('');
                    setGroupExportStatus('✓ ' + ids.length + ' Dörfer in Zwischenablage kopiert.');
                    hubLog('Export fertig → ' + exportScopeLabel(groupId) + ' (' + ids.length + ' Dörfer, Clipboard)');
                } else {
                    showGroupExportFallback(exportText);
                    setGroupExportStatus('Kopieren fehlgeschlagen – Export unten markiert, Strg+C.', true);
                    console.log('[FMH] Gruppen-Export:\n' + exportText);
                    hubLog('Export im Textfeld unter dem Button (Clipboard fehlgeschlagen)');
                }
            }
        } catch (e) {
            setGroupExportStatus('Fehler: ' + e.message, true);
            hubLog('Export abgebrochen: ' + e.message);
        } finally {
            groupExportBusy = false;
            if (btn) btn.disabled = false;
        }
    }

    function groupLabel(id) {
        if (id === 'alle') return 'Alle Gruppen';
        const g = getAllGroupDefs().find(x => x.id === id);
        return g ? g.label : id;
    }

    function exportScopeLabel(id) {
        if (id === 'alle') return 'Alle Dörfer (Account)';
        if (id === 'ohne') return 'Ohne Gruppe';
        if (id === 'alle_accounts') return 'Alle Accounts (Zentrale)';
        return groupLabel(id);
    }

    function hubExportGroupSelectHtml() {
        return '<option value="alle">Alle Dörfer (dieser Account)</option>' +
            '<option value="ohne">Ohne Gruppe</option>' +
            '<option value="alle_accounts">Alle Accounts (Zentrale)</option>' +
            getAllGroupDefs().map(g =>
                '<option value="' + g.id + '">' + escHtml(g.label) + '</option>'
            ).join('');
    }

    function hubOverviewMasterGroupSelectHtml() {
        return '<option value="alle_accounts">Alle Accounts (Zentrale)</option>' +
            getAllGroupDefs().map(g =>
                '<option value="' + g.id + '">' + escHtml(g.label) + '</option>'
            ).join('') +
            '<option value="alle">Alle Dörfer (dieser Account)</option>' +
            '<option value="ohne">Ohne Gruppe</option>';
    }

    function groupPillClass(id, active) {
        if (!active) return 'fmhl-grp-pill';
        if (id === 'off') return 'fmhl-grp-pill on off';
        if (id === 'deff') return 'fmhl-grp-pill on deff';
        return 'fmhl-grp-pill on custom';
    }

    function ensureCustomGroup(label, id, opts) {
        const list = getCustomGroups();
        const slug = id || slugGroupId(label);
        const existing = list.find(g => g.id === slug);
        if (existing) {
            if (opts && opts.buildTemplate) {
                existing.buildTemplate = clampBuildTemplateSlot(opts.buildTemplate);
                saveCustomGroups(list);
            }
            return slug;
        }
        const entry = { id: slug, label: String(label || slug).trim() };
        if (opts && opts.buildTemplate) entry.buildTemplate = clampBuildTemplateSlot(opts.buildTemplate);
        list.push(entry);
        saveCustomGroups(list);
        return slug;
    }

    function isDefaultGroupId(groupId) {
        return DEFAULT_GROUPS.some(g => g.id === groupId);
    }

    function stripGroupFromAllVillageStorage(groupId) {
        try {
            const prefix = 'fmh.lite.villageGroups.' + world + '.';
            (GM_listValues() || []).forEach(key => {
                if (!key.startsWith(prefix) || key.endsWith('.migrated')) return;
                let arr = [];
                try { arr = JSON.parse(GM_getValue(key, '[]')); } catch (_) { arr = []; }
                if (!Array.isArray(arr)) return;
                const filtered = arr.filter(g => g !== groupId);
                if (filtered.length !== arr.length) GM_setValue(key, JSON.stringify(filtered));
            });
        } catch (_) { /* */ }
        const reg = readRegistry();
        let changed = false;
        reg.forEach(t => {
            if (!t || t.world !== world || String(t.playerId) !== String(gd.player.id)) return;
            if (!t.groups || !Array.isArray(t.groups)) return;
            const ng = t.groups.filter(g => g !== groupId);
            if (ng.length !== t.groups.length) {
                t.groups = ng;
                changed = true;
            }
        });
        if (changed) writeOwnRegistry();
    }

    function deleteCustomGroup(groupId) {
        if (!groupId || isDefaultGroupId(groupId)) return false;
        const list = getCustomGroups().filter(g => g.id !== groupId);
        if (list.length === getCustomGroups().length) return false;
        saveCustomGroups(list);
        const customTpl = getCustomRecruitTemplates().filter(t => t.id !== groupId);
        if (customTpl.length !== getCustomRecruitTemplates().length) {
            saveCustomRecruitTemplates(customTpl);
        }
        stripGroupFromAllVillageStorage(groupId);
        const curGs = getVillageGroups().filter(g => g !== groupId);
        if (curGs.length !== getVillageGroups().length) setVillageGroups(curGs);
        refreshHubGroupSelect();
        refreshRecruitGroupSelect();
        renderVillageGroupBar();
        if (isHubInUse()) renderHub();
        log('Gruppe „' + groupLabel(groupId) + '“ gelöscht', 'ok', 'hub');
        hubLog('Gruppe gelöscht: ' + groupLabel(groupId));
        panelSettingOk('Gruppe „' + groupLabel(groupId) + '“ gelöscht.');
        return true;
    }

    function ensureGroupDeleteConfirmModal() {
        if (document.getElementById('fmh-lite-group-del-modal')) return;
        const el = document.createElement('div');
        el.id = 'fmh-lite-group-del-modal';
        el.className = 'fmhl-modal';
        el.style.display = 'none';
        el.innerHTML =
            '<div class="fmhl-modal-box">' +
                '<div class="fmhl-modal-hdr" id="fmh-lite-del-modal-title">Gruppe löschen?</div>' +
                '<p class="hint" id="fmh-lite-del-modal-text" style="margin:0 0 12px;"></p>' +
                '<div class="row" style="gap:8px;justify-content:flex-end;">' +
                    '<button type="button" id="fmh-lite-del-modal-no">Nein</button>' +
                    '<button type="button" class="danger" id="fmh-lite-del-modal-yes">Ja</button>' +
                '</div>' +
            '</div>';
        document.body.appendChild(el);
        const close = () => { el.style.display = 'none'; el.__pendingGroupId = null; };
        document.getElementById('fmh-lite-del-modal-no').addEventListener('click', close);
        el.addEventListener('click', e => { if (e.target === el) close(); });
        document.getElementById('fmh-lite-del-modal-yes').addEventListener('click', () => {
            const id = el.__pendingGroupId;
            close();
            if (id) deleteCustomGroup(id);
        });
        el.__open = (groupId, label) => {
            el.__pendingGroupId = groupId;
            document.getElementById('fmh-lite-del-modal-text').textContent =
                'Gruppe „' + (label || groupId) + '“ wirklich löschen? Dörfer verlieren diese Zuweisung.';
            el.style.display = 'flex';
        };
    }

    function confirmDeleteCustomGroup(groupId) {
        if (!groupId || isDefaultGroupId(groupId)) return;
        ensureGroupDeleteConfirmModal();
        const modal = document.getElementById('fmh-lite-group-del-modal');
        if (modal && modal.__open) modal.__open(groupId, groupLabel(groupId));
    }

    function hubGroupSelectHtml() {
        return getAllGroupDefs().map(g =>
            '<option value="' + g.id + '">' + escHtml(g.label) + '</option>'
        ).join('') + '<option value="alle">Alle Gruppen</option>';
    }

    function hubGroupBadgesHtml(entry) {
        const gs = getEntryGroups(entry);
        if (!gs.length) return '<span class="hint">Keine Gruppe</span>';
        return gs.map(id => {
            const cls = id === 'off' ? 'off' : (id === 'deff' ? 'deff' : 'custom');
            return '<span class="fmhl-grp-pill on ' + cls + '" style="font-size:10px;padding:1px 6px;cursor:default;">' +
                escHtml(groupLabel(id)) + '</span>';
        }).join(' ');
    }

    function mapGroupBadgesHtml(entry) {
        const gs = getEntryGroups(entry);
        if (!gs.length) return '<span class="hint">—</span>';
        return gs.map(id => mapGroupBadge(id)).join(' ');
    }

    function mapPrimaryGroupColor(entry) {
        const gs = getEntryGroups(entry);
        if (gs.indexOf('off') >= 0) return MAP_GROUP_COLORS.off;
        if (gs.indexOf('deff') >= 0) return MAP_GROUP_COLORS.deff;
        if (gs.length) return MAP_GROUP_COLORS.custom;
        return '#9aa0a6';
    }

    function bindGroupPillClicks(root) {
        if (!root) return;
        root.querySelectorAll('[data-grp]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-grp');
                toggleVillageGroup(id);
                renderVillageGroupBar();
                if (isHubInUse()) renderHub();
                const on = getVillageGroups().indexOf(id) >= 0;
                log('Gruppe „' + groupLabel(id) + '“: ' + (on ? 'AN' : 'AUS'), on ? 'ok' : 'skip', 'hub');
            });
        });
        root.querySelectorAll('[data-grp-del]').forEach(btn => {
            btn.addEventListener('click', e => {
                e.preventDefault();
                e.stopPropagation();
                confirmDeleteCustomGroup(btn.getAttribute('data-grp-del'));
            });
        });
    }

    function renderGroupPillHtml(g, active, compact) {
        const on = active.indexOf(g.id) >= 0;
        const sm = compact ? ' fmhl-grp-pill-sm' : '';
        const pill = '<button type="button" class="' + groupPillClass(g.id, on) + sm + '" data-grp="' + g.id + '" title="' +
            escHtml(groupLabel(g.id)) + ' umschalten">' + escHtml(g.label) + '</button>';
        if (isDefaultGroupId(g.id)) return pill;
        return '<span class="fmhl-grp-wrap' + (compact ? ' fmhl-grp-wrap-sm' : '') + '">' + pill +
            '<button type="button" class="fmhl-grp-del" data-grp-del="' + g.id + '" title="Gruppe löschen" aria-label="Gruppe löschen">×</button></span>';
    }

    function renderGroupPillsInto(el, compact) {
        if (!el) return;
        const active = getVillageGroups();
        el.innerHTML = getAllGroupDefs().map(g => renderGroupPillHtml(g, active, compact)).join('');
        bindGroupPillClicks(el);
    }

    function renderVillageGroupBar() {
        renderGroupPillsInto(document.getElementById('fmh-lite-group-pills'), false);
        renderGroupPillsInto(document.getElementById('fmh-lite-group-pills-compact'), true);
    }

    function updateGroupBarLayout(tabId) {
        const compact = document.getElementById('fmh-lite-group-compact');
        if (compact) compact.style.display = tabId === 'overview' ? 'none' : '';
    }

    function refreshHubGroupSelect() {
        const cmdHtml = hubGroupSelectHtml();
        const exportHtml = hubExportGroupSelectHtml();
        const ovMasterHtml = hubOverviewMasterGroupSelectHtml();
        [
            { id: 'fmh-lite-hub-group', html: cmdHtml },
            { id: 'fmh-lite-hub-import-group', html: cmdHtml },
            { id: 'fmh-lite-hub-export-group', html: exportHtml },
            { id: 'fmh-lite-build-queue-group', html: exportHtml },
            { id: 'fmh-lite-hub-master-group', html: ovMasterHtml }
        ].forEach(({ id, html }) => {
            const sel = document.getElementById(id);
            if (!sel) return;
            const cur = sel.value;
            sel.innerHTML = html;
            if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
            else if (id === 'fmh-lite-hub-export-group') sel.value = 'alle';
            else if (id === 'fmh-lite-hub-master-group') sel.value = 'alle_accounts';
        });
        syncHubMasterControls();
    }

    function fmtNum(n) {
        return (parseInt(n, 10) || 0).toLocaleString('de-DE');
    }

    // Speicher-Auslastung → Farbe (80% orange, 95% rot, 100% dunkelrot)
    function storeColor(frac) {
        if (frac >= 1)    return '#7a0000';
        if (frac >= 0.95) return '#c81e1e';
        if (frac >= 0.80) return '#d98000';
        return '#2f6b28';
    }
    function storeBg(frac) {
        if (frac >= 1)    return '#f0cccc';
        if (frac >= 0.95) return '#fbdcdc';
        if (frac >= 0.80) return '#fcefd6';
        return '#fffdf8';
    }

    function readIncomings() {
        const el = document.querySelector('#incomings_amount');
        if (el) {
            const n = parseInt(String(el.textContent || '').replace(/\D/g, ''), 10);
            if (!isNaN(n)) return n;
        }
        if (typeof game_data !== 'undefined' && game_data.player && game_data.player.incomings != null) {
            const live = parseInt(game_data.player.incomings, 10);
            if (!isNaN(live)) return live;
        }
        return parseInt(gd.player.incomings, 10) || 0;
    }

    /** Gemeldete Angriffe – nur Spiel-Counter (kein Registry/Hub-Inflate). */
    function readIncomingsAny() {
        return readIncomings();
    }

    function isIncomingCommandLink(href) {
        return /[?&]type=other(?:&|$)/i.test(String(href || ''));
    }

    /** Nur echte eingehende Zeilen: type=other + quickedit (nicht quickedit-out). */
    function isIncomingCommandRow(row) {
        if (!row || isOutgoingCommandRow(row)) return false;
        const a = row.querySelector('a[href*="info_command"]');
        if (!a || !isIncomingCommandLink(a.getAttribute('href'))) return false;
        if (!row.querySelector('.quickedit[data-id]')) return false;
        if (row.querySelector('.quickedit-out[data-id]')) return false;
        return true;
    }

    function countIncomingDomRows(root) {
        const scope = root || document;
        const cont = scope.querySelector('#commands_incomings, .commands-container[data-type="incoming"]');
        if (!cont) return 0;
        let n = 0;
        cont.querySelectorAll('tr.command-row').forEach(row => {
            if (isIncomingCommandRow(row)) n++;
        });
        return n;
    }

    /** Eingehende Angriffe auf das aktuelle Dorf – nur live im eingehenden Widget. */
    function countIncomingsForCurrentVillage() {
        return countIncomingDomRows(document);
    }

    // Grafik-Basis-URL des Spiels (gleiche Quelle wie im Haupt-Script)
    let cachedGraphicBase = null;
    const twIconSrcCache = {};

    if (!window.__fmhIconOk) {
        window.__fmhIconOk = function(key, src) {
            if (key && src) twIconSrcCache[key] = String(src).split('?')[0];
        };
    }

    function seedIconFromPage(substr, cacheKey) {
        if (twIconSrcCache[cacheKey]) return twIconSrcCache[cacheKey];
        const img = document.querySelector('img[src*="' + substr + '"]');
        if (img && img.src && img.src.indexOf('data:') !== 0) {
            twIconSrcCache[cacheKey] = img.src.split('?')[0];
            return twIconSrcCache[cacheKey];
        }
        return null;
    }

    function cdnOrigin() {
        const el = document.querySelector('link[href*="innogamescdn.com"], script[src*="innogamescdn.com"]');
        if (el) {
            const url = el.href || el.src || '';
            const m = url.match(/^(https:\/\/[^/]+)/);
            if (m) return m[1];
        }
        if (host.includes('tribalwars.co.uk')) return 'https://dsen.innogamescdn.com';
        if (host.includes('tribalwars.net')) return 'https://dsnl.innogamescdn.com';
        if (host.includes('guerrastribales')) return 'https://dses.innogamescdn.com';
        return 'https://dsde.innogamescdn.com';
    }

    function graphicBase() {
        if (typeof image_base !== 'undefined' && image_base) {
            cachedGraphicBase = image_base.endsWith('/') ? image_base : image_base + '/';
            return cachedGraphicBase;
        }
        if (cachedGraphicBase) return cachedGraphicBase;
        const fromScript = document.documentElement.innerHTML.match(/(?:var\s+image_base\s*=\s*)["'](https?:[^"']+\/graphic\/)["']/);
        if (fromScript) {
            cachedGraphicBase = fromScript[1];
            return cachedGraphicBase;
        }
        const img = document.querySelector('img[src*="/asset/"][src*="/graphic/"]');
        if (img && img.src) {
            const m = img.src.match(/^(https?:\/\/[^?]+\/asset\/[^/]+\/graphic\/)/);
            if (m) { cachedGraphicBase = m[1]; return cachedGraphicBase; }
        }
        let hash = null;
        if (typeof game_data !== 'undefined' && game_data.version) {
            const t = String(game_data.version).trim().split(/\s+/)[0];
            if (/^[a-f0-9]{6,12}$/i.test(t)) hash = t;
        }
        if (!hash) {
            const hm = document.documentElement.innerHTML.match(/innogamescdn\.com\/asset\/([a-f0-9]{6,12})\//i);
            if (hm) hash = hm[1];
        }
        cachedGraphicBase = hash
            ? cdnOrigin() + '/asset/' + hash + '/graphic/'
            : cdnOrigin() + '/asset/c1c7057d/graphic/';
        return cachedGraphicBase;
    }

    function graphicUrl(path) {
        return graphicBase() + String(path || '').replace(/^\/+/, '');
    }

    function twEscAttr(s) {
        return String(s == null ? '' : s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function twGameImgHtmlCandidates(urls, cls, alt) {
        const list = (urls || []).filter(Boolean);
        if (!list.length) return '';
        let onerr = "this.style.opacity='0.35'";
        for (let i = list.length - 2; i >= 0; i--) {
            onerr = "if(this.dataset.fb==='" + i + "'){" + onerr + "}else{this.dataset.fb='" + i + "';this.src='" + twEscAttr(list[i + 1]) + "';}";
        }
        return '<img class="' + twEscAttr(cls || '') + '" src="' + twEscAttr(list[0]) + '" alt="' + twEscAttr(alt || '') + '" decoding="async" onerror="' + onerr + '"/>';
    }

    function getBuildingIconPaths(name, levelHint) {
        const n = String(name || 'main').replace(/\d+$/, '');
        let mid = n + '1';
        if (levelHint != null && levelHint !== '') {
            const lv = parseInt(levelHint, 10);
            if (lv > 0) mid = n + lv;
        } else if (typeof BuildingMain !== 'undefined' && BuildingMain.buildings && BuildingMain.buildings[n]) {
            const b = BuildingMain.buildings[n];
            if (b.big_image) mid = String(b.big_image);
            else if (b.level != null) mid = n + String(b.level);
        } else if (gd.village && gd.village.buildings && gd.village.buildings[n] != null) {
            mid = n + String(gd.village.buildings[n]);
        }
        return [
            graphicUrl('buildings/mid/' + mid + '.webp'),
            graphicUrl('buildings/mid/' + mid + '.png'),
            graphicUrl('buildings/' + n + '.png'),
            graphicUrl('buildings/' + n + '.webp')
        ];
    }

    function unitIconImg(unit, cls) {
        const ck = 'u:' + unit;
        const base = graphicBase();
        let src = twIconSrcCache[ck] || seedIconFromPage('unit/recruit/' + unit + '.', ck);
        if (!src) src = base + 'unit/recruit/' + unit + '.webp';
        const png = base + 'unit/recruit/' + unit + '.png';
        return '<img class="' + (cls || 'fmhl-uimg') + '" src="' + src + '" alt="' + unit + '" decoding="async" ' +
            'onload="window.__fmhIconOk&&window.__fmhIconOk(\'' + ck + '\',this.src)" ' +
            'onerror="if(this.dataset.f){this.style.opacity=0.3}else{this.dataset.f=1;this.src=\'' + png + '\'}"/>';
    }

    function wallIconImg() {
        const ck = 'w:wall';
        const base = graphicBase();
        const src = twIconSrcCache[ck] || seedIconFromPage('buildings/wall.', ck) || (base + 'buildings/wall.png');
        return '<img class="fmhl-wimg" src="' + src + '" alt="Wall" decoding="async" ' +
            'onload="window.__fmhIconOk&&window.__fmhIconOk(\'' + ck + '\',this.src)" ' +
            'onerror="this.style.display=\'none\'"/>';
    }

    function buildingIconImg(name, level) {
        const n = String(name || 'main').replace(/\d+$/, '');
        const lv = parseInt(level, 10) || 0;
        const def = BUILDINGS.find(b => b.name === n);
        const label = def ? (LABEL_BY_CODE[def.code] || n) : n;
        const ck = 'b:' + n + ':' + lv;
        const mid = n + (lv > 0 ? lv : 1);
        let src = twIconSrcCache[ck] ||
            seedIconFromPage('buildings/mid/' + mid + '.', ck) ||
            seedIconFromPage('buildings/' + n + '.', ck);
        if (src) {
            return '<img class="fmhl-bimg" src="' + src + '" alt="' + label + ' ' + lv + '" decoding="async" ' +
                'onload="window.__fmhIconOk&&window.__fmhIconOk(\'' + ck + '\',this.src)"/>';
        }
        return twGameImgHtmlCandidates(getBuildingIconPaths(n, lv), 'fmhl-bimg', label + ' ' + lv);
    }

    function storageIconImg() {
        const ck = 'r:storage';
        const base = graphicBase();
        const src = twIconSrcCache[ck] || seedIconFromPage('buildings/storage.', ck) || (base + 'buildings/storage.png');
        return '<img class="fmhl-rimg" src="' + src + '" alt="Speicher" decoding="async" ' +
            'onload="window.__fmhIconOk&&window.__fmhIconOk(\'' + ck + '\',this.src)" onerror="this.style.display=\'none\'"/>';
    }

    function farmIconImg() {
        const ck = 'r:farm';
        const base = graphicBase();
        const src = twIconSrcCache[ck] || seedIconFromPage('buildings/farm.', ck) || (base + 'buildings/farm.png');
        return '<img class="fmhl-rimg" src="' + src + '" alt="Bev" decoding="async" ' +
            'onload="window.__fmhIconOk&&window.__fmhIconOk(\'' + ck + '\',this.src)" onerror="this.style.display=\'none\'"/>';
    }

    // Rohstoff-Logos vom Spiel-CDN (/graphic/holz|lehm|eisen.png) mit Fallback
    function resourceIconImg(res) {
        const ck = 'r:' + res;
        const file = res === 'wood' ? 'holz' : (res === 'stone' ? 'lehm' : 'eisen');
        const root = cdnOrigin() + '/graphic/' + file + '.png';
        const asset = graphicBase() + file + '.png';
        const src = twIconSrcCache[ck] || seedIconFromPage('/graphic/' + file + '.', ck) || root;
        return '<img class="fmhl-rimg" src="' + src + '" alt="' + res + '" decoding="async" ' +
            'onload="window.__fmhIconOk&&window.__fmhIconOk(\'' + ck + '\',this.src)" ' +
            'onerror="if(this.dataset.f){this.style.display=\'none\'}else{this.dataset.f=1;this.src=\'' + asset + '\'}"/>';
    }

    function getWallLevel() {
        const b = gd.village && gd.village.buildings;
        if (b && b.wall != null) {
            const n = parseInt(b.wall, 10);
            if (!isNaN(n)) { GM_setValue(keys.wallLevel, n); return n; }
        }
        const c = parseInt(GM_getValue(keys.wallLevel, '-1'), 10);
        return (isNaN(c) || c < 0) ? null : c;
    }

    async function fetchTrainHtmlForHub() {
        return fetchDocumentHtml(baseUrl + '?village=' + villageId + '&screen=train&mode=train', 'hub', { hubOnly: true });
    }

    /** Wie fotzenmaryhoe-Fetchbot: Rekrut → Place → Overview – eigene Hub-Warteschlange, blockiert Bot nicht. */
    async function refreshHomeUnits(force) {
        if (!force && homeUnitsAt && (Date.now() - homeUnitsAt) < 180000) return;

        if (!force) {
            const live = snapUnitsFromLiveDom();
            if (live) {
                applyHomeUnits(live);
                if (unitsHaveCounts(live)) return;
            }
        }

        try {
            let units = {};
            let sourceParsed = false;
            try {
                const trainHtml = await fetchTrainHtmlForHub();
                const trainInfo = parseTrainPage(trainHtml);
                if (trainInfo.doc.querySelector('form#train_form')) {
                    units = trainInfo.units || {};
                    sourceParsed = true;
                }
            } catch (_) { /* */ }

            if (!sourceParsed) {
                try {
                    const placeHtml = await fetchDocumentHtml(
                        baseUrl + '?village=' + villageId + '&screen=place', 'hub', { hubOnly: true });
                    const pr = parseUnitsInVillage(placeHtml);
                    if (pr.parsed) {
                        units = pr.units;
                        sourceParsed = true;
                    }
                } catch (_) { /* */ }
            }
            if (!sourceParsed) {
                try {
                    const ovHtml = await fetchDocumentHtml(
                        baseUrl + '?village=' + villageId + '&screen=overview', 'hub', { hubOnly: true });
                    const pr = parseUnitsInVillage(ovHtml);
                    if (pr.parsed) {
                        units = pr.units;
                        sourceParsed = true;
                    }
                } catch (_) { /* */ }
            }

            if (sourceParsed) applyHomeUnits(units, { force: true });
            writeOwnRegistry();
        } catch (_) { /* */ }
    }

    /** Netzwerk-Truppenabruf: gestaffelt über Accounts, blockiert Bot-Kernfunktionen nicht. */
    async function refreshHomeUnitsForHub() {
        if (isBatchBusy()) return;
        if (hubUnitsFetchInFlight) return;
        const now = Date.now();
        if (now - lastHubUnitsNetworkAt < 180000 && unitsHaveCounts(homeUnitsCache)) return;
        hubUnitsFetchInFlight = true;
        try {
            await waitHubUnitsSlot();
            await refreshHomeUnits(true);
            lastHubUnitsNetworkAt = Date.now();
            writeOwnRegistry();
        } finally {
            releaseHubUnitsSlot();
            hubUnitsFetchInFlight = false;
        }
    }

    function isExportWakeActive() {
        return parseInt(GM_getValue(EXPORT_WAKE_KEY, '0'), 10) > Date.now();
    }

    function setExportWakeActive() {
        GM_setValue(EXPORT_WAKE_KEY, String(Date.now() + EXPORT_WAKE_MS));
    }

    /** Alle bekannten Hub-Tabs (auch Smart-Sleep / langsamere Heartbeats, bis 10 Min.). */
    function readHubTabEntriesForExport() {
        const out = [];
        const now = Date.now();
        try {
            (GM_listValues() || []).forEach(k => {
                if (k.indexOf(HUB_TAB_PREFIX) !== 0) return;
                let e = null;
                try { e = JSON.parse(GM_getValue(k, 'null')); } catch (_) { e = null; }
                if (!e || !e.ts || !e.villageId) return;
                if (now - e.ts > EXPORT_TAB_MAX_AGE_MS) return;
                out.push(enrichHubEntry(e, e.tabId === TAB_ID ? homeUnitsCache : null));
            });
        } catch (_) { /* */ }
        return dedupeRegistryEntries(out);
    }

    function readRegistryForExport() {
        invalidateRegistryCache();
        const byKey = new Map();
        const merge = list => {
            (list || []).forEach(e => {
                const k = registryVillageKey(e);
                if (!k) return;
                const prev = byKey.get(k);
                if (!prev || registryEntryScore(e) > registryEntryScore(prev)) byKey.set(k, e);
            });
        };
        merge(readHubTabEntriesForExport());
        merge(readRegistry(true));
        return Array.from(byKey.values());
    }

    async function wakeAllHubTabsForExport(opts) {
        setExportWakeActive();
        markUserActive();
        writeOwnRegistry(true);
        invalidateRegistryCache();
        const withUnits = !!(opts && opts.withUnits);
        const tabs = readHubTabEntriesForExport();
        const ts = Date.now();
        postCommand({ type: 'all' }, 'exportWake', { ts: ts, withUnits: withUnits });
        if (withUnits) {
            GM_setValue(HUB_UNITS_REFRESH_BROADCAST, '0');
            postCommand({ type: 'all' }, 'refreshUnits', { ts: ts, exportWake: true });
        }
        tabs.forEach(t => {
            if (!t.tabId) return;
            postCommand({ type: 'tab', value: t.tabId }, 'exportWake', {
                force: true,
                withUnits: withUnits,
                villageId: t.villageId
            });
            postCommand({ type: 'tab', value: t.tabId }, 'refreshVillageData', {
                force: true,
                villageId: t.villageId
            });
        });
        try { await processCommands(); } catch (_) { /* */ }
        return tabs;
    }

    async function waitForExportRegistrySync(expectedCount) {
        const deadline = Date.now() + 14000;
        const want = Math.max(1, expectedCount || 1);
        while (Date.now() < deadline) {
            invalidateRegistryCache();
            const tabs = readRegistryForExport();
            const fresh = tabs.filter(t => Date.now() - (t.ts || 0) < 22000);
            setGroupExportStatus('Tabs wecken… ' + fresh.length + '/' + want + ' melden sich');
            if (fresh.length >= want) break;
            if (Date.now() > deadline - 2500 && fresh.length >= Math.min(want, tabs.length)) break;
            await sleep(500);
            try { await processCommands(); } catch (_) { /* */ }
        }
    }

    /** Zentrale geöffnet → alle Account-Tabs holen Truppen (max. 1×/5 Min. browser-weit). */
    function requestAllAccountsUnitsRefresh(force) {
        if (isBatchBusy()) return;
        const now = Date.now();
        const last = parseInt(GM_getValue(HUB_UNITS_REFRESH_BROADCAST, '0'), 10) || 0;
        if (!force && !isExportWakeActive() && now - last < 300000) return;
        GM_setValue(HUB_UNITS_REFRESH_BROADCAST, String(now));
        postCommand({ type: 'all' }, 'refreshUnits', { ts: now, exportWake: !!force });
    }

    function pollHubUntilUnitsSynced() {
        if (hubUnitsPollTimer) clearInterval(hubUnitsPollTimer);
        let n = 0;
        hubUnitsPollTimer = setInterval(() => {
            if (!isPanelOpen() || !isPaneActive('hub') || isTabHidden()) {
                clearInterval(hubUnitsPollTimer);
                hubUnitsPollTimer = null;
                return;
            }
            if (isHubSubpaneActive('map')) scheduleMapLiveRender(1000);
            else renderHub();
            if (++n >= 4) {
                clearInterval(hubUnitsPollTimer);
                hubUnitsPollTimer = null;
            }
        }, isUserEngaged() ? 2000 : 3500);
    }

    /** Truppen-Zeilen wie in der Zentrale (Def/Off mit Spiel-Icons). */
    function hubUnitsHtml(t) {
        const u = t.units || {};
        const unitCell = unit => {
            const n = u[unit] != null ? u[unit] : 0;
            return '<span class="fmhl-u' + (n > 0 ? '' : ' z') + '" title="' + (RECRUIT_UNIT_LABELS[unit] || unit) + '">' +
                unitIconImg(unit) + '<b>' + fmtNum(n) + '</b></span>';
        };
        return '<div class="fmhl-units">' + HUB_UNITS_DEF.map(unitCell).join('') + '</div>' +
            '<div class="fmhl-units">' + HUB_UNITS_OFF.map(unitCell).join('') + '</div>';
    }

    // ── Einheiten-Kosten (für ressourcen-limitierte Batches) ──────────────────

    async function getUnitInfo() {
        try {
            const c = JSON.parse(GM_getValue(keys.unitInfo, 'null'));
            // nur Cache mit den neuen Feldern (speed/attack) akzeptieren
            if (c && c.data && c.data.spear && c.data.spear.speed != null &&
                c.ts > Date.now() - 7 * 24 * 3600 * 1000) return c.data;
        } catch (e) { /* */ }
        assertBotProtectionClear();
        await requestGate('background');
        assertBotProtectionClear();
        const r = await fetch('https://' + host + '/interface.php?func=get_unit_info', { credentials: 'include' });
        const text = await readGameResponse(r, 'AJAX');
        const doc = new DOMParser().parseFromString(text, 'text/xml');
        const data = {};
        const numOf = (node, tag) => {
            const el = node.querySelector(tag);
            return el ? (parseFloat(el.textContent) || 0) : 0;
        };
        doc.querySelectorAll('config > *').forEach(node => {
            const u = node.tagName;
            if (!u) return;
            data[u] = {
                wood: Math.round(numOf(node, 'wood')),
                stone: Math.round(numOf(node, 'stone')),
                iron: Math.round(numOf(node, 'iron')),
                pop: Math.round(numOf(node, 'pop')),
                speed: numOf(node, 'speed'),
                attack: Math.round(numOf(node, 'attack')),
                defense: Math.round(numOf(node, 'defense')),
                defense_cavalry: Math.round(numOf(node, 'defense_cavalry')),
                defense_archer: Math.round(numOf(node, 'defense_archer'))
            };
        });
        GM_setValue(keys.unitInfo, JSON.stringify({ ts: Date.now(), data }));
        return data;
    }

    // ── Weltdaten & Truppen-Stärke ────────────────────────────────────────────

    async function getWorldConfig() {
        try {
            const c = JSON.parse(GM_getValue(keys.worldConfig, 'null'));
            if (c && c.speed && c.ts > Date.now() - 7 * 24 * 3600 * 1000) return c;
        } catch (_) { /* */ }
        assertBotProtectionClear();
        await requestGate('background');
        assertBotProtectionClear();
        const r = await fetch('https://' + host + '/interface.php?func=get_config', { credentials: 'include' });
        const text = await readGameResponse(r, 'AJAX');
        const doc = new DOMParser().parseFromString(text, 'text/xml');
        const pick = tag => { const el = doc.querySelector(tag); return el ? parseFloat(el.textContent) : NaN; };
        const cfg = {
            speed: pick('speed') || 1,
            unitSpeed: pick('unit_speed') || 1,
            ts: Date.now()
        };
        GM_setValue(keys.worldConfig, JSON.stringify(cfg));
        return cfg;
    }

    function computeStrengths(units) {
        let off = 0, def = 0;
        if (!units) return { off: 0, def: 0 };
        Object.keys(units).forEach(u => {
            const n = parseInt(units[u], 10) || 0;
            const c = UNIT_COMBAT[u];
            if (!n || !c) return;
            off += n * c.attack;
            def += n * c.defense;
        });
        return { off: Math.round(off), def: Math.round(def) };
    }

    function villageResourcesFromHtml(html) {
        const data = parseGameDataFromHtml(html);
        const v = data && data.village;
        if (!v) return null;
        return {
            wood: parseInt(v.wood, 10) || 0,
            stone: parseInt(v.stone, 10) || 0,
            iron: parseInt(v.iron, 10) || 0,
            pop: v.pop != null ? parseInt(v.pop, 10) : null,
            popMax: v.pop_max != null ? parseInt(v.pop_max, 10) : null
        };
    }

    function recruitResources(trainHtml) {
        if (villageId !== pageVillageId && trainHtml) {
            const r = villageResourcesFromHtml(trainHtml);
            if (r) return r;
        }
        return liveResources();
    }

    function liveResources() {
        const num = sel => {
            const t = document.querySelector(sel);
            if (!t) return null;
            const n = parseInt(String(t.textContent || '').replace(/\D/g, ''), 10);
            return isNaN(n) ? null : n;
        };
        const v = gd.village;
        const wood = num('#wood');
        const stone = num('#stone');
        const iron = num('#iron');
        // Bevölkerung primär aus game_data (zuverlässig); DOM-Label nur als Verfeinerung,
        // wenn plausibel (0..max). Das vermeidet falsch geparste Labels wie "689687".
        let pop = (v.pop != null) ? parseInt(v.pop, 10) : null;
        let popMax = (v.pop_max != null) ? parseInt(v.pop_max, 10) : null;
        const domPop = num('#pop_current_label');
        const domPopMax = num('#pop_max_label');
        if (domPopMax != null && domPopMax > 0) popMax = domPopMax;
        if (domPop != null && popMax != null && domPop >= 0 && domPop <= popMax) pop = domPop;
        return {
            wood: wood != null ? wood : (parseInt(v.wood, 10) || 0),
            stone: stone != null ? stone : (parseInt(v.stone, 10) || 0),
            iron: iron != null ? iron : (parseInt(v.iron, 10) || 0),
            pop: pop,
            popMax: popMax
        };
    }

    /**
     * Verteilt die maximal leistbare Menge gleichmäßig über die Einheiten-Typen
     * des Batches (Round-Robin, begrenzt durch Rohstoffe + freie Bevölkerung).
     */
    function distributeBatch(batch, unitInfo, res) {
        const types = Object.keys(batch).filter(u => (parseInt(batch[u], 10) || 0) > 0 && unitInfo[u]);
        if (!types.length) return {};
        const counts = {};
        types.forEach(u => { counts[u] = 0; });
        let wood = res.wood, stone = res.stone, iron = res.iron;
        let popLeft = (res.popMax != null && res.pop != null) ? Math.max(0, res.popMax - res.pop) : Infinity;
        let progress = true;
        let guard = 0;
        while (progress && guard < 500000) {
            progress = false;
            for (const u of types) {
                guard++;
                if (counts[u] >= (parseInt(batch[u], 10) || 0)) continue;
                const c = unitInfo[u];
                if (c.wood <= wood && c.stone <= stone && c.iron <= iron && (c.pop || 0) <= popLeft) {
                    counts[u]++;
                    wood -= c.wood; stone -= c.stone; iron -= c.iron; popLeft -= (c.pop || 0);
                    progress = true;
                }
            }
        }
        Object.keys(counts).forEach(u => { if (!counts[u]) delete counts[u]; });
        return counts;
    }

    async function executeRecruitBatch(batch) {
        if (!isHubBatchEnabled()) {
            hubLog('Batch übersprungen (deaktiviert): ' + gd.village.name);
            return;
        }
        if (isBotProtectionBlocking()) {
            hubLog('Batch übersprungen (Botschutz): ' + gd.village.name);
            return;
        }
        const clean = {};
        Object.keys(batch || {}).forEach(u => {
            const n = parseInt(batch[u], 10) || 0;
            if (n > 0 && RECRUIT_GRID_COLS.flat().indexOf(u) >= 0) clean[u] = n;
        });
        if (!Object.keys(clean).length) return;

        const wish = Object.keys(clean).map(u => clean[u] + ' ' + (RECRUIT_UNIT_LABELS[u] || u)).join(', ');
        log('Batch-Auftrag empfangen: ' + wish, 'try', 'recruit');

        await waitBatchSlot();
        try {
            const unitInfo = UNIT_COMBAT;
            const res = liveResources();
            const counts = distributeBatch(clean, unitInfo, res);
            if (!Object.keys(counts).length) {
                const popLeft = (res.popMax != null && res.pop != null) ? Math.max(0, res.popMax - res.pop) : '∞';
                const cheapest = Object.keys(clean)
                    .filter(u => unitInfo[u])
                    .map(u => (RECRUIT_UNIT_LABELS[u] || u) + ' ' + unitInfo[u].wood + '/' + unitInfo[u].stone + '/' + unitInfo[u].iron + ' Pop' + unitInfo[u].pop)
                    .join(', ');
                log('Batch 0 leistbar – Holz ' + res.wood + ' Lehm ' + res.stone + ' Eisen ' + res.iron + ' | Pop ' + res.pop + '/' + res.popMax + ' (frei ' + popLeft + ') | Kosten: ' + cheapest, 'skip', 'recruit');
                hubLog('Batch 0 leistbar (W' + res.wood + '/L' + res.stone + '/E' + res.iron + ' freiePop ' + popLeft + '): ' + gd.village.name);
                return;
            }
            const requested = Object.keys(clean).reduce((s, u) => s + clean[u], 0);
            const got = Object.keys(counts).reduce((s, u) => s + counts[u], 0);
            const ok = await recruitUnits(counts);
            const summary = Object.keys(counts).map(u => counts[u] + ' ' + (RECRUIT_UNIT_LABELS[u] || u)).join(', ');
            hubLog((ok ? '✓ Batch' : '✗ Batch') + ' ' + gd.village.name + ' (' + got + '/' + requested + '): ' + summary);
        } finally {
            releaseBatchSlot();
        }
    }

    // ── Eingehende Angriffe (Erkennung, Log, Umbenennung) ─────────────────────

    function isRenameAttacksEnabled() {
        return GM_getValue(keys.renameAttacks, '1') === '1';
    }
    function setRenameAttacksEnabled(on) {
        GM_setValue(keys.renameAttacks, on ? '1' : '0');
        syncWebhookBackgroundJobs();
    }
    // Das In-Game-Umbenennen (edit_other_comment) ist eine Premium-Funktion.
    function isPremiumActive() {
        return !!(gd.features && gd.features.Premium && gd.features.Premium.active);
    }

    // ── Webhook (browser-weit/global geteilt) ─────────────────────────────────
    const WEBHOOK_URL_LEGACY = 'fmh.lite.webhookUrl';
    const WEBHOOK_URL_BOT = 'fmh.lite.webhookUrl.bot';
    const WEBHOOK_URL_MAIL = 'fmh.lite.webhookUrl.mail';
    const WEBHOOK_URL_INC = 'fmh.lite.webhookUrl.inc';
    const WEBHOOK_URL_EXPORT = 'fmh.lite.webhookUrl.export';
    const WEBHOOK_EN_BOT = 'fmh.lite.webhook.en.bot';
    const WEBHOOK_EN_EXPORT = 'fmh.lite.webhook.en.export';
    const WEBHOOK_BOT_PING_EVERYONE = 'fmh.lite.webhook.bot.pingEveryone';
    const BOT_WEBHOOK_PENDING_EVENT_KEY = 'fmh.lite.botProtectWebhook.pendingEvent';
    const WEBHOOK_BOT_REPOST = 'fmh.lite.webhook.bot.repost';
    const WEBHOOK_EN_MAIL = 'fmh.lite.webhook.en.mail';
    const WEBHOOK_EN_INC = 'fmh.lite.webhook.en.inc';
    const WEBHOOK_SENT_KEY = 'fmh.lite.webhookSent';
    let webhookUrlsMigrated = false;
    const HUB_BOT_PROTECT_KEY = 'fmh.lite.botProtectHub';
    const BOT_PROTECT_META_PREFIX = 'fmh.lite.botProtectMeta.';
    const BOT_WEBHOOK_LOCK_KEY = 'fmh.lite.botProtectWebhook.lock';
    const BOT_WEBHOOK_STATE_KEY = 'fmh.lite.botProtectWebhook.state';
    const BOT_WEBHOOK_POSTING_KEY = 'fmh.lite.botProtectWebhook.posting';
    const BOT_WEBHOOK_POST_GUARD_KEY = 'fmh.lite.botProtectWebhook.postGuard';
    const BOT_WEBHOOK_DEDUP_KEY = 'fmh.lite.botProtectWebhook.dedup';
    const BOT_WEBHOOK_LOCK_MS = 35000;
    const BOT_PROTECT_WEBHOOK_DELAY_MS = 2500;
    const BOT_PROTECT_HUB_RECONCILE_MIN_MS = 20000;
    let botProtectWebhookTimer = null;
    let botProtectWebhookInFlight = false;
    let botProtectHubReconcileAt = 0;

    function tryAcquireBotProtectWebhookLock() {
        const now = Date.now();
        let lock = null;
        try { lock = JSON.parse(GM_getValue(BOT_WEBHOOK_LOCK_KEY, 'null')); } catch (_) { lock = null; }
        if (lock && lock.tabId !== TAB_ID && (now - (lock.ts || 0)) < BOT_WEBHOOK_LOCK_MS) return false;
        GM_setValue(BOT_WEBHOOK_LOCK_KEY, JSON.stringify({ tabId: TAB_ID, ts: now }));
        return true;
    }

    function releaseBotProtectWebhookLock() {
        try {
            const lock = JSON.parse(GM_getValue(BOT_WEBHOOK_LOCK_KEY, 'null'));
            if (lock && lock.tabId === TAB_ID) GM_deleteValue(BOT_WEBHOOK_LOCK_KEY);
        } catch (_) { /* */ }
    }

    function tryClaimBotProtectPostSlot() {
        const now = Date.now();
        let p = null;
        try { p = JSON.parse(GM_getValue(BOT_WEBHOOK_POSTING_KEY, 'null')); } catch (_) { p = null; }
        if (p && p.ts && (now - p.ts) < 45000) return false;
        GM_setValue(BOT_WEBHOOK_POSTING_KEY, JSON.stringify({ tabId: TAB_ID, ts: now }));
        return true;
    }

    function releaseBotProtectPostSlot() {
        try {
            const p = JSON.parse(GM_getValue(BOT_WEBHOOK_POSTING_KEY, 'null'));
            if (p && p.tabId === TAB_ID) GM_deleteValue(BOT_WEBHOOK_POSTING_KEY);
        } catch (_) { /* */ }
    }

    function discordWebhookOk(r) {
        return !!(r && r.status >= 200 && r.status < 300);
    }

    /** Discord: Nachricht weg oder ungültige Message-ID → neu posten. */
    function discordWebhookMessageGone(r) {
        if (!r) return false;
        if (r.status === 404) return true;
        try {
            const j = JSON.parse(r.responseText || '{}');
            return j.code === 10008 || j.code === 50035;
        } catch (_) { return false; }
    }

    function botProtectHubEntrySignature(entry) {
        if (!entry) return '';
        return [
            entry.world, entry.playerId, entry.playerName, entry.visible,
            entry.detectedAt || entry.since, entry.until, entry.source
        ].join('|');
    }

    /** Stabiler Hub-Zustand für Discord (nur Account-Liste, kein Zeitstempel). */
    function botProtectHubSnapshot(hub) {
        const keys = Object.keys(hub.accounts || {}).sort();
        return keys.map(k => k + ':' + botProtectHubEntrySignature(hub.accounts[k])).join(';');
    }

    function botProtectWebhookFingerprint() {
        const wh = parseDiscordWebhook(getWebhookUrl('bot'));
        return wh ? String(wh.id) : '';
    }

    function loadBotProtectWebhookState() {
        const hub = loadBotProtectHub();
        let st = {};
        try { st = JSON.parse(GM_getValue(BOT_WEBHOOK_STATE_KEY, '{}')) || {}; } catch (_) { st = {}; }
        const fp = botProtectWebhookFingerprint();
        let msgId = String(st.msgId || hub.discordMsgId || '');
        let pingMsgId = String(st.pingMsgId || '');
        if (st.webhookId && fp && st.webhookId !== fp) {
            msgId = '';
            pingMsgId = '';
        }
        return {
            msgId: msgId,
            pushedSnap: String(st.pushedSnap || ''),
            webhookId: fp || String(st.webhookId || ''),
            pingMsgId: pingMsgId
        };
    }

    function saveBotProtectWebhookState(msgId, pushedSnap, pingMsgId) {
        const fp = botProtectWebhookFingerprint();
        const prev = loadBotProtectWebhookState();
        const id = msgId != null ? String(msgId || '') : prev.msgId;
        const snap = pushedSnap != null ? String(pushedSnap) : prev.pushedSnap;
        const ping = pingMsgId !== undefined ? String(pingMsgId || '') : (prev.pingMsgId || '');
        GM_setValue(BOT_WEBHOOK_STATE_KEY, JSON.stringify({
            msgId: id,
            pushedSnap: snap,
            pingMsgId: ping,
            webhookId: fp,
            ts: Date.now()
        }));
        const hub = loadBotProtectHub();
        hub.discordMsgId = id;
        saveBotProtectHub(hub, true);
    }

    /** Nach manuellem Löschen in Discord: gespeicherte Message-ID vergessen, neue Nachricht anlegen. */
    function clearBotProtectDiscordContainerState(clearPushedSnap) {
        const st = loadBotProtectWebhookState();
        saveBotProtectWebhookState('', clearPushedSnap ? '' : st.pushedSnap);
        try { GM_deleteValue(BOT_WEBHOOK_POST_GUARD_KEY); } catch (_) { /* */ }
        try {
            const p = JSON.parse(GM_getValue(BOT_WEBHOOK_POSTING_KEY, 'null'));
            if (!p || p.tabId === TAB_ID || (Date.now() - (p.ts || 0)) > 45000) {
                GM_deleteValue(BOT_WEBHOOK_POSTING_KEY);
            }
        } catch (_) {
            GM_deleteValue(BOT_WEBHOOK_POSTING_KEY);
        }
        try {
            const lock = JSON.parse(GM_getValue(BOT_WEBHOOK_LOCK_KEY, 'null'));
            if (lock && lock.tabId === TAB_ID) GM_deleteValue(BOT_WEBHOOK_LOCK_KEY);
        } catch (_) { /* */ }
        botProtectWebhookInFlight = false;
        if (botProtectWebhookTimer) {
            clearTimeout(botProtectWebhookTimer);
            botProtectWebhookTimer = null;
        }
    }

    function republishBotProtectDiscordContainer() {
        if (!isWebhookBotEnabled()) {
            panelSettingErr('Botschutz-Webhook aktivieren und URL speichern.');
            return;
        }
        saveWebhookSettingsFromDom();
        clearBotProtectDiscordContainerState(true);
        hubLog('Botschutz-Discord: Container zurückgesetzt – neue Live-Nachricht wird angelegt…');
        scheduleBotProtectWebhookFlush();
        flushBotProtectWebhookContainer(true);
    }

    function resolveBotProtectContainerMsgId() {
        return loadBotProtectWebhookState().msgId || '';
    }

    function syncBotProtectWebhookStateFromHub() {
        const hub = loadBotProtectHub();
        const st = loadBotProtectWebhookState();
        if (!st.msgId && hub.discordMsgId) saveBotProtectWebhookState(hub.discordMsgId, st.pushedSnap);
    }

    function bootMigrateBotProtectDiscordState() {
        try {
            if (!String(GM_getValue(HUB_BOT_PROTECT_KEY, '') || '').trim()) {
                const leg = String(GM_getValue('tkk.lite.botProtectHub', '') || '').trim();
                if (leg) GM_setValue(HUB_BOT_PROTECT_KEY, leg);
            }
            const hub = loadBotProtectHub();
            Object.keys(hub.accounts || {}).forEach(k => {
                const acc = hub.accounts[k];
                if (!acc) return;
                saveBotProtectAccountMeta(acc.world, acc.playerId, acc);
            });
            syncBotProtectWebhookStateFromHub();
        } catch (_) { /* */ }
    }

    function markBotProtectPostGuard() {
        GM_setValue(BOT_WEBHOOK_POST_GUARD_KEY, String(Date.now() + 300000));
    }

    function isBotProtectPostGuardActive() {
        const until = parseInt(GM_getValue(BOT_WEBHOOK_POST_GUARD_KEY, '0'), 10) || 0;
        return until > Date.now();
    }

    /** Pro Account-Event (detected/solved), nicht pro Snapshot-String. */
    function claimBotProtectWebhookEvent(event, accountKey) {
        const token = String(event) + '|' + String(accountKey || '_');
        const now = Date.now();
        let m = {};
        try { m = JSON.parse(GM_getValue(BOT_WEBHOOK_DEDUP_KEY, '{}')) || {}; } catch (_) { m = {}; }
        Object.keys(m).forEach(k => { if (now - (m[k] || 0) > 600000) delete m[k]; });
        if (m[token] && (now - m[token]) < 300000) return false;
        m[token] = now;
        GM_setValue(BOT_WEBHOOK_DEDUP_KEY, JSON.stringify(m));
        return true;
    }

    function stashBotProtectWebhookPendingEvent(event, accountKey) {
        if (event !== 'detected' || !accountKey) return;
        const hub = loadBotProtectHub();
        const acc = hub.accounts[accountKey];
        if (!acc) return;
        GM_setValue(BOT_WEBHOOK_PENDING_EVENT_KEY, JSON.stringify({
            event: 'detected',
            accountKey: accountKey,
            playerName: acc.playerName || '',
            world: acc.world || '',
            ts: Date.now()
        }));
    }

    function takeBotProtectWebhookPendingEvent() {
        try {
            const raw = JSON.parse(GM_getValue(BOT_WEBHOOK_PENDING_EVENT_KEY, 'null'));
            GM_deleteValue(BOT_WEBHOOK_PENDING_EVENT_KEY);
            if (!raw || raw.event !== 'detected' || Date.now() - (raw.ts || 0) > 120000) return null;
            return raw;
        } catch (_) {
            GM_deleteValue(BOT_WEBHOOK_PENDING_EVENT_KEY);
            return null;
        }
    }

    function saveBotProtectPingMsgId(pingMsgId) {
        const st = loadBotProtectWebhookState();
        saveBotProtectWebhookState(st.msgId, st.pushedSnap, pingMsgId);
    }

    function deleteBotProtectPingMessage(msgId, onDone) {
        if (!msgId) {
            if (onDone) onDone(true);
            return;
        }
        discordWebhookRequest('bot', 'DELETE', '/messages/' + msgId, null, (err, r) => {
            if (!err && (discordWebhookOk(r) || discordWebhookMessageGone(r))) {
                if (onDone) onDone(true);
                return;
            }
            if (onDone) onDone(false);
        });
    }

    /** @everyone nur bei neu erkanntem Botschutz; vorherigen Ping löschen (nur eine Ping-Nachricht). */
    function postBotProtectEventPing(pending, hub) {
        if (!pending || pending.event !== 'detected' || !isWebhookBotPingEveryoneEnabled()) return;
        const body = {
            content: '@everyone',
            allowed_mentions: { parse: ['everyone'] }
        };
        const oldPingId = loadBotProtectWebhookState().pingMsgId || '';
        const sendNew = () => {
            discordWebhookRequest('bot', 'POST', '?wait=true', body, (err, r) => {
                if (err || !discordWebhookOk(r)) {
                    hubLog('Botschutz @everyone fehlgeschlagen' + (r && r.status ? ' (' + r.status + ')' : ''));
                    return;
                }
                let newId = '';
                try {
                    const raw = r.responseText;
                    if (raw && String(raw).trim()) {
                        const j = JSON.parse(raw);
                        if (j && j.id) newId = String(j.id);
                    }
                } catch (_) { /* */ }
                if (newId) saveBotProtectPingMsgId(newId);
                hubLog('Botschutz @everyone → erkannt' + (oldPingId ? ' (alter Ping ersetzt)' : ''));
            });
        };
        if (oldPingId) {
            deleteBotProtectPingMessage(oldPingId, () => sendNew());
        } else {
            sendNew();
        }
    }

    /** Minen-Ausgleich fertig → Botschutz-Webhook, ersetzt vorherigen Ping. */
    function postMineRestartReadyPing(playerName, villageName) {
        if (!isWebhookBotEnabled()) return;
        const line = 'Dorf **' + (villageName || gd.village.name) + '** von Spieler **' +
            (playerName || gd.player.name) + '** fertig zum Neustart';
        const body = {
            content: line + '\n@everyone',
            allowed_mentions: { parse: ['everyone'] }
        };
        const oldPingId = loadBotProtectWebhookState().pingMsgId || '';
        const sendNew = () => {
            discordWebhookRequest('bot', 'POST', '?wait=true', body, (err, r) => {
                if (err || !discordWebhookOk(r)) {
                    hubLog('Neustart-Ping fehlgeschlagen' + (r && r.status ? ' (' + r.status + ')' : ''));
                    return;
                }
                let newId = '';
                try {
                    const raw = r.responseText;
                    if (raw && String(raw).trim()) {
                        const j = JSON.parse(raw);
                        if (j && j.id) newId = String(j.id);
                    }
                } catch (_) { /* */ }
                if (newId) saveBotProtectPingMsgId(newId);
                hubLog('Neustart-Ping → ' + (villageName || gd.village.name));
            });
        };
        if (oldPingId) deleteBotProtectPingMessage(oldPingId, () => sendNew());
        else sendNew();
    }

    /** Nur bei neu erkanntem Botschutz oder Auflösung – eine Discord-Nachricht per PATCH. */
    function requestBotProtectWebhookSync(event, accountKey) {
        if (!isWebhookBotEnabled()) return;
        if (event !== 'detected' && event !== 'solved') return;
        syncBotProtectWebhookStateFromHub();
        const hub = loadBotProtectHub();
        const snap = botProtectHubSnapshot(hub);
        const st = loadBotProtectWebhookState();
        if (snap === st.pushedSnap) return;
        if (!claimBotProtectWebhookEvent(event, accountKey || snap)) return;
        stashBotProtectWebhookPendingEvent(event, accountKey);
        scheduleBotProtectWebhookFlush();
    }

    function botProtectAccountKey(worldId, playerId) {
        return String(worldId || world) + ':' + String(playerId || gd.player.id);
    }

    function botProtectPauseKeysForAccount(worldId, playerId) {
        const w = String(worldId || '');
        const p = String(playerId || '');
        return {
            until: 'fmh.fetch.botPausedUntil.' + w + '.' + p,
            remote: 'fmh.fetch.botRemotePause.' + w + '.' + p
        };
    }

    function botProtectMetaKey(worldId, playerId) {
        return BOT_PROTECT_META_PREFIX + String(worldId) + '.' + String(playerId);
    }

    function saveBotProtectAccountMeta(worldId, playerId, meta) {
        const name = String(meta && meta.playerName || '').trim();
        if (!name) return;
        GM_setValue(botProtectMetaKey(worldId, playerId), JSON.stringify({
            playerName: name,
            villageName: String(meta && meta.villageName || '').trim(),
            coord: String(meta && meta.coord || '').trim(),
            ts: Date.now()
        }));
    }

    function loadBotProtectAccountMeta(worldId, playerId) {
        try {
            return JSON.parse(GM_getValue(botProtectMetaKey(worldId, playerId), 'null')) || null;
        } catch (_) {
            return null;
        }
    }

    function clearBotProtectAccountMeta(worldId, playerId) {
        try { GM_deleteValue(botProtectMetaKey(worldId, playerId)); } catch (_) { /* */ }
    }

    function registryMetaForBotAccount(worldId, playerId) {
        const tabs = readRegistry(true).filter(t =>
            String(t.world) === String(worldId) && String(t.playerId) === String(playerId));
        if (!tabs.length) return null;
        tabs.sort((a, b) => (b.ts || 0) - (a.ts || 0));
        return tabs[0];
    }

    function scanRegistryPlayerName(worldId, playerId) {
        let name = '';
        try {
            (GM_listValues() || []).forEach(k => {
                if (name || k.indexOf(HUB_TAB_PREFIX) !== 0) return;
                try {
                    const t = JSON.parse(GM_getValue(k, 'null'));
                    if (t && String(t.world) === String(worldId) &&
                        String(t.playerId) === String(playerId) && t.playerName) {
                        name = String(t.playerName).trim();
                    }
                } catch (_) { /* */ }
            });
        } catch (_) { /* */ }
        return name;
    }

    function resolveBotProtectPlayerName(worldId, playerId, hints) {
        const h = hints || {};
        const candidates = [
            h.playerName,
            h.prevName,
            (loadBotProtectAccountMeta(worldId, playerId) || {}).playerName,
            (registryMetaForBotAccount(worldId, playerId) || {}).playerName,
            scanRegistryPlayerName(worldId, playerId),
            (String(worldId) === String(world) && String(playerId) === String(gd.player.id) ? gd.player.name : '')
        ];
        for (let i = 0; i < candidates.length; i++) {
            const n = String(candidates[i] || '').trim();
            if (n && n !== '?') return n;
        }
        return '';
    }

    function formatBotProtectPlayerLabel(acc) {
        const name = resolveBotProtectPlayerName(acc && acc.world, acc && acc.playerId, {
            playerName: acc && acc.playerName,
            prevName: acc && acc.playerName
        });
        if (name) return name;
        const pid = acc && acc.playerId;
        if (pid != null && String(pid) !== '') return 'Spieler-ID ' + pid;
        return 'Unbekannter Account';
    }

    function registrySaysBotPauseCleared(worldId, playerId) {
        const reg = registryMetaForBotAccount(worldId, playerId);
        if (!reg) return false;
        return !reg.botPaused && (parseInt(reg.botUntil, 10) || 0) <= Date.now();
    }

    function cleanupStaleBotPauseKeys(worldId, playerId) {
        if (!registrySaysBotPauseCleared(worldId, playerId)) return false;
        const pk = botProtectPauseKeysForAccount(worldId, playerId);
        GM_setValue(pk.until, '0');
        GM_setValue(pk.remote, '0');
        clearBotProtectAccountMeta(worldId, playerId);
        return true;
    }

    /** Wahrheit aus GM-Keys + Zentrale-Registry: hängt dieser Account noch im Botschutz? */
    function isAccountBotProtectionActive(worldId, playerId) {
        if (registrySaysBotPauseCleared(worldId, playerId)) {
            cleanupStaleBotPauseKeys(worldId, playerId);
            return false;
        }
        const pk = botProtectPauseKeysForAccount(worldId, playerId);
        const until = parseInt(GM_getValue(pk.until, '0'), 10) || 0;
        if (until > Date.now()) return true;
        if (GM_getValue(pk.remote, '0') === '1') return true;
        return readRegistry(true).some(t =>
            String(t.world) === String(worldId) &&
            String(t.playerId) === String(playerId) &&
            t.botPaused &&
            (parseInt(t.botUntil, 10) || 0) > Date.now());
    }

    /** Alle Accounts mit aktivem Botschutz aus Speicher (nicht nur Hub-Events). */
    function collectActiveBotProtectAccountsFromStorage() {
        const active = {};
        const mark = (worldId, playerId, meta) => {
            const key = botProtectAccountKey(worldId, playerId);
            const until = parseInt(meta.until, 10) || 0;
            const prev = active[key];
            if (!prev || until > (prev.until || 0)) {
                active[key] = Object.assign({}, meta, {
                    world: String(worldId),
                    playerId: String(playerId),
                    until: until
                });
            }
        };

        readRegistry(true).forEach(t => {
            if (!t || !t.world || t.playerId == null) return;
            const until = parseInt(t.botUntil, 10) || 0;
            if (t.botPaused && until > Date.now()) {
                mark(t.world, t.playerId, {
                    playerName: t.playerName,
                    villageId: t.villageId,
                    villageName: t.villageName,
                    coord: t.coord,
                    until: until,
                    source: 'registry',
                    visible: false
                });
            }
        });

        try {
            (GM_listValues() || []).forEach(k => {
                let m = String(k).match(/^fmh\.fetch\.botPausedUntil\.([^.]+)\.(\d+)$/);
                if (m) {
                    const until = parseInt(GM_getValue(k, '0'), 10) || 0;
                    if (until > Date.now()) {
                        if (cleanupStaleBotPauseKeys(m[1], m[2])) return;
                        mark(m[1], m[2], { until: until, source: 'gm-until', visible: false });
                    }
                    return;
                }
                m = String(k).match(/^fmh\.fetch\.botRemotePause\.([^.]+)\.(\d+)$/);
                if (m && GM_getValue(k, '0') === '1') {
                    if (cleanupStaleBotPauseKeys(m[1], m[2])) return;
                    const pk = botProtectPauseKeysForAccount(m[1], m[2]);
                    const until = parseInt(GM_getValue(pk.until, '0'), 10) || 0;
                    mark(m[1], m[2], {
                        until: until > Date.now() ? until : Date.now() + 60000,
                        source: 'gm-remote',
                        visible: false
                    });
                }
            });
        } catch (_) { /* */ }

        Object.keys(active).forEach(key => {
            const acc = active[key];
            const reg = registryMetaForBotAccount(acc.world, acc.playerId);
            if (reg) {
                if (!acc.villageId) acc.villageId = reg.villageId;
                if (!acc.villageName) acc.villageName = reg.villageName;
                if (!acc.coord) acc.coord = reg.coord;
            }
            acc.playerName = resolveBotProtectPlayerName(acc.world, acc.playerId, {
                playerName: acc.playerName,
                prevName: (loadBotProtectHub().accounts[key] || {}).playerName
            });
            if (acc.playerName) saveBotProtectAccountMeta(acc.world, acc.playerId, acc);
        });
        return active;
    }

    /** Hub-Liste aus Speicher rekonstruieren – behebt verwaiste Einträge nach schnellem Mehrfach-Clear. */
    function reconcileBotProtectHubAccounts(force) {
        if (!isWebhookBotEnabled()) return false;
        const now = Date.now();
        if (!force && (now - botProtectHubReconcileAt) < BOT_PROTECT_HUB_RECONCILE_MIN_MS) {
            syncBotProtectWebhookIfDrifted();
            return false;
        }
        botProtectHubReconcileAt = now;

        const hub = loadBotProtectHub();
        const active = collectActiveBotProtectAccountsFromStorage();
        const prevKeys = Object.keys(hub.accounts || {});
        const nextKeys = Object.keys(active);
        let changed = false;

        prevKeys.forEach(k => {
            if (!active[k]) {
                delete hub.accounts[k];
                changed = true;
            }
        });

        nextKeys.forEach(k => {
            const src = active[k];
            const prev = hub.accounts[k];
            const detectedAt = (prev && (prev.detectedAt || prev.since)) ||
                (src.until > now ? src.until - BOT_COOLDOWN_MS : now);
            const playerName = resolveBotProtectPlayerName(src.world, src.playerId, {
                playerName: src.playerName,
                prevName: prev && prev.playerName
            });
            const entry = {
                world: src.world,
                playerId: src.playerId,
                playerName: playerName,
                villageId: src.villageId || (prev && prev.villageId) || '',
                villageName: src.villageName || (prev && prev.villageName) || '',
                coord: src.coord || (prev && prev.coord) || '',
                source: src.source || (prev && prev.source) || 'reconcile',
                visible: !!(prev && prev.visible),
                detectedAt: detectedAt,
                since: detectedAt,
                until: src.until || (prev && prev.until) || 0,
                updatedAt: now
            };
            if (!prev || botProtectHubEntrySignature(prev) !== botProtectHubEntrySignature(entry)) {
                hub.accounts[k] = entry;
                changed = true;
            }
        });

        if (changed) saveBotProtectHub(hub);
        syncBotProtectWebhookIfDrifted();
        return changed;
    }

    function syncBotProtectWebhookIfDrifted() {
        if (!isWebhookBotEnabled()) return;
        syncBotProtectWebhookStateFromHub();
        const snap = botProtectHubSnapshot(loadBotProtectHub());
        const st = loadBotProtectWebhookState();
        if (snap !== st.pushedSnap) scheduleBotProtectWebhookFlush(true);
    }

    function loadBotProtectHub() {
        try {
            const raw = JSON.parse(GM_getValue(HUB_BOT_PROTECT_KEY, '{}')) || {};
            return {
                accounts: raw.accounts && typeof raw.accounts === 'object' ? raw.accounts : {},
                discordMsgId: raw.discordMsgId ? String(raw.discordMsgId) : '',
                updatedAt: raw.updatedAt || 0
            };
        } catch (_) {
            return { accounts: {}, discordMsgId: '', updatedAt: 0 };
        }
    }

    function saveBotProtectHub(hub, silentListener) {
        if (silentListener) window.__fmhBotHubSaveSilent = Date.now();
        GM_setValue(HUB_BOT_PROTECT_KEY, JSON.stringify({
            accounts: hub.accounts || {},
            discordMsgId: hub.discordMsgId || '',
            updatedAt: Date.now()
        }));
    }

    function upsertBotProtectHubAccount(meta) {
        const id = botProtectAccountKey();
        const hub = loadBotProtectHub();
        const prev = hub.accounts[id];
        const detectedAt = (prev && prev.detectedAt) || (prev && prev.since) || Date.now();
        hub.accounts[id] = {
            world: world,
            playerId: gd.player.id,
            playerName: gd.player.name,
            villageId: villageId,
            villageName: gd.village.name,
            coord: gd.village.coord || '',
            source: (meta && meta.source) || (prev && prev.source) || '?',
            visible: !!(meta && meta.visible),
            detectedAt: detectedAt,
            since: detectedAt,
            until: (meta && meta.until) || (prev && prev.until) || 0,
            updatedAt: Date.now()
        };
        saveBotProtectAccountMeta(world, gd.player.id, hub.accounts[id]);
        saveBotProtectHub(hub);
        if (!prev) requestBotProtectWebhookSync('detected', id);
    }

    function removeBotProtectHubAccount(worldId, playerId) {
        const id = botProtectAccountKey(worldId, playerId);
        let removed = false;
        for (let attempt = 0; attempt < 3; attempt++) {
            const hub = loadBotProtectHub();
            if (!hub.accounts[id]) break;
            delete hub.accounts[id];
            saveBotProtectHub(hub);
            if (!loadBotProtectHub().accounts[id]) {
                removed = true;
                break;
            }
        }
        if (!removed && !loadBotProtectHub().accounts[id]) removed = true;
        clearBotProtectAccountMeta(worldId || world, playerId || gd.player.id);
        if (removed) requestBotProtectWebhookSync('solved', id);
        else reconcileBotProtectHubAccounts(true);
    }

    /** Zeitstempel für Discord: HH:MM:SS · TT.MM.JJJJ */
    function formatBotProtectDateTime(ms) {
        if (!ms) return '—';
        const d = new Date(ms);
        if (isNaN(d.getTime())) return '—';
        const pad = n => String(n).padStart(2, '0');
        return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) +
            ' · ' + pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
    }

    function buildBotProtectContainerText(hub) {
        const now = Date.now();
        const list = Object.keys(hub.accounts || {}).map(k => hub.accounts[k]).filter(Boolean)
            .sort((a, b) => (a.detectedAt || a.since || 0) - (b.detectedAt || b.since || 0));
        if (!list.length) {
            return '✅ **Keine Accounts im Botschutz**\n\n_Aktualisiert: `' + formatBotProtectDateTime(now) + '`_';
        }
        let text = '🛡️ **' + list.length + ' Account' + (list.length === 1 ? '' : 's') + ' im Botschutz**\n\n';
        list.forEach((a, idx) => {
            if (idx > 0) text += '\n';
            const detected = a.detectedAt || a.since;
            text += '**' + formatBotProtectPlayerLabel(a) + '**\n';
            text += 'Welt · `' + (a.world || '?') + '`\n';
            text += 'Botschutz seit · `' + formatBotProtectDateTime(detected) + '`';
        });
        text += '\n\n_Aktualisiert: `' + formatBotProtectDateTime(now) + '`_';
        return text.trim();
    }

    function buildBotProtectDiscordBody(hub) {
        const count = Object.keys(hub.accounts || {}).length;
        return {
            username: 'fotzenmaryhoe-Fetchbot',
            embeds: [{
                title: '🛡️ Botschutz – Live-Übersicht',
                description: buildBotProtectContainerText(hub),
                color: count ? 15105570 : 3066993
            }]
        };
    }

    function parseDiscordWebhook(url) {
        const m = String(url || '').match(/discord\.com\/api\/webhooks\/(\d+)\/([^/?#]+)/i);
        return m ? { id: m[1], token: m[2] } : null;
    }

    function migrateWebhookUrls() {
        if (webhookUrlsMigrated) return;
        webhookUrlsMigrated = true;
        const leg = String(GM_getValue(WEBHOOK_URL_LEGACY, '') || '').trim();
        if (!leg) return;
        ['bot', 'mail', 'inc'].forEach(ch => {
            const k = { bot: WEBHOOK_URL_BOT, mail: WEBHOOK_URL_MAIL, inc: WEBHOOK_URL_INC }[ch];
            if (!String(GM_getValue(k, '') || '').trim()) GM_setValue(k, leg);
        });
    }

    function getWebhookUrl(channel) {
        migrateWebhookUrls();
        const k = {
            bot: WEBHOOK_URL_BOT,
            mail: WEBHOOK_URL_MAIL,
            inc: WEBHOOK_URL_INC,
            export: WEBHOOK_URL_EXPORT
        }[channel] || WEBHOOK_URL_INC;
        let url = String(GM_getValue(k, '') || '').trim();
        if (channel === 'export' && !url) url = String(GM_getValue(WEBHOOK_URL_BOT, '') || '').trim();
        return url;
    }

    function setWebhookUrl(channel, url) {
        const k = {
            bot: WEBHOOK_URL_BOT,
            mail: WEBHOOK_URL_MAIL,
            inc: WEBHOOK_URL_INC,
            export: WEBHOOK_URL_EXPORT
        }[channel];
        if (k) GM_setValue(k, String(url || '').trim());
    }

    function isWebhookEnabled(channel) {
        const enKey = {
            bot: WEBHOOK_EN_BOT,
            mail: WEBHOOK_EN_MAIL,
            inc: WEBHOOK_EN_INC,
            export: WEBHOOK_EN_EXPORT
        }[channel];
        if (enKey && GM_getValue(enKey, '1') === '0') return false;
        return !!getWebhookUrl(channel);
    }

    function setWebhookEnabled(channel, on) {
        const enKey = {
            bot: WEBHOOK_EN_BOT,
            mail: WEBHOOK_EN_MAIL,
            inc: WEBHOOK_EN_INC,
            export: WEBHOOK_EN_EXPORT
        }[channel];
        if (enKey) GM_setValue(enKey, on ? '1' : '0');
    }

    function isWebhookExportEnabled() {
        return isWebhookEnabled('export');
    }

    function splitTextForDiscord(text, maxLen) {
        const max = maxLen || 1900;
        const lines = String(text || '').split('\n');
        const chunks = [];
        let buf = '';
        lines.forEach(line => {
            const piece = (buf ? buf + '\n' : '') + line;
            if (piece.length > max) {
                if (buf) { chunks.push(buf); buf = ''; }
                if (line.length > max) {
                    for (let i = 0; i < line.length; i += max) chunks.push(line.slice(i, i + max));
                } else buf = line;
            } else buf = piece;
        });
        if (buf) chunks.push(buf);
        return chunks.length ? chunks : [''];
    }

    function postExportTextToDiscord(text, title, onDone) {
        if (!isWebhookExportEnabled()) {
            if (onDone) onDone(false);
            return;
        }
        const chunks = splitTextForDiscord(text, 1900);
        let i = 0;
        const sendNext = () => {
            if (i >= chunks.length) {
                if (onDone) onDone(true);
                return;
            }
            const head = i === 0 && title ? '**' + title + '**\n' : '';
            discordWebhookRequest('export', 'POST', '', {
                content: head + chunks[i],
                username: 'fotzenmaryhoe-Fetchbot'
            }, (err, r) => {
                if (err || !discordWebhookOk(r)) {
                    if (onDone) onDone(false);
                    return;
                }
                i++;
                setTimeout(sendNext, 450);
            });
        };
        sendNext();
    }

    function isWebhookBotEnabled() { return isWebhookEnabled('bot'); }

    function isWebhookBotPingEveryoneEnabled() {
        return isWebhookBotEnabled() && GM_getValue(WEBHOOK_BOT_PING_EVERYONE, '0') === '1';
    }

    function setWebhookBotPingEveryoneEnabled(on) {
        GM_setValue(WEBHOOK_BOT_PING_EVERYONE, on ? '1' : '0');
    }
    function isWebhookMailEnabled() { return isWebhookEnabled('mail'); }
    function isWebhookIncEnabled() { return isWebhookEnabled('inc'); }

    function syncWebhookBotRepostToggleButton() {
        const btn = document.getElementById('fmh-lite-webhook-bot-repost');
        if (!btn) return;
        btn.style.display = 'none';
    }

    function discordWebhookRequest(channel, method, pathSuffix, payload, onDone) {
        const url = getWebhookUrl(channel);
        const wh = parseDiscordWebhook(url);
        if (!wh || !/^https:\/\//i.test(url) || isGameHost(url)) {
            if (onDone) onDone(new Error('Webhook ungültig'));
            return;
        }
        const target = 'https://discord.com/api/webhooks/' + wh.id + '/' + wh.token + (pathSuffix || '');
        try {
            GM_xmlhttpRequest({
                method: method,
                url: target,
                anonymous: true,
                headers: { 'Content-Type': 'application/json' },
                data: payload != null ? JSON.stringify(payload) : undefined,
                onload: r => {
                    if (onDone) onDone(null, r);
                },
                onerror: e => {
                    if (onDone) onDone(e || new Error('Webhook-Fehler'));
                }
            });
        } catch (e) {
            if (onDone) onDone(e);
        }
    }

    function postBotProtectWebhookMessage(body, onId, onFail) {
        markBotProtectPostGuard();
        discordWebhookRequest('bot', 'POST', '?wait=true', body, (err, r) => {
            const pollForForeignId = (n) => {
                if (n > 12) {
                    onFail();
                    return;
                }
                syncBotProtectWebhookStateFromHub();
                const id = resolveBotProtectContainerMsgId();
                if (id) {
                    onId(id);
                    return;
                }
                setTimeout(() => pollForForeignId(n + 1), 500);
            };
            if (!err && r && r.status >= 200 && r.status < 300) {
                let id = '';
                try {
                    const raw = r.responseText;
                    if (raw && String(raw).trim()) {
                        const j = JSON.parse(raw);
                        if (j && j.id) id = String(j.id);
                    }
                } catch (_) { /* */ }
                if (id) onId(id);
                else pollForForeignId(0);
                return;
            }
            onFail();
        });
    }

    function freshBotProtectWebhookPayload() {
        syncBotProtectWebhookStateFromHub();
        const hub = loadBotProtectHub();
        return {
            hub: hub,
            snap: botProtectHubSnapshot(hub),
            body: buildBotProtectDiscordBody(hub)
        };
    }

    function flushBotProtectWebhookContainer(force) {
        if (!isWebhookBotEnabled() || botProtectWebhookInFlight) return;
        if (!tryAcquireBotProtectWebhookLock()) {
            scheduleBotProtectWebhookFlush(true);
            return;
        }
        reconcileBotProtectHubAccounts(false);
        const initial = freshBotProtectWebhookPayload();
        const st = loadBotProtectWebhookState();
        if (!force && initial.snap === st.pushedSnap) {
            releaseBotProtectWebhookLock();
            return;
        }
        botProtectWebhookInFlight = true;

        const finish = (ok, finalMsgId, appliedSnap) => {
            botProtectWebhookInFlight = false;
            releaseBotProtectPostSlot();
            if (ok) {
                const snapNow = freshBotProtectWebhookPayload().snap;
                if (appliedSnap !== snapNow) {
                    saveBotProtectWebhookState(finalMsgId || resolveBotProtectContainerMsgId(), st.pushedSnap);
                    scheduleBotProtectWebhookFlush(true);
                } else {
                    saveBotProtectWebhookState(finalMsgId || resolveBotProtectContainerMsgId(), snapNow);
                    const pending = takeBotProtectWebhookPendingEvent();
                    if (pending) postBotProtectEventPing(pending, loadBotProtectHub());
                }
            }
            releaseBotProtectWebhookLock();
        };

        const patchMsg = (msgId, onDone) => {
            const tryPatch = (attempt) => {
                const live = freshBotProtectWebhookPayload();
                discordWebhookRequest('bot', 'PATCH', '/messages/' + msgId, live.body, (err, r) => {
                    if (!err && discordWebhookOk(r)) {
                        onDone(true, msgId, live.snap);
                        return;
                    }
                    if (!err && r && r.status === 429 && attempt < 6) {
                        setTimeout(() => tryPatch(attempt + 1), 1200 * (attempt + 1));
                        return;
                    }
                    if (!err && discordWebhookMessageGone(r)) {
                        saveBotProtectWebhookState('', st.pushedSnap);
                        onDone(false, '');
                        return;
                    }
                    console.warn('[FMH] Botschutz-Webhook PATCH:', r && r.status);
                    onDone(false, msgId);
                });
            };
            tryPatch(0);
        };

        const postOnce = (onDone) => {
            if (isBotProtectPostGuardActive()) {
                let n = 0;
                const waitId = () => {
                    syncBotProtectWebhookStateFromHub();
                    const id = resolveBotProtectContainerMsgId();
                    if (id) {
                        onDone(true, id);
                        return;
                    }
                    if (++n < 15) setTimeout(waitId, 400);
                    else onDone(false, '');
                };
                waitId();
                return;
            }
            const livePost = freshBotProtectWebhookPayload();
            postBotProtectWebhookMessage(livePost.body, (newId) => {
                if (newId) onDone(true, String(newId));
                else onDone(false, '');
            }, () => onDone(false, ''));
        };

        const run = (msgId) => {
            const liveId = resolveBotProtectContainerMsgId() || msgId;
            if (liveId) {
                patchMsg(liveId, (ok, id, appliedSnap) => {
                    const snapAtDone = appliedSnap || freshBotProtectWebhookPayload().snap;
                    if (ok) finish(true, id, snapAtDone);
                    else if (!id) {
                        if (tryClaimBotProtectPostSlot()) {
                            postOnce((ok2, id2) => finish(ok2, id2, freshBotProtectWebhookPayload().snap));
                        } else {
                            botProtectWebhookInFlight = false;
                            releaseBotProtectWebhookLock();
                            scheduleBotProtectWebhookFlush(true);
                        }
                    } else finish(false, id, snapAtDone);
                });
                return;
            }
            if (!tryClaimBotProtectPostSlot()) {
                botProtectWebhookInFlight = false;
                releaseBotProtectWebhookLock();
                scheduleBotProtectWebhookFlush(true);
                return;
            }
            postOnce((ok, id) => finish(ok, id, freshBotProtectWebhookPayload().snap));
        };

        run(st.msgId);
    }

    function scheduleBotProtectWebhookFlush(retry) {
        if (!isWebhookBotEnabled()) return;
        if (botProtectWebhookTimer) clearTimeout(botProtectWebhookTimer);
        const wait = retry ? 4000 : BOT_PROTECT_WEBHOOK_DELAY_MS;
        botProtectWebhookTimer = setTimeout(() => {
            botProtectWebhookTimer = null;
            flushBotProtectWebhookContainer();
        }, wait);
    }

    // True, wenn dieses Event bereits gemeldet wurde (verhindert Mehrfach-Pings über Tabs/Polls).
    function webhookAlreadySent(id) {
        let m = {};
        try { m = JSON.parse(GM_getValue(WEBHOOK_SENT_KEY, '{}')) || {}; } catch (_) { m = {}; }
        const now = Date.now();
        Object.keys(m).forEach(k => { if (m[k] < now - 86400000) delete m[k]; });
        const seen = !!m[id];
        if (!seen) m[id] = now;
        GM_setValue(WEBHOOK_SENT_KEY, JSON.stringify(m));
        return seen;
    }

    // Sicherheit: Webhook darf NIE auf eine Spiel-Domain zeigen (sonst würden über
    // den erweiterten Kanal evtl. spielbezogene Daten/Anfragen an den Spielserver
    // gehen). Nur echte externe Webhooks (z. B. Discord) sind erlaubt.
    function isGameHost(url) {
        return /(die-staemme\.de|tribalwars\.|guerrastribales\.es|innogames|staemme)/i.test(String(url || ''));
    }

    function postWebhook(payload, channel) {
        const url = getWebhookUrl(channel || 'inc');
        if (!url || typeof GM_xmlhttpRequest !== 'function') return;
        if (!/^https:\/\//i.test(url) || isGameHost(url)) {
            log('Webhook abgelehnt (nur externe https-URL, keine Spiel-Domain)', 'skip', 'hub');
            return;
        }
        try {
            GM_xmlhttpRequest({
                method: 'POST',
                url: url,
                // anonymous: sendet KEINE Cookies → keine Session/IP-Korrelation zum Spiel.
                anonymous: true,
                headers: { 'Content-Type': 'application/json' },
                data: JSON.stringify(payload)
            });
        } catch (_) { /* still */ }
    }

    // opts: { dedupId?, title, text?, color?, channel?: bot|mail|inc }
    function notifyWebhook(opts) {
        opts = opts || {};
        const channel = opts.channel || 'inc';
        if (!isWebhookEnabled(channel)) return;
        if (opts.dedupId && webhookAlreadySent(opts.dedupId)) return;
        const acct = gd.player.name + ' / ' + gd.village.name + ' (' + gd.village.coord + ', ' + world + ')';
        postWebhook({
            username: 'fotzenmaryhoe-Fetchbot',
            embeds: [{
                title: opts.title || 'Event',
                description: opts.text || '',
                color: opts.color || 3447003,
                footer: { text: acct },
                timestamp: new Date().toISOString()
            }]
        }, channel);
    }

    function saveWebhookSettingsFromDom() {
        setWebhookUrl('bot', (document.getElementById('fmh-lite-webhook-bot') || {}).value);
        setWebhookUrl('mail', (document.getElementById('fmh-lite-webhook-mail') || {}).value);
        setWebhookUrl('inc', (document.getElementById('fmh-lite-webhook-inc') || {}).value);
        setWebhookUrl('export', (document.getElementById('fmh-lite-webhook-export') || {}).value);
        setWebhookEnabled('bot', !!(document.getElementById('fmh-lite-webhook-bot-en') || {}).checked);
        setWebhookBotPingEveryoneEnabled(!!(document.getElementById('fmh-lite-webhook-bot-ping') || {}).checked);
        setWebhookEnabled('mail', !!(document.getElementById('fmh-lite-webhook-mail-en') || {}).checked);
        setWebhookEnabled('inc', !!(document.getElementById('fmh-lite-webhook-inc-en') || {}).checked);
        setWebhookEnabled('export', !!(document.getElementById('fmh-lite-webhook-export-en') || {}).checked);
        syncWebhookBackgroundJobs();
        syncWebhookBotRepostToggleButton();
        panelSettingOk('Webhook-Einstellungen gespeichert.');
    }

    function loadWebhookSettingsToDom() {
        migrateWebhookUrls();
        const map = [
            ['bot', 'fmh-lite-webhook-bot', 'fmh-lite-webhook-bot-en', WEBHOOK_EN_BOT],
            ['mail', 'fmh-lite-webhook-mail', 'fmh-lite-webhook-mail-en', WEBHOOK_EN_MAIL],
            ['inc', 'fmh-lite-webhook-inc', 'fmh-lite-webhook-inc-en', WEBHOOK_EN_INC],
            ['export', 'fmh-lite-webhook-export', 'fmh-lite-webhook-export-en', WEBHOOK_EN_EXPORT]
        ];
        map.forEach(([ch, inpId, chkId, enKey]) => {
            const inp = document.getElementById(inpId);
            const chk = document.getElementById(chkId);
            if (inp) inp.value = getWebhookUrl(ch);
            if (chk) chk.checked = GM_getValue(enKey, '1') !== '0';
        });
        syncWebhookBotRepostToggleButton();
        const pingChk = document.getElementById('fmh-lite-webhook-bot-ping');
        if (pingChk) pingChk.checked = GM_getValue(WEBHOOK_BOT_PING_EVERYONE, '0') === '1';
        updateSettingsBridgeStatusDom();
    }

    // ── Spielnachrichten (IGM) → Webhook weiterleiten ─────────────────────────

    // Nur lesen, ohne als gesendet zu markieren (für Vorab-Prüfung).
    function webhookSeen(id) {
        let m = {};
        try { m = JSON.parse(GM_getValue(WEBHOOK_SENT_KEY, '{}')) || {}; } catch (_) { m = {}; }
        return !!m[id];
    }

    function parseMailInbox(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const out = [];
        doc.querySelectorAll('a[href*="mode=view"][href*="view="]').forEach(a => {
            const m = (a.getAttribute('href') || '').match(/[?&]view=(\d+)/);
            if (!m) return;
            const row = a.closest('tr');
            const subjTd = a.closest('td');
            if (!row) return;
            const subject = (a.textContent || '').replace(/\s+/g, ' ').trim();
            const unread = !!(subjTd && subjTd.querySelector('img[src*="new_mail"]'));
            const senderTd = row.querySelector('td.nowrap');
            const sender = senderTd ? (senderTd.textContent || '').replace(/\s+/g, ' ').trim() : '';
            const tds = row.querySelectorAll('td');
            const date = tds.length ? (tds[tds.length - 1].textContent || '').replace(/\s+/g, ' ').trim() : '';
            out.push({ id: m[1], subject, sender, date, unread });
        });
        return out;
    }

    async function fetchMailInbox() {
        return fetchDocumentHtml(baseUrl + '?village=' + villageId + '&screen=mail&mode=in');
    }

    // Best-effort: Nachrichtentext aus der Ansichtsseite extrahieren.
    function parseMailBody(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const clean = s => (s || '').replace(/\s+/g, ' ').trim();
        let el = doc.querySelector('.mail-message, .mail_text, .message-body, td.message, div.text');
        if (el) return clean(el.textContent).slice(0, 1500);
        // Heuristik: längster Textblock im Inhalt ohne Navigation/Formulare.
        const scope = doc.querySelector('#content_value') || doc.body;
        let best = '';
        scope.querySelectorAll('td, div, p').forEach(n => {
            if (n.querySelector('table, form, input, textarea, select')) return;
            const t = clean(n.textContent);
            if (t.length > best.length) best = t;
        });
        return best.slice(0, 1500);
    }

    async function fetchMailBody(id) {
        return fetchDocumentHtml(baseUrl + '?village=' + villageId + '&screen=mail&mode=view&view=' + id);
    }

    async function processMail(verbose) {
        if (!isWebhookMailEnabled() || isBotProtectionBlocking()) return;
        if (!verbose && !canSecurityPoll()) return;
        let inbox;
        try { inbox = parseMailInbox(await fetchMailInbox()); }
        catch (e) { if (verbose) log('Nachrichten-Check Fehler: ' + e.message, 'fail', 'hub'); return; }
        // Dedup-ID enthält das Datum des letzten Beitrags: TW fasst Nachrichten mit
        // gleichem Betreff zu einem Thread (gleiche view-ID) zusammen. Erst durch das
        // Datum wird eine zweite/neue Antwort im selben Thread als neu erkannt.
        const tag = m => 'mail:' + world + ':' + gd.player.id + ':' + m.id + ':' + (m.date || '');
        // System-Absender (z. B. "Die Stämme-Team") nicht weiterleiten.
        const isSystem = s => /st(ä|ae)mme-?\s*team/i.test(s || '');
        const fresh = inbox.filter(m => m.unread && !isSystem(m.sender) && !webhookSeen(tag(m)));
        if (verbose) log('Nachrichten-Check: ' + inbox.length + ' im Posteingang, ' + fresh.length + ' neu', 'try', 'hub');
        for (const m of fresh) {
            let body = '';
            try { body = parseMailBody(await fetchMailBody(m.id)); } catch (_) { /* */ }
            notifyWebhook({
                channel: 'mail',
                dedupId: tag(m),
                title: '✉️ Neue Nachricht',
                text: 'Von: ' + (m.sender || '?') + '\n' +
                    'Betreff: ' + (m.subject || '(kein Betreff)') +
                    (m.date ? '\nDatum: ' + m.date : '') +
                    (body ? '\n\n' + body : ''),
                color: 3447003
            });
            hubLog('✉️ Nachricht weitergeleitet: ' + (m.subject || '') + ' (' + (m.sender || '') + ')');
            await sleep(1200 + Math.random() * 1500);
        }
    }

    // Beobachtet das Mail-Icon/den Badge im Spiel-Header. Das Spiel aktualisiert
    // diese live (per WebSocket), sodass neue Nachrichten ohne Reload erkannt werden.
    function watchMailIcon() {
        if (window.__fmhLiteMailObs) return;
        const icon = document.getElementById('new_mail');
        const badge = document.getElementById('menu_mail_count');
        const targets = [icon, badge].filter(Boolean);
        if (!targets.length) return;
        let deb = null;
        const trigger = () => {
            if (!canSecurityPoll()) return;
            if (deb) clearTimeout(deb);
            deb = setTimeout(() => {
                deb = null;
                if (canSecurityPoll()) processMail().catch(() => { /* */ });
            }, 1500);
        };
        const obs = new MutationObserver(() => {
            const iconNew = icon && /new_mail/i.test(icon.className) && !/faded/i.test(icon.className);
            const badgeNew = badge && /\d/.test(badge.textContent || '');
            if (iconNew || badgeNew) trigger();
        });
        targets.forEach(t => obs.observe(t, {
            attributes: true, attributeFilter: ['class'],
            childList: true, characterData: true, subtree: true
        }));
        window.__fmhLiteMailObs = obs;
    }

    function fieldDistance(a, b) {
        const pa = String(a).split('|'), pb = String(b).split('|');
        const ax = parseInt(pa[0], 10), ay = parseInt(pa[1], 10);
        const bx = parseInt(pb[0], 10), by = parseInt(pb[1], 10);
        if ([ax, ay, bx, by].some(isNaN)) return 0;
        return Math.sqrt(Math.pow(ax - bx, 2) + Math.pow(ay - by, 2));
    }

    // Koordinate aus Freitext erkennen (z. B. "558|449", "558 449", "558/449").
    function parseCoordStr(s) {
        const m = String(s || '').match(/(\d{1,3})\s*[|/x, ]\s*(\d{1,3})/);
        return m ? (m[1] + '|' + m[2]) : null;
    }
    // Referenz-Zielkoordinate für die Distanz-Sortierung (Standard: eigenes Dorf).
    function hubRefCoord() {
        const el = document.getElementById('fmh-lite-hub-coord');
        return (el && parseCoordStr(el.value)) || gd.village.coord;
    }

    function unitTravelSec(distance, baseSpeed, cfg) {
        return Math.round(distance * (60 * baseSpeed / cfg.speed / cfg.unitSpeed));
    }

    // Slowest-first: bestimmt den Einheitentyp, der zu Distanz + Restzeit passt (nur ATTACK_RENAME_UNITS).
    function identifyAttackUnit(distance, timeLeftSec, cfg) {
        const order = Object.keys(ATTACK_RENAME_UNITS)
            .sort((a, b) => ATTACK_RENAME_UNITS[b].speed - ATTACK_RENAME_UNITS[a].speed);
        let prev = order[0];
        for (const u of order) {
            if (unitTravelSec(distance, ATTACK_RENAME_UNITS[u].speed, cfg) < timeLeftSec) return prev;
            prev = u;
        }
        return order[order.length - 1];
    }

    function getOwnVillageCoords() {
        const coords = new Set();
        if (gd.village && gd.village.coord) coords.add(mapNormCoord(gd.village.coord));
        readRegistry().forEach(t => {
            if (t.world === world && String(t.playerId) === String(gd.player.id) && t.coord) {
                coords.add(mapNormCoord(t.coord));
            }
        });
        return coords;
    }

    function isOwnVillageCoord(coord) {
        if (!coord) return false;
        return getOwnVillageCoords().has(mapNormCoord(coord));
    }

    /** Eigene ausgehende Befehle (Herkunft = eigenes Dorf, Ziel fremd) – nie umbenennen. */
    function isOwnOutgoingEntry(entry) {
        if (!entry) return false;
        const o = entry.origin ? mapNormCoord(entry.origin) : '';
        const t = entry.target ? mapNormCoord(entry.target) : '';
        if (o && t && o === t) return true;
        if (o && isOwnVillageCoord(o) && (!t || !isOwnVillageCoord(t))) return true;
        if (entry.originPlayer && gd.player && gd.player.name &&
            String(entry.originPlayer).trim().toLowerCase() === String(gd.player.name).trim().toLowerCase()) {
            return true;
        }
        return false;
    }

    /** Nur fremde Angriffe auf eigene Dörfer – Basis für Hub, Webhook und Umbenennen. */
    function isVerifiedExternalIncoming(entry) {
        if (!entry || entry.ignored || entry.ownCommand || entry.isFarm) return false;
        if (entry.incomingExternal === false) return false;
        if (isOwnOutgoingEntry(entry)) return false;
        const targetNorm = mapNormCoord(entry.target);
        if (!targetNorm || !isOwnVillageCoord(targetNorm)) return false;
        const originNorm = entry.origin ? mapNormCoord(entry.origin) : '';
        if (originNorm && isOwnVillageCoord(originNorm)) return false;
        if (entry.originPlayer && gd.player && gd.player.name &&
            String(entry.originPlayer).trim().toLowerCase() === String(gd.player.name).trim().toLowerCase()) {
            return false;
        }
        return true;
    }

    function isFarmCommandPageHtml(html) {
        const s = String(html || '');
        return /command\/farm\.webp|command\/return_farm\.webp|Farmangriff/i.test(s);
    }

    function isOwnCommandPageHtml(html) {
        if (!html) return false;
        if (/Befehl existiert nicht|existiert nicht mehr|Kein Befehl|nicht gefunden/i.test(html)) return false;
        if (isFarmCommandPageHtml(html)) return true;
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const scope = doc.querySelector('#content_value') || doc;
        if (scope.querySelector('a[href*="info_command"][href*="type=own"]')) return true;
        if (/[?&]type=own(?:&|$)/i.test(html) && /Ankunft:/.test(scope.textContent || '')) return true;
        const det = parseCommandDetail(html);
        return !!det.isOwnCommand;
    }

    function incVerifyKey(cmdId, vid) {
        return String(cmdId) + '@' + String(vid || villageId);
    }

    /** type=own laden – wenn gültige Seite, ist es ein eigener Befehl (Farm/Ausgang), kein eingehender Angriff. */
    async function isOwnGameCommand(cmdId, defenderVillageId) {
        const vid = defenderVillageId || villageId;
        const ck = incVerifyKey(cmdId, vid) + ':own';
        const hit = ownCmdProbeMem[ck];
        if (hit && Date.now() - hit.ts < 3600000) return hit.own;
        const url = baseUrl + '?village=' + vid + '&screen=info_command&id=' + encodeURIComponent(cmdId) + '&type=own';
        let own = false;
        try {
            const html = await fetchDocumentHtml(url, 'security');
            own = isOwnCommandPageHtml(html);
        } catch (_) {
            own = false;
        }
        ownCmdProbeMem[ck] = { own: own, ts: Date.now() };
        return own;
    }

    function isFarmCommandRow(row) {
        if (!row) return false;
        if (row.querySelector('img[src*="command/farm"], img[src*="command/return_farm"]')) return true;
        const hint = row.querySelector('[data-icon-hint]');
        if (hint && /farm/i.test(hint.getAttribute('data-icon-hint') || '')) return true;
        return false;
    }

    function isOwnCommandLink(href) {
        return /[?&]type=own(?:&|$)/i.test(String(href || ''));
    }

    function isOutgoingCommandRow(row) {
        if (!row) return false;
        if (row.closest('#commands_outgoing, #commands_outgoings, #show_outgoing_units, .commands-container[data-type="outgoing"]')) return true;
        if (row.querySelector('.quickedit-out[data-id]')) return true;
        if (isFarmCommandRow(row)) return true;
        if (row.querySelector('img[src*="command/outgoing"], img[src*="command/return_attack"]')) return true;
        const a = row.querySelector('a[href*="info_command"]');
        if (a && isOwnCommandLink(a.getAttribute('href'))) return true;
        return false;
    }

    /** Alle eigenen Befehls-IDs aus HTML (Farm, ausgehend, type=own) – nie umbenennen. */
    function collectOwnCommandIds(html) {
        const ids = new Set();
        if (!html) return ids;
        const doc = new DOMParser().parseFromString(html, 'text/html');
        doc.querySelectorAll('a[href*="info_command"]').forEach(a => {
            const href = a.getAttribute('href') || '';
            if (!isOwnCommandLink(href)) return;
            const m = href.match(/[?&]id=(\d+)/);
            if (m) ids.add(String(m[1]));
        });
        doc.querySelectorAll('.quickedit-out[data-id]').forEach(el => {
            const id = el.getAttribute('data-id');
            if (id) ids.add(String(id));
        });
        doc.querySelectorAll('#commands_outgoings tr.command-row, #commands_outgoing tr.command-row, .commands-container[data-type="outgoing"] tr.command-row').forEach(row => {
            const qe = row.querySelector('.quickedit-out[data-id]');
            if (qe) ids.add(String(qe.getAttribute('data-id')));
            const a = row.querySelector('a[href*="info_command"]');
            if (a) {
                const m = (a.getAttribute('href') || '').match(/[?&]id=(\d+)/);
                if (m) ids.add(String(m[1]));
            }
        });
        return ids;
    }

    function filterExternalIncomingRows(rows, ownCmdIds) {
        return (rows || []).filter(r => {
            if (!r || !r.cmdId) return false;
            if (r.ownCommand || r.isFarm) return false;
            if (ownCmdIds && ownCmdIds.has(String(r.cmdId))) return false;
            return true;
        });
    }

    function collectOwnCommandIdsFromLiveDom() {
        const ids = new Set();
        if (typeof document === 'undefined') return ids;
        document.querySelectorAll(
            '#commands_outgoings tr.command-row, #commands_outgoing tr.command-row, ' +
            '.commands-container[data-type="outgoing"] tr.command-row'
        ).forEach(row => {
            if (!isOutgoingCommandRow(row)) return;
            const qe = row.querySelector('.quickedit-out[data-id]');
            if (qe) ids.add(String(qe.getAttribute('data-id')));
            const a = row.querySelector('a[href*="info_command"]');
            if (a) {
                const m = (a.getAttribute('href') || '').match(/[?&]id=(\d+)/);
                if (m) ids.add(String(m[1]));
            }
        });
        document.querySelectorAll(
            '#commands_outgoings .quickedit-out[data-id], #commands_outgoing .quickedit-out[data-id], ' +
            '.commands-container[data-type="outgoing"] .quickedit-out[data-id]'
        ).forEach(el => {
            const id = el.getAttribute('data-id');
            if (id) ids.add(String(id));
        });
        document.querySelectorAll(
            '#commands_outgoings a[href*="info_command"], #commands_outgoing a[href*="info_command"], ' +
            '.commands-container[data-type="outgoing"] a[href*="info_command"]'
        ).forEach(a => {
            if (!isOwnCommandLink(a.getAttribute('href'))) return;
            const m = (a.getAttribute('href') || '').match(/[?&]id=(\d+)/);
            if (m) ids.add(String(m[1]));
        });
        return ids;
    }

    function loadIncProcessed() {
        let obj = {};
        try { obj = JSON.parse(GM_getValue(keys.incProcessed, '{}')) || {}; } catch (_) { return {}; }
        const ownCoords = getOwnVillageCoords();
        Object.keys(obj).forEach(k => {
            const e = obj[k];
            if (!e || e.ignored) return;
            if (isOwnOutgoingEntry(e)) { delete obj[k]; return; }
            if (e.ownCommand || e.isFarm) { delete obj[k]; return; }
            if (e.incomingExternal === false) { delete obj[k]; return; }
            if (!isVerifiedExternalIncoming(e)) { delete obj[k]; return; }
            const o = e.origin ? mapNormCoord(e.origin) : '';
            const t = e.target ? mapNormCoord(e.target) : '';
            if (o && ownCoords.has(o) && (!t || o === t)) delete obj[k];
        });
        return obj;
    }
    function saveIncProcessed(obj) {
        const now = Date.now();
        // Alte Einträge entfernen – auch Ignorier-Marker (kein arrival) anhand ihres ts.
        Object.keys(obj).forEach(k => {
            const ref = obj[k].arrival || obj[k].ts || 0;
            if (ref < now - 3600000) delete obj[k];
        });
        GM_setValue(keys.incProcessed, JSON.stringify(obj));
        syncHubIncMap(obj);
    }

    let hubIncMapCache = null;
    let hubIncMapCacheAt = 0;

    function loadHubIncMap() {
        const now = Date.now();
        if (hubIncMapCache && now - hubIncMapCacheAt < 3000) return hubIncMapCache;
        let hub = {};
        try { hub = JSON.parse(GM_getValue(HUB_INC_MAP, '{}')) || {}; } catch (_) { hub = {}; }
        hubIncMapCache = hub;
        hubIncMapCacheAt = now;
        return hub;
    }

    function syncHubIncMap(store) {
        const hub = loadHubIncMap();
        const now = Date.now();
        Object.keys(store || {}).forEach(cmdId => {
            const e = store[cmdId];
            if (!e || e.ignored || !e.arrival || e.arrival < now - 120000 || !isVerifiedExternalIncoming(e)) {
                delete hub[cmdId];
                return;
            }
            hub[cmdId] = Object.assign({}, e, {
                cmdId,
                accountKey: ACCOUNT_KEY,
                world: world,
                playerId: gd.player.id,
                homeVillageId: villageId
            });
        });
        Object.keys(hub).forEach(cmdId => {
            const e = hub[cmdId];
            if (!e || !e.arrival || e.arrival < now - 60000) delete hub[cmdId];
        });
        const next = JSON.stringify(hub);
        try {
            if (GM_getValue(HUB_INC_MAP, '') === next) return;
        } catch (_) { /* */ }
        GM_setValue(HUB_INC_MAP, next);
        hubIncMapCache = hub;
        hubIncMapCacheAt = Date.now();
    }

    function mapNormCoord(c) {
        if (c == null || c === '') return '';
        const m = String(c).match(/(\d+)\D+(\d+)/);
        return m ? m[1] + '|' + m[2] : String(c);
    }

    /** Eingehende Angriffe für ein Dorf (browser-weit, nach Ankunftszeit sortiert). */
    function mapIncomingsForVillage(t) {
        if (!t) return [];
        const coord = mapNormCoord(t.coord || (t._x != null && t._y != null ? t._x + '|' + t._y : ''));
        if (!coord) return [];
        const ak = t.accountKey || (t.world + ':' + t.playerId);
        const now = Date.now();
        const hub = loadHubIncMap();
        return Object.keys(hub).map(id => hub[id]).filter(e =>
            e && isVerifiedExternalIncoming(e) && e.isAttack !== false && e.arrival && e.arrival > now &&
            mapNormCoord(e.target) === coord &&
            (e.accountKey === ak || (e.world === t.world && String(e.playerId) === String(t.playerId)))
        ).sort((a, b) => a.arrival - b.arrival);
    }

    function mapIncomingCount(t) {
        return (t.incomings || 0) > 0 ? (t.incomings || 0) : mapIncomingsForVillage(t).length;
    }

    function mapIncomingItemHtml(e) {
        const label = e.unit ? getAttackRenameLabel(e.unit) : 'Unbekannt';
        const icon = e.unit ? unitIconImg(e.unit) : '&#9876;';
        const from = e.origin
            ? escHtml(e.origin) + (e.originPlayer ? ' <span class="fmhl-map-inc-player">' + escHtml(e.originPlayer) + '</span>' : '')
            : '–';
        const arr = e.arrival || 0;
        return '<div class="fmhl-map-inc-item" data-arrival="' + arr + '">' +
            '<div class="fmhl-map-inc-unit">' + icon + '<span class="fmhl-map-inc-unit-name">' + escHtml(label) + '</span></div>' +
            '<div class="fmhl-map-inc-from">' + from + '</div>' +
            '<div class="fmhl-map-inc-time">' +
                '<span class="fmhl-map-inc-clock">' + fmtClock(arr) + '</span>' +
                '<span class="fmhl-map-inc-countdown">' + fmtRemain(arr) + '</span>' +
            '</div></div>';
    }

    function mapIncomingPanelHtml(t, mode) {
        const list = mapIncomingsForVillage(t);
        const count = list.length || (t.incomings || 0);
        if (!count) return '';
        const variant = mode === 'detail' ? ' detail' : ' hover';
        let rows = '';
        if (list.length) {
            rows = list.map(mapIncomingItemHtml).join('');
        } else {
            rows = '<div class="fmhl-map-inc-item placeholder">' +
                '<div class="fmhl-map-inc-unit">&#9876;<span class="fmhl-map-inc-unit-name">' + count + ' Angriff(e) · Details werden geladen…</span></div>' +
                '<div class="fmhl-map-inc-from"></div>' +
                '<div class="fmhl-map-inc-time"><span class="fmhl-map-inc-countdown">…</span></div></div>';
        }
        const head = mode === 'detail'
            ? '<div class="fmhl-map-inc-head"><span>Einheit</span><span>Herkunft</span><span>Ankunft</span><span>Countdown</span></div>'
            : '';
        return '<div class="fmhl-map-inc-panel' + variant + '">' +
            '<div class="fmhl-map-inc-panel-h">&#9876; ' + count + ' eingehend' +
            (list.length ? ' · nächster <span class="fmhl-map-inc-next">' + fmtRemain(list[0].arrival) + '</span>' : '') +
            '</div>' +
            head + '<div class="fmhl-map-inc-list">' + rows + '</div></div>';
    }

    function mapRefreshIncCountdowns(root) {
        if (!root) return;
        root.querySelectorAll('.fmhl-map-inc-item[data-arrival]').forEach(el => {
            const ms = parseInt(el.getAttribute('data-arrival'), 10);
            const cd = el.querySelector('.fmhl-map-inc-countdown');
            if (cd && ms) cd.textContent = fmtRemain(ms);
        });
        root.querySelectorAll('.fmhl-map-inc-next').forEach(el => {
            const panel = el.closest('.fmhl-map-inc-panel');
            const first = panel && panel.querySelector('.fmhl-map-inc-item[data-arrival]');
            if (first) {
                const ms = parseInt(first.getAttribute('data-arrival'), 10);
                if (ms) el.textContent = fmtRemain(ms);
            }
        });
    }

    let lastIncDebug = { rows: 0, withUnit: 0, withTimer: 0, source: '' };

    // Eine Befehlszeile (Widget "Eingehende Truppen" ODER overview_villages-Tabelle) auswerten.
    function parseIncomingRow(row, seen) {
        if (!isIncomingCommandRow(row)) return null;
        const a = row.querySelector('a[href*="info_command"]');
        const qe = row.querySelector('.quickedit[data-id]');
        let cmdId = qe ? qe.getAttribute('data-id') : null;
        if (!cmdId && a) {
            const m = (a.getAttribute('href') || '').match(/[?&]id=(\d+)/);
            if (m) cmdId = m[1];
        }
        if (!cmdId || seen.has(cmdId)) return null;
        seen.add(cmdId);
        let arrival = null;
        const timer = row.querySelector('[data-endtime]');
        if (timer) {
            const ts = parseInt(timer.getAttribute('data-endtime'), 10);
            if (!isNaN(ts)) arrival = ts * 1000;
        }
        if (!arrival) arrival = absFinishFromRow(row);
        let gameUnit = null;
        const imgs = row.querySelectorAll('img');
        for (const im of imgs) {
            const src = im.getAttribute('src') || '';
            let m = src.match(/\/unit\/(?:tiny\/|recruit\/)?(?:unit_)?(\w+)\.(?:webp|png|gif)/i);
            if (!m) m = src.match(/\/unit\/tiny\/(\w+)\./i);
            if (m && ATTACK_RENAME_UNITS[m[1]]) { gameUnit = m[1]; break; }
            if (m && UNIT_COMBAT[m[1]]) { gameUnit = m[1]; break; }
        }
        const isSupport = !!row.querySelector('img[src*="command/support"]');
        const coords = (row.textContent || '').match(/\d{1,3}\|\d{1,3}/g) || [];
        const origin = coords[0] || null;
        const target = (coords.length >= 2) ? coords[1] : (gd.village.coord || null);
        const distance = (origin && target && origin !== target) ? fieldDistance(origin, target) : 0;
        const label = ((row.querySelector('.quickedit-label') || {}).textContent ||
                       (a ? a.textContent : '') || '').trim();
        return {
            cmdId, arrival, gameUnit, origin, target, distance, label,
            isAttack: !isSupport, ownCommand: false, isFarm: false
        };
    }

    function parseIncomings(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const out = [];
        const seen = new Set();
        // a) NUR eingehende Befehle: Widget "Eingehende Truppen" (#commands_incomings) bzw.
        //    Container mit data-type="incoming". NICHT das generische tr.command-row nehmen –
        //    das fängt auch das Widget "Deine Truppen" (ausgehende Befehle) mit ein.
        const incContainers = doc.querySelectorAll('#commands_incomings, .commands-container[data-type="incoming"]');
        incContainers.forEach(cont => {
            cont.querySelectorAll('tr.command-row').forEach(row => {
                const r = parseIncomingRow(row, seen);
                if (r) out.push(r);
            });
        });
        // b) Fallback: overview_villages / gemischte Befehlslisten (nur info_command-Zeilen)
        if (!out.length) {
            doc.querySelectorAll('#commands_incomings tr.command-row, .commands-container[data-type="incoming"] tr.command-row').forEach(row => {
                const r = parseIncomingRow(row, seen);
                if (r) out.push(r);
            });
        }
        lastIncDebug = {
            rows: out.length,
            withUnit: out.filter(r => r.gameUnit).length,
            withTimer: out.filter(r => r.arrival).length,
            source: lastIncDebug.source
        };
        return out;
    }

    function mergeIncomingRows(acc, rows) {
        const seen = new Set(acc.map(r => r.cmdId));
        (rows || []).forEach(r => {
            if (r && r.cmdId && !seen.has(r.cmdId)) {
                acc.push(r);
                seen.add(r.cmdId);
            }
        });
        return acc;
    }

    async function fetchIncomings(opts) {
        const o = opts || {};
        const reported = readIncomings();
        let all = [];
        const ownCmdIds = collectOwnCommandIdsFromLiveDom();
        if (reported <= 0 && !o.verbose) {
            return { rows: [], ownCmdIds };
        }
        const fetchIds = [];
        const maxVillages = o.forMap ? 1 : 2;
        readRegistry().forEach(t => {
            if (fetchIds.length >= maxVillages) return;
            if (t.world === world && String(t.playerId) === String(gd.player.id) &&
                (t.incomings || 0) > 0 && fetchIds.indexOf(String(t.villageId)) < 0) {
                fetchIds.push(String(t.villageId));
            }
        });
        if (!fetchIds.length) {
            return { rows: [], ownCmdIds };
        }

        for (let vi = 0; vi < fetchIds.length; vi++) {
            const vid = fetchIds[vi];
            try {
                const html = await fetchDocumentHtml(baseUrl + '?village=' + vid + '&screen=overview', 'security');
                collectOwnCommandIds(html).forEach(id => ownCmdIds.add(id));
                lastIncDebug.source = 'overview:' + vid;
                all = mergeIncomingRows(all, parseIncomings(html));
            } catch (e) {
                lastIncDebug.lastErr = e.message || String(e);
            }
            if (vi + 1 < fetchIds.length) await sleep(o.forMap ? 350 : 700);
        }

        if (reported > 0 && all.length < reported) {
            const fbVid = fetchIds[0] || villageId;
            const fallback = baseUrl + '?village=' + fbVid + '&screen=overview_villages&mode=incomings';
            try {
                const html = await fetchDocumentHtml(fallback, 'security');
                collectOwnCommandIds(html).forEach(id => ownCmdIds.add(id));
                lastIncDebug.source = 'overview_villages';
                all = mergeIncomingRows(all, parseIncomings(html));
            } catch (e) {
                lastIncDebug.lastErr = e.message || String(e);
            }
        }

        return { rows: filterExternalIncomingRows(all, ownCmdIds), ownCmdIds };
    }

    // Detailseite eines eingehenden Befehls: hier sind Herkunft (Koordinate + Spieler),
    // Ziel und absolute Ankunftszeit sichtbar – Basis für die Laufzeit-Erkennung.
    function parseCommandDetail(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const scope = doc.querySelector('#content_value') || doc;
        const coordRe = /(\d{1,3}\|\d{1,3})/;
        const coords = [];
        scope.querySelectorAll('a[href*="screen=info_village"]').forEach(a => {
            const m = (a.textContent || '').match(coordRe);
            if (m) coords.push(m[1]);
        });
        const playerLinks = scope.querySelectorAll('a[href*="screen=info_player"]');
        const originPlayer = playerLinks.length ? (playerLinks[0].textContent || '').trim() : null;
        let arrival = null;
        scope.querySelectorAll('tr').forEach(tr => {
            if (/Ankunft:/.test(tr.textContent || '') && !/Ankunft in/.test(tr.textContent || '')) {
                const dm = (tr.textContent || '').match(/(\d{2})\.(\d{2})\.(\d{2})\s+(\d{1,2}):(\d{2}):(\d{2})/);
                if (dm) arrival = new Date(2000 + (+dm[3]), (+dm[2]) - 1, +dm[1], +dm[4], +dm[5], +dm[6]).getTime();
            }
        });
        const origin = coords[0] || null;
        const target = coords[1] || null;
        const originNorm = origin ? mapNormCoord(origin) : '';
        const targetNorm = target ? mapNormCoord(target) : '';
        const isOwnCommand = isFarmCommandPageHtml(html) ||
            !!scope.querySelector('a[href*="info_command"][href*="type=own"]') ||
            /[?&]type=own(?:&|$)/i.test(String(html || '')) ||
            (originNorm && isOwnVillageCoord(originNorm) && targetNorm && !isOwnVillageCoord(targetNorm));
        const isExternalIncoming = !isOwnCommand && targetNorm && isOwnVillageCoord(targetNorm) &&
            originNorm && !isOwnVillageCoord(originNorm);
        return { origin, target, originPlayer, arrival, isOwnCommand, isExternalIncoming };
    }

    async function verifyIncomingCommand(cmdId, defenderVillageId) {
        const vid = defenderVillageId || villageId;
        const ck = incVerifyKey(cmdId, vid);
        const hit = incVerifyMem[ck];
        if (hit && Date.now() - hit.ts < 3600000) return hit;

        const url = baseUrl + '?village=' + vid + '&screen=info_command&id=' + encodeURIComponent(cmdId) + '&type=other';
        const html = await fetchDocumentHtml(url, 'security');
        if (isFarmCommandPageHtml(html)) {
            const r = { valid: false, reason: 'own', ts: Date.now() };
            incVerifyMem[ck] = r;
            return r;
        }
        const det = parseCommandDetail(html);
        if (det.isOwnCommand || det.isExternalIncoming !== true) {
            const r = Object.assign({ valid: false, reason: 'not_incoming', ts: Date.now() }, det);
            incVerifyMem[ck] = r;
            return r;
        }
        if (await isOwnGameCommand(cmdId, vid)) {
            const r = { valid: false, reason: 'own', ts: Date.now() };
            incVerifyMem[ck] = r;
            return r;
        }
        const r = Object.assign({ valid: true, ts: Date.now() }, det);
        incVerifyMem[ck] = r;
        return r;
    }

    async function fetchCommandDetail(cmdId, defenderVillageId) {
        const verified = await verifyIncomingCommand(cmdId, defenderVillageId);
        return verified;
    }

    // Eingehende (fremde) Befehle werden über einen "Kommentar" benannt:
    // info_command?ajaxaction=edit_other_comment (genau das macht auch der QuickEdit im Spiel).
    async function renameCommand(cmdId, name, defenderVillageId, entry) {
        if (entry && !isVerifiedExternalIncoming(entry)) return false;
        if (entry && (entry.ownCommand || entry.isFarm || entry.incomingExternal === false)) return false;
        if (entry && isOwnOutgoingEntry(entry)) return false;
        const vid = defenderVillageId || villageId;
        const url = baseUrl + '?village=' + vid +
            '&screen=info_command&ajaxaction=edit_other_comment&id=' + encodeURIComponent(cmdId) +
            '&h=' + encodeURIComponent(csrf);
        const r = await twFetch(url, {
            method: 'POST',
            priority: 'security',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                Accept: 'application/json, text/javascript, */*; q=0.01',
                'TribalWars-Ajax': '1',
                'X-Requested-With': 'XMLHttpRequest'
            },
            body: 'text=' + encodeURIComponent(name) + '&id=' + encodeURIComponent(cmdId)
        });
        const text = await r.text();
        let json = null;
        try { json = JSON.parse(text); } catch (_) { /* */ }
        const err = extractAjaxError(json, text);
        if (err) throw new Error(err);
        return true;
    }

    let processIncomingsFlight = null;
    let lastProcessIncomingsAt = 0;

    async function processIncomingsBody(verbose, opts) {
        const o = opts || {};
        if (!verbose && !canIncomingPoll()) return;
        if (verbose && !canIncomingPoll(true)) {
            log('Incomings deaktiviert – in der Zentrale aktivieren oder Toggle „Incomings: AN“', 'skip', 'hub');
            return;
        }
        if (!verbose && !o.forMap && !isBackgroundLeader()) return;
        const gameInc = readIncomings();
        const localInc = countIncomingDomRows(document);
        if (!verbose && gameInc <= 0) {
            const ownCmdIds = collectOwnCommandIdsFromLiveDom();
            const store = loadIncProcessed();
            let changed = false;
            ownCmdIds.forEach(id => {
                if (store[id]) { delete store[id]; changed = true; }
            });
            if (changed) saveIncProcessed(store);
            else syncHubIncMap(store);
            return;
        }
        if (!verbose && localInc <= 0 && !isBackgroundLeader()) {
            const ownCmdIds = collectOwnCommandIdsFromLiveDom();
            const store = loadIncProcessed();
            let changed = false;
            ownCmdIds.forEach(id => {
                if (store[id]) { delete store[id]; changed = true; }
            });
            if (changed) saveIncProcessed(store);
            return;
        }
        const amount = gameInc;
        const accountInc = gameInc;
        let cfg, rows, ownCmdIds;
        try {
            cfg = await getWorldConfig();
            const fetched = await fetchIncomings(Object.assign({}, o, { verbose: verbose }));
            rows = fetched.rows;
            ownCmdIds = fetched.ownCmdIds || new Set();
            collectOwnCommandIdsFromLiveDom().forEach(id => ownCmdIds.add(id));
        } catch (e) {
            const msg = 'Angriff-Check Fehler: ' + e.message;
            if (verbose) log(msg, 'fail', 'hub');
            else hubLog(msg);
            return;
        }
        if (verbose) {
            log('Angriff-Check: gemeldet ' + amount + ' (Account ' + accountInc + '), Befehle gefunden ' + rows.length +
                ' (Quelle ' + (lastIncDebug.source || '?') + ', mit Einheiten-Icon ' + lastIncDebug.withUnit +
                ', mit Timer ' + lastIncDebug.withTimer +
                (lastIncDebug.lastErr ? ', Fehler ' + lastIncDebug.lastErr : '') + ')', 'try', 'hub');
        } else if (accountInc > 0 && !rows.length) {
            hubLog('⚠ ' + accountInc + ' Angriff(e) gemeldet, aber 0 Befehle parsebar (Quelle ' + (lastIncDebug.source || '?') + ')');
        }
        const store = loadIncProcessed();
        const now = Date.now();
        let changed = false, handled = 0, newIncHandled = 0;
        const maxNewInc = verbose ? 999 : (o.forMap ? 2 : 4);
        ownCmdIds.forEach(id => {
            if (store[id] && !store[id].ignored) {
                delete store[id];
                changed = true;
            }
        });
        for (const r of rows) {
            if (!r.cmdId || ownCmdIds.has(String(r.cmdId))) continue;
            let origin = r.origin, target = r.target, originPlayer = null, arrival = r.arrival;
            if (!target) target = gd.village.coord;
            const defenderVid = villageIdForCoord(target) || villageId;
            const targetNorm = mapNormCoord(target);

            if (store[r.cmdId]) {
                handled++;
                if (isOwnOutgoingEntry(store[r.cmdId]) || !isVerifiedExternalIncoming(store[r.cmdId])) {
                    store[r.cmdId] = { ignored: true, ts: now };
                    changed = true;
                    continue;
                }
                const storedTarget = store[r.cmdId].target || target;
                const storedDefVid = villageIdForCoord(storedTarget) || defenderVid;
                const expected = expectedAttackRenameName(store[r.cmdId]);
                if (isRenameAttacksEnabled() && isPremiumActive() && expected && store[r.cmdId].isAttack !== false &&
                    isVerifiedExternalIncoming(store[r.cmdId]) &&
                    (!store[r.cmdId].renamed || store[r.cmdId].renameName !== expected)) {
                    try {
                        await renameCommand(r.cmdId, expected, storedDefVid, store[r.cmdId]);
                        store[r.cmdId].renamed = true;
                        store[r.cmdId].renameName = expected;
                        changed = true;
                    } catch (_) { /* beim nächsten Mal erneut versuchen */ }
                }
                continue;
            }

            if (newIncHandled >= maxNewInc) continue;

            const needsDetail = !store[r.cmdId] || !origin || !arrival || !targetNorm;
            if (needsDetail) {
                try {
                    const det = await verifyIncomingCommand(r.cmdId, defenderVid);
                    if (!det.valid || det.isOwnCommand || det.isExternalIncoming !== true) {
                        store[r.cmdId] = { ignored: true, ts: now };
                        changed = true;
                        if (verbose) log('Befehl #' + r.cmdId + ' ist kein eingehender Angriff – ignoriert', 'skip', 'hub');
                        continue;
                    }
                    if (det.origin) origin = det.origin;
                    if (det.target) target = det.target;
                    if (det.originPlayer) originPlayer = det.originPlayer;
                    if (!arrival && det.arrival) arrival = det.arrival;
                    await sleep(o.forMap ? (300 + Math.floor(Math.random() * 400)) : (900 + Math.floor(Math.random() * 1200)));
                } catch (e) {
                    if (verbose) log('Angriff #' + r.cmdId + ': Detailseite nicht lesbar (' + e.message + ')', 'skip', 'hub');
                    continue;
                }
            } else if (o.forMap) {
                await sleep(60 + Math.floor(Math.random() * 100));
            }

            if (!target) target = gd.village.coord;
            const finalTargetNorm = mapNormCoord(target);
            const isOwnTarget = isOwnVillageCoord(finalTargetNorm);
            const finalDefenderVid = villageIdForCoord(target) || villageId;
            if (!isOwnTarget) {
                store[r.cmdId] = { ignored: true, ts: now };
                if (verbose) log('Befehl #' + r.cmdId + ': Ziel ' + target + ' kein eigenes Dorf – ignoriert', 'skip', 'hub');
                continue;
            }
            const originNorm = origin ? mapNormCoord(origin) : '';
            if (originNorm && isOwnVillageCoord(originNorm)) {
                store[r.cmdId] = { ignored: true, ts: now };
                if (verbose) log('Befehl #' + r.cmdId + ' ist ein eigener ausgehender Befehl – ignoriert', 'skip', 'hub');
                continue;
            }
            if (originNorm && originNorm === finalTargetNorm) {
                store[r.cmdId] = { ignored: true, ts: now };
                if (verbose) log('Befehl #' + r.cmdId + ' ist ein eigener ausgehender Befehl – ignoriert', 'skip', 'hub');
                continue;
            }
            if (!arrival) {
                if (verbose) log('Angriff #' + r.cmdId + ': keine Ankunftszeit erkannt – übersprungen', 'skip', 'hub');
                continue;
            }
            const distance = (origin && target && origin !== target) ? fieldDistance(origin, target) : (r.distance || 0);
            let unit = null, source = null;
            if (distance) {
                const timeLeftSec = Math.max(1, Math.round((arrival - now) / 1000));
                unit = identifyAttackUnit(distance, timeLeftSec, cfg);
                source = 'Laufzeit ' + distance.toFixed(0) + ' Feld';
            }
            if (!unit && r.gameUnit && ATTACK_RENAME_UNITS[r.gameUnit]) { unit = r.gameUnit; source = 'Spiel-Icon'; }
            let launch = null;
            if (unit && distance) launch = arrival - unitTravelSec(distance, attackRenameSpeed(unit), cfg) * 1000;
            const entry = {
                cmdId: r.cmdId, unit: unit || null, launch, arrival,
                origin, target, distance,
                originPlayer, source, isAttack: r.isAttack, renamed: false, renameName: '', ts: now,
                accountKey: ACCOUNT_KEY, world: world, playerId: gd.player.id,
                homeVillageId: finalDefenderVid,
                incomingExternal: true, ownCommand: false, isFarm: false
            };
            if (!isVerifiedExternalIncoming(entry)) {
                store[r.cmdId] = { ignored: true, ts: now };
                changed = true;
                if (verbose) log('Befehl #' + r.cmdId + ' kein externer Angriff auf eigenes Dorf – ignoriert', 'skip', 'hub');
                continue;
            }
            store[r.cmdId] = entry;
            changed = true; handled++; newIncHandled++;
            const label = unit ? getAttackRenameLabel(unit) : 'unbekannt';
            const msg = '&#9876; Angriff #' + r.cmdId + ' (' + label + (source ? ', ' + source : '') + '): ' +
                (origin ? origin + (originPlayer ? ' [' + originPlayer + ']' : '') + ' &rarr; ' : '') + (target || '?') +
                (launch ? ' · Start ' + new Date(launch).toLocaleString() : '') +
                ' · Ankunft ' + new Date(arrival).toLocaleString();
            hubLog(msg);
            log(msg, 'try', 'hub');
            notifyWebhook({
                channel: 'inc',
                dedupId: 'inc:' + r.cmdId,
                title: '⚔️ Eingehender Angriff',
                text: 'Einheit: ' + label + (source ? ' (' + source + ')' : '') + '\n' +
                    'Von: ' + (origin || '?') + (originPlayer ? ' [' + originPlayer + ']' : '') + '\n' +
                    'Ziel: ' + (target || '?') + (distance ? ' · ' + distance.toFixed(0) + ' Feld' : '') + '\n' +
                    (launch ? 'Start: ' + new Date(launch).toLocaleString() + '\n' : '') +
                    'Ankunft: ' + new Date(arrival).toLocaleString(),
                color: 15158332
            });
            if (isRenameAttacksEnabled() && isPremiumActive() && r.isAttack && unit &&
                isVerifiedExternalIncoming(entry)) {
                const newName = label + (origin ? ' ' + origin : '');
                try {
                    await renameCommand(r.cmdId, newName, finalDefenderVid, entry);
                    entry.renamed = true;
                    entry.renameName = newName;
                    log('Angriff #' + r.cmdId + ' umbenannt → ' + newName, 'ok', 'hub');
                } catch (e) {
                    hubLog('Umbenennen fehlgeschlagen (#' + r.cmdId + '): ' + e.message);
                    log('Umbenennen fehlgeschlagen: ' + e.message, 'fail', 'hub');
                }
                await sleep(o.forMap ? (400 + Math.floor(Math.random() * 400)) : (800 + Math.floor(Math.random() * 700)));
            } else if (verbose && isRenameAttacksEnabled() && !isPremiumActive() && unit && r.isAttack) {
                log('Umbenennen übersprungen (#' + r.cmdId + '): kein Premium-Account aktiv', 'skip', 'hub');
            }
        }
        if (changed) saveIncProcessed(store);
        else syncHubIncMap(store);
        if (verbose && !handled) log('Angriff-Check: keine verarbeitbaren Angriffe gefunden', 'skip', 'hub');
        renderOverview();
        if (isMapVisible() && !o.forMap) scheduleMapLiveRender(1000);
    }

    async function processIncomings(verbose, opts) {
        const o = opts || {};
        const minGap = verbose ? 0 : (o.forMap ? 45000 : 15000);
        if (!verbose && minGap > 0 && Date.now() - lastProcessIncomingsAt < minGap) return;
        if (processIncomingsFlight) {
            if (verbose) return processIncomingsFlight;
            return;
        }
        lastProcessIncomingsAt = Date.now();
        processIncomingsFlight = processIncomingsBody(verbose, opts).finally(() => {
            processIncomingsFlight = null;
        });
        return processIncomingsFlight;
    }

    let mapIncRenderTimer = null;
    let mapLiveRenderTimer = null;
    let lastMapFullRenderAt = 0;
    let mapVillagesCache = null;
    let mapVillagesCacheAt = 0;
    const mapIncLoadLocks = {};
    let lastMapIncFetchAt = 0;

    function mapVillagesCached(maxAgeMs) {
        const age = maxAgeMs == null ? 4000 : maxAgeMs;
        const now = Date.now();
        if (mapVillagesCache && now - mapVillagesCacheAt < age) return mapVillagesCache;
        mapVillagesCache = mapVillages();
        mapVillagesCacheAt = now;
        return mapVillagesCache;
    }

    function invalidateMapVillagesCache() {
        mapVillagesCache = null;
        mapVillagesCacheAt = 0;
    }

    function mapRefreshIncCountdownsOnly() {
        const refreshRoot = root => {
            if (!root) return;
            const tip = root.querySelector('.fmhl-map-tip');
            const detail = root.querySelector('.fmhl-map-detail');
            if (tip && tip.style.display !== 'none') mapRefreshIncCountdowns(tip);
            if (detail && detail.style.display !== 'none') mapRefreshIncCountdowns(detail);
        };
        const host = document.getElementById('fmh-lite-map');
        if (host) refreshRoot(host);
        if (mapPopout && !mapPopout.closed) {
            try { refreshRoot(mapPopout.document.getElementById('h')); } catch (_) { /* */ }
        }
    }

    function scheduleMapLiveRender(delayMs, force) {
        if (!isMapVisible()) return;
        const wait = delayMs == null ? 800 : delayMs;
        if (mapLiveRenderTimer) clearTimeout(mapLiveRenderTimer);
        mapLiveRenderTimer = setTimeout(() => {
            mapLiveRenderTimer = null;
            if (isMapVisible()) renderMapLive(!!force);
        }, wait);
    }

    function renderMapLive(force) {
        if (!isMapVisible()) return;
        const now = Date.now();
        if (!force && now - lastMapFullRenderAt < 1800) return;
        lastMapFullRenderAt = now;
        const host = document.getElementById('fmh-lite-map');
        if (host) {
            const pane = document.querySelector('#fmh-lite-panel .fmhl-subpane[data-subpane="map"]');
            if (pane && pane.classList.contains('active')) {
                try {
                    if (!host.__render) {
                        host.__getData = mapVillagesCached;
                        setupMap(host);
                    }
                    host.__render(force);
                } catch (_) {
                    host.__render = null;
                    try {
                        host.__getData = mapVillagesCached;
                        setupMap(host);
                        host.__render(force);
                    } catch (e2) { /* */ }
                }
            }
        }
        if (mapPopout && !mapPopout.closed && mapPopout.__render) {
            try { mapPopout.__render(force); } catch (_) { /* */ }
        }
    }

    function ensureVillageIncomingsLoaded(t) {
        if (!canMapNetwork() || !isHubIncomingsEnabled()) return;
        if (!t || mapIncomingsForVillage(t).length > 0 || !(t.incomings > 0)) return;
        if (readIncomings() <= 0) return;
        const now = Date.now();
        if (now - lastMapIncFetchAt < 45000) return;
        const key = mapVillageKey(t);
        if (mapIncLoadLocks[key] && now - mapIncLoadLocks[key] < 45000) return;
        mapIncLoadLocks[key] = now;
        lastMapIncFetchAt = now;
        if (String(t.villageId) === String(villageId)) {
            processIncomings(false, { fromWatcher: true, forMap: true }).catch(() => { /* */ });
        } else {
            postCommand({ type: 'tab', value: t.tabId }, 'refreshIncomingsMap', { villageId: t.villageId });
            if (isBackgroundLeader()) {
                processIncomings(false, { fromWatcher: true, forMap: true }).catch(() => { /* */ });
            }
        }
    }

    function isMapVisible() {
        if (!isHubMapEnabled()) return false;
        if (mapPopout && !mapPopout.closed) return true;
        return isPanelOpen() && isPaneActive('hub') && isHubSubpaneActive('map');
    }

    function renderMapDisabledHint() {
        const host = document.getElementById('fmh-lite-map');
        if (!host || isHubMapEnabled()) return;
        host.innerHTML = '<p class="hint" style="padding:12px;">Karte deaktiviert – weniger Requests. Oben unter „Hub-Funktionen“ aktivieren.</p>';
    }

    function startMapIncPoll() {
        stopMapIncPoll();
        const tickMs = isUserEngaged() ? 2000 : 5000;
        const scheduleRender = () => {
            if (!isMapVisible()) { stopMapIncPoll(); return; }
            mapRefreshIncCountdownsOnly();
            mapIncRenderTimer = setTimeout(scheduleRender, tickMs);
        };
        mapIncRenderTimer = setTimeout(scheduleRender, tickMs);
    }

    function stopMapIncPoll() {
        if (mapIncRenderTimer) { clearTimeout(mapIncRenderTimer); mapIncRenderTimer = null; }
        if (mapLiveRenderTimer) { clearTimeout(mapLiveRenderTimer); mapLiveRenderTimer = null; }
    }

    // ── Tab-Registry ───────────────────────────────────────────────────────────

    // Ermittelt die eigene (vom Spielserver gesehene) IP diskret über die spieleigene
    // Login-Seite. Vorteil: same-origin (keine CSP/CORS-Probleme) und läuft über den
    // Container-Proxy → zeigt genau die IP, die der Account gegenüber dem Spiel nutzt.
    // Sehr selten + gecacht (6 h) → minimale Last.
    async function detectOwnIp(force) {
        if (!force && ownIpCache && (Date.now() - ownIpAt) < 6 * 3600 * 1000) return ownIpCache;
        if (isBotProtectionBlocking()) return ownIpCache;
        try {
            const html = await fetchDocumentHtml(baseUrl + '?village=' + villageId + '&screen=settings&mode=logins');
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const scope = doc.querySelector('#content_value') || doc.body;
            const txt = scope ? (scope.textContent || '') : '';
            const m = txt.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/) ||
                txt.match(/\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{1,4}\b/i);
            if (m) {
                ownIpCache = m[0];
                ownIpAt = Date.now();
                writeOwnRegistry();
                checkIpCollisionsSilent();
                return ownIpCache;
            }
        } catch (_) { /* still */ }
        return ownIpCache;
    }

    // IP-Kollisionen nur ins Zentrale-Log (kein UI), max. 1× pro Stunde pro IP.
    function checkIpCollisionsSilent() {
        const tabs = readRegistry();
        const ipAccounts = {};
        tabs.forEach(t => {
            if (!t.ip) return;
            (ipAccounts[t.ip] = ipAccounts[t.ip] || new Set()).add(t.accountKey || String(t.playerId));
        });
        Object.keys(ipAccounts).forEach(ip => {
            if (ipAccounts[ip].size <= 1) return;
            const dedup = 'ipcoll:' + ip + ':' + Math.floor(Date.now() / 3600000);
            if (webhookSeen(dedup)) return;
            hubLog('⚠ IP ' + ip + ' von ' + ipAccounts[ip].size + ' Accounts geteilt – Proxy prüfen');
            notifyWebhook({
                channel: 'inc',
                dedupId: dedup,
                title: '⚠ IP-Kollision',
                text: 'IP **' + ip + '** wird von mehreren Accounts genutzt. Container-Proxy prüfen.',
                color: 15105570
            });
        });
    }

    function registrySnapshot(entry) {
        const e = Object.assign({}, entry);
        delete e.ts;
        return JSON.stringify(e);
    }

    function writeOwnRegistry(force) {
        const liveUnits = snapUnitsFromLiveDom();
        if (liveUnits) applyHomeUnits(liveUnits);
        if (!validUnits(homeUnitsCache)) restoreHomeUnitsFromStorage();
        const res = liveResources();
        const botUntil = parseInt(GM_getValue(keys.botPausedUntil, '0'), 10) || 0;
        const str = computeStrengths(homeUnitsCache);
        const entry = {
            tabId: TAB_ID,
            accountKey: ACCOUNT_KEY,
            world: world,
            playerId: gd.player.id,
            playerName: gd.player.name,
            villageId: villageId,
            villageName: gd.village.name,
            coord: gd.village.coord,
            groups: getVillageGroups(),
            master: isFetchMasterEnabled(),
            buildRun: isBuildRunEnabled(),
            recruitRun: isRecruitRunEnabled(),
            recruitLastOrderAt: getRecruitLastOrderAt(),
            recruitIntervalMin: getRecruitIntervalMin(),
            researchRun: isResearchRunEnabled(),
            researchUnit: getResearchTargetUnit(),
            claim: isClaimRewardsEnabled(),
            wood: res.wood,
            stone: res.stone,
            iron: res.iron,
            pop: res.pop,
            popMax: res.popMax,
            storageMax: parseInt(gd.village.storage_max, 10) || 0,
            incomings: countIncomingsForCurrentVillage(),
            botPaused: botUntil > Date.now(),
            botUntil: botUntil,
            wall: getWallLevel(),
            building: lastBuildQueue.map(i => i.label),
            buildingAt: buildQueueViewAt || 0,
            units: validUnits(homeUnitsCache) ? homeUnitsCache : null,
            unitsAt: homeUnitsAt || 0,
            buildingLevels: (gd.village && gd.village.buildings) ? Object.assign({}, gd.village.buildings) : null,
            offStrength: str.off,
            defStrength: str.def,
            ip: ownIpCache || '',
            ipAt: ownIpAt || 0,
            ts: Date.now()
        };
        if (validUnits(entry.units)) savePersistedUnits(entry, entry.units, entry.unitsAt);
        Object.assign(entry, computeBuildTemplateStatus(entry.buildingLevels));
        const snap = registrySnapshot(entry);
        const minGap = isTabHidden() ? 25000 : (isPanelOpen() ? 8000 : 18000);
        if (!force && snap === lastRegistrySnapshot && Date.now() - lastRegistryWriteAt < minGap) return;
        lastRegistrySnapshot = snap;
        lastRegistryWriteAt = Date.now();
        GM_setValue(HUB_TAB_PREFIX + TAB_ID, JSON.stringify(entry));
        invalidateRegistryCache();
        invalidateMapVillagesCache();
        reconcileBotProtectHubLocal();
    }

    function registryVillageKey(e) {
        if (!e) return '';
        return (e.accountKey || e.world + ':' + e.playerId) + ':' + e.villageId;
    }

    function registryEntryScore(e) {
        let s = e.ts || 0;
        if (e.tabId === TAB_ID) s += 1e15;
        if (unitsHaveCounts(e.units)) s += 1e12;
        if (e.buildingLevels && Object.keys(e.buildingLevels).length) s += 1e9;
        return s;
    }

    /** Ein Dorf nur einmal – bei mehreren Tabs die frischeste / aktuelle Instanz behalten. */
    function dedupeRegistryEntries(entries) {
        const byVillage = new Map();
        (entries || []).forEach(e => {
            const key = registryVillageKey(e);
            if (!key) return;
            const prev = byVillage.get(key);
            if (!prev || registryEntryScore(e) > registryEntryScore(prev)) byVillage.set(key, e);
        });
        return Array.from(byVillage.values());
    }

    function invalidateRegistryCache() {
        registryCache = null;
        registryCacheAt = 0;
    }

    function readRegistry(force) {
        if (!force && registryCache && Date.now() - registryCacheAt < 3000) return registryCache;
        const out = [];
        let valKeys = [];
        try { valKeys = GM_listValues() || []; } catch (e) { return out; }
        valKeys.forEach(k => {
            if (k.indexOf(HUB_TAB_PREFIX) !== 0) return;
            let e = null;
            try { e = JSON.parse(GM_getValue(k, 'null')); } catch (_) { /* */ }
            if (!e || !e.ts) { GM_deleteValue(k); return; }
            if (Date.now() - e.ts > TAB_STALE_MS) { GM_deleteValue(k); return; }
            out.push(enrichHubEntry(e, e.tabId === TAB_ID ? homeUnitsCache : null));
        });
        const tabs = dedupeRegistryEntries(out);
        const name = e => (e.world + e.playerName + e.villageName);
        const fullness = e => {
            const m = e.storageMax || 0;
            if (!m) return 0;
            return Math.max(e.wood || 0, e.stone || 0, e.iron || 0) / m;
        };
        const mode = String(GM_getValue(keys.hubSort, 'auto'));
        const byName = (a, b) => name(a).localeCompare(name(b));
        if (mode === 'off') {
            tabs.sort((a, b) => (b.offStrength || 0) - (a.offStrength || 0) || byName(a, b));
        } else if (mode === 'def') {
            tabs.sort((a, b) => (b.defStrength || 0) - (a.defStrength || 0) || byName(a, b));
        } else if (mode === 'bot') {
            tabs.sort((a, b) => (b.botPaused ? 1 : 0) - (a.botPaused ? 1 : 0) || (b.botUntil || 0) - (a.botUntil || 0) || byName(a, b));
        } else if (mode === 'inc') {
            tabs.sort((a, b) => (b.incomings || 0) - (a.incomings || 0) || byName(a, b));
        } else if (mode === 'dist') {
            const ref = hubRefCoord();
            const dist = e => (e.coord && ref) ? fieldDistance(ref, e.coord) : Infinity;
            tabs.sort((a, b) => dist(a) - dist(b) || byName(a, b));
        } else {
            // auto: Angriffe → Botschutz → Speicher-Füllgrad
            const rank = e => ((e.incomings || 0) > 0 ? 0 : (e.botPaused ? 1 : 2));
            tabs.sort((a, b) => {
                const ra = rank(a), rb = rank(b);
                if (ra !== rb) return ra - rb;
                const fa = fullness(a), fb = fullness(b);
                if (Math.abs(fa - fb) > 0.001) return fb - fa;
                return byName(a, b);
            });
        }
        registryCache = tabs;
        registryCacheAt = Date.now();
        return tabs;
    }

    // ── Befehle ─────────────────────────────────────────────────────────────────

    function postCommand(target, action, payload) {
        let list = [];
        try { list = JSON.parse(GM_getValue(HUB_COMMANDS, '[]')) || []; } catch (_) { /* */ }
        list = list.filter(c => c && Date.now() - (c.ts || 0) < 90000);
        list.push({
            id: 'cmd_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36),
            ts: Date.now(),
            target: target,
            action: action,
            payload: payload || {},
            from: TAB_ID
        });
        GM_setValue(HUB_COMMANDS, JSON.stringify(list.slice(-50)));
        setTimeout(() => { processCommands().catch(() => { /* */ }); }, 0);
    }

    function postBatchCommand(target, payload) {
        if (!isHubBatchEnabled()) return false;
        let list = [];
        try { list = JSON.parse(GM_getValue(HUB_BATCH_COMMANDS, '[]')) || []; } catch (_) { list = []; }
        list = list.filter(c => c && Date.now() - (c.ts || 0) < 180000);
        list.push({
            id: 'bcmd_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36),
            ts: Date.now(),
            target: target,
            action: 'recruitBatch',
            payload: payload || {},
            from: TAB_ID
        });
        GM_setValue(HUB_BATCH_COMMANDS, JSON.stringify(list.slice(-30)));
        setTimeout(() => { processBatchCommands().catch(() => { /* */ }); }, 0);
        return true;
    }

    function matchTarget(t) {
        if (!t) return false;
        if (t.type === 'all') return true;
        if (t.type === 'tab') return t.value === TAB_ID;
        if (t.type === 'village') {
            if (t.world && t.world !== world) return false;
            return String(t.value) === String(villageId);
        }
        if (t.type === 'group') return villageMatchesGroupCommand(t.value);
        if (t.type === 'account') return t.value === ACCOUNT_KEY;
        return false;
    }

    function recruitConfigAppliesToThisVillage(payload) {
        const gid = payload && payload.groupId;
        if (!gid || gid === 'alle') return true;
        return villageMatchesGroupCommand(gid);
    }

    async function processCommands() {
        let list = [];
        try { list = JSON.parse(GM_getValue(HUB_COMMANDS, '[]')) || []; } catch (_) { return; }
        for (const c of list) {
            if (!c || processedCmds.has(c.id)) continue;
            if (Date.now() - (c.ts || 0) > 90000) { processedCmds.add(c.id); continue; }
            if (!matchTarget(c.target)) continue;
            if (c.action === 'recruitBatch') { processedCmds.add(c.id); continue; }
            processedCmds.add(c.id);
            await handleCommand(c);
        }
    }

    async function processBatchCommands() {
        if (!isHubBatchEnabled()) return;
        let list = [];
        try { list = JSON.parse(GM_getValue(HUB_BATCH_COMMANDS, '[]')) || []; } catch (_) { return; }
        for (const c of list) {
            if (!c || processedBatchCmds.has(c.id)) continue;
            if (Date.now() - (c.ts || 0) > 180000) { processedBatchCmds.add(c.id); continue; }
            if (!matchTarget(c.target)) continue;
            processedBatchCmds.add(c.id);
            if (c.action === 'recruitBatch') {
                await executeRecruitBatch((c.payload && c.payload.batch) || {});
            }
        }
    }

    async function handleCommand(c) {
        try {
            if (c.action === 'focus') {
                focusThisTab();
                hubLog('Anspring-Anfrage: ' + gd.village.name + ' (Benachrichtigung klicken)');
                return;
            }
            if (c.action === 'mode') {
                const m = (c.payload && c.payload.mode) || 'off';
                setBuildRunEnabled(m === 'build' || m === 'both');
                setRecruitRunEnabled(m === 'recruit' || m === 'both');
                if (buildTimer) { clearTimeout(buildTimer); clearInterval(buildTimer); buildTimer = null; }
                if (recruitTimer) { clearTimeout(recruitTimer); clearInterval(recruitTimer); recruitTimer = null; }
                syncSmartSleepState();
                const label = { build: 'Nur Bau', recruit: 'Nur Truppen', both: 'Beides AN', off: 'Alles AUS' }[m] || m;
                log('Gruppen-Befehl: ' + label, 'ok', 'hub');
                hubLog(label + ' → ' + gd.village.name);
                updateStatusPills();
                writeOwnRegistry();
                return;
            }
            if (c.action === 'groupRunState') {
                const p = c.payload || {};
                const gid = p.groupId || 'alle';
                if (!villageMatchesGroupCommand(gid)) return;
                if (p.build !== undefined) {
                    writeGmBool(keys.buildRun, !!p.build);
                    if (!p.build && loadMineSyncState()) clearMineSyncState(true);
                    if (buildTimer && !p.build) { clearTimeout(buildTimer); clearInterval(buildTimer); buildTimer = null; }
                }
                if (p.recruit !== undefined) {
                    writeGmBool(keys.recruitRun, !!p.recruit);
                    if (recruitTimer && !p.recruit) { clearTimeout(recruitTimer); clearInterval(recruitTimer); recruitTimer = null; }
                }
                if (isFetchMasterEnabled()) {
                    if (p.build && readGmBool(keys.buildRun, false) && !buildTimer) scheduleBuildLoop();
                    if (p.recruit && readGmBool(keys.recruitRun, false) && !recruitTimer) scheduleRecruitLoop(true);
                }
                syncSmartSleepState();
                updateStatusPills();
                writeOwnRegistry();
                return;
            }
            if (c.action === 'recruitConfig') {
                const p = c.payload || {};
                if (!recruitConfigAppliesToThisVillage(p)) return;
                if (p.start === false) {
                    setRecruitRunEnabled(false);
                    if (recruitTimer) { clearTimeout(recruitTimer); clearInterval(recruitTimer); recruitTimer = null; }
                    syncSmartSleepState();
                    updateStatusPills();
                    writeOwnRegistry();
                    log('Gruppen-Befehl: Rekrut STOP', 'ok', 'recruit');
                    hubLog('Rekrut STOP → ' + gd.village.name);
                    return;
                }
                applyRecruitConfigLocally({
                    goal: p.goal,
                    tick: p.tick,
                    intervalMin: p.intervalMin
                }, true);
                log('Gruppen-Befehl: Rekrut START – ' + formatRecruitConfigSummary(p), 'ok', 'recruit');
                hubLog('Rekrut START → ' + gd.village.name + ': ' + formatRecruitConfigSummary(p));
                return;
            }
            if (c.action === 'mineSync') {
                const p = c.payload || {};
                if (p.groupId && p.groupId !== 'alle' && !villageMatchesGroupCommand(p.groupId)) return;
                await applyMineSyncFromCommand(p.target);
                return;
            }
            if (c.action === 'researchConfig') {
                const p = c.payload || {};
                if (p.groupId && p.groupId !== 'alle' && !villageMatchesGroupCommand(p.groupId)) return;
                if (p.start === false) {
                    setResearchRunEnabled(false);
                    if (researchTimer) { clearTimeout(researchTimer); clearInterval(researchTimer); researchTimer = null; }
                    syncSmartSleepState();
                    updateStatusPills();
                    writeOwnRegistry();
                    log('Gruppen-Befehl: Forschung STOP', 'ok', 'research');
                    hubLog('Forschung STOP → ' + gd.village.name);
                    return;
                }
                applyResearchConfigLocally({
                    unit: p.unit,
                    intervalMin: p.intervalMin
                }, true);
                log('Gruppen-Befehl: Forschung START – ' + formatResearchConfigSummary(p), 'ok', 'research');
                hubLog('Forschung START → ' + gd.village.name + ': ' + formatResearchConfigSummary(p));
                return;
            }
            if (c.action === 'recruitBatch') {
                return;
            }
            if (c.action === 'exportWake') {
                markUserActive();
                writeOwnRegistry(true);
                scheduleRegistryHeartbeat();
                schedulePassiveUnitsSnap();
                const p = c.payload || {};
                if (p.withUnits && !isBatchBusy() && (isExportWakeActive() || p.force)) {
                    try {
                        await refreshHomeUnits(true);
                        writeOwnRegistry(true);
                    } catch (e) {
                        hubLog('Export-Wake Truppen: ' + e.message);
                    }
                }
                return;
            }
            if (c.action === 'refreshUnits') {
                if (isBatchBusy()) return;
                const exportWake = !!(c.payload && c.payload.exportWake) || isExportWakeActive();
                if (isSmartSleepMode() && !isHubInUse() && !exportWake) return;
                await refreshHomeUnitsForHub();
                return;
            }
            if (c.action === 'refreshIncomingsMap') {
                if (!canMapNetwork() || !isHubIncomingsEnabled()) return;
                const wantVid = c.payload && c.payload.villageId;
                if (wantVid && String(wantVid) !== String(villageId)) return;
                if (canIncomingPoll()) await processIncomings(false, { fromWatcher: true, forMap: true });
                return;
            }
            if (c.action === 'refreshVillageData') {
                const force = !!(c.payload && c.payload.force);
                writeOwnRegistry();
                if (isBatchBusy()) return;
                if (force || !unitsHaveCounts(homeUnitsCache)) {
                    await refreshHomeUnits(force || !unitsHaveCounts(homeUnitsCache));
                    writeOwnRegistry();
                }
                return;
            }
            if (c.action === 'applyAccountTemplate') {
                applyAccountTemplatePayload(c.payload || {});
                return;
            }
            if (c.action === 'applyBuildQueue') {
                applyBuildQueuePayload(c.payload || {});
                return;
            }
        } catch (e) {
            hubLog('Befehl-Fehler (' + gd.village.name + '): ' + e.message);
        }
    }

    function focusThisTab() {
        // Browser erlauben Tab-Aktivierung nur als Reaktion auf eine echte
        // Nutzer-Interaktion (z.B. Klick auf eine Benachrichtigung).
        try { window.focus(); } catch (_) { /* */ }
        try { if (window.top) window.top.focus(); } catch (_) { /* */ }
        flashTitle();
        try {
            if (typeof GM_notification === 'function') {
                GM_notification({
                    title: 'FMH: Tab anspringen',
                    text: gd.player.name + ' · ' + gd.village.name + ' (' + world + ')\nKlicken, um diesen Tab in den Vordergrund zu holen.',
                    timeout: 15000,
                    onclick: function () {
                        try { window.focus(); } catch (_) { /* */ }
                        try { if (window.top) window.top.focus(); } catch (_) { /* */ }
                        try { window.parent && window.parent.focus(); } catch (_) { /* */ }
                    }
                });
            }
        } catch (_) { /* */ }
    }

    let flashTimer = null;
    function flashTitle() {
        if (flashTimer) return;
        const orig = document.title;
        let on = false;
        let n = 0;
        flashTimer = setInterval(() => {
            document.title = (on ? '➡️ HIER ' : '⬅️ FMH ') + orig;
            on = !on;
            if (++n > 10) {
                clearInterval(flashTimer);
                flashTimer = null;
                document.title = orig;
            }
        }, 600);
    }

    // ── Zentrale-Log (geteilt) ───────────────────────────────────────────────

    function hubLog(msg) {
        let list = [];
        try { list = JSON.parse(GM_getValue(HUB_LOG, '[]')) || []; } catch (_) { /* */ }
        list.push({ ts: Date.now(), world: world, player: gd.player.name, village: gd.village.name, msg: String(msg) });
        GM_setValue(HUB_LOG, JSON.stringify(list.slice(-60)));
        if (isHubInUse()) renderHub();
    }

    function loadHubLog() {
        try { return JSON.parse(GM_getValue(HUB_LOG, '[]')) || []; } catch (_) { return []; }
    }

    // ── Übersicht-Widget (Bauschleife + Rekrut-Zusammenfassung) ───────────────
    function unitName(u) {
        return getAttackRenameLabel(u);
    }
    function fmtClock(ms) {
        if (!ms) return '–';
        const d = new Date(ms);
        const today = new Date();
        const sameDay = d.toDateString() === today.toDateString();
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        const ss = String(d.getSeconds()).padStart(2, '0');
        return sameDay ? hh + ':' + mm + ':' + ss : d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }) + ' ' + hh + ':' + mm;
    }
    function fmtRemain(ms) {
        let s = Math.max(0, Math.round((ms - Date.now()) / 1000));
        const h = Math.floor(s / 3600); s -= h * 3600;
        const m = Math.floor(s / 60); s -= m * 60;
        return (h ? h + ':' : '') + String(m).padStart(h ? 2 : 1, '0') + ':' + String(s).padStart(2, '0');
    }

    function ovTimeHtml(ms) {
        if (!ms) return '–';
        return fmtClock(ms) + ' <span class="hint">(' + fmtRemain(ms) + ')</span>';
    }

    function ovRowHtml(index, labelHtml, timeHtml) {
        const idxCell = index != null
            ? '<span class="fmhl-ov-n">' + index + '.</span>'
            : '<span class="fmhl-ov-n"></span>';
        return '<div class="fmhl-ov-row">' + idxCell +
            '<span class="fmhl-ov-lbl">' + labelHtml + '</span>' +
            '<span class="fmhl-ov-t">' + (timeHtml || '–') + '</span></div>';
    }

    function renderOverview() {
        const bEl = document.getElementById('fmh-lite-ov-build');
        if (bEl) {
            if (!overviewBuild.length) {
                bEl.innerHTML = '<div class="hint">Bauschleife leer.</div>';
            } else {
                bEl.innerHTML = overviewBuild.map((it, i) =>
                    ovRowHtml(i + 1, escHtml(it.label), ovTimeHtml(it.finishAt))
                ).join('');
            }
        }
        const rEl = document.getElementById('fmh-lite-ov-recruit');
        if (rEl) {
            const orders = (overviewRecruit || []).filter(o => o && o.count > 0);
            if (!orders.length) {
                rEl.innerHTML = '<div class="hint">Keine laufenden Rekrutierungen.</div>';
            } else {
                rEl.innerHTML = orders.map(o =>
                    ovRowHtml(null,
                        unitIconImg(o.unit) + ' <b>' + fmtNum(o.count) + '</b> ' + escHtml(unitName(o.unit)),
                        ovTimeHtml(o.end))
                ).join('');
            }
        }
        const iEl = document.getElementById('fmh-lite-ov-incomings');
        if (iEl) {
            const now = Date.now();
            const store = loadIncProcessed();
            const list = Object.keys(store)
                .map(id => Object.assign({ cmdId: id }, store[id]))
                .filter(e => e.arrival && e.arrival > now)
                .sort((a, b) => a.arrival - b.arrival);
            if (!list.length) {
                iEl.innerHTML = '<div class="hint">Keine eingehenden Angriffe erkannt.</div>';
            } else {
                iEl.innerHTML = list.map(e => {
                    const label = e.unit ? unitName(e.unit) : 'unbekannt';
                    const icon = e.unit ? unitIconImg(e.unit) + ' ' : '';
                    const from = e.origin ? escHtml(e.origin) + (e.originPlayer ? ' <span class="hint">' + escHtml(e.originPlayer) + '</span>' : '') + ' &rarr; ' : '';
                    const route = from + escHtml(e.target || '?');
                    const dist = e.distance ? ' <span class="hint">' + e.distance.toFixed(1) + ' Feld</span>' : '';
                    return ovRowHtml(null,
                        '&#9876; ' + icon + '<b>' + escHtml(label) + '</b> ' + route + dist,
                        ovTimeHtml(e.arrival));
                }).join('');
            }
        }
        const tsEl = document.getElementById('fmh-lite-ov-updated');
        if (tsEl) tsEl.textContent = 'Stand: ' + new Date().toLocaleTimeString();
    }

    async function refreshOverviewData() {
        if (isTabHidden() || !isPanelOpen() || !isPaneActive('overview')) return;
        try {
            let mainHtml = null;
            if (isMainScreen()) mainHtml = document.documentElement.outerHTML;
            else if (!isBotProtectionBlocking()) mainHtml = await fetchMainHtmlCached(false);
            if (mainHtml) overviewBuild = parseBuildQueueTimed(mainHtml);
        } catch (_) { /* */ }
        try {
            let trainHtml = null;
            if (gd.screen === 'train') trainHtml = document.documentElement.outerHTML;
            else if (!isBotProtectionBlocking()) trainHtml = await fetchTrainHtml();
            if (trainHtml) overviewRecruit = parseRecruitQueueOrders(trainHtml);
        } catch (_) { /* */ }
        renderOverview();
    }

    function startOverviewLive() {
        if (!isPanelOpen() || isTabHidden()) return;
        renderOverview();
        refreshOverviewData();
        if (overviewTickTimer) clearInterval(overviewTickTimer);
        const tickMs = isUserEngaged() ? 1000 : 2500;
        overviewTickTimer = setInterval(() => {
            if (!isPanelOpen() || isTabHidden() || !isPaneActive('overview')) return;
            renderOverview();
        }, tickMs);
        if (overviewDataTimer) clearInterval(overviewDataTimer);
        overviewDataTimer = setInterval(refreshOverviewData, pollIntervalMs(90000));
    }
    function stopOverviewLive() {
        if (overviewTickTimer) { clearInterval(overviewTickTimer); overviewTickTimer = null; }
        if (overviewDataTimer) { clearInterval(overviewDataTimer); overviewDataTimer = null; }
    }

    function renderHub() {
        if (!isPaneActive('hub')) return;
        const listEl = document.getElementById('fmh-lite-hub-tabs');
        if (listEl) {
            const tabs = readRegistry();
            if (!tabs.length) {
                listEl.innerHTML = '<div class="hint">Keine aktiven Tabs gefunden.</div>';
            } else {
                const refCoord = hubRefCoord();
                listEl.innerHTML = tabs.map(t => {
                    const dot = (on, txt) => '<span class="pill' + (on ? ' on' : '') + '" style="padding:1px 6px;">' + txt + '</span>';
                    const me = t.tabId === TAB_ID ? ' <b>(hier)</b>' : '';
                    const smax = t.storageMax || 0;
                    const maxRes = Math.max(t.wood || 0, t.stone || 0, t.iron || 0);
                    const frac = smax ? maxRes / smax : 0;
                    const pct = Math.min(100, Math.round(frac * 100));
                    const resCol = r => '<span style="color:' + storeColor(smax ? (r / smax) : 0) + ';font-weight:600;">' + fmtNum(r) + '</span>';
                    const attack = (t.incomings || 0) > 0 ? '<span class="fmhl-alarm">&#9876; ' + t.incomings + '</span>' : '';
                    let botBadge = '';
                    if (t.botPaused) {
                        const mins = Math.max(0, Math.round(((t.botUntil || 0) - Date.now()) / 60000));
                        botBadge = '<span class="fmhl-botwarn">&#128737; Botschutz' + (mins ? ' ' + mins + 'm' : '') + '</span>';
                    }
                    let rowStyle;
                    if ((t.incomings || 0) > 0) rowStyle = 'border-color:#c81e1e;border-width:2px;background:#fff3f3;';
                    else if (t.botPaused) rowStyle = 'border-color:#d98000;border-width:2px;background:#fff8e8;';
                    else rowStyle = 'background:' + storeBg(frac) + ';';
                    const badges = (attack || botBadge) ? ' ' + attack + (attack && botBadge ? ' ' : '') + botBadge : '';
                    const storeLine = smax
                        ? '<div class="fmhl-store">' + resourceIconImg('wood') + ' ' + resCol(t.wood) +
                          ' ' + resourceIconImg('stone') + ' ' + resCol(t.stone) +
                          ' ' + resourceIconImg('iron') + ' ' + resCol(t.iron) +
                          ' <span class="hint">/ ' + fmtNum(smax) + ' (' + pct + '%)</span></div>' +
                          '<div class="fmhl-bar"><i style="width:' + pct + '%;background:' + storeColor(frac) + ';"></i></div>'
                        : '';
                    const unitRows = hubUnitsHtml(t);
                    const wallTxt = (t.wall != null)
                        ? '<span class="fmhl-wall" title="Wall">' + wallIconImg() + ' Wall ' + t.wall + '</span>'
                        : '';
                    const strTxt = (t.offStrength != null || t.defStrength != null)
                        ? '<div class="fmhl-str">Off <b>' + fmtNum(t.offStrength) + '</b> &middot; Def <b>' + fmtNum(t.defStrength) + '</b></div>'
                        : '';
                    const buildTxt = (Array.isArray(t.building) && t.building.length)
                        ? '<div class="fmhl-build" title="Aktuelle Bauschleife (Spiel)">&#128296; ' + t.building.map(escHtml).join(' · ') + '</div>'
                        : '';
                    const tplTxt = (t.buildNext && t.buildNext !== 'leer')
                        ? '<div class="fmhl-tpl" title="Nächster Schritt laut Vorlage ' + (t.buildTemplate || '?') + ' (' + escHtml(t.buildStrategy || '') + ')">' +
                            '&#128203; V' + (t.buildTemplate || '?') + ': ' + escHtml(t.buildNext) +
                            (t.buildPlan ? '<span class="hint"> · ' + escHtml(t.buildPlan) + '</span>' : '') +
                          '</div>'
                        : (t.buildQueueLen === 0
                            ? '<div class="fmhl-tpl hint">&#128203; Vorlage ' + (t.buildTemplate || '?') + ': leer</div>'
                            : '');
                    let distTxt = '';
                    if (refCoord && t.coord && t.coord !== refCoord) {
                        distTxt = ' · <b title="Distanz zur Zielkoordinate ' + refCoord + '">&#916; ' + fieldDistance(refCoord, t.coord).toFixed(1) + '</b>';
                    } else if (refCoord && t.coord && t.coord === refCoord) {
                        distTxt = ' · <b title="Zielkoordinate">&#916; 0</b>';
                    }
                    return '<div class="fmh-lite-hub-row" style="' + rowStyle + '">' +
                        '<div class="fmhl-hub-main">' +
                            '<div class="fmhl-hub-title"><b>' + escHtml(t.villageName) + '</b>' +
                            ' <span class="hint">(' + escHtml(t.coord || '?') + ')' + distTxt + '</span>' + me + badges + '</div>' +
                            '<div class="fmhl-hub-sub"><span class="hint">' + escHtml(t.playerName) + ' · ' + escHtml(t.world) + '</span>' +
                            (wallTxt ? ' ' + wallTxt : '') + '</div>' +
                            '<div class="fmhl-hub-groups">' + hubGroupBadgesHtml(t) + '</div>' +
                            '<div class="fmhl-hub-pills">' + dot(t.master, 'Bot') + dot(t.buildRun, 'Bau') + dot(t.recruitRun, 'Rekrut') + dot(t.claim, 'Belohn.') + '</div>' +
                            storeLine +
                            unitRows +
                            strTxt +
                            tplTxt +
                            buildTxt +
                        '</div>' +
                        '<button type="button" class="fmh-lite-hub-focus" data-tab="' + t.tabId + '" title="Diesen Tab anspringen">Anspringen</button>' +
                    '</div>';
                }).join('');
                listEl.querySelectorAll('.fmh-lite-hub-focus').forEach(btn => {
                    btn.addEventListener('click', () => {
                        postCommand({ type: 'tab', value: btn.getAttribute('data-tab') }, 'focus', {});
                    });
                });
            }
        }
        const logEl = document.getElementById('fmh-lite-hub-log');
        if (logEl) {
            const items = loadHubLog().slice().reverse();
            logEl.innerHTML = items.slice(0, 50).map(e => {
                const t = new Date(e.ts).toLocaleTimeString();
                return '<div style="font-size:11px;border-bottom:1px solid #eee;padding:2px 0;">' +
                    '<span style="color:#888;">' + t + '</span> <b>' + e.player + '</b>/' + e.village + ': ' + e.msg + '</div>';
            }).join('') || '<div class="hint">Noch keine Aktivität.</div>';
        }
    }

    // ── Karte (alle verbundenen Accounts als Vierecke) ────────────────────────

    const MAP_CSS =
        '.fmhl-map-toolbar{display:flex;align-items:center;gap:5px;margin-bottom:6px;flex-wrap:wrap;}' +
        '.fmhl-map-toolbar button{padding:5px 9px;font-size:12px;cursor:pointer;border:2px solid #9a7b4f;border-radius:6px;background:#fffdf8;font-weight:600;}' +
        '.fmhl-map-wrap{position:relative;width:100%;height:380px;overflow:hidden;background:linear-gradient(145deg,#c8ddb8 0%,#a8c898 45%,#94b884 100%);border:1px solid #7a6344;border-radius:8px;cursor:grab;touch-action:none;box-shadow:inset 0 0 24px rgba(40,60,30,.12);}' +
        '.fmhl-map-wrap.dragging{cursor:grabbing;}' +
        '.fmhl-map-canvas{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform;backface-visibility:hidden;}' +
        '.fmhl-map-grid-layer,.fmhl-map-sq-layer{position:absolute;left:0;top:0;pointer-events:none;}' +
        '.fmhl-map-grid-layer{z-index:0;}' +
        '.fmhl-map-sq-layer{z-index:1;pointer-events:auto;}' +
        '.fmhl-map-grid{position:absolute;pointer-events:none;box-sizing:border-box;}' +
        '.fmhl-map-grid.v{top:0;width:0;border-left:2px solid rgba(38,28,18,.58);transform:translateX(-1px);}' +
        '.fmhl-map-grid.h{left:0;height:0;border-top:2px solid rgba(38,28,18,.58);transform:translateY(-1px);}' +
        '.fmhl-map-grid.edge.v{border-left-width:3px;border-left-color:rgba(18,12,8,.85);}' +
        '.fmhl-map-grid.edge.h{border-top-width:3px;border-top-color:rgba(18,12,8,.85);}' +
        '.fmhl-map-kont{position:absolute;pointer-events:none;z-index:0;font-size:12px;font-weight:800;letter-spacing:.05em;color:rgba(28,20,12,.34);user-select:none;line-height:1;text-shadow:0 1px 0 rgba(255,255,255,.28);}' +
        '.fmhl-map-sq{position:absolute;box-sizing:border-box;border:1px solid rgba(0,0,0,.4);border-radius:2px;z-index:2;cursor:pointer;transition:transform .1s ease,box-shadow .1s ease;}' +
        '.fmhl-map-sq:hover,.fmhl-map-sq.hov{transform:scale(1.45);z-index:6;box-shadow:0 0 0 1px rgba(255,255,255,.55),0 2px 8px rgba(0,0,0,.35);}' +
        '.fmhl-map-sq.sel{transform:scale(1.55);z-index:7;box-shadow:0 0 0 2px #c9a227,0 0 0 4px rgba(201,162,39,.35),0 3px 10px rgba(0,0,0,.4);}' +
        '.fmhl-map-sq.me{box-shadow:0 0 0 2px #1d6f1d;z-index:4;}' +
        '.fmhl-map-sq.me.sel{box-shadow:0 0 0 2px #c9a227,0 0 0 4px rgba(201,162,39,.35),0 0 0 6px #1d6f1d;}' +
        '.fmhl-map-sq.alarm{outline:2px solid #c81e1e;outline-offset:1px;z-index:3;}' +
        '.fmhl-map-sq.botwarn{outline:2px solid #d98000;outline-offset:1px;}' +
        '.fmhl-map-num{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:8px;font-weight:700;color:#fff;text-shadow:0 0 2px #000;pointer-events:none;line-height:1;}' +
        '.fmhl-map-tip{position:fixed;z-index:2147483647;pointer-events:none;display:flex;flex-direction:column;align-items:stretch;transform:translate(-50%,calc(-100% - 12px));filter:drop-shadow(0 8px 18px rgba(0,0,0,.5));}' +
        '.fmhl-map-tip-has-inc .fmhl-map-pop{border-radius:3px 3px 0 0;border-bottom:none;}' +
        '.fmhl-map-tip-has-inc .fmhl-map-pop-ft{border-bottom:none;}' +
        '.fmhl-map-pop{width:max-content;max-width:min(520px,92vw);min-width:340px;background:#f3e3bb;border:2px solid #8b6914;border-radius:3px;overflow:hidden;font-size:11px;color:#2a1f12;line-height:1.35;font-family:"Segoe UI",Tahoma,sans-serif;}' +
        '.fmhl-map-pop-title{padding:5px 10px;font-weight:700;font-size:12px;color:#3d2914;background:linear-gradient(180deg,#dbc492,#c9a86c);border-bottom:1px solid #8b6914;text-align:center;white-space:nowrap;}' +
        '.fmhl-map-pop-body{padding:0;}' +
        '.fmhl-map-pop-info{width:100%;border-collapse:collapse;font-size:11px;}' +
        '.fmhl-map-pop-info td{padding:3px 8px;border-bottom:1px solid #dcc99a;vertical-align:top;}' +
        '.fmhl-map-pop-info td:first-child{color:#6b5340;width:72px;white-space:nowrap;}' +
        '.fmhl-map-pop-info td:last-child{font-weight:600;text-align:right;}' +
        '.fmhl-map-pop-strip{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;padding:6px 10px;background:#ebe0c4;border-top:1px solid #c9b07a;border-bottom:1px solid #c9b07a;}' +
        '.fmhl-map-pop-strip span{display:inline-flex;align-items:center;gap:3px;font-weight:700;font-size:11px;white-space:nowrap;}' +
        '.fmhl-map-pop-sec{padding:5px 8px 6px;border-bottom:1px solid #dcc99a;}' +
        '.fmhl-map-pop-sec-h{font-size:10px;font-weight:700;color:#6b5340;margin:0 0 4px;text-transform:uppercase;letter-spacing:.03em;}' +
        '.fmhl-map-pop-utable{width:100%;border-collapse:collapse;table-layout:fixed;}' +
        '.fmhl-map-pop-utable td{text-align:center;padding:2px 1px;vertical-align:middle;width:12.5%;}' +
        '.fmhl-map-pop-utable .cnt{font-size:10px;font-weight:700;line-height:1.15;font-variant-numeric:tabular-nums;}' +
        '.fmhl-map-pop-utable .cnt.z{color:#888;font-weight:500;}' +
        '.fmhl-map-pop-bgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(32px,1fr));gap:4px 2px;justify-items:center;}' +
        '.fmhl-map-pop-bcell{width:32px;text-align:center;}' +
        '.fmhl-map-pop-bcell .blv{font-size:9px;font-weight:700;line-height:1.15;color:#2a1f12;font-variant-numeric:tabular-nums;}' +
        '.fmhl-map-pop-bcell .blv.z{color:#888;font-weight:500;}' +
        '.fmhl-map-pop .fmhl-uimg,.fmhl-map-pop .fmhl-bimg,.fmhl-map-pop .fmhl-rimg,.fmhl-map-pop .fmhl-wimg,' +
        '.fmhl-map-detail .fmhl-uimg,.fmhl-map-detail .fmhl-bimg,.fmhl-map-detail .fmhl-rimg,.fmhl-map-detail .fmhl-wimg,' +
        '#fmh-lite-map .fmhl-uimg,#fmh-lite-map .fmhl-bimg,#fmh-lite-map .fmhl-rimg,#fmh-lite-map .fmhl-wimg{' +
            'width:20px;height:20px;object-fit:contain;vertical-align:middle;flex-shrink:0;display:block;margin:0 auto;}' +
        '.fmhl-map-pop-strip span img,.fmhl-map-detail .fmhl-store img,.fmhl-map-detail .fmhl-u img,' +
        '#fmh-lite-map .fmhl-map-pop-strip span img,#fmh-lite-map .fmhl-map-detail .fmhl-store img,#fmh-lite-map .fmhl-map-detail .fmhl-u img{' +
            'width:20px;height:20px;object-fit:contain;vertical-align:middle;flex-shrink:0;}' +
        '.fmhl-map-pop-alert,.fmhl-map-pop-warn{padding:4px 10px;font-size:10px;font-weight:700;border-top:1px solid #dcc99a;}' +
        '.fmhl-map-pop-alert{color:#a01818;background:#f5d6d6;}' +
        '.fmhl-map-pop-warn{color:#7a4a00;background:#f5e8c8;}' +
        '.fmhl-map-pop-ft{padding:3px 8px;font-size:9px;color:#7a6348;text-align:center;background:#ebe0c4;border-top:1px solid #c9b07a;}' +
        '.fmhl-map-detail{margin-top:8px;display:none;border:2px solid #6b4f2a;border-radius:8px;background:linear-gradient(180deg,#fffdf8,#f3ead8);overflow:hidden;max-width:100%;}' +
        '.fmhl-map-detail-hd{display:flex;align-items:center;gap:8px;padding:8px 10px;background:linear-gradient(180deg,#5c4020,#4a3318);color:#f3ead8;}' +
        '.fmhl-map-detail-hd .fmhl-map-detail-title{flex:1;min-width:0;}' +
        '.fmhl-map-detail-hd b{font-size:13px;display:block;}' +
        '.fmhl-map-detail-hd .hint{font-size:10px;opacity:.85;}' +
        '.fmhl-map-detail-close{background:rgba(255,255,255,.15);border:1px solid rgba(255,255,255,.25);color:#fff;border-radius:4px;padding:3px 8px;cursor:pointer;font-size:11px;}' +
        '.fmhl-map-detail-body{padding:10px;display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;font-size:11px;}' +
        '.fmhl-map-detail-block{background:#fff;border:1px solid #d4c4a0;border-radius:6px;padding:8px;}' +
        '.fmhl-map-detail-block.wide{grid-column:1/-1;}' +
        '.fmhl-map-detail-block h4{margin:0 0 6px;font-size:10px;text-transform:uppercase;letter-spacing:.04em;color:#6b5340;}' +
        '.fmhl-map-detail-actions{display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px;border-top:1px solid #d4c4a0;background:#ebe2d2;}' +
        '.fmhl-map-detail-actions button{padding:6px 12px;font-size:11px;font-weight:600;border:2px solid #9a7b4f;border-radius:6px;background:#fffdf8;cursor:pointer;}' +
        '.fmhl-map-detail-actions button.primary{background:#2f6b28;border-color:#2f6b28;color:#fff;}' +
        '.fmhl-map-detail .fmhl-units{display:flex;flex-wrap:wrap;gap:4px 10px;margin-top:2px;}' +
        '.fmhl-map-detail .fmhl-u{display:inline-flex;align-items:center;gap:3px;font-size:11px;font-weight:700;color:#2f2417;min-width:42px;}' +
        '.fmhl-map-detail .fmhl-u b{font-variant-numeric:tabular-nums;}' +
        '.fmhl-map-detail .fmhl-u.z{opacity:.42;}' +
        '.fmhl-map-detail .fmhl-store{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;font-size:11px;font-weight:600;line-height:1.4;}' +
        '.fmhl-map-inc-panel{background:linear-gradient(180deg,#4a1515 0%,#2f0d0d 100%);border:2px solid #9a2828;color:#f8e8e8;}' +
        '.fmhl-map-inc-panel.hover{border-radius:0 0 6px 6px;border-top:1px solid rgba(255,200,200,.15);}' +
        '.fmhl-map-inc-panel.detail{border-top:none;border-bottom:2px solid #6b4f2a;}' +
        '.fmhl-map-inc-panel-h{padding:6px 12px;font-size:10px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:#ffc8c8;border-bottom:1px solid rgba(255,255,255,.1);}' +
        '.fmhl-map-inc-head{display:grid;grid-template-columns:minmax(110px,1.1fr) minmax(90px,1fr) 72px 68px;gap:8px;padding:4px 12px;font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:rgba(255,200,200,.55);border-bottom:1px solid rgba(255,255,255,.08);}' +
        '.fmhl-map-inc-list{display:flex;flex-direction:column;}' +
        '.fmhl-map-inc-panel.hover .fmhl-map-inc-list{max-height:none;}' +
        '.fmhl-map-inc-panel.detail .fmhl-map-inc-list{max-height:none;}' +
        '.fmhl-map-inc-item{display:grid;grid-template-columns:minmax(110px,1.1fr) minmax(90px,1fr) 72px 68px;gap:8px;align-items:center;padding:8px 12px;border-top:1px solid rgba(255,255,255,.07);font-size:11px;line-height:1.3;}' +
        '.fmhl-map-inc-panel.hover .fmhl-map-inc-item{grid-template-columns:1fr auto auto;}' +
        '.fmhl-map-inc-item:first-child{border-top:none;}' +
        '.fmhl-map-inc-item.placeholder{opacity:.75;font-style:italic;}' +
        '.fmhl-map-inc-unit{display:flex;align-items:center;gap:6px;font-weight:700;color:#fff;min-width:0;}' +
        '.fmhl-map-inc-unit .fmhl-uimg{width:22px;height:22px;flex-shrink:0;}' +
        '.fmhl-map-inc-unit-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}' +
        '.fmhl-map-inc-from{font-size:10px;color:rgba(255,220,220,.82);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}' +
        '.fmhl-map-inc-player{display:block;font-size:9px;color:rgba(255,200,200,.55);font-weight:500;}' +
        '.fmhl-map-inc-time{text-align:right;white-space:nowrap;}' +
        '.fmhl-map-inc-clock{display:block;font-size:10px;color:rgba(255,200,200,.65);font-variant-numeric:tabular-nums;}' +
        '.fmhl-map-inc-countdown{display:block;font-size:13px;font-weight:800;color:#ffb0b0;font-variant-numeric:tabular-nums;letter-spacing:.02em;}' +
        '.fmhl-map-grp{display:inline-block;padding:2px 7px;border-radius:4px;font-size:10px;font-weight:700;color:#fff;text-shadow:0 1px 1px rgba(0,0,0,.35);}';

    function ensureMapStyles() {
        const ver = '1.0.9';
        if (window.__fmhMapCssVer === ver) return;
        window.__fmhMapCssVer = ver;
        GM_addStyle(MAP_CSS);
    }

    let mapPopout = null;
    let mapPopoutTimer = null;
    const MAP_WORLD = 1000; // Koordinaten 0–999
    const MAP_FIELD_PX = 7;
    const MAP_GROUP_COLORS = { off: '#c81e1e', deff: '#2f6bd1', custom: '#2f6b28', minenproxy: '#2f6b28' };
    const MAP_POP_UNITS = ['spear', 'sword', 'axe', 'spy', 'light', 'heavy', 'ram', 'catapult'];
    const MAP_POP_BUILDINGS = ['main', 'barracks', 'stable', 'garage', 'church', 'smith', 'place', 'statue',
        'market', 'wood', 'stone', 'iron', 'farm', 'storage', 'hide', 'wall', 'watchtower', 'snob'];
    let mapGridHtmlCache = null;

    function mapContinentLabel(cx, cy) {
        return 'K' + cy + cx;
    }

    function buildMapGridHtml() {
        if (mapGridHtmlCache) return mapGridHtmlCache;
        const w = MAP_WORLD * MAP_FIELD_PX, h = MAP_WORLD * MAP_FIELD_PX;
        let grid = '';
        for (let i = 0; i <= 10; i++) {
            const pos = i * 100 * MAP_FIELD_PX;
            const edge = i === 0 || i === 10 ? ' edge' : '';
            grid += '<div class="fmhl-map-grid v' + edge + '" style="left:' + pos + 'px;height:' + h + 'px;"></div>';
            grid += '<div class="fmhl-map-grid h' + edge + '" style="top:' + pos + 'px;width:' + w + 'px;"></div>';
        }
        for (let cy = 0; cy < 10; cy++) {
            for (let cx = 0; cx < 10; cx++) {
                grid += '<div class="fmhl-map-kont" style="left:' + (cx * 100 * MAP_FIELD_PX + 5) + 'px;top:' + (cy * 100 * MAP_FIELD_PX + 4) + 'px;">' +
                    mapContinentLabel(cx, cy) + '</div>';
            }
        }
        mapGridHtmlCache = grid;
        return grid;
    }

    function mapVillages() {
        return readRegistry().map(t => {
            const p = String(t.coord || '').split('|');
            const x = parseInt(p[0], 10), y = parseInt(p[1], 10);
            if (isNaN(x) || isNaN(y)) return null;
            const v = Object.assign({}, t);
            v._x = x; v._y = y;
            if (v.tabId === TAB_ID) {
                if (gd.village && gd.village.buildings) v.buildingLevels = Object.assign({}, gd.village.buildings);
                const res = liveResources();
                v.wood = res.wood; v.stone = res.stone; v.iron = res.iron;
                v.pop = res.pop; v.popMax = res.popMax;
            }
            return v;
        }).filter(Boolean);
    }

    function mapVillageCanvasSig(t) {
        return mapVillageKey(t) + '@' + t._x + ',' + t._y + ';' + mapIncomingCount(t) + ';' +
            (t.botPaused ? 1 : 0) + ';' + getEntryGroups(t).join('+') + ';' + (t.tabId === TAB_ID ? 1 : 0);
    }

    function mapVillageDetailSig(t) {
        const u = t.units || {};
        const uk = MAP_POP_UNITS.map(x => u[x] != null ? u[x] : 0).join(',');
        const bl = t.buildingLevels || {};
        const bk = mapPopBuildingsFiltered().map(n => bl[n] != null ? bl[n] : 0).join(',');
        const inc = mapIncomingsForVillage(t).map(e => e.cmdId + '@' + e.arrival).join(',');
        return mapVillageCanvasSig(t) + '|' + uk + '|' + (t.wood || 0) + '|' + (t.stone || 0) + '|' +
            (t.iron || 0) + '|' + bk + '|' + (Array.isArray(t.building) ? t.building.join(',') : '') + '|' + inc;
    }

    function mapFitBounds(list) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        list.forEach(v => {
            if (v._x < minX) minX = v._x; if (v._x > maxX) maxX = v._x;
            if (v._y < minY) minY = v._y; if (v._y > maxY) maxY = v._y;
        });
        if (!isFinite(minX)) return { minX: 480, maxX: 520, minY: 480, maxY: 520 };
        const pad = 20;
        return {
            minX: Math.max(0, minX - pad),
            maxX: Math.min(MAP_WORLD - 1, maxX + pad),
            minY: Math.max(0, minY - pad),
            maxY: Math.min(MAP_WORLD - 1, maxY + pad)
        };
    }

    function mapGroupBadge(group) {
        let col = MAP_GROUP_COLORS.custom;
        if (group === 'off') col = MAP_GROUP_COLORS.off;
        else if (group === 'deff') col = MAP_GROUP_COLORS.deff;
        return '<span class="fmhl-map-grp" style="background:' + col + ';">' + escHtml(groupLabel(group)) + '</span>';
    }

    // Färbung nach Dorf-Gruppe; eigenes Dorf weiß hervorgehoben.
    function mapSquareColor(t) {
        if (t.tabId === TAB_ID) return '#ffffff';
        return mapPrimaryGroupColor(t);
    }

    function mapVillageKey(t) {
        return registryVillageKey(t);
    }

    /** Karten-UI: Truppen anpinnen, damit Refresh-Zyklen sie nicht wieder leeren. */
    function mapVillageForDisplay(t, pinStore) {
        if (!t) return t;
        let v = enrichHubEntry(t, t.tabId === TAB_ID ? homeUnitsCache : null);
        const key = mapVillageKey(v);
        if (unitsHaveCounts(v.units)) {
            if (pinStore) pinStore[key] = { units: Object.assign({}, v.units), at: v.unitsAt || Date.now() };
            return v;
        }
        const pin = pinStore && pinStore[key];
        if (pin && validUnits(pin.units) && unitsHaveCounts(pin.units)) {
            v = Object.assign({}, v, { units: pin.units, unitsAt: pin.at || 0 });
            const str = computeStrengths(v.units);
            v.offStrength = str.off;
            v.defStrength = str.def;
        }
        return v;
    }

    const mapPullLocks = {};

    function mapEntryFromRegistry(t) {
        const key = mapVillageKey(t);
        let e = readRegistry().find(v => mapVillageKey(v) === key);
        if (!e) e = t;
        const v = Object.assign({}, e);
        if (t._x != null) v._x = t._x;
        if (t._y != null) v._y = t._y;
        if (v._x == null || v._y == null) {
            const p = String(v.coord || '').split('|');
            v._x = parseInt(p[0], 10);
            v._y = parseInt(p[1], 10);
        }
        return v;
    }

    /** Sofort-Snapshot aus live DOM (nur dieser Tab / dieses Dorf). */
    function mapLiveEntryOwnTab(t) {
        const v = mapEntryFromRegistry(t);
        if (gd.village && gd.village.buildings) v.buildingLevels = Object.assign({}, gd.village.buildings);
        const res = liveResources();
        v.wood = res.wood;
        v.stone = res.stone;
        v.iron = res.iron;
        v.pop = res.pop;
        v.popMax = res.popMax;
        v.incomings = countIncomingsForCurrentVillage();
        v.wall = getWallLevel();
        v.building = lastBuildQueue.map(i => i.label);
        const live = snapUnitsFromLiveDom();
        if (live) {
            v.units = live;
            v.unitsAt = Date.now();
            const str = computeStrengths(live);
            v.offStrength = str.off;
            v.defStrength = str.def;
        } else {
            const enriched = enrichHubEntry(v, homeUnitsCache);
            Object.assign(v, enriched);
        }
        return v;
    }

    /** Hover/Klick: frische Daten – eigenes Dorf sofort, andere Tabs per Befehl. */
    async function mapPullVillageData(t, force) {
        if (isBatchBusy()) return enrichHubEntry(mapEntryFromRegistry(t), null);
        const key = mapVillageKey(t);
        if (mapPullLocks[key]) return mapPullLocks[key];
        const job = (async () => {
            try {
                if (t.tabId === TAB_ID) {
                    let v = mapLiveEntryOwnTab(t);
                    if (force || !unitsHaveCounts(v.units)) {
                        await refreshHomeUnits(force || !unitsHaveCounts(homeUnitsCache));
                        writeOwnRegistry();
                        v = mapLiveEntryOwnTab(t);
                    } else {
                        writeOwnRegistry();
                    }
                    return v;
                }
                postCommand({ type: 'tab', value: t.tabId }, 'refreshVillageData', {
                    force: !!force,
                    villageId: t.villageId
                });
                const wantUnits = force || !unitsHaveCounts(t.units);
                const deadline = Date.now() + (wantUnits ? 8000 : 3500);
                const baseUnitsAt = t.unitsAt || 0;
                while (Date.now() < deadline) {
                    await sleep(250);
                    const v = enrichHubEntry(mapEntryFromRegistry(t), null);
                    if (wantUnits && unitsHaveCounts(v.units) && (v.unitsAt || 0) > baseUnitsAt) return v;
                    if (!wantUnits && (v.ts || 0) > (t.ts || 0)) return v;
                }
                return enrichHubEntry(mapEntryFromRegistry(t), null);
            } finally {
                delete mapPullLocks[key];
            }
        })();
        mapPullLocks[key] = job;
        return job;
    }

    function mapGameUrl(t) {
        if (!t.world || !t.villageId) return '';
        return 'https://' + t.world + '.die-staemme.de/game.php?village=' + t.villageId +
            '&screen=map&x=' + t._x + '&y=' + t._y;
    }

    function mapHoverResourceStrip(t) {
        const smax = t.storageMax || 0;
        const maxR = Math.max(t.wood || 0, t.stone || 0, t.iron || 0);
        let html = '<div class="fmhl-map-pop-strip">' +
            '<span>' + resourceIconImg('wood') + fmtNum(t.wood || 0) + '</span>' +
            '<span>' + resourceIconImg('stone') + fmtNum(t.stone || 0) + '</span>' +
            '<span>' + resourceIconImg('iron') + fmtNum(t.iron || 0) + '</span>';
        if (smax) html += '<span>' + storageIconImg() + fmtNum(maxR) + '<span style="font-weight:500;color:#6b5340;"> / ' + fmtNum(smax) + '</span></span>';
        if (t.pop != null && t.popMax) html += '<span>' + farmIconImg() + fmtNum(t.pop) + '<span style="font-weight:500;color:#6b5340;">/' + fmtNum(t.popMax) + '</span></span>';
        return html + '</div>';
    }

    function mapHoverUnitTable(t) {
        const u = t.units || {};
        let icons = '', counts = '';
        MAP_POP_UNITS.forEach(unit => {
            const n = u[unit] != null ? u[unit] : 0;
            icons += '<td>' + unitIconImg(unit, 'fmhl-uimg') + '</td>';
            counts += '<td class="cnt' + (n > 0 ? '' : ' z') + '">' + fmtNum(n) + '</td>';
        });
        return '<div class="fmhl-map-pop-sec"><div class="fmhl-map-pop-sec-h">Truppen im Dorf</div>' +
            '<table class="fmhl-map-pop-utable"><tr>' + icons + '</tr><tr>' + counts + '</tr></table></div>';
    }

    function mapPopBuildingsFiltered() {
        const worldActive = getCachedWorldActiveBuildings();
        if (!worldActive) return MAP_POP_BUILDINGS;
        return MAP_POP_BUILDINGS.filter(name => worldActive[name]);
    }

    function mapHoverBuildingGrid(t) {
        const bl = t.buildingLevels;
        if (!bl || typeof bl !== 'object') return '';
        let cells = '';
        mapPopBuildingsFiltered().forEach(name => {
            const lv = parseInt(bl[name], 10) || 0;
            cells += '<div class="fmhl-map-pop-bcell">' + buildingIconImg(name, lv) +
                '<div class="blv' + (lv > 0 ? '' : ' z') + '">' + lv + '</div></div>';
        });
        if (!cells) return '';
        return '<div class="fmhl-map-pop-sec"><div class="fmhl-map-pop-sec-h">Gebäude</div><div class="fmhl-map-pop-bgrid">' + cells + '</div></div>';
    }

    /** Hover-Übersicht wie Die-Stämme-Karten-Popup (Pergament, Ressourcen, Truppen- & Gebäude-Icons). */
    function mapHoverPopupHtml(t) {
        const kont = mapContinentLabel(Math.floor(t._x / 100), Math.floor(t._y / 100));
        const coord = t.coord || (t._x + '|' + t._y);
        const me = t.tabId === TAB_ID ? ' ★' : '';
        const strTxt = (t.offStrength != null || t.defStrength != null)
            ? 'Off ' + fmtNum(t.offStrength) + ' · Def ' + fmtNum(t.defStrength) : '—';
        const botTxt = [t.master ? 'Bot' : '', t.buildRun ? 'Bau' : '', t.recruitRun ? 'Rekrut' : ''].filter(Boolean).join(' · ') || '—';
        let alerts = '';
        if (t.botPaused) {
            const mins = Math.max(0, Math.round(((t.botUntil || 0) - Date.now()) / 60000));
            alerts += '<div class="fmhl-map-pop-warn">&#128737; Botschutz' + (mins ? ' ~' + mins + ' Min' : '') + '</div>';
        }
        const buildTxt = (Array.isArray(t.building) && t.building.length)
            ? t.building.slice(0, 4).map(escHtml).join(' · ') : '—';
        const tplTxt = (t.buildNext && t.buildNext !== 'leer')
            ? escHtml('V' + (t.buildTemplate || '?') + ': ' + t.buildNext)
            : (t.buildQueueLen === 0 ? 'V' + (t.buildTemplate || '?') + ': leer' : '—');
        return '<div class="fmhl-map-pop">' +
            '<div class="fmhl-map-pop-title">' + escHtml(t.villageName || '?') + ' (' + escHtml(coord) + ') ' + kont + me + '</div>' +
            '<div class="fmhl-map-pop-body">' +
                '<table class="fmhl-map-pop-info">' +
                    '<tr><td>Besitzer</td><td>' + escHtml(t.playerName || '?') + ' · ' + escHtml(t.world || '') + '</td></tr>' +
                    '<tr><td>Gruppe</td><td>' + mapGroupBadgesHtml(t) + '</td></tr>' +
                    '<tr><td>Stärke</td><td>' + strTxt + '</td></tr>' +
                    '<tr><td>Bot</td><td>' + botTxt + '</td></tr>' +
                    '<tr><td>Vorlage</td><td style="font-weight:500;font-size:10px;">' + tplTxt + '</td></tr>' +
                    '<tr><td>Bauschl.</td><td style="font-weight:500;font-size:10px;">' + buildTxt + '</td></tr>' +
                '</table>' +
                mapHoverResourceStrip(t) +
                mapHoverUnitTable(t) +
                mapHoverBuildingGrid(t) +
                alerts +
            '</div>' +
            '<div class="fmhl-map-pop-ft">Klicken für ausführliche Dorfübersicht</div>' +
            '</div>';
    }

    function mapUnitsBlockHtml(t) {
        return '<div class="fmhl-map-detail-block wide"><h4>Truppen zu Hause</h4>' + hubUnitsHtml(t) + '</div>';
    }

    /** Gepinnte Dorfübersicht nach Klick – wie Kontextmenü → Dorfübersicht im Spiel. */
    function mapDetailPanelHtml(t) {
        const col = mapPrimaryGroupColor(t);
        const kont = mapContinentLabel(Math.floor(t._x / 100), Math.floor(t._y / 100));
        const smax = t.storageMax || 0;
        const maxR = Math.max(t.wood || 0, t.stone || 0, t.iron || 0);
        const pct = smax ? Math.min(100, Math.round(maxR / smax * 100)) : 0;
        const dot = (on, txt) => '<span class="pill' + (on ? ' on' : '') + '" style="padding:1px 6px;font-size:10px;">' + txt + '</span>';
        const resCol = r => '<span style="color:' + storeColor(smax ? r / smax : 0) + ';font-weight:600;">' + fmtNum(r) + '</span>';
        const storeBlock = smax
            ? '<div class="fmhl-map-detail-block wide">' +
                '<h4>Rohstoffe</h4>' +
                '<div class="fmhl-store">' +
                    resourceIconImg('wood') + ' ' + resCol(t.wood) + ' · ' +
                    resourceIconImg('stone') + ' ' + resCol(t.stone) + ' · ' +
                    resourceIconImg('iron') + ' ' + resCol(t.iron) +
                    ' <span class="hint">/ ' + fmtNum(smax) + ' (' + pct + '%)</span>' +
                '</div>' +
                '<div class="fmhl-bar" style="height:6px;background:#d8cbb0;border-radius:3px;margin-top:4px;overflow:hidden;">' +
                    '<i style="display:block;height:100%;width:' + pct + '%;background:' + storeColor(maxR / smax) + ';"></i>' +
                '</div>' +
              '</div>'
            : '';
        const unitsBlock = mapUnitsBlockHtml(t);
        const buildBlock = (Array.isArray(t.building) && t.building.length)
            ? '<div class="fmhl-map-detail-block wide"><h4>Bauschleife (Spiel)</h4>&#128296; ' + t.building.map(escHtml).join(' · ') + '</div>'
            : '';
        const tplBlock = (t.buildNext && t.buildNext !== 'leer')
            ? '<div class="fmhl-map-detail-block wide"><h4>Vorlage ' + (t.buildTemplate || '?') + ' (' + escHtml(t.buildStrategy || '') + ')</h4>' +
                '&#128203; ' + escHtml(t.buildNext) +
                (t.buildPlan ? '<div class="hint" style="margin-top:4px;">' + escHtml(t.buildPlan) + '</div>' : '') +
              '</div>'
            : '';
        const wallBlock = (t.wall != null)
            ? '<div class="fmhl-map-detail-block"><h4>Wall</h4>' + wallIconImg() + ' Stufe <b>' + t.wall + '</b></div>'
            : '';
        const strBlock = (t.offStrength != null || t.defStrength != null)
            ? '<div class="fmhl-map-detail-block"><h4>Stärke</h4>Off <b>' + fmtNum(t.offStrength) + '</b><br/>Def <b>' + fmtNum(t.defStrength) + '</b></div>'
            : '';
        const incPanel = mapIncomingPanelHtml(t, 'detail');
        const statusBlock = '<div class="fmhl-map-detail-block wide"><h4>Bot-Status</h4>' +
            dot(t.master, 'Master') + dot(t.buildRun, 'Bau') + dot(t.recruitRun, 'Rekrut') + dot(t.claim, 'Belohn.') +
            (t.botPaused ? ' <span class="fmhl-botwarn">&#128737; Botschutz</span>' : '') +
            '</div>';
        const grpTxt = getEntryGroups(t).map(g => escHtml(groupLabel(g))).join(', ');
        const gameUrl = mapGameUrl(t);
        return '<div class="fmhl-map-detail-hd" style="border-left:6px solid ' + col + ';">' +
                '<div class="fmhl-map-detail-title">' +
                    '<b>' + escHtml(t.villageName || '?') + '</b>' +
                    '<span class="hint">' + escHtml(t.playerName || '') + ' · ' + escHtml(t.world || '') +
                        ' · ' + escHtml(t.coord || '') + ' · ' + kont +
                        (grpTxt ? ' · ' + grpTxt : '') + '</span>' +
                '</div>' +
                '<button type="button" class="fmhl-map-detail-close" data-map-close title="Schließen">&#10005;</button>' +
            '</div>' +
            incPanel +
            '<div class="fmhl-map-detail-body">' +
                statusBlock + storeBlock + strBlock + wallBlock + unitsBlock + tplBlock + buildBlock +
            '</div>' +
            '<div class="fmhl-map-detail-actions">' +
                '<button type="button" class="primary" data-map-focus>Tab anspringen</button>' +
                (gameUrl ? '<button type="button" data-map-game>Im Spiel öffnen</button>' : '') +
            '</div>';
    }

    function bindMapDetailPanel(host, panel, t) {
        const closeBtn = panel.querySelector('[data-map-close]');
        const focusBtn = panel.querySelector('[data-map-focus]');
        const gameBtn = panel.querySelector('[data-map-game]');
        if (closeBtn) closeBtn.addEventListener('click', () => {
            panel.style.display = 'none';
            host.__mapState.selectedKey = null;
            host.querySelectorAll('.fmhl-map-sq.sel').forEach(el => el.classList.remove('sel'));
        });
        if (focusBtn) focusBtn.addEventListener('click', () => {
            postCommand({ type: 'tab', value: t.tabId }, 'focus', {});
            hubLog('Karte → Tab angesprungen: ' + t.villageName);
        });
        if (gameBtn) gameBtn.addEventListener('click', () => {
            const url = mapGameUrl(t);
            if (url) window.open(url, '_blank');
        });
    }

    // Baut die Karte einmalig in ein Host-Element (funktioniert in Panel und Popout-Fenster).
    function setupMap(host) {
        ensureMapStyles();
        const doc = host.ownerDocument;
        const win = doc.defaultView || window;
        host.innerHTML =
            '<div class="fmhl-map-toolbar">' +
                '<button type="button" data-mz="in" title="Hineinzoomen">+</button>' +
                '<button type="button" data-mz="out" title="Herauszoomen">&#8722;</button>' +
                '<button type="button" data-mz="fit">Dörfer</button>' +
                '<button type="button" data-mz="world" title="Ganze Welt 0–999">Welt</button>' +
                (host.dataset.popout ? '' : '<button type="button" data-mz="pop">Popout</button>') +
                '<span class="hint" data-mzinfo style="margin-left:auto;"></span>' +
            '</div>' +
            '<div class="fmhl-map-wrap"><div class="fmhl-map-canvas">' +
                '<div class="fmhl-map-grid-layer">' + buildMapGridHtml() + '</div>' +
                '<div class="fmhl-map-sq-layer"></div>' +
            '</div></div>' +
            '<div class="fmhl-map-tip" style="display:none;"></div>' +
            '<div class="fmhl-map-detail" style="display:none;"></div>';
        const wrap = host.querySelector('.fmhl-map-wrap');
        const canvas = host.querySelector('.fmhl-map-canvas');
        const sqLayer = host.querySelector('.fmhl-map-sq-layer');
        const tip = host.querySelector('.fmhl-map-tip');
        const detail = host.querySelector('.fmhl-map-detail');
        const info = host.querySelector('[data-mzinfo]');
        const st = host.__mapState || (host.__mapState = { zoom: 1, panX: 0, panY: 0, fitted: false, selectedKey: null, unitPin: {} });
        if (!st.unitPin) st.unitPin = {};
        let data = [];
        let hoverSq = null;
        let sqPointer = null;
        let hoverPullTimer = null;

        const villageForUi = t => mapVillageForDisplay(t, st.unitPin);

        const renderHover = (t, sq) => {
            t = villageForUi(t);
            hoverSq = sq;
            sq.classList.add('hov');
            const sig = mapVillageDetailSig(t);
            if (st.hoverSig !== sig || tip.style.display === 'none') {
                st.hoverKey = mapVillageKey(t);
                st.hoverSig = sig;
                const incPanel = mapIncomingPanelHtml(t, 'hover');
                tip.innerHTML = mapHoverPopupHtml(t) + incPanel;
                tip.classList.toggle('fmhl-map-tip-has-inc', !!incPanel);
            } else {
                mapRefreshIncCountdowns(tip);
            }
            tip.style.display = 'block';
            win.requestAnimationFrame(() => positionHoverTip(sq));
        };

        const renderDetail = t => {
            t = villageForUi(t);
            detail.innerHTML = mapDetailPanelHtml(t);
            st.detailPanelSig = mapVillageDetailSig(t);
            bindMapDetailPanel(host, detail, t);
        };

        const scheduleMapPull = (t, sq, mode) => {
            const key = mapVillageKey(t);
            st.pullTargetKey = key;
            if (hoverPullTimer) clearTimeout(hoverPullTimer);
            const delay = mode === 'hover' ? 80 : 0;
            const run = () => {
                const force = mode === 'detail';
                mapPullVillageData(t, force).then(fresh => {
                    if (!fresh) return;
                    if (st.pullTargetKey !== key) return;
                    const idx = data.findIndex(v => mapVillageKey(v) === key);
                    if (idx >= 0) {
                        fresh._x = data[idx]._x;
                        fresh._y = data[idx]._y;
                        data[idx] = fresh;
                    }
                    const ui = villageForUi(fresh);
                    if (mode === 'hover') {
                        if (!hoverSq || tip.style.display === 'none') return;
                        if (mapVillageKey(data[+hoverSq.dataset.i]) !== key) return;
                        st.hoverSig = '';
                        renderHover(ui, hoverSq);
                    } else if (st.selectedKey === key && detail.style.display !== 'none') {
                        st.detailPanelSig = '';
                        renderDetail(ui);
                    }
                }).catch(() => { /* */ });
            };
            if (delay) hoverPullTimer = setTimeout(run, delay);
            else run();
        };

        const apply = () => { canvas.style.transform = 'translate(' + st.panX + 'px,' + st.panY + 'px) scale(' + st.zoom + ')'; };

        function positionHoverTip(sq) {
            if (!sq || tip.style.display === 'none') return;
            const sr = sq.getBoundingClientRect();
            let x = sr.left + sr.width / 2, y = sr.top;
            const r = tip.getBoundingClientRect();
            if (x - r.width / 2 < 4) x = r.width / 2 + 4;
            if (x + r.width / 2 > win.innerWidth - 4) x = win.innerWidth - r.width / 2 - 4;
            if (y - r.height < 4) y = sr.bottom + r.height + 12;
            tip.style.left = x + 'px';
            tip.style.top = y + 'px';
        }

        function showHoverTip(t, sq) {
            if (t.tabId === TAB_ID) t = mapLiveEntryOwnTab(t);
            ensureVillageIncomingsLoaded(t);
            renderHover(t, sq);
            scheduleMapPull(t, sq, 'hover');
        }

        function hideHoverTip() {
            if (hoverSq) hoverSq.classList.remove('hov');
            hoverSq = null;
            st.hoverKey = null;
            st.hoverSig = '';
            st.pullTargetKey = null;
            if (hoverPullTimer) clearTimeout(hoverPullTimer);
            tip.style.display = 'none';
        }

        function refreshHoverIfVisible() {
            if (!hoverSq || tip.style.display === 'none') return;
            let t = data[+hoverSq.dataset.i];
            if (!t) return;
            if (t.tabId === TAB_ID) t = mapLiveEntryOwnTab(t);
            renderHover(t, hoverSq);
        }

        function selectVillage(t, sq) {
            if (t.tabId === TAB_ID) t = mapLiveEntryOwnTab(t);
            ensureVillageIncomingsLoaded(t);
            st.selectedKey = mapVillageKey(t);
            st.detailPanelSig = '';
            canvas.querySelectorAll('.fmhl-map-sq.sel').forEach(el => el.classList.remove('sel'));
            if (sq) sq.classList.add('sel');
            renderDetail(t);
            detail.style.display = 'block';
            hideHoverTip();
            scheduleMapPull(t, sq, 'detail');
        }

        function refreshDetailIfSelected() {
            if (!st.selectedKey || detail.style.display === 'none') return;
            let t = data.find(v => mapVillageKey(v) === st.selectedKey);
            if (!t) {
                detail.style.display = 'none';
                st.selectedKey = null;
                st.detailPanelSig = '';
                return;
            }
            if (t.tabId === TAB_ID) t = mapLiveEntryOwnTab(t);
            t = villageForUi(t);
            const sig = mapVillageDetailSig(t);
            if (st.detailPanelSig === sig) {
                mapRefreshIncCountdowns(detail);
                return;
            }
            renderDetail(t);
            const idx = data.findIndex(v => mapVillageKey(v) === st.selectedKey);
            canvas.querySelectorAll('.fmhl-map-sq.sel').forEach(el => el.classList.remove('sel'));
            const sq = canvas.querySelector('.fmhl-map-sq[data-i="' + idx + '"]');
            if (sq) sq.classList.add('sel');
        }
        function fit() {
            const b = mapFitBounds(data);
            const w = (b.maxX - b.minX + 1) * MAP_FIELD_PX, h = (b.maxY - b.minY + 1) * MAP_FIELD_PX;
            const vw = wrap.clientWidth || 320, vh = wrap.clientHeight || 380;
            const z = Math.min(vw / w, vh / h);
            st.zoom = (isFinite(z) && z > 0) ? Math.max(0.04, Math.min(4, z * 0.92)) : 1;
            const ox = b.minX * MAP_FIELD_PX, oy = b.minY * MAP_FIELD_PX;
            st.panX = (vw - w * st.zoom) / 2 - ox * st.zoom;
            st.panY = (vh - h * st.zoom) / 2 - oy * st.zoom;
            st.fitted = true;
            apply();
        }
        function fitWorld() {
            const w = MAP_WORLD * MAP_FIELD_PX, h = MAP_WORLD * MAP_FIELD_PX;
            const vw = wrap.clientWidth || 320, vh = wrap.clientHeight || 380;
            const z = Math.min(vw / w, vh / h);
            st.zoom = (isFinite(z) && z > 0) ? Math.max(0.04, Math.min(1.2, z * 0.98)) : 0.05;
            st.panX = (vw - w * st.zoom) / 2;
            st.panY = (vh - h * st.zoom) / 2;
            st.fitted = true;
            apply();
        }
        function render(forceRefresh) {
            if (forceRefresh) invalidateMapVillagesCache();
            data = (host.__getData ? host.__getData(forceRefresh ? 0 : 4000) : []) || [];
            const w = MAP_WORLD * MAP_FIELD_PX, h = MAP_WORLD * MAP_FIELD_PX;
            canvas.style.width = w + 'px';
            canvas.style.height = h + 'px';
            const canvasSig = data.map(mapVillageCanvasSig).join('\u00a7');
            const hoverIdx = hoverSq ? hoverSq.dataset.i : null;

            if (canvasSig !== st.canvasSig) {
                st.canvasSig = canvasSig;
                const squares = data.map((t, i) => {
                    const left = t._x * MAP_FIELD_PX, top = t._y * MAP_FIELD_PX;
                    const inc = mapIncomingCount(t);
                    const cls = 'fmhl-map-sq' + (t.tabId === TAB_ID ? ' me' : '') + (inc > 0 ? ' alarm' : '') + (t.botPaused ? ' botwarn' : '');
                    const bg = mapSquareColor(t);
                    const num = inc > 0 ? '<span class="fmhl-map-num">' + inc + '</span>' : '';
                    return '<div class="' + cls + '" data-i="' + i + '" style="left:' + left + 'px;top:' + top + 'px;width:' + MAP_FIELD_PX + 'px;height:' + MAP_FIELD_PX + 'px;background:' + bg + ';">' + num + '</div>';
                }).join('');
                if (sqLayer) sqLayer.innerHTML = squares;
                if (hoverIdx != null && sqLayer) {
                    hoverSq = sqLayer.querySelector('.fmhl-map-sq[data-i="' + hoverIdx + '"]');
                    if (hoverSq) hoverSq.classList.add('hov');
                }
                if (st.selectedKey && sqLayer) {
                    const idx = data.findIndex(v => mapVillageKey(v) === st.selectedKey);
                    if (idx >= 0) {
                        const selSq = sqLayer.querySelector('.fmhl-map-sq[data-i="' + idx + '"]');
                        if (selSq) selSq.classList.add('sel');
                    }
                }
                refreshDetailIfSelected();
                refreshHoverIfVisible();
            }

            if (hoverSq && tip.style.display !== 'none') mapRefreshIncCountdowns(tip);
            if (st.selectedKey && detail.style.display !== 'none') mapRefreshIncCountdowns(detail);

            if (info) info.textContent = data.length + ' Dörfer · Hover = Info · Klick = Übersicht';
            if (!st.fitted) {
                if ((wrap.clientWidth || 0) < 8) {
                    win.requestAnimationFrame(() => { if (!st.fitted) fit(); else apply(); });
                } else {
                    fit();
                }
            } else {
                apply();
            }
        }

        canvas.addEventListener('mouseover', e => {
            const sq = e.target.closest('.fmhl-map-sq'); if (!sq) return;
            const t = data[+sq.dataset.i]; if (!t) return;
            showHoverTip(t, sq);
        });
        canvas.addEventListener('mouseout', e => {
            const sq = e.target.closest('.fmhl-map-sq'); if (!sq) return;
            if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.fmhl-map-sq')) return;
            hideHoverTip();
        });
        wrap.addEventListener('scroll', () => { if (hoverSq) positionHoverTip(hoverSq); }, true);
        win.addEventListener('resize', () => { if (hoverSq) positionHoverTip(hoverSq); });

        canvas.addEventListener('mousedown', e => {
            const sq = e.target.closest('.fmhl-map-sq');
            if (!sq) return;
            sqPointer = { x: e.clientX, y: e.clientY, sq, moved: false };
            e.stopPropagation();
        });

        wrap.addEventListener('wheel', e => {
            e.preventDefault();
            const r = wrap.getBoundingClientRect();
            const mx = e.clientX - r.left, my = e.clientY - r.top;
            const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
            const nz = Math.max(0.05, Math.min(6, st.zoom * factor));
            st.panX = mx - (mx - st.panX) * (nz / st.zoom);
            st.panY = my - (my - st.panY) * (nz / st.zoom);
            st.zoom = nz; st.fitted = true; apply();
            if (hoverSq) positionHoverTip(hoverSq);
        }, { passive: false });

        let dragging = false, lx = 0, ly = 0;
        wrap.addEventListener('mousedown', e => {
            if (e.target.closest('.fmhl-map-sq')) return;
            dragging = true; lx = e.clientX; ly = e.clientY;
            wrap.classList.add('dragging'); hideHoverTip();
            e.preventDefault();
        });
        doc.addEventListener('mousemove', e => {
            if (sqPointer && !sqPointer.moved) {
                if (Math.abs(e.clientX - sqPointer.x) + Math.abs(e.clientY - sqPointer.y) > 5) sqPointer.moved = true;
            }
            if (!dragging) return;
            st.panX += e.clientX - lx; st.panY += e.clientY - ly;
            lx = e.clientX; ly = e.clientY; st.fitted = true; apply();
            if (hoverSq) positionHoverTip(hoverSq);
        });
        doc.addEventListener('mouseup', e => {
            if (sqPointer && !sqPointer.moved) {
                const t = data[+sqPointer.sq.dataset.i];
                if (t) selectVillage(t, sqPointer.sq);
            }
            sqPointer = null;
            dragging = false; wrap.classList.remove('dragging');
        });

        host.querySelectorAll('[data-mz]').forEach(btn => btn.addEventListener('click', () => {
            const a = btn.getAttribute('data-mz');
            if (a === 'in') { st.zoom = Math.min(6, st.zoom * 1.25); st.fitted = true; apply(); if (hoverSq) positionHoverTip(hoverSq); }
            else if (a === 'out') { st.zoom = Math.max(0.04, st.zoom / 1.25); st.fitted = true; apply(); if (hoverSq) positionHoverTip(hoverSq); }
            else if (a === 'fit') { fit(); if (hoverSq) positionHoverTip(hoverSq); }
            else if (a === 'world') { fitWorld(); if (hoverSq) positionHoverTip(hoverSq); }
            else if (a === 'pop') { openMapPopout(); }
        }));

        host.__render = render;
        return render;
    }

    function openMapPopout() {
        if (mapPopout && !mapPopout.closed) { mapPopout.focus(); return; }
        const win = window.open('', 'fmhMap', 'width=960,height=720');
        if (!win) { hubLog('Karten-Popout vom Browser blockiert – bitte Popups erlauben'); return; }
        win.document.open();
        win.document.write(
            '<!doctype html><html><head><meta charset="utf-8"><title>FMH Karte</title><style>' +
            MAP_CSS +
            'html,body{margin:0;height:100%;background:#e8dcc8;font:13px/1.4 "Segoe UI",system-ui,sans-serif;color:#1f160c;}' +
            '#h{height:100%;display:flex;flex-direction:column;padding:8px;box-sizing:border-box;}' +
            '#h .fmhl-map-wrap{flex:1 1 auto;height:auto;}' +
            '</style></head><body><div id="h"></div></body></html>'
        );
        win.document.close();
        mapPopout = win;
        const host = win.document.getElementById('h');
        host.dataset.popout = '1';
        host.__getData = mapVillagesCached;
        setupMap(host);
        startMapIncPoll();
        win.setTimeout(() => { try { host.__render(true); } catch (_) { /* */ } }, 60);
        if (mapPopoutTimer) clearInterval(mapPopoutTimer);
        mapPopoutTimer = setInterval(() => {
            if (!mapPopout || mapPopout.closed) {
                clearInterval(mapPopoutTimer); mapPopoutTimer = null; mapPopout = null;
                stopMapIncPoll();
                return;
            }
            mapRefreshIncCountdownsOnly();
        }, 5000);
    }

    // ── Zentrale Live (nur wenn Hub-Tab aktiv) ────────────────────────────────
    async function hubRefreshData(withNetwork) {
        if (!isPanelOpen() || !isPaneActive('hub') || isTabHidden()) return;
        writeOwnRegistry();
        if (withNetwork && !isBatchBusy()) {
            requestAllAccountsUnitsRefresh();
            pollHubUntilUnitsSynced();
        }
        if (isHubSubpaneActive('map') && isHubMapEnabled()) scheduleMapLiveRender(800);
        else renderHub();
    }

    function startHubLive() {
        markUserActive();
        hubRefreshData(true).catch(() => { renderHub(); });
        if (hubLiveTimer) clearInterval(hubLiveTimer);
        // Auf Zentrale bleiben: Registry/UI aktualisieren, kein erneuter Netzwerk-Wellen-Spam.
        const hubUiLoop = () => {
            if (hubLiveTimer) clearTimeout(hubLiveTimer);
            if (!isPanelOpen() || !isPaneActive('hub') || isTabHidden()) {
                hubLiveTimer = null;
                return;
            }
            hubRefreshData(false).catch(() => { /* */ });
            hubLiveTimer = setTimeout(hubUiLoop, pollIntervalMs(isUserEngaged() ? 50000 : 90000));
        };
        hubUiLoop();
        if (!unitStatsCache) getUnitInfo().then(d => {
            unitStatsCache = d;
            writeOwnRegistry();
            if (isPaneActive('hub')) renderHub();
        }).catch(() => { /* */ });
    }

    function stopHubLive() {
        if (hubLiveTimer) { clearTimeout(hubLiveTimer); clearInterval(hubLiveTimer); hubLiveTimer = null; }
        if (hubUnitsPollTimer) { clearInterval(hubUnitsPollTimer); hubUnitsPollTimer = null; }
    }

    function startUiPoll() {
        if (uiPollTimer) clearInterval(uiPollTimer);
        if (!isPanelOpen() || isTabHidden()) return;
        uiPollTimer = setInterval(() => {
            if (!isPanelOpen() || isTabHidden()) return;
            if (isPaneActive('build') || isPaneActive('overview')) pollBuildQueue();
        }, pollIntervalMs(180000));
    }

    function stopUiPoll() {
        if (uiPollTimer) { clearInterval(uiPollTimer); uiPollTimer = null; }
    }

    // Eingehende Angriffe: Counter im Header beobachten → Webhook zeitnah.
    function watchIncomingsCounter() {
        if (window.__fmhIncWatch) return;
        const attach = () => {
            const el = document.getElementById('incomings_amount');
            if (!el) return false;
            window.__fmhIncWatch = true;
            lastIncCounter = readIncomingsAny();
            const check = () => {
                const n = readIncomingsAny();
                if (n > lastIncCounter) {
                    lastIncCounter = n;
                    if (allowsBackgroundNetwork() && isBackgroundLeader() && canIncomingPoll()) {
                        processIncomings(false, { fromWatcher: true }).catch(e => {
                            hubLog('Angriff-Watcher Fehler: ' + (e && e.message ? e.message : String(e)));
                        });
                    }
                } else if (n < lastIncCounter) {
                    lastIncCounter = n;
                }
            };
            try {
                const obs = new MutationObserver(check);
                obs.observe(el, { childList: true, characterData: true, subtree: true });
            } catch (_) { /* */ }
            setInterval(check, pollIntervalMs(8000, { ignoreIdle: true }));
            return true;
        };
        if (attach()) return;
        let tries = 0;
        const bootTimer = setInterval(() => {
            if (attach() || ++tries > 40) clearInterval(bootTimer);
        }, 2000);
    }

    function scheduleSecurityPoll() {
        if (!allowsBackgroundNetwork() || !needsIncomingBackgroundPoll()) return;
        const loop = () => {
            if (!allowsBackgroundNetwork() || !needsIncomingBackgroundPoll()) return;
            if (canSecurityPoll() && canIncomingPoll() && isBackgroundLeader()) {
                const n = readIncomings();
                if (n > 0) {
                    processIncomings(false, { fromWatcher: true }).catch(() => { /* */ });
                }
                let base = n > 0 ? 60000 : 180000;
                if (isTabHidden()) base = Math.max(base, 300000);
                window.__fmhPoll_sec = setTimeout(loop, pollIntervalMs(base, { ignoreIdle: n > 0 }));
            } else {
                const base = isTabHidden() ? 420000 : (isHubIncomingsEnabled() ? 120000 : 300000);
                window.__fmhPoll_sec = setTimeout(loop, pollIntervalMs(base));
            }
        };
        setTimeout(loop, 20000 + tabStaggerMs(60000));
    }

    function heartbeatIntervalMs() {
        if (isExportWakeActive()) return 5000;
        if (isTabHidden()) return pollIntervalMs(120000, { hiddenMult: 1 });
        if (!isPanelOpen()) return pollIntervalMs(isBotWorkActive() ? 35000 : HEARTBEAT_IDLE_MS, { panelClosedMult: 1 });
        if (isHubInUse()) return HEARTBEAT_MS;
        if (isUserEngaged()) return pollIntervalMs(20000, { idleMult: 1 });
        return pollIntervalMs(HEARTBEAT_IDLE_MS, { idleMult: 1 });
    }

    function scheduleRegistryHeartbeat() {
        if (heartbeatTimer) clearTimeout(heartbeatTimer);
        heartbeatTimer = setTimeout(() => {
            heartbeatTimer = null;
            try {
                syncCustomGroupsIfChanged();
                syncRecruitTemplatesIfChanged();
                reconcileBotProtectHubLocal();
                reconcileBotProtectHubAccounts(false);
                writeOwnRegistry();
                if (isHubInUse()) renderHub();
            } catch (_) { /* */ }
            scheduleRegistryHeartbeat();
        }, heartbeatIntervalMs());
    }

    function onLiteVisibilityOrFocus() {
        if (!isTabHidden()) markUserActive();
        scheduleRegistryHeartbeat();
        if (isTabHidden()) {
            stopOverviewLive();
            stopHubLive();
            stopUiPoll();
            stopMapIncPoll();
            return;
        }
        if (!isPanelOpen()) return;
        const pane = document.querySelector('#fmh-lite-panel .fmhl-pane.active');
        const tabId = pane ? pane.getAttribute('data-pane') : getStoredPanelTab();
        if (tabId === 'hub') startHubLive();
        else if (tabId === 'overview') { startOverviewLive(); startUiPoll(); }
        else if (tabId === 'build') startUiPoll();
    }

    function startHub() {
        restoreHomeUnitsFromStorage();
        writeOwnRegistry();
        startBotProtectionWatcher();
        bindUserActivity();
        syncHubIncMap(loadIncProcessed());
        getWorldConfig().catch(() => { /* */ }); // für Angriffs-Erkennung
        fetchWorldActiveBuildings().catch(() => { /* */ });
        watchPassiveUnitsSnap();
        if (!window.__fmhLiteVisBound) {
            window.__fmhLiteVisBound = true;
            document.addEventListener('visibilitychange', onLiteVisibilityOrFocus);
            window.addEventListener('focus', onLiteVisibilityOrFocus);
        }
        if (window.__fmhLiteHub) return;
        window.__fmhLiteHub = true;
        scheduleRegistryHeartbeat();
        window.addEventListener('beforeunload', () => {
            try { GM_deleteValue(HUB_TAB_PREFIX + TAB_ID); } catch (_) { /* */ }
        });
        try {
            GM_addValueChangeListener(HUB_COMMANDS, () => { processCommands(); });
            GM_addValueChangeListener(HUB_BATCH_COMMANDS, () => { processBatchCommands(); });
            GM_addValueChangeListener(HUB_BOT_PROTECT_KEY, () => {
                if (window.__fmhBotHubSaveSilent && (Date.now() - window.__fmhBotHubSaveSilent) < 500) return;
                syncBotProtectWebhookIfDrifted();
            });
            GM_addValueChangeListener(HUB_LOG, () => { if (isHubInUse()) renderHub(); });
            GM_addValueChangeListener(HUB_INC_MAP, () => {
                if (!isHubMapEnabled()) return;
                if (isPanelOpen() && isPaneActive('overview')) renderOverview();
                if (isMapVisible()) scheduleMapLiveRender(1200);
            });
            GM_addValueChangeListener(CUSTOM_GROUPS_GLOBAL, () => { syncCustomGroupsIfChanged(); });
            GM_addValueChangeListener(CUSTOM_GROUPS_SYNC, () => { syncCustomGroupsIfChanged(); });
            GM_addValueChangeListener(RECRUIT_TEMPLATES_GLOBAL, () => { syncRecruitTemplatesIfChanged(); });
            GM_addValueChangeListener(RECRUIT_TEMPLATES_SYNC, () => { syncRecruitTemplatesIfChanged(); });
        } catch (_) { /* Fallback: Intervall */ }
        if (!window.__fmhLiteCmdPoll) {
            window.__fmhLiteCmdPoll = true;
            const cmdPollLoop = () => {
                let pending = [];
                try { pending = JSON.parse(GM_getValue(HUB_COMMANDS, '[]')) || []; } catch (_) { pending = []; }
                const hot = pending.some(c => c && Date.now() - (c.ts || 0) < 90000);
                if (hot) processCommands().catch(() => { /* */ });
                const base = hot ? 12000 : 50000;
                setTimeout(cmdPollLoop, pollIntervalMs(base, { ignoreIdle: hot }));
            };
            setTimeout(cmdPollLoop, pollIntervalMs(15000));
        }
        if (!window.__fmhLiteBatchPoll) {
            window.__fmhLiteBatchPoll = true;
            const batchPollLoop = () => {
                if (!isHubBatchEnabled()) {
                    setTimeout(batchPollLoop, pollIntervalMs(120000));
                    return;
                }
                let pending = [];
                try { pending = JSON.parse(GM_getValue(HUB_BATCH_COMMANDS, '[]')) || []; } catch (_) { pending = []; }
                const hot = pending.some(c => c && Date.now() - (c.ts || 0) < 180000);
                if (hot) processBatchCommands().catch(() => { /* */ });
                const base = hot ? 10000 : 60000;
                setTimeout(batchPollLoop, pollIntervalMs(base, { ignoreIdle: hot }));
            };
            setTimeout(batchPollLoop, pollIntervalMs(12000));
        }
        syncSmartSleepState();
    }

    function updateHubToggleButtons() {
        const mapBtn = document.getElementById('fmh-lite-hub-toggle-map');
        const incBtn = document.getElementById('fmh-lite-hub-toggle-inc');
        const incCheck = document.getElementById('fmh-lite-inc-check');
        if (mapBtn) {
            const on = isHubMapEnabled();
            mapBtn.textContent = 'Karte: ' + (on ? 'AN' : 'AUS');
            mapBtn.classList.toggle('off', !on);
        }
        if (incBtn) {
            const on = isHubIncomingsEnabled();
            incBtn.textContent = 'Incomings: ' + (on ? 'AN' : 'AUS');
            incBtn.classList.toggle('off', !on);
        }
        if (incCheck) incCheck.disabled = !isHubIncomingsEnabled();
    }

    // ── UI ───────────────────────────────────────────────────────────────────

    function updateStatusPills() {
        const el = document.getElementById('fmh-lite-pills');
        if (!el) return;
        const master = isFetchMasterEnabled();
        el.innerHTML =
            '<span class="pill' + (master ? ' on' : ' off') + '">Bot ' + (master ? 'AN' : 'AUS') + '</span>' +
            '<span class="pill' + (isBuildRunEnabled() && master ? ' on' : '') + '">Bau ' + (isBuildRunEnabled() ? 'AN' : 'AUS') + '</span>' +
            '<span class="pill' + (isRecruitRunEnabled() && master ? ' on' : '') + '">Rekrut ' + (isRecruitRunEnabled() ? 'AN' : 'AUS') + '</span>' +
            '<span class="pill' + (isResearchRunEnabled() && master ? ' on' : '') + '">Forsch ' + (isResearchRunEnabled() ? 'AN' : 'AUS') + '</span>' +
            '<span class="pill' + (isClaimRewardsEnabled() && master ? ' on' : '') + '">Belohnung ' + (isClaimRewardsEnabled() ? 'AN' : 'AUS') + '</span>' +
            (master && isSmartSleepMode() ? '<span class="pill on" title="Kein Mail/Angriffs-Hintergrund; Bau/Rekrut/Forsch + Belohnungen laufen">Sleep</span>' : '') +
            (master && isAccountMultiVillageMode() ? '<span class="pill on" title="Ein Tab steuert alle Dörfer des Accounts">Multi</span>' : '') +
            (master && isAccountBuildEnabled() ? '<span class="pill on" title="Bau für alle Account-Dörfer">Acc-Bau</span>' : '') +
            (master && isAccountRecruitEnabled() ? '<span class="pill on" title="Rekrut für alle Account-Dörfer">Acc-Rekr</span>' : '');
        syncPanelRunControls();
    }

    function toggleSwitchHtml(id, label, on) {
        return '<label class="fmhl-switch-row">' +
            '<span class="fmhl-switch-lbl">' + escHtml(label) + '</span>' +
            '<button type="button" class="fmhl-switch' + (on ? ' on' : '') + '" id="' + id + '" role="switch" aria-pressed="' + (on ? 'true' : 'false') + '">' +
            '<span class="fmhl-switch-knob" aria-hidden="true"></span></button></label>';
    }

    function setToggleSwitch(id, on) {
        const btn = document.getElementById(id);
        if (!btn) return;
        btn.classList.toggle('on', !!on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }

    function bindToggleSwitch(id, readFn, writeFn) {
        const btn = document.getElementById(id);
        if (!btn) return;
        btn.addEventListener('click', () => {
            const next = !readFn();
            if (!writeFn(next)) syncPanelRunControls();
        });
    }

    function loadPanelLayout() {
        try {
            let l = JSON.parse(GM_getValue(PANEL_LAYOUT_KEY, 'null'));
            if (l && typeof l.left === 'number' && typeof l.top === 'number') return l;
            l = JSON.parse(GM_getValue(keys.panelPos, 'null'));
            if (l && typeof l.left === 'number' && typeof l.top === 'number') {
                GM_setValue(PANEL_LAYOUT_KEY, JSON.stringify(l));
                GM_deleteValue(keys.panelPos);
                return l;
            }
        } catch (_) { /* */ }
        return null;
    }

    function savePanelLayout(panel) {
        if (!panel) return;
        const r = panel.getBoundingClientRect();
        const payload = {
            left: Math.round(r.left),
            top: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height)
        };
        GM_setValue(PANEL_LAYOUT_KEY, JSON.stringify(payload));
        try { GM_deleteValue(keys.panelPos); } catch (_) { /* */ }
    }

    function clampPanelRect(left, top, width, height) {
        const maxW = Math.max(PANEL_MIN_W, window.innerWidth - 8);
        const maxH = Math.max(PANEL_MIN_H, window.innerHeight - 8);
        width = Math.max(PANEL_MIN_W, Math.min(maxW, width));
        height = Math.max(PANEL_MIN_H, Math.min(maxH, height));
        left = Math.max(0, Math.min(window.innerWidth - width, left));
        top = Math.max(0, Math.min(window.innerHeight - height, top));
        return { left, top, width, height };
    }

    function applyPanelLayout(panel, layout) {
        if (!panel || !layout) return;
        let left = typeof layout.left === 'number' ? layout.left : null;
        let top = typeof layout.top === 'number' ? layout.top : null;
        let width = typeof layout.width === 'number' ? layout.width : panel.offsetWidth || 360;
        let height = typeof layout.height === 'number' ? layout.height : panel.offsetHeight || 520;
        if (left == null || top == null) return;
        const c = clampPanelRect(left, top, width, height);
        panel.style.left = c.left + 'px';
        panel.style.top = c.top + 'px';
        panel.style.width = c.width + 'px';
        panel.style.height = c.height + 'px';
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
    }

    function applyPanelVisible(panel, dock, visible) {
        if (!panel) return;
        if (visible) {
            panel.removeAttribute('data-hidden');
            if (dock) dock.style.display = 'none';
        } else {
            panel.setAttribute('data-hidden', '1');
            if (dock) dock.style.display = 'block';
        }
    }

    function installPanelChrome(panel, dock) {
        const layout = loadPanelLayout();
        if (layout) applyPanelLayout(panel, layout);
        applyPanelVisible(panel, dock, GM_getValue(PANEL_VISIBLE_KEY, '1') !== '0');

        const hdr = panel.querySelector('.hdr');
        if (hdr) hdr.style.cursor = 'grab';

        ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].forEach(dir => {
            const h = document.createElement('div');
            h.className = 'fmhl-resize-handle fmhl-resize-' + dir;
            h.dataset.dir = dir;
            panel.appendChild(h);
        });

        let drag = false;
        let resizeDir = null;
        let sx = 0, sy = 0, sl = 0, st = 0, sw = 0, sh = 0;

        const panelRect = () => panel.getBoundingClientRect();

        hdr && hdr.addEventListener('mousedown', e => {
            if (e.target.tagName === 'BUTTON') return;
            drag = true;
            resizeDir = null;
            const r = panelRect();
            sl = r.left; st = r.top; sw = r.width; sh = r.height;
            sx = e.clientX; sy = e.clientY;
            panel.style.right = 'auto';
            panel.style.bottom = 'auto';
            hdr.style.cursor = 'grabbing';
            e.preventDefault();
        });

        panel.addEventListener('mousedown', e => {
            const handle = e.target.closest('.fmhl-resize-handle');
            if (!handle) return;
            drag = false;
            resizeDir = handle.dataset.dir || null;
            const r = panelRect();
            sl = r.left; st = r.top; sw = r.width; sh = r.height;
            sx = e.clientX; sy = e.clientY;
            panel.style.right = 'auto';
            panel.style.bottom = 'auto';
            e.preventDefault();
            e.stopPropagation();
        });

        const onMove = e => {
            if (!drag && !resizeDir) return;
            const dx = e.clientX - sx;
            const dy = e.clientY - sy;
            let left = sl, top = st, width = sw, height = sh;
            if (drag) {
                left = sl + dx;
                top = st + dy;
            } else if (resizeDir) {
                if (resizeDir.indexOf('e') >= 0) width = sw + dx;
                if (resizeDir.indexOf('w') >= 0) { width = sw - dx; left = sl + dx; }
                if (resizeDir.indexOf('s') >= 0) height = sh + dy;
                if (resizeDir.indexOf('n') >= 0) { height = sh - dy; top = st + dy; }
            }
            const c = clampPanelRect(left, top, width, height);
            panel.style.left = c.left + 'px';
            panel.style.top = c.top + 'px';
            panel.style.width = c.width + 'px';
            panel.style.height = c.height + 'px';
        };

        const onUp = () => {
            if (!drag && !resizeDir) return;
            drag = false;
            resizeDir = null;
            if (hdr) hdr.style.cursor = 'grab';
            savePanelLayout(panel);
        };

        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);

        window.addEventListener('resize', () => {
            const r = panelRect();
            const c = clampPanelRect(r.left, r.top, r.width, r.height);
            if (c.left !== r.left || c.top !== r.top || c.width !== r.width || c.height !== r.height) {
                panel.style.left = c.left + 'px';
                panel.style.top = c.top + 'px';
                panel.style.width = c.width + 'px';
                panel.style.height = c.height + 'px';
                savePanelLayout(panel);
            }
        });

        try {
            GM_addValueChangeListener(PANEL_LAYOUT_KEY, (_n, _o, val) => {
                if (!document.body.contains(panel)) return;
                try { applyPanelLayout(panel, JSON.parse(val)); } catch (_) { /* */ }
            });
        } catch (_) { /* */ }
    }

    function injectUI() {
        const existingPanel = document.getElementById('fmh-lite-panel');
        if (existingPanel && !panelNeedsRebuild()) return;
        if (existingPanel) existingPanel.remove();
        if (!document.body) throw new Error('document.body noch nicht bereit');
        ensureDefaultTemplates();

        GM_addStyle(`
            #fmh-lite-panel{
                position:fixed;bottom:12px;right:12px;z-index:2147483646;
                width:360px;height:520px;min-width:280px;min-height:220px;
                max-width:96vw;max-height:96vh;
                display:flex;flex-direction:column;overflow:hidden;
                background:#f3ead8;border:3px solid #2f6b28;border-radius:10px;
                box-shadow:0 8px 24px rgba(0,0,0,.35);font:13px/1.4 "Segoe UI",system-ui,sans-serif;color:#1f160c;
            }
            #fmh-lite-panel[data-hidden="1"]{display:none;}
            #fmh-lite-panel .hdr{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;background:#e8dcc8;border-bottom:1px solid #c9b08a;flex-shrink:0;user-select:none;}
            #fmh-lite-panel .fmhl-panel-body{flex:1;min-height:0;overflow:auto;}
            #fmh-lite-panel .fmhl-resize-handle{position:absolute;z-index:4;}
            #fmh-lite-panel .fmhl-resize-n{top:-4px;left:12px;right:12px;height:8px;cursor:ns-resize;}
            #fmh-lite-panel .fmhl-resize-s{bottom:-4px;left:12px;right:12px;height:8px;cursor:ns-resize;}
            #fmh-lite-panel .fmhl-resize-e{right:-4px;top:12px;bottom:12px;width:8px;cursor:ew-resize;}
            #fmh-lite-panel .fmhl-resize-w{left:-4px;top:12px;bottom:12px;width:8px;cursor:ew-resize;}
            #fmh-lite-panel .fmhl-resize-ne{top:-4px;right:-4px;width:14px;height:14px;cursor:nesw-resize;}
            #fmh-lite-panel .fmhl-resize-nw{top:-4px;left:-4px;width:14px;height:14px;cursor:nwse-resize;}
            #fmh-lite-panel .fmhl-resize-se{right:-4px;bottom:-4px;width:14px;height:14px;cursor:nwse-resize;}
            #fmh-lite-panel .fmhl-resize-sw{left:-4px;bottom:-4px;width:14px;height:14px;cursor:nesw-resize;}
            #fmh-lite-panel .hdr strong{font-size:14px;}
            #fmh-lite-panel .fmhl-tabs{display:flex !important;gap:3px;padding:6px 8px 0;background:#d8c7a0;border-bottom:2px solid #9a7b4f;}
            #fmh-lite-panel .fmhl-tab{display:block !important;flex:1;padding:9px 6px;border:1px solid #9a7b4f;border-bottom:none;border-radius:6px 6px 0 0;background:#cdb079;cursor:pointer;font-weight:700;font-size:12px;color:#1f160c;float:none !important;position:static !important;}
            #fmh-lite-panel .fmhl-tab:hover{background:#e6d6b0;}
            #fmh-lite-panel .fmhl-tab.active{background:#fffdf8;color:#2f6b28;}
            #fmh-lite-panel .fmhl-pane{display:none;padding:10px;}
            #fmh-lite-panel .fmhl-pane.active{display:block;}
            #fmh-lite-panel label{display:block;margin:8px 0 3px;font-weight:600;font-size:12px;}
            #fmh-lite-panel input[type="number"],#fmh-lite-panel select{width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid #c9b08a;border-radius:6px;}
            #fmh-lite-panel .row{display:flex;gap:6px;margin-top:8px;}
            #fmh-lite-panel .row>*{flex:1;}
            #fmh-lite-panel button{padding:8px 10px;border:2px solid #9a7b4f;border-radius:6px;background:#fffdf8;cursor:pointer;font-weight:600;font-size:12px;transition:transform .12s ease,filter .12s ease,background .12s ease;}
            #fmh-lite-panel button.primary{background:#2f6b28;border-color:#2f6b28;color:#fff;}
            #fmh-lite-panel button.danger{background:#8f3428;border-color:#8f3428;color:#fff;}
            #fmh-lite-panel button.fmhl-btn-flash{transform:scale(0.96);filter:brightness(0.9);}
            #fmh-lite-panel button.fmhl-btn-flash.primary{background:#3d8a36;}
            #fmh-lite-panel button.fmhl-btn-flash.danger{background:#a63d32;}
            #fmh-lite-panel .fmhl-toggle-btn{padding:4px 10px;border:1px solid #8a7350;border-radius:6px;background:#e8dcc8;color:#1f160c;font-size:12px;font-weight:600;cursor:pointer;}
            #fmh-lite-panel .fmhl-toggle-btn.on{background:#2f6b28;color:#fff;border-color:#1e4a18;}
            #fmh-lite-panel .fmhl-toggle-btn:hover{filter:brightness(1.05);}
            #fmh-lite-panel .fmhl-switch-row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:6px 0;}
            #fmh-lite-panel .fmhl-switch-lbl{font-weight:700;font-size:12px;flex:1;margin:0;}
            #fmh-lite-panel .fmhl-switch{position:relative;width:44px;height:24px;padding:0;border:2px solid #8a7350;border-radius:999px;background:#b85c5c;cursor:pointer;flex:0 0 auto;transition:background .15s,border-color .15s;}
            #fmh-lite-panel .fmhl-switch.on{background:#2f6b28;border-color:#1e4a18;}
            #fmh-lite-panel .fmhl-switch-knob{position:absolute;top:1px;left:1px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .15s;}
            #fmh-lite-panel .fmhl-switch.on .fmhl-switch-knob{transform:translateX(20px);}
            #fmh-lite-panel .hint{font-size:11px;color:#4a3b2a;margin:0 0 8px;}
            #fmh-lite-panel .pill{display:inline-block;padding:2px 8px;margin:2px 4px 2px 0;border-radius:999px;border:1px solid #c9b08a;font-size:11px;font-weight:600;}
            #fmh-lite-panel .pill.on{background:#dff0d8;color:#2a6b2a;border-color:#2a6b2a;}
            #fmh-lite-panel .pill.off{opacity:.55;}
            #fmh-lite-panel .fmhl-group-bar{padding:6px 10px;border-bottom:1px solid #c9b08a;}
            #fmh-lite-panel .fmhl-group-bar-full{margin:0 0 10px;padding:8px;background:#fff;border:1px solid #c9b08a;border-radius:6px;border-bottom:1px solid #c9b08a;}
            #fmh-lite-panel .fmhl-group-compact{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;padding:3px 10px 5px;border-bottom:1px solid #e6ddc8;background:#faf6ef;}
            #fmh-lite-panel .fmhl-group-compact-lbl{margin:0;font-size:10px;opacity:.72;flex:0 0 auto;font-weight:600;}
            #fmh-lite-panel .fmhl-group-compact .fmhl-group-pills{gap:3px;flex:1;}
            #fmh-lite-panel .fmhl-group-pills{display:flex;flex-wrap:wrap;gap:4px;}
            #fmh-lite-panel .fmhl-grp-pill{display:inline-block;padding:3px 10px;border-radius:999px;border:1px solid #c9b08a;font-size:11px;font-weight:600;cursor:pointer;background:#fffdf8;color:#5a4326;}
            #fmh-lite-panel .fmhl-grp-pill-sm{padding:1px 7px;font-size:10px;border-width:1px;}
            #fmh-lite-panel .fmhl-grp-pill:not(.on){opacity:.55;}
            #fmh-lite-panel .fmhl-grp-pill.on.off{background:#fdd;border-color:#c81e1e;color:#a01818;}
            #fmh-lite-panel .fmhl-grp-pill.on.deff{background:#dfe8f8;border-color:#2f6bd1;color:#1a4a8a;}
            #fmh-lite-panel .fmhl-grp-pill.on.custom{background:#dff0d8;border-color:#2f6b28;color:#2a6b2a;}
            #fmh-lite-panel .fmhl-grp-wrap{display:inline-flex;align-items:center;gap:2px;position:relative;}
            #fmh-lite-panel .fmhl-grp-wrap .fmhl-grp-pill{margin:0;}
            #fmh-lite-panel .fmhl-grp-del{display:none;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:none;border-radius:50%;background:#c81e1e;color:#fff;font-size:14px;font-weight:700;line-height:1;cursor:pointer;flex-shrink:0;}
            #fmh-lite-panel .fmhl-grp-wrap:hover .fmhl-grp-del{display:inline-flex;}
            #fmh-lite-panel .fmhl-grp-wrap-sm .fmhl-grp-del{width:15px;height:15px;font-size:12px;}
            #fmh-lite-panel .fmhl-grp-del:hover{background:#a01818;}
            #fmh-lite-panel .fmhl-group-add{margin-top:4px;}
            #fmh-lite-panel .fmhl-hub-groups{display:flex;flex-wrap:wrap;gap:4px;margin:2px 0 4px;}
            #fmh-lite-queue-preview,#fmh-lite-recruit-progress{font-size:11px;padding:8px;background:#ebe2d2;border-radius:6px;white-space:pre-wrap;margin-top:6px;}
            #fmh-lite-log{max-height:200px;overflow:auto;background:#fff;border:1px solid #c9b08a;border-radius:6px;padding:4px;margin-top:6px;}
            .fmh-lite-recruit-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:6px 0;}
            .fmh-lite-recruit-col label{font-size:10px;text-align:center;}
            .fmh-lite-recruit-col input{margin-top:2px;padding:4px;text-align:center;}
            #fmh-lite-panel .fmh-lite-ulabel{display:flex;align-items:center;justify-content:center;gap:3px;font-size:10px;}
            #fmh-lite-panel .fmh-lite-ulabel-icon{width:16px;height:16px;}
            #fmh-lite-dock{position:fixed;bottom:12px;right:12px;z-index:2147483647;padding:8px 12px;background:#fffdf8;border:2px solid #9a7b4f;border-radius:999px;cursor:pointer;font-weight:600;font-size:13px;box-shadow:0 4px 12px rgba(0,0,0,.15);}
            #fmh-lite-hub-tabs{margin-top:6px;}
            #fmh-lite-panel input[type="text"]{width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid #c9b08a;border-radius:6px;}
            #fmh-lite-panel .fmhl-subtabs{display:flex;gap:4px;margin-bottom:8px;}
            #fmh-lite-panel .fmhl-subtab{flex:1;padding:7px 6px;border:1px solid #9a7b4f;border-radius:6px;background:#e8dcc8;cursor:pointer;font-weight:700;font-size:12px;color:#1f160c;}
            #fmh-lite-panel .fmhl-subtab:hover{background:#f0e6d2;}
            #fmh-lite-panel .fmhl-subtab.active{background:#2f6b28;border-color:#2f6b28;color:#fff;}
            #fmh-lite-panel .fmhl-hub-feat{flex:1;font-size:11px;padding:6px 4px;font-weight:700;}
            #fmh-lite-panel .fmhl-hub-feat.off{background:#b85c5c;border-color:#8a3030;color:#fff;}
            #fmh-lite-panel .fmhl-subpane{display:none;}
            #fmh-lite-panel .fmhl-subpane.active{display:block;}
            #fmh-lite-panel .fmhl-pane[data-pane="hub"] .fmhl-hub-subpanes{min-height:120px;position:relative;}
            #fmh-lite-panel .fmhl-pane[data-pane="hub"] .fmhl-hub-subpanes > .fmhl-subpane{display:none;}
            #fmh-lite-panel .fmhl-pane[data-pane="hub"] .fmhl-hub-subpanes > .fmhl-subpane.active{display:block !important;}
            #fmh-lite-panel .fmhl-pane[data-pane="hub"] .fmhl-subtab,
            #fmh-lite-panel .fmhl-pane[data-pane="hub"] .fmhl-hub-feat,
            #fmh-lite-panel .fmhl-pane[data-pane="hub"] button,
            #fmh-lite-panel .fmhl-pane[data-pane="hub"] input,
            #fmh-lite-panel .fmhl-pane[data-pane="hub"] select,
            #fmh-lite-panel .fmhl-pane[data-pane="hub"] textarea{pointer-events:auto;}
            .fmh-lite-hub-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:8px;padding:8px;border:1px solid #c9b08a;border-radius:6px;margin-bottom:5px;background:#fffdf8;text-align:left;}
            .fmh-lite-hub-row button{flex-shrink:0;padding:5px 8px;font-size:11px;align-self:start;}
            .fmhl-hub-main{min-width:0;text-align:left;}
            .fmhl-hub-title{font-size:13px;line-height:1.35;margin-bottom:2px;}
            .fmhl-hub-sub{font-size:11px;line-height:1.35;margin-bottom:4px;}
            .fmhl-hub-pills{margin:2px 0 4px;}
            #fmh-lite-panel #fmh-lite-hub-tabs .fmhl-store{display:flex;flex-wrap:wrap;align-items:center;gap:2px 10px;margin-top:4px;font-size:12px;}
            #fmh-lite-panel #fmh-lite-hub-tabs .fmhl-u{min-width:2.8em;}
            #fmh-lite-panel .fmhl-ov-section{display:block;font-weight:600;font-size:12px;margin:10px 0 4px;text-align:left;}
            #fmh-lite-panel .fmhl-ov-box{background:#fff;border:1px solid #c9b08a;border-radius:6px;padding:6px 8px;margin:0 0 6px;font-size:12px;text-align:left;}
            #fmh-lite-panel .fmhl-ov-row{display:grid;grid-template-columns:1.6em minmax(0,1fr) auto;align-items:baseline;column-gap:8px;row-gap:2px;padding:4px 0;border-bottom:1px solid #f0e9d8;text-align:left;}
            #fmh-lite-panel .fmhl-ov-row:last-child{border-bottom:none;}
            #fmh-lite-panel .fmhl-ov-n{color:#888;font-weight:600;text-align:right;font-variant-numeric:tabular-nums;}
            #fmh-lite-panel .fmhl-ov-lbl{min-width:0;color:#2f2417;text-align:left;overflow:hidden;text-overflow:ellipsis;}
            #fmh-lite-panel .fmhl-ov-lbl b{color:#2f6b28;}
            #fmh-lite-panel .fmhl-ov-t{font-weight:600;color:#5a4326;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap;padding-left:8px;}
            #fmh-lite-panel .fmhl-alarm{display:inline-block;background:#c81e1e;color:#fff;font-weight:700;font-size:11px;padding:1px 7px;border-radius:999px;}
            #fmh-lite-panel .fmhl-botwarn{display:inline-block;background:#d98000;color:#fff;font-weight:700;font-size:11px;padding:1px 7px;border-radius:999px;}
            #fmh-lite-panel #fmh-lite-hub-tabs .fmhl-rimg{width:15px;height:15px;vertical-align:-3px;}
            #fmh-lite-panel .fmhl-bar{margin-top:3px;height:6px;border-radius:4px;background:#e6ddc8;overflow:hidden;}
            #fmh-lite-panel .fmhl-bar i{display:block;height:100%;}
            #fmh-lite-panel #fmh-lite-hub-tabs .fmhl-wall{display:inline-block;font-size:11px;font-weight:600;color:#5a4326;white-space:nowrap;}
            #fmh-lite-panel #fmh-lite-hub-tabs .fmhl-wimg{width:14px;height:14px;vertical-align:-2px;}
            #fmh-lite-panel #fmh-lite-hub-tabs .fmhl-units{display:flex;flex-wrap:wrap;gap:7px;margin-top:4px;}
            #fmh-lite-panel #fmh-lite-hub-tabs .fmhl-u{display:inline-flex;align-items:center;gap:3px;font-size:12px;font-weight:600;color:#2f2417;}
            #fmh-lite-panel #fmh-lite-hub-tabs .fmhl-u.z{opacity:.4;}
            #fmh-lite-panel #fmh-lite-hub-tabs .fmhl-uimg{width:18px;height:18px;vertical-align:middle;}
            #fmh-lite-panel .fmhl-str{margin-top:3px;font-size:11px;color:#5a4326;}
            #fmh-lite-panel .fmhl-str b{color:#2f2417;}
            #fmh-lite-buildqueue{background:#fff;border:1px solid #c9b08a;border-radius:6px;padding:5px 7px;margin:3px 0 2px;font-size:12px;}
            #fmh-lite-panel .fmhl-bq-head{font-weight:700;color:#5a4326;margin-bottom:2px;}
            #fmh-lite-panel .fmhl-bq{padding:1px 0;color:#2f2417;}
            #fmh-lite-panel .fmhl-bq-n{color:#888;font-weight:600;}
            #fmh-lite-panel .fmhl-build{margin-top:3px;font-size:11px;color:#3a5a26;font-weight:600;}
            #fmh-lite-panel .fmhl-tpl{margin-top:3px;font-size:11px;color:#4a3b7a;font-weight:600;}
            #fmh-lite-panel .fmhl-tpl .hint{font-weight:500;color:#6b5a8a;}
            #fmh-lite-hub-log{max-height:150px;overflow:auto;background:#fff;border:1px solid #c9b08a;border-radius:6px;padding:4px;margin-top:6px;}
            #fmh-lite-panel fieldset{border:1px solid #c9b08a;border-radius:6px;margin:8px 0;padding:6px 8px;}
            #fmh-lite-panel legend{font-weight:700;font-size:12px;padding:0 4px;}
            .fmhl-modal{position:fixed;inset:0;z-index:2147483647;background:rgba(20,14,8,.48);display:flex;align-items:center;justify-content:center;padding:14px;box-sizing:border-box;}
            .fmhl-modal-box{background:#fffdf8;border:2px solid #9a7b4f;border-radius:8px;padding:12px 14px;max-width:440px;width:100%;max-height:92vh;overflow:auto;box-shadow:0 10px 32px rgba(0,0,0,.28);}
            .fmhl-modal-hdr{font-weight:700;font-size:14px;margin-bottom:4px;color:#1f160c;}
            .fmhl-modal-step-lbl{font-weight:600;font-size:12px;margin:6px 0 4px;color:#5a4326;}
            .fmhl-modal .fmh-lite-recruit-grid{margin-bottom:4px;}
        `);

        const recruitGoal = migrateLegacyRecruitGoal();
        const recruitTick = loadRecruitCounts(keys.recruitTickPlan);
        const recruitIntervalMin = parseInt(GM_getValue(keys.recruitIntervalMin, String(DEFAULT_RECRUIT_INTERVAL_MIN)), 10) || DEFAULT_RECRUIT_INTERVAL_MIN;
        const smartRecruitOn = GM_getValue(keys.smartRecruitEnabled, '1') !== '0';
        const researchUnitSel = getResearchTargetUnit();
        const researchIntervalMin = parseInt(
            GM_getValue(keys.researchIntervalMin, String(DEFAULT_RESEARCH_INTERVAL_MIN)), 10
        ) || DEFAULT_RESEARCH_INTERVAL_MIN;
        const recruitTplSelected = GM_getValue(RECRUIT_TEMPLATES_SELECTED, 'def') || 'def';
        const fuzz = getDefaultFuzz();
        const strat = parseInt(GM_getValue(keys.strategy, '2'), 10) || 2;

        let dock = document.getElementById('fmh-lite-dock');
        if (!dock) {
            dock = document.createElement('div');
            dock.id = 'fmh-lite-dock';
            dock.textContent = 'FMH';
            document.body.appendChild(dock);
        }
        if (GM_getValue(PANEL_VISIBLE_KEY, '1') !== '1') dock.style.display = 'none';

        const panel = document.createElement('div');
        panel.id = 'fmh-lite-panel';
        panel.innerHTML =
            '<div class="hdr">' +
                '<strong>fotzenmaryhoe-Fetchbot</strong>' +
                '<span>' +
                    '<button type="button" id="fmh-lite-master" title="Master-Schalter">' + (isFetchMasterEnabled() ? 'Bot AN' : 'Bot AUS') + '</button> ' +
                    '<button type="button" id="fmh-lite-hide" title="Einklappen">−</button>' +
                '</span>' +
            '</div>' +
            '<div class="fmhl-panel-body">' +
            '<div id="fmh-lite-pills" style="padding:6px 10px;"></div>' +
            '<div id="fmh-lite-group-compact" class="fmhl-group-compact" style="display:none;">' +
                '<span class="fmhl-group-compact-lbl">Gruppen</span>' +
                '<div id="fmh-lite-group-pills-compact" class="fmhl-group-pills"></div>' +
            '</div>' +
            '<div style="padding:0 10px 6px;">' +
                '<label style="display:flex;align-items:center;gap:6px;font-weight:600;margin:0;">' +
                    '<input type="checkbox" id="fmh-lite-claim" style="width:auto;"' + (isClaimRewardsEnabled() ? ' checked' : '') + '/>' +
                    'Quest-Belohnungen (Rohstoffe) automatisch abholen' +
                '</label>' +
                '<label style="display:flex;align-items:center;gap:6px;font-weight:600;margin:4px 0 0;">' +
                    '<input type="checkbox" id="fmh-lite-background-net" style="width:auto;"' + (allowsBackgroundNetwork() ? ' checked' : '') + '/>' +
                    'Hintergrund-Requests (Angriffe &amp; Mail)' +
                '</label>' +
                '<label style="display:flex;align-items:center;gap:6px;font-weight:600;margin:4px 0 0;">' +
                    '<input type="checkbox" id="fmh-lite-account-multi" style="width:auto;"' + (isAccountMultiVillageMode() ? ' checked' : '') + '/>' +
                    'Alle Dörfer aus diesem Tab (1 Tab pro Account)' +
                '</label>' +
                '<p class="hint" style="margin:2px 0 0;">Aus = Smart Sleep: kein Mail-/Angriffs-Polling. Botschutz-Probe &amp; Quest-Belohnungen (Checkbox oben) laufen unabhängig davon. Multi-Dorf: nur der Hintergrund-Leader-Tab führt Bau/Rekrut/Forsch für alle Dörfer aus.</p>' +
            '</div>' +
            '<div class="fmhl-tabs">' +
                '<button type="button" class="fmhl-tab active" data-tab="overview">Übersicht</button>' +
                '<button type="button" class="fmhl-tab" data-tab="build">Bauen</button>' +
                '<button type="button" class="fmhl-tab" data-tab="recruit">Rekrut</button>' +
                '<button type="button" class="fmhl-tab" data-tab="hub">Zentrale</button>' +
                '<button type="button" class="fmhl-tab" data-tab="log">Log</button>' +
            '</div>' +
            '<div class="fmhl-pane active" data-pane="overview">' +
                '<fieldset style="margin:0 0 8px;padding:6px 8px;border:1px solid #c9b08a;border-radius:6px;background:#f5edd8;">' +
                    '<legend style="font-weight:700;">Dieses Dorf · ' + escHtml(gd.village.name) + '</legend>' +
                    toggleSwitchHtml('fmh-lite-ov-village-build', 'Bau', isBuildRunEnabled()) +
                    toggleSwitchHtml('fmh-lite-ov-village-recruit', 'Rekrut', isRecruitRunEnabled()) +
                    '<p class="hint" style="margin:6px 0 0;">Nur für das aktuell geöffnete Dorf. Gruppen-Steuerung → Zentrale.</p>' +
                '</fieldset>' +
                '<div class="fmhl-group-bar fmhl-group-bar-full">' +
                    '<div class="hint" style="margin:0 0 4px;">Dorf-Gruppen (Mehrfach wählbar)</div>' +
                    '<div id="fmh-lite-group-pills" class="fmhl-group-pills"></div>' +
                    '<div class="fmhl-group-add row" style="align-items:center;margin-top:4px;">' +
                        '<input type="text" id="fmh-lite-group-new" placeholder="Neue Gruppe…" style="flex:1;margin:0;"/>' +
                        '<button type="button" id="fmh-lite-group-add" style="flex:0 0 auto;padding:5px 10px;">+</button>' +
                    '</div>' +
                '</div>' +
                '<div class="fmhl-group-bar fmhl-group-bar-full" style="margin-top:8px;">' +
                    '<div class="hint" style="margin:0 0 4px;">Rekrut-Vorlagen (browserweit)</div>' +
                    '<select id="fmh-lite-recruit-tpl-ov" style="width:100%;margin-bottom:4px;"></select>' +
                    '<div class="fmhl-group-add row" style="align-items:center;margin-top:0;">' +
                        '<input type="text" id="fmh-lite-recruit-tpl-new" placeholder="Neue Vorlage / Gruppe…" style="flex:1;margin:0;"/>' +
                        '<button type="button" id="fmh-lite-recruit-tpl-add" style="flex:0 0 auto;padding:5px 10px;" title="Assistent: Oberziel + Intervall">+</button>' +
                    '</div>' +
                    '<p class="hint" style="margin:4px 0 0;">Neue Custom-Gruppen: Name eingeben → Assistent (Oberziel, dann Intervall). Def/Off sind fest vordefiniert.</p>' +
                '</div>' +
                '<div class="fmhl-ov-section row" style="justify-content:space-between;align-items:center;margin-top:8px;">' +
                    '<span>Bauschleife (Endzeiten)</span>' +
                    '<button type="button" id="fmh-lite-ov-refresh" style="flex:0 0 auto;padding:2px 8px;">↻</button>' +
                '</div>' +
                '<div id="fmh-lite-ov-build" class="fmhl-ov-box"><div class="hint">Wird geladen…</div></div>' +
                '<span class="fmhl-ov-section">Rekrutierungen (aufsummiert)</span>' +
                '<div id="fmh-lite-ov-recruit" class="fmhl-ov-box"><div class="hint">Wird geladen…</div></div>' +
                '<span class="fmhl-ov-section">Eingehende Angriffe (Einheit per Laufzeit erkannt)</span>' +
                '<div id="fmh-lite-ov-incomings" class="fmhl-ov-box"><div class="hint">Wird geladen…</div></div>' +
                '<div id="fmh-lite-ov-updated" class="hint" style="margin-top:4px;"></div>' +
            '</div>' +
            '<div class="fmhl-pane" data-pane="build">' +
                '<p class="hint">Queue-Vorlagen (kompatibel mit FMH Build Bot). <b>Im Hauptgebäude</b> erscheint der Editor „Bauvorlagen“ <b>unter der Gebäudetabelle</b> (ggf. nach unten scrollen). Hier: Vorschau &amp; Steuerung. Gruppen: kompakt oben oder unter Übersicht verwalten.</p>' +
                '<label>Vorlage</label>' +
                '<select id="fmh-lite-template">' + templateSelectHtml() + '</select>' +
                '<div id="fmh-lite-tpl-hint" class="hint"></div>' +
                '<div id="fmh-lite-queue-preview"></div>' +
                '<button type="button" id="fmh-lite-preview-refresh" style="width:100%;margin-top:4px;">Vorschau aktualisieren</button>' +
                '<label>Aktuelle Bauschleife (im Spiel)</label>' +
                '<div id="fmh-lite-buildqueue"><div class="hint">Wird beim nächsten Bau-Tick geladen…</div></div>' +
                '<label>Strategie / Fuzz</label>' +
                '<div class="row">' +
                    '<select id="fmh-lite-strategy"><option value="1"' + (strat === 1 ? ' selected' : '') + '>Minen</option><option value="2"' + (strat !== 1 ? ' selected' : '') + '>Balanced</option></select>' +
                    '<input type="number" id="fmh-lite-fuzz" min="0" max="10" value="' + fuzz + '" title="Fuzz×2 = Zufalls-Gebäude (4 = 8 Stück). Balanced ab 4: Speicher/Kaserne/Stall; ab 6 Schmiede; ab 8 Werkstatt."/>' +
                '</div>' +
                '<div class="row">' +
                    '<button type="button" id="fmh-lite-gen-minen">Minen → Vorlage</button>' +
                    '<button type="button" id="fmh-lite-gen-bal">Balanced → Vorlage</button>' +
                '</div>' +
                '<fieldset><legend>Account-Vorlagen (' + escHtml(gd.player.name) + ')</legend>' +
                '<p class="hint">Gilt für alle Dörfer dieses Accounts auf ' + world + '. Im Hauptgebäude bearbeiten → hier oder dort speichern/laden.</p>' +
                '<div class="row">' +
                    '<button type="button" id="fmh-lite-acct-save">Account speichern</button>' +
                    '<button type="button" id="fmh-lite-acct-load">Account laden</button>' +
                '</div>' +
                '<button type="button" id="fmh-lite-acct-broadcast" style="width:100%;margin-top:4px;">An alle Dörfer senden</button>' +
                '</fieldset>' +
                '<fieldset><legend>Bau-Queue an Gruppe / alle Accounts</legend>' +
                '<p class="hint" style="margin:0 0 6px;">Aktuelle Vorlage (oben gewählt) an offene Bot-Tabs senden. „Alle Dörfer“ = dieser Account; „Alle Accounts“ = alle Welten/Tabs in der Zentrale.</p>' +
                '<label>Ziel</label>' +
                '<select id="fmh-lite-build-queue-group">' + hubExportGroupSelectHtml() + '</select>' +
                '<button type="button" class="primary" id="fmh-lite-build-queue-send" style="width:100%;margin-top:6px;">Bau-Queue senden</button>' +
                '</fieldset>' +
                '<fieldset><legend>Account-Manager Import</legend>' +
                '<p class="hint">Base64 aus „Vorlagen verwalten“ oder direkt von der AM-Bauschleifen-Seite (#template_queue). Mehrere Base64-Strings → ab gewählter Vorlage nacheinander.</p>' +
                '<textarea id="fmh-lite-am-import" rows="3" placeholder="Base64-String aus Account-Manager…" style="width:100%;box-sizing:border-box;font-size:11px;"></textarea>' +
                '<div class="row" style="align-items:center;margin-top:4px;">' +
                    '<select id="fmh-lite-am-slot" style="flex:1;">' +
                        Array.from({ length: BUILD_TEMPLATE_COUNT }, (_, i) => i + 1).map(n =>
                            '<option value="' + n + '"' + (n === 3 ? ' selected' : '') + '>' +
                            escHtml(getTemplateDisplayName(n)) + '</option>').join('') +
                    '</select>' +
                    '<button type="button" id="fmh-lite-am-preview" style="flex:1;">Vorschau</button>' +
                '</div>' +
                '<div class="row">' +
                    '<button type="button" id="fmh-lite-am-import-btn" style="flex:1;">In Vorlage speichern</button>' +
                    '<button type="button" id="fmh-lite-am-import-all" style="flex:1;">Alle importieren</button>' +
                '</div>' +
                '<button type="button" id="fmh-lite-am-page-btn" style="width:100%;margin-top:4px;">Von AM-Seite importieren</button>' +
                '<label style="display:flex;align-items:center;gap:6px;margin-top:4px;font-weight:500;">' +
                    '<input type="checkbox" id="fmh-lite-am-account"/> Auch als Account-Vorlage speichern' +
                '</label>' +
                '<div id="fmh-lite-am-preview-out" class="hint" style="white-space:pre-wrap;margin-top:4px;"></div>' +
                '</fieldset>' +
                '<label>Prüf-Intervall (Sek.)</label>' +
                '<input type="number" id="fmh-lite-build-interval" value="' +
                    escHtml(String(GM_getValue(keys.buildIntervalSec, '10'))) + '" min="5"/>' +
                '<div class="row">' +
                    '<button type="button" class="primary" id="fmh-lite-build-start">Bauen starten</button>' +
                    '<button type="button" class="danger" id="fmh-lite-build-stop">Stoppen</button>' +
                '</div>' +
                '<fieldset style="margin-top:8px;">' +
                    '<legend>Minen-Ausgleich (Holz / Lehm / Eisen)</legend>' +
                    '<p class="hint" style="margin:0 0 6px;">Liest Minen-Level, leert die Bauvorlage und schreibt die volle Queue Stufe 1…Ziel (Holz/Lehm/Eisen je Runde). Bereits gebaute Stufen bleiben in der Vorlage (werden übersprungen). Nur Minen. Fertig → alte Vorlage + @everyone.</p>' +
                    '<label>Ziel-Stufe (1–30, leer = Abfrage)</label>' +
                    '<input type="number" id="fmh-lite-mine-sync-target" min="1" max="30" placeholder="z.B. 21" style="width:100%;"/>' +
                    '<label>Ziel-Gruppe</label>' +
                    '<select id="fmh-lite-mine-sync-group">' + hubGroupSelectHtml() + '</select>' +
                    '<div class="row" style="margin-top:6px;">' +
                        '<button type="button" class="primary" id="fmh-lite-mine-sync-village" style="flex:1;">Dieses Dorf</button>' +
                        '<button type="button" id="fmh-lite-mine-sync-group-btn" style="flex:1;">Gruppe</button>' +
                    '</div>' +
                '</fieldset>' +
            '</div>' +
            '<div class="fmhl-pane" data-pane="recruit">' +
                '<p class="hint">Vorlage wählen. ① Oberziel = max. Armee · ② Schritt = Einheiten pro Intervall-Tick.</p>' +
                '<label>Rekrut-Vorlage</label>' +
                '<select id="fmh-lite-recruit-tpl">' + recruitTemplateSelectHtml(recruitTplSelected) + '</select>' +
                '<label>① Ziel (max.)</label>' + buildRecruitGridHtml('goal', recruitGoal) +
                '<label>② Schritt (pro Tick)</label>' + buildRecruitGridHtml('tick', recruitTick) +
                '<div class="row" style="align-items:center;margin-top:6px;flex-wrap:wrap;gap:8px;">' +
                    '<label style="flex:0 0 auto;margin:0;">Intervall (Min.)</label>' +
                    '<input type="number" id="fmh-lite-recruit-interval" value="' + recruitIntervalMin + '" min="1" max="240" style="width:72px;flex:0 0 auto;"/>' +
                    '<label style="display:flex;align-items:center;gap:6px;margin:0;font-weight:600;flex:1;min-width:200px;">' +
                        '<input type="checkbox" id="fmh-lite-recruit-smart" style="width:auto;flex:0 0 auto;"' + (smartRecruitOn ? ' checked' : '') + '/>' +
                        ' Smart-Rekrut' +
                    '</label>' +
                '</div>' +
                '<p class="hint" style="margin:2px 0 0;">Intervall = fester Rhythmus. Smart = bei Wake/Tab-Start leere Kaserne, Stall oder Werkstatt einmal auffüllen (bis Ziel).</p>' +
                '<div id="fmh-lite-recruit-progress" class="hint">Fortschritt beim Start</div>' +
                '<div class="row">' +
                    '<button type="button" class="primary" id="fmh-lite-recruit-start">Rekrut starten (dieses Dorf)</button>' +
                    '<button type="button" class="danger" id="fmh-lite-recruit-stop">Stoppen</button>' +
                '</div>' +
                '<fieldset style="margin-top:8px;">' +
                    '<legend>Rekrut-Bot an Gruppe</legend>' +
                    '<label>Ziel-Gruppe</label>' +
                    '<select id="fmh-lite-recruit-group">' + hubGroupSelectHtml() + '</select>' +
                    '<div class="row" style="margin-top:6px;">' +
                        '<button type="button" class="primary" id="fmh-lite-recruit-send-group" style="flex:1;">An Gruppe starten</button>' +
                        '<button type="button" class="danger" id="fmh-lite-recruit-stop-group" style="flex:1;">Gruppe stoppen</button>' +
                    '</div>' +
                    '<p class="hint" style="margin:4px 0 0;">Nutzt die Rekrut-Vorlage der Gruppe (Off/Deff/def oder Custom mit gleicher ID). Nur Dörfer dieser Gruppe.</p>' +
                '</fieldset>' +
                '<fieldset style="margin-top:8px;">' +
                    '<legend>Forschung (Schmiede)</legend>' +
                    '<p class="hint" style="margin:0 0 6px;">Startet die gewählte Einheit in der Schmiede, sobald Voraussetzungen erfüllt sind (ein Tech gleichzeitig).</p>' +
                    '<label>Einheit</label>' +
                    '<select id="fmh-lite-research-unit" style="width:100%;">' + researchUnitSelectHtml(researchUnitSel) + '</select>' +
                    '<label>Prüf-Intervall (Minuten)</label>' +
                    '<input type="number" id="fmh-lite-research-interval" value="' + researchIntervalMin + '" min="5" max="240"/>' +
                    '<div class="row" style="margin-top:6px;">' +
                        '<button type="button" class="primary" id="fmh-lite-research-start" style="flex:1;">Forschung starten (Dorf)</button>' +
                        '<button type="button" class="danger" id="fmh-lite-research-stop" style="flex:1;">Stoppen</button>' +
                    '</div>' +
                    '<label style="margin-top:8px;">Ziel-Gruppe</label>' +
                    '<select id="fmh-lite-research-group">' + hubGroupSelectHtml() + '</select>' +
                    '<div class="row" style="margin-top:6px;">' +
                        '<button type="button" class="primary" id="fmh-lite-research-send-group" style="flex:1;">An Gruppe starten</button>' +
                        '<button type="button" class="danger" id="fmh-lite-research-stop-group" style="flex:1;">Gruppe stoppen</button>' +
                    '</div>' +
                '</fieldset>' +
            '</div>' +
            '<div class="fmhl-pane" data-pane="hub">' +
                '<fieldset style="margin-bottom:8px;">' +
                    '<legend>Hub-Funktionen</legend>' +
                    '<p class="hint">AUS = keine Server-Requests für diese Funktion.</p>' +
                    '<div class="row">' +
                        '<button type="button" class="fmhl-hub-feat" id="fmh-lite-hub-toggle-map">Karte: AN</button>' +
                        '<button type="button" class="fmhl-hub-feat" id="fmh-lite-hub-toggle-inc">Incomings: AN</button>' +
                    '</div>' +
                '</fieldset>' +
                '<fieldset style="margin-bottom:8px;">' +
                    '<legend>Master Bau / Rekrut</legend>' +
                    '<p class="hint" style="margin:0 0 6px;">Gruppenweit ein-/ausschalten (gespeicherte Vorlagen bleiben).</p>' +
                    '<label style="margin:0 0 4px;">Ziel-Gruppe</label>' +
                    '<select id="fmh-lite-hub-master-group" style="width:100%;margin-bottom:4px;">' +
                        hubOverviewMasterGroupSelectHtml() +
                    '</select>' +
                    toggleSwitchHtml('fmh-lite-hub-master-build', 'Bau', isGroupBuildEnabled(getOverviewMasterGroup())) +
                    toggleSwitchHtml('fmh-lite-hub-master-recruit', 'Rekrut', isGroupRecruitEnabled(getOverviewMasterGroup())) +
                '</fieldset>' +
                '<div class="fmhl-subtabs">' +
                    '<button type="button" class="fmhl-subtab active" data-subtab="villages">Dörfer</button>' +
                    '<button type="button" class="fmhl-subtab" data-subtab="webhooks">Webhooks</button>' +
                    '<button type="button" class="fmhl-subtab" data-subtab="commands">Befehle</button>' +
                    '<button type="button" class="fmhl-subtab" data-subtab="map">Karte</button>' +
                '</div>' +
                '<div class="fmhl-hub-subpanes">' +
                '<div class="fmhl-subpane active" data-subpane="villages">' +
                    '<p class="hint">Alle offenen Bot-Tabs (Browser-intern, alle Accounts/Welten). „Anspringen“ holt den Tab in den Vordergrund (browserabhängig).</p>' +
                    '<div class="row" style="align-items:center;">' +
                        '<label style="flex:0 0 auto;margin:0 6px 0 0;">Zielkoord.</label>' +
                        '<input type="text" id="fmh-lite-hub-coord" placeholder="z. B. 558|449" value="' + (gd.village.coord || '') + '" style="flex:1;"/>' +
                        '<button type="button" id="fmh-lite-hub-coord-reset" style="flex:0 0 auto;padding:6px 9px;" title="Auf eigenes Dorf zurücksetzen">&#8962;</button>' +
                    '</div>' +
                    '<p class="hint">Distanz/Laufzeit-Sortierung nutzt diese Koordinate (Standard: dieses Dorf).</p>' +
                    '<div class="row" style="align-items:center;">' +
                        '<label style="flex:0 0 auto;margin:0 6px 0 0;">Sortieren</label>' +
                        '<select id="fmh-lite-hub-sort" style="flex:1;">' +
                            '<option value="auto">Auto (Angriff/Botschutz/Speicher)</option>' +
                            '<option value="dist">Distanz / Laufzeit (nächste zuerst)</option>' +
                            '<option value="off">Offensiv-Stärke</option>' +
                            '<option value="def">Defensiv-Stärke</option>' +
                            '<option value="bot">Botschutz aktiv</option>' +
                            '<option value="inc">Eingehende Angriffe (viele zuerst)</option>' +
                        '</select>' +
                    '</div>' +
                    '<label style="display:flex;align-items:center;gap:6px;margin-top:4px;">' +
                        '<input type="checkbox" id="fmh-lite-rename-attacks"/> Eingehende Angriffe automatisch benennen (Einheitentyp + Herkunft)' +
                    '</label>' +
                    '<button type="button" id="fmh-lite-inc-check" style="width:100%;margin-top:4px;">Eingehende Angriffe jetzt prüfen</button>' +
                    '<fieldset style="margin-top:10px;">' +
                        '<legend>Gruppen-Export (manuell)</legend>' +
                        '<p class="hint" style="margin:0 0 6px;">Einmalig: 3× Übersicht (Gebäude, Forschung, Truppen gesamt) + Rekrut je Dorf. Auch <b>ohne Gruppen-Zuordnung</b> oder <b>alle Accounts</b> (Zentrale-Registry). Format z. B. <code>1000/1500 Axt</code>. Kein Auto-Polling.</p>' +
                        '<label>Export-Umfang</label>' +
                        '<select id="fmh-lite-hub-export-group">' + hubExportGroupSelectHtml() + '</select>' +
                        '<label style="display:flex;align-items:center;gap:6px;margin-top:6px;font-weight:600;">' +
                            '<input type="checkbox" id="fmh-lite-webhook-export-en" style="width:auto;flex:0 0 auto;"/> Export an Discord (statt Zwischenablage)' +
                        '</label>' +
                        '<input type="text" id="fmh-lite-webhook-export" placeholder="Export-Webhook (leer = Botschutz-URL)" style="width:100%;box-sizing:border-box;margin-top:4px;"/>' +
                        '<button type="button" class="primary" id="fmh-lite-hub-export-btn" style="width:100%;margin-top:6px;">Daten laden &amp; an Discord senden</button>' +
                        '<button type="button" id="fmh-lite-hub-export-coords-btn" style="width:100%;margin-top:4px;">Nur Koordinaten (Discord / Clipboard)</button>' +
                        '<div id="fmh-lite-hub-export-status" class="hint" style="margin-top:4px;min-height:1.2em;"></div>' +
                        '<textarea id="fmh-lite-hub-export-out" rows="6" readonly placeholder="Export-Text erscheint hier, falls Kopieren fehlschlägt (Strg+C)." style="display:none;width:100%;box-sizing:border-box;margin-top:6px;padding:6px 8px;border:1px solid #c9b08a;border-radius:6px;font-size:11px;resize:vertical;font-family:monospace;"></textarea>' +
                        '<label style="margin-top:8px;">Koordinaten importieren</label>' +
                        '<p class="hint" style="margin:0 0 4px;">Format <code>546|438;547|439</code> (Semikolon, Zeilenumbruch oder Komma) → Dörfer der Ziel-Gruppe zuordnen.</p>' +
                        '<select id="fmh-lite-hub-import-group">' + hubGroupSelectHtml() + '</select>' +
                        '<textarea id="fmh-lite-hub-import-coords" rows="3" placeholder="546|438;547|439" style="width:100%;box-sizing:border-box;margin-top:4px;padding:6px 8px;border:1px solid #c9b08a;border-radius:6px;font-size:12px;resize:vertical;"></textarea>' +
                        '<button type="button" id="fmh-lite-hub-import-coords-btn" style="width:100%;margin-top:4px;">Koordinaten in Gruppe importieren</button>' +
                        '<div id="fmh-lite-hub-import-status" class="hint" style="margin-top:4px;min-height:1.2em;"></div>' +
                    '</fieldset>' +
                    '<div id="fmh-lite-hub-tabs"></div>' +
                '</div>' +
                '<div class="fmhl-subpane" data-subpane="webhooks">' +
                    '<fieldset>' +
                        '<legend>Discord-Webhooks (global)</legend>' +
                        '<p class="hint">Botschutz-Erkennung &amp; Pause laufen immer (Master AN). Checkboxen: nur Discord-Meldung bzw. Hintergrund für Mail/Angriffe (mit „Hintergrund-Requests“). Karte/Incomings: Schalter in der Zentrale.</p>' +
                        '<label style="display:flex;align-items:center;gap:6px;margin-top:6px;font-weight:600;">' +
                            '<input type="checkbox" id="fmh-lite-webhook-bot-en" style="width:auto;flex:0 0 auto;"/> Discord-Meldung Botschutz' +
                        '</label>' +
                        '<input type="text" id="fmh-lite-webhook-bot" placeholder="https://discord.com/api/webhooks/… Botschutz"/>' +
                        '<p class="hint" style="margin:6px 0 0;">Live-Übersicht wird nur bearbeitet. <b>@everyone</b> = eigene Ping-Nachricht bei neuem Botschutz; neuer Ping löscht den vorherigen.</p>' +
                        '<label style="display:flex;align-items:center;gap:6px;margin-top:6px;">' +
                            '<input type="checkbox" id="fmh-lite-webhook-bot-ping" style="width:auto;flex:0 0 auto;"/> @everyone nur bei neu erkanntem Botschutz' +
                        '</label>' +
                        '<button type="button" id="fmh-lite-webhook-bot-reset" style="width:100%;margin-top:6px;">Live-Nachricht neu anlegen</button>' +
                        '<button type="button" id="fmh-lite-webhook-bot-repost" class="fmhl-toggle-btn" style="display:none;" aria-hidden="true"></button>' +
                        '<label style="display:flex;align-items:center;gap:6px;margin-top:8px;font-weight:600;">' +
                            '<input type="checkbox" id="fmh-lite-webhook-mail-en" style="width:auto;flex:0 0 auto;"/> Mail-Polling &amp; Discord' +
                        '</label>' +
                        '<input type="text" id="fmh-lite-webhook-mail" placeholder="https://discord.com/api/webhooks/… Nachrichten"/>' +
                        '<p class="hint" style="margin:2px 0 0;">Neue Spielnachrichten weiterleiten (öffnet sie → als gelesen markiert)</p>' +
                        '<label style="display:flex;align-items:center;gap:6px;margin-top:8px;font-weight:600;">' +
                            '<input type="checkbox" id="fmh-lite-webhook-inc-en" style="width:auto;flex:0 0 auto;"/> Angriffs-Polling &amp; Discord' +
                        '</label>' +
                        '<input type="text" id="fmh-lite-webhook-inc" placeholder="https://discord.com/api/webhooks/… Angriffe"/>' +
                        '<div class="row" style="margin-top:8px;">' +
                            '<button type="button" class="primary" id="fmh-lite-webhook-save">Alle speichern</button>' +
                            '<button type="button" id="fmh-lite-webhook-test-bot">Botschutz testen</button>' +
                            '<button type="button" id="fmh-lite-webhook-test-mail">Nachrichten testen</button>' +
                            '<button type="button" id="fmh-lite-webhook-test-inc">Angriffe testen</button>' +
                        '</div>' +
                        '<div class="row">' +
                            '<button type="button" id="fmh-lite-webhook-mailcheck">Nachrichten prüfen</button>' +
                            '<button type="button" id="fmh-lite-ip-check" title="Proxy-IP diskret prüfen (Webhook nur bei Kollision)">IP prüfen</button>' +
                        '</div>' +
                    '</fieldset>' +
                    '<fieldset style="margin-top:10px;">' +
                        '<legend>Tampermonkey-Brücke (Einstellungen übernehmen)</legend>' +
                        '<p class="hint">Wechsel auf einen <b>neuen</b> Tampermonkey-Eintrag: Der <b>alte</b> Eintrag schreibt Einstellungen in den Browser (<code>localStorage</code> dieser Spiel-Domain), der <b>neue</b> liest sie ein. Kurz beide mit gleichem Code (1.3.13+) aktivieren oder einmal manuell exportieren/importieren.</p>' +
                        '<p class="hint" id="fmh-lite-bridge-status" style="min-height:2.4em;">Status wird geladen…</p>' +
                        '<button type="button" id="fmh-lite-bridge-export" style="width:100%;margin-top:4px;">In Browser-Brücke exportieren (alter TM-Eintrag)</button>' +
                        '<button type="button" id="fmh-lite-bridge-import" style="width:100%;margin-top:4px;">Aus Brücke importieren (nur Lücken füllen)</button>' +
                        '<button type="button" id="fmh-lite-bridge-import-force" style="width:100%;margin-top:4px;">Aus Brücke importieren (alles überschreiben)</button>' +
                    '</fieldset>' +
                '</div>' +
                '<div class="fmhl-subpane" data-subpane="commands">' +
                    '<fieldset>' +
                        '<legend>Gruppen-Steuerung</legend>' +
                        '<label>Ziel-Gruppe</label>' +
                        '<select id="fmh-lite-hub-group">' +
                            hubGroupSelectHtml() +
                        '</select>' +
                        '<div class="row" style="flex-wrap:wrap;gap:4px;">' +
                            '<button type="button" id="fmh-lite-hub-mode-build">Nur Bau</button>' +
                            '<button type="button" id="fmh-lite-hub-mode-recruit">Nur Truppen</button>' +
                            '<button type="button" id="fmh-lite-hub-mode-both">Beides AN</button>' +
                            '<button type="button" class="danger" id="fmh-lite-hub-mode-off">Alles AUS</button>' +
                        '</div>' +
                    '</fieldset>' +
                    '<label>Zentrale-Log (geteilt)</label>' +
                    '<div id="fmh-lite-hub-log"></div>' +
                '</div>' +
                '<div class="fmhl-subpane" data-subpane="map">' +
                    '<p class="hint">Weltkarte 0–999 · Hover = Dorf-Popup (wie im Spiel) · Klick = Dorfübersicht</p>' +
                    '<div id="fmh-lite-map"></div>' +
                '</div>' +
                '</div>' +
            '</div>' +
            '<div class="fmhl-pane" data-pane="log">' +
                '<select id="fmh-lite-log-filter">' +
                    '<option value="all">Alles</option><option value="build">Bauen</option><option value="recruit">Rekrut</option>' +
                    '<option value="ok">OK</option><option value="fail">Fehler</option><option value="skip">Skip</option>' +
                '</select>' +
                '<div class="row"><button type="button" id="fmh-lite-log-clear">Leeren</button></div>' +
                '<div id="fmh-lite-log"></div>' +
            '</div></div>';
        document.body.appendChild(panel);
        panel.setAttribute('data-dom-version', String(PANEL_DOM_VERSION));
        bindUiClickFeedback(panel);
        bindHubPanelUi(panel);

        ensureMapStyles();

        const PANEL_TABS = ['overview', 'build', 'recruit', 'hub', 'log'];
        let panelTabApplying = false;

        function applyPanelTabUi(id) {
            panel.querySelectorAll('.fmhl-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === id));
            panel.querySelectorAll('.fmhl-pane').forEach(p => p.classList.toggle('active', p.dataset.pane === id));
            updateGroupBarLayout(id);
        }

        function startPanelTabLive(id) {
            stopHubLive();
            stopOverviewLive();
            stopUiPoll();
            stopMapIncPoll();
            if (id === 'hub') {
                startHubLive();
                const savedHubSub = String(GM_getValue(HUB_SUBTAB_KEY, 'villages') || 'villages');
                showHubSubtab(HUB_SUBTABS.indexOf(savedHubSub) >= 0 ? savedHubSub : 'villages');
            }
            else if (id === 'overview') { startOverviewLive(); startUiPoll(); }
            else if (id === 'build') startUiPoll();
        }

        function showTab(id, opts) {
            opts = opts || {};
            if (PANEL_TABS.indexOf(id) < 0) id = 'overview';
            const curPane = panel.querySelector('.fmhl-pane.active');
            const curId = curPane ? curPane.getAttribute('data-pane') : '';
            const sameTab = curId === id;

            if (!sameTab) {
                applyPanelTabUi(id);
                startPanelTabLive(id);
            } else {
                updateGroupBarLayout(id);
            }

            if (opts.fromSync) return;

            const remote = String(getStoredPanelTab() || '');
            if (remote === id) return;

            panelTabApplying = true;
            try { setStoredPanelTab(id); } finally { panelTabApplying = false; }
        }

        function syncPanelTabFromStorage() {
            const tabId = String(getStoredPanelTab() || 'overview');
            showTab(PANEL_TABS.indexOf(tabId) >= 0 ? tabId : 'overview', { fromSync: true });
        }

        installPanelChrome(panel, dock);

        bindRecruitAutoSave();
        updateStatusPills();
        migrateCustomGroupsGlobal();
        lastCustomGroupsSyncAt = parseInt(GM_getValue(CUSTOM_GROUPS_SYNC, '0'), 10) || 0;
        lastRecruitTemplatesSyncAt = parseInt(GM_getValue(RECRUIT_TEMPLATES_SYNC, '0'), 10) || 0;
        renderVillageGroupBar();
        refreshHubGroupSelect();
        refreshRecruitGroupSelect();
        refreshRecruitTemplateSelects();
        if (!Object.keys(recruitGoal).length && !Object.keys(recruitTick).length) {
            const tpl = getRecruitTemplateById(recruitTplSelected);
            if (tpl) applyRecruitTemplateToDom(tpl);
        }
        refreshQueuePreview();
        renderLog();

        panel.querySelectorAll('.fmhl-tab').forEach(btn => {
            btn.addEventListener('click', () => showTab(btn.dataset.tab));
        });
        const ovRefresh = document.getElementById('fmh-lite-ov-refresh');
        if (ovRefresh) ovRefresh.addEventListener('click', refreshOverviewData);
        const savedTab = getStoredPanelTab();
        showTab(PANEL_TABS.indexOf(savedTab) >= 0 ? savedTab : 'overview', { fromSync: true });

        document.getElementById('fmh-lite-hide').addEventListener('click', () => {
            GM_setValue(PANEL_VISIBLE_KEY, '0');
            applyPanelVisible(panel, dock, false);
            stopOverviewLive();
            stopHubLive();
            stopUiPoll();
            stopMapIncPoll();
        });
        dock.addEventListener('click', () => {
            GM_setValue(PANEL_VISIBLE_KEY, '1');
            applyPanelVisible(panel, dock, true);
            syncPanelTabFromStorage();
        });

        try {
            GM_addValueChangeListener(PANEL_VISIBLE_KEY, (_n, _o, val) => {
                if (!document.body.contains(panel)) return;
                const vis = val === '1';
                applyPanelVisible(panel, dock, vis);
                if (!vis) {
                    stopOverviewLive();
                    stopHubLive();
                    stopUiPoll();
                    stopMapIncPoll();
                } else {
                    syncPanelTabFromStorage();
                }
            });
            GM_addValueChangeListener(PANEL_TAB_KEY, (_n, _o, val) => {
                if (panelTabApplying || !val || !document.body.contains(panel)) return;
                const tabId = String(val);
                if (PANEL_TABS.indexOf(tabId) < 0) return;
                const cur = panel.querySelector('.fmhl-pane.active');
                if (cur && cur.getAttribute('data-pane') === tabId) return;
                showTab(tabId, { fromSync: true });
            });
            GM_addValueChangeListener(HUB_SUBTAB_KEY, (_n, _o, val) => {
                if (hubSubtabApplying || !val || !document.body.contains(panel)) return;
                if (!isPaneActive('hub')) return;
                const sub = String(val);
                if (HUB_SUBTABS.indexOf(sub) < 0) return;
                const hubPane = panel.querySelector('.fmhl-pane[data-pane="hub"]');
                const cur = hubPane && hubPane.querySelector('.fmhl-subpane.active');
                if (cur && cur.getAttribute('data-subpane') === sub) return;
                hubSubtabApplying = true;
                try { showHubSubtab(sub, { fromSync: true }); } finally { hubSubtabApplying = false; }
            });
        } catch (_) { /* */ }

        document.getElementById('fmh-lite-master').addEventListener('click', () => {
            const on = !isFetchMasterEnabled();
            writeGmBool(keys.fetchMasterEnabled, on);
            document.getElementById('fmh-lite-master').textContent = on ? 'Bot AN' : 'Bot AUS';
            if (!on) pauseTimers();
            else syncSmartSleepState();
            updateStatusPills();
            panelSettingOk(on ? 'Bot eingeschaltet.' : 'Bot ausgeschaltet.');
        });

        document.getElementById('fmh-lite-template').addEventListener('change', e => {
            setActiveTemplate(e.target.value);
            panelSettingOk('Bau-Vorlage ' + e.target.value + ' gewählt.');
        });

        document.getElementById('fmh-lite-strategy').addEventListener('change', e => {
            GM_setValue(keys.strategy, parseInt(e.target.value, 10) === 1 ? 1 : 2);
            syncSetupFromStorage();
            panelSettingOk('Strategie gespeichert.');
        });
        document.getElementById('fmh-lite-fuzz').addEventListener('change', e => {
            GM_setValue(keys.fuzz, Math.max(0, Math.min(10, parseInt(e.target.value, 10) || 0)));
            syncSetupFromStorage();
            panelSettingOk('Fuzz gespeichert.');
        });

        document.getElementById('fmh-lite-preview-refresh').addEventListener('click', () => refreshQueuePreview());
        document.getElementById('fmh-lite-acct-save').addEventListener('click', () => {
            if (saveCurrentAsAccountTemplate()) panelSettingOk('Account-Vorlage gespeichert.');
        });
        document.getElementById('fmh-lite-acct-load').addEventListener('click', () => {
            if (loadAccountTemplateToVillage()) panelSettingOk('Account-Vorlage geladen.');
        });
        document.getElementById('fmh-lite-acct-broadcast').addEventListener('click', () => {
            if (broadcastAccountTemplate()) panelSettingOk('Account-Vorlage an alle Dörfer gesendet.');
        });
        const buildQueueSendBtn = document.getElementById('fmh-lite-build-queue-send');
        if (buildQueueSendBtn) {
            buildQueueSendBtn.addEventListener('click', () => {
                const sel = document.getElementById('fmh-lite-build-queue-group');
                sendBuildQueueToGroup(sel && sel.value);
            });
        }

        const amImportEl = document.getElementById('fmh-lite-am-import');
        const amPreviewOut = document.getElementById('fmh-lite-am-preview-out');
        const amOpts = () => ({
            saveAccount: !!(document.getElementById('fmh-lite-am-account') && document.getElementById('fmh-lite-am-account').checked),
            setActive: true
        });
        document.getElementById('fmh-lite-am-preview').addEventListener('click', () => {
            if (amPreviewOut) amPreviewOut.textContent = previewAccountManagerImport(amImportEl ? amImportEl.value : '');
        });
        document.getElementById('fmh-lite-am-import-btn').addEventListener('click', () => {
            const slot = document.getElementById('fmh-lite-am-slot').value;
            const blocks = extractAccountManagerBase64Blocks(amImportEl ? amImportEl.value : '');
            if (!blocks.length) { alert('Kein Base64-Block erkannt.'); return; }
            const r = importAccountManagerTemplateToSlot(blocks[0], slot, amOpts());
            if (!r.ok) alert(r.error || 'Import fehlgeschlagen');
            else if (amPreviewOut) amPreviewOut.textContent = formatAccountManagerPreview(r, 14);
        });
        document.getElementById('fmh-lite-am-import-all').addEventListener('click', () => {
            const start = document.getElementById('fmh-lite-am-slot').value;
            const r = importAccountManagerTemplatesFromText(amImportEl ? amImportEl.value : '', start, amOpts());
            if (!r.ok) {
                alert((r.results && r.results.find(x => !x.ok)?.error) || r.error || 'Import fehlgeschlagen');
            } else if (amPreviewOut) {
                amPreviewOut.textContent = r.results.map(x =>
                    'V' + x.slot + ': ' + formatAccountManagerPreview(x, 8)
                ).join('\n\n');
            }
        });
        const amPageBtn = document.getElementById('fmh-lite-am-page-btn');
        if (amPageBtn) amPageBtn.addEventListener('click', () => {
            const slot = document.getElementById('fmh-lite-am-slot').value;
            const r = importAccountManagerPageQueueToSlot(slot, amOpts());
            if (!r.ok) alert(r.error || 'Import fehlgeschlagen');
            else if (amPreviewOut) amPreviewOut.textContent = formatAccountManagerPreview(r, 14);
        });

        function genQueue(strategy) {
            const tpl = getActiveTemplate();
            const fuzzVal = getDefaultFuzz();
            const wl = isMainScreen() ? parseBuildingLimitsFromMain(document.documentElement.outerHTML) : getStoredWorldLimits();
            saveQueue(tpl, buildTemplateQueue(strategy, fuzzVal, wl));
            GM_setValue(keys.strategy, strategy);
            document.getElementById('fmh-lite-strategy').value = String(strategy);
            log('Vorlage ' + tpl + ': ' + (strategy === 1 ? 'Minen' : 'Balanced') + ' (' + getQueue(tpl).length + ' Schritte)', 'ok', 'build');
            panelSettingOk((strategy === 1 ? 'Minen' : 'Balanced') + '-Vorlage erzeugt.');
        }

        document.getElementById('fmh-lite-gen-minen').addEventListener('click', () => genQueue(1));
        document.getElementById('fmh-lite-gen-bal').addEventListener('click', () => genQueue(2));

        document.getElementById('fmh-lite-build-start').addEventListener('click', () => {
            if (!isFetchMasterEnabled()) { alert('Bot ist AUS (Master-Schalter).'); return; }
            const tplMeta = resolveBuildTemplateMeta();
            const tpl = tplMeta.tpl;
            if (!getQueue(tpl).length) {
                alert('Queue leer für ' + getTemplateDisplayName(tpl) + ' – Minen/Balanced erzeugen oder im Hauptgebäude speichern.');
                return;
            }
            buildWaitUntil = 0;
            buildQueueWakeAt = 0;
            buildQueueWakeRelevant = false;
            persistBuildWaitUntil();
            clearPendingBuildWait();
            persistBuildIntervalSec();
            setBuildRunEnabled(true);
            scheduleBuildLoop();
            syncSmartSleepState();
            log('Bauen gestartet (' + getTemplateDisplayName(tpl) + formatBuildTemplateSource(tplMeta) + ')', 'ok', 'build');
            panelSettingOk('Bauen gestartet.');
        });
        const buildIntervalEl = document.getElementById('fmh-lite-build-interval');
        if (buildIntervalEl) {
            buildIntervalEl.addEventListener('change', () => {
                persistBuildIntervalSec();
                if (isBuildRunEnabled() && !isAccountMultiVillageMode()) scheduleBuildLoop();
            });
        }
        document.getElementById('fmh-lite-build-stop').addEventListener('click', () => {
            if (loadMineSyncState()) clearMineSyncState(true);
            setBuildRunEnabled(false);
            buildQueueWakeAt = 0;
            if (buildTimer) { clearTimeout(buildTimer); clearInterval(buildTimer); buildTimer = null; }
            syncSmartSleepState();
            updateStatusPills();
            panelSettingOk('Bauen gestoppt.');
        });

        const mineSyncVillageBtn = document.getElementById('fmh-lite-mine-sync-village');
        if (mineSyncVillageBtn) {
            mineSyncVillageBtn.addEventListener('click', async () => {
                if (!isFetchMasterEnabled()) { alert('Bot ist AUS.'); return; }
                if (isBotProtectionBlocking()) { alert('Botschutz aktiv.'); return; }
                mineSyncVillageBtn.disabled = true;
                try {
                    const html = await fetchMainHtmlCached(true);
                    const data = parseGameDataFromHtml(html) || gd;
                    const buildings = (data.village && data.village.buildings) || gd.village.buildings;
                    const levels = getEffectiveMineLevels(buildings, html);
                    const target = resolveMineSyncTargetInput(levels, readMineSyncTargetFromUi());
                    if (!target) return;
                    const r = startMineSyncWithLevels(buildings, html, target);
                    if (r.ok) panelSettingOk('Minen-Ausgleich → Stufe ' + r.target + ' (' + r.steps + ' Schritte in Vorlage).');
                    else alert(r.error || 'Minen-Ausgleich nicht gestartet.');
                } catch (e) {
                    alert(e.message || 'Fehler');
                } finally {
                    mineSyncVillageBtn.disabled = false;
                }
            });
        }
        const mineSyncGroupBtn = document.getElementById('fmh-lite-mine-sync-group-btn');
        if (mineSyncGroupBtn) {
            mineSyncGroupBtn.addEventListener('click', () => {
                const sel = document.getElementById('fmh-lite-mine-sync-group');
                sendMineSyncToGroup(sel && sel.value);
            });
        }

        document.getElementById('fmh-lite-recruit-start').addEventListener('click', () => {
            if (!isFetchMasterEnabled()) { alert('Bot ist AUS.'); return; }
            saveRecruitCounts(keys.recruitGoal, readRecruitGridFromDom('goal'));
            saveRecruitCounts(keys.recruitTickPlan, readRecruitGridFromDom('tick'));
            persistRecruitIntervalSettings();
            setRecruitRunEnabled(true);
            scheduleRecruitLoop(true);
            if (isSmartRecruitEnabled()) scheduleSmartRecruitWake('start', 5000);
            syncSmartSleepState();
            log('Rekrut gestartet', 'ok', 'recruit');
            panelSettingOk('Rekrutierung gestartet.');
        });
        document.getElementById('fmh-lite-recruit-stop').addEventListener('click', () => {
            setRecruitRunEnabled(false);
            if (recruitTimer) { clearTimeout(recruitTimer); clearInterval(recruitTimer); recruitTimer = null; }
            syncSmartSleepState();
            updateStatusPills();
            panelSettingOk('Rekrutierung gestoppt.');
        });

        const groupNewInp = document.getElementById('fmh-lite-group-new');
        const groupAddBtn = document.getElementById('fmh-lite-group-add');
        const submitNewGroup = () => {
            const name = groupNewInp && groupNewInp.value;
            if (!name || !String(name).trim()) return;
            if (openCustomGroupWizard(String(name).trim())) {
                if (groupNewInp) groupNewInp.value = '';
            }
        };
        if (groupAddBtn) groupAddBtn.addEventListener('click', submitNewGroup);
        if (groupNewInp) {
            groupNewInp.addEventListener('keydown', e => {
                if (e.key === 'Enter') { e.preventDefault(); submitNewGroup(); }
            });
        }

        const recruitTplSel = document.getElementById('fmh-lite-recruit-tpl');
        const recruitTplOv = document.getElementById('fmh-lite-recruit-tpl-ov');
        const onTplPick = id => onRecruitTemplateSelected(id);
        if (recruitTplSel) recruitTplSel.addEventListener('change', e => onTplPick(e.target.value));
        if (recruitTplOv) recruitTplOv.addEventListener('change', e => onTplPick(e.target.value));

        const recruitTplNew = document.getElementById('fmh-lite-recruit-tpl-new');
        const recruitTplAdd = document.getElementById('fmh-lite-recruit-tpl-add');
        const submitNewRecruitTpl = () => {
            const name = recruitTplNew && recruitTplNew.value;
            if (!name || !String(name).trim()) {
                alert('Name für Gruppe/Vorlage eingeben.');
                return;
            }
            if (openCustomGroupRecruitWizard(String(name).trim())) {
                if (recruitTplNew) recruitTplNew.value = '';
            }
        };
        if (recruitTplAdd) recruitTplAdd.addEventListener('click', submitNewRecruitTpl);
        if (recruitTplNew) {
            recruitTplNew.addEventListener('keydown', e => {
                if (e.key === 'Enter') { e.preventDefault(); submitNewRecruitTpl(); }
            });
        }

        const recruitGroupVal = () => (document.getElementById('fmh-lite-recruit-group') || {}).value;
        const recruitSendBtn = document.getElementById('fmh-lite-recruit-send-group');
        const recruitStopGrpBtn = document.getElementById('fmh-lite-recruit-stop-group');
        if (recruitSendBtn) {
            recruitSendBtn.addEventListener('click', () => {
                const gid = recruitGroupVal();
                const cfg = resolveRecruitConfigForGroup(gid);
                saveRecruitCounts(keys.recruitGoal, cfg.goal);
                saveRecruitCounts(keys.recruitTickPlan, cfg.tick);
                sendRecruitConfigToGroup(gid, true);
                panelSettingOk('Rekrut-Befehl an Gruppe gesendet.');
            });
        }
        if (recruitStopGrpBtn) {
            recruitStopGrpBtn.addEventListener('click', () => {
                sendRecruitConfigToGroup(recruitGroupVal(), false);
                panelSettingOk('Rekrut-Stop an Gruppe gesendet.');
            });
        }

        const researchUnitEl = document.getElementById('fmh-lite-research-unit');
        const researchIvEl = document.getElementById('fmh-lite-research-interval');
        const saveResearchLocal = () => {
            const cfg = readResearchConfigFromDom();
            if (cfg.unit) GM_setValue(keys.researchUnit, cfg.unit);
            GM_setValue(keys.researchIntervalMin, String(cfg.intervalMin));
            panelSettingOk('Forschungs-Einstellungen gespeichert.');
        };
        if (researchUnitEl) {
            researchUnitEl.addEventListener('change', saveResearchLocal);
        }
        if (researchIvEl) {
            researchIvEl.addEventListener('input', saveResearchLocal);
            researchIvEl.addEventListener('change', saveResearchLocal);
        }
        document.getElementById('fmh-lite-research-start').addEventListener('click', () => {
            if (!isFetchMasterEnabled()) { alert('Bot ist AUS.'); return; }
            const cfg = readResearchConfigFromDom();
            if (!cfg.unit) { alert('Einheit wählen.'); return; }
            applyResearchConfigLocally(cfg, true);
            log('Forschung gestartet: ' + formatResearchConfigSummary(cfg), 'ok', 'research');
            panelSettingOk('Forschung gestartet.');
        });
        document.getElementById('fmh-lite-research-stop').addEventListener('click', () => {
            setResearchRunEnabled(false);
            if (researchTimer) { clearTimeout(researchTimer); clearInterval(researchTimer); researchTimer = null; }
            syncSmartSleepState();
            updateStatusPills();
            panelSettingOk('Forschung gestoppt.');
        });
        const researchGroupVal = () => (document.getElementById('fmh-lite-research-group') || {}).value;
        const researchSendBtn = document.getElementById('fmh-lite-research-send-group');
        const researchStopGrpBtn = document.getElementById('fmh-lite-research-stop-group');
        if (researchSendBtn) {
            researchSendBtn.addEventListener('click', () => {
                const cfg = readResearchConfigFromDom();
                if (cfg.unit) GM_setValue(keys.researchUnit, cfg.unit);
                GM_setValue(keys.researchIntervalMin, String(cfg.intervalMin));
                sendResearchConfigToGroup(researchGroupVal(), true);
                panelSettingOk('Forschungs-Befehl an Gruppe gesendet.');
            });
        }
        if (researchStopGrpBtn) {
            researchStopGrpBtn.addEventListener('click', () => {
                sendResearchConfigToGroup(researchGroupVal(), false);
                panelSettingOk('Forschungs-Stop an Gruppe gesendet.');
            });
        }

        document.getElementById('fmh-lite-claim').addEventListener('change', e => {
            setClaimRewardsEnabled(e.target.checked);
            log('Belohnungen abholen: ' + (e.target.checked ? 'AN' : 'AUS'), e.target.checked ? 'ok' : 'skip', 'quest');
            syncQuestRoutine();
            if (e.target.checked && isFetchMasterEnabled()) claimQuestRewardsIfDue(true);
            panelSettingOk('Belohnungen abholen: ' + (e.target.checked ? 'AN' : 'AUS') + '.');
        });
        const bgNetChk = document.getElementById('fmh-lite-background-net');
        if (bgNetChk) {
            bgNetChk.addEventListener('change', e => {
                setBackgroundNetworkEnabled(e.target.checked);
                updateStatusPills();
                syncSmartSleepState();
                log('Hintergrund-Requests: ' + (e.target.checked ? 'AN' : 'AUS (Smart Sleep)'),
                    e.target.checked ? 'ok' : 'skip', 'system');
                panelSettingOk('Hintergrund-Requests: ' + (e.target.checked ? 'AN' : 'AUS') + '.');
            });
        }
        const multiVillageChk = document.getElementById('fmh-lite-account-multi');
        if (multiVillageChk) {
            multiVillageChk.addEventListener('change', e => {
                setAccountMultiVillageMode(e.target.checked);
                syncSmartSleepState();
                log('Multi-Dorf (1 Tab): ' + (e.target.checked ? 'AN' : 'AUS'),
                    e.target.checked ? 'ok' : 'skip', 'system');
                panelSettingOk('Alle Dörfer aus Tab: ' + (e.target.checked ? 'AN' : 'AUS') + '.');
            });
        }
        bindToggleSwitch('fmh-lite-ov-village-build', isBuildRunEnabled, on => {
            if (applyVillageBuildRun(on)) {
                panelSettingOk('Bau ' + (on ? 'AN' : 'AUS') + ' (dieses Dorf).');
                return true;
            }
            return false;
        });
        bindToggleSwitch('fmh-lite-ov-village-recruit', isRecruitRunEnabled, on => {
            if (applyVillageRecruitRun(on)) {
                panelSettingOk('Rekrut ' + (on ? 'AN' : 'AUS') + ' (dieses Dorf).');
                return true;
            }
            return false;
        });

        const logFilter = document.getElementById('fmh-lite-log-filter');
        if (logFilter) logFilter.addEventListener('change', renderLog);
        const logClear = document.getElementById('fmh-lite-log-clear');
        if (logClear) {
            logClear.addEventListener('click', () => {
                saveLog([]);
                renderLog();
            });
        }
    }


    function getJq() {
        return window.jQuery || window.$ || (typeof jQuery !== 'undefined' ? jQuery : null);
    }

    function mainBuildingReadySelector() {
        return '#main_buildrow_wood, #main_buildrow_main, #main_buildlink_main, #content_value table.vis:first, #content_value table:first, td#content_value table:first, #content_value';
    }

    function findMainBuildingAnchor($) {
        const sels = [
            '#content_value table.vis:first',
            '#content_value table:first',
            'td#content_value table:first',
            '#main_buildrow_main',
            '#main_buildrow_wood',
            '#content_value'
        ];
        for (let i = 0; i < sels.length; i++) {
            const el = $(sels[i]);
            if (el.length) return el.first();
        }
        return null;
    }

    function mountMainBuildingQueue($, html) {
        const anchor = findMainBuildingAnchor($);
        if (!anchor || !anchor.length) return false;
        anchor.after(html);
        return true;
    }

    function mainBuildingDomReady(callback, attempt) {
        const n = attempt || 0;
        const $ = getJq();
        if ($ && $(mainBuildingReadySelector()).length) {
            callback($);
            return;
        }
        if (document.querySelector('#content_value, #main_buildrow_main, #main_buildrow_wood')) {
            callback($ || { fn: () => {} });
            return;
        }
        if (n < 600) setTimeout(() => mainBuildingDomReady(callback, n + 1), 100);
        else log('Hauptgebäude-UI: Seitenstruktur nicht erkannt (Seite neu laden).', 'fail', 'build');
    }
    function getGraphicBase() { return graphicBase(); }
    function getBuildingGraphicUrl(name, levelHint) {
        const paths = getBuildingIconPaths(name, levelHint);
        return paths[0] || graphicUrl('buildings/' + name + '.png');
    }

    // === FMH MAIN BUILDING UI ===
    /* fotzenmaryhoe-Fetchbot – Hauptgebäude-Vorlagen-UI */
    function initFmhFetchMainBuilding(ctx) {
    'use strict';
    const $ = getJq();
    if (!$ || !ctx) {
        console.warn('[FMH] Hauptgebäude-UI: jQuery fehlt');
        return;
    }
    const game = { world: ctx.world, player: ctx.gd.player, village: ctx.gd.village, features: ctx.gd.features };
    const root = window;
    function escAttr(s) { return String(s == null ? '' : s).replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
    function notifyPanel() {
        if (ctx.syncSetupFromStorage) ctx.syncSetupFromStorage();
        if (ctx.refreshQueuePreview) ctx.refreshQueuePreview({ skipMainSync: true });
    }
    function persistQueueToStorage() {
        syncQueueFromDOM();
        pinSet(selected, queue);
        notifyPanel();
    }
    let persistQueueTimer = null;
    function schedulePersistQueue() {
        if (persistQueueTimer) clearTimeout(persistQueueTimer);
        persistQueueTimer = setTimeout(() => {
            persistQueueTimer = null;
            persistQueueToStorage();
        }, 350);
    }
    function reloadQueueFromStorage(tplOpt) {
        if (tplOpt != null) {
            selected = clampBuildTemplateSlot(tplOpt);
            GM_setValue(kSelected(), selected);
        }
        const mainSel = document.getElementById('fmh-template');
        if (mainSel) mainSel.value = String(selected);
        const panelSel = document.getElementById('fmh-lite-template');
        if (panelSel) panelSel.value = String(selected);
        queue = pinGet(selected);
        display();
        notifyPanel();
    }
    function kTemplate(n) { return ctx.keys.queue(n); }
    function kSelected() { return ctx.keys.selectedTemplate; }
    function pinGet(n) {
        const t = n || selected;
        try { return JSON.parse(GM_getValue(kTemplate(t), '[]')); } catch (e) { return []; }
    }
    function pinSet(n, q) { const t = n || selected; GM_setValue(kTemplate(t), JSON.stringify(q)); }
    function worldLimits() { return ctx.getWorldLimits(); }
    const check = () => {
        if ($('div#bot_check, div#popup_box_bot_protection').length) return false;
        return true;
    };
    const ready = (selector, callback) => {
        const tick = (n) => {
            if ($(selector).length) callback();
            else if (n < 600) setTimeout(() => tick(n + 1), 100);
            else log('Hauptgebäude-UI: Warte auf Gebäudetabelle – Seite neu laden.', 'fail', 'build');
        };
        tick(0);
    };
    if (isMainScreen()) {
                    ready(mainBuildingReadySelector(), () => {
                        let codes = [
                            { name: 'wood', image: '3', title: 'HolzfÃ¤llerlager', levels: 30 }, // 0
                            { name: 'stone', image: '3', title: 'Lehmgrube', levels: 30 }, // 1
                            { name: 'iron', image: '3', title: 'Eisenmine', levels: 30 }, // 2
                            { name: 'farm', image: '3', title: 'Bauernhof', levels: 30 }, // 3
                            { name: 'storage', image: '3', title: 'Speicher', levels: 30 }, // 4
                            { name: 'main', image: '3', title: 'HauptgebÃ¤ude', levels: 30 }, // 5
                            { name: 'place', image: '1', title: 'Versammlungsplatz', levels: 1 }, // 6
                            { name: 'statue', image: '1', title: 'Statue', levels: 1 }, // 7
                            { name: 'smith', image: '3', title: 'Schmiede', levels: 20 }, // 8
                            { name: 'barracks', image: '3', title: 'Kaserne', levels: 25 }, // 9
                            { name: 'stable', image: '3', title: 'Stall', levels: 20 }, // 10
                            { name: 'garage', image: '3', title: 'Werkstatt', levels: 15 }, // 11
                            { name: 'market', image: '3', title: 'Marktplatz', levels: 25 }, // 12
                            { name: 'wall', image: '3', title: 'Wall', levels: 20 }, // 13
                            { name: 'hide', image: '1', title: 'Versteck', levels: 10 }, // 14
                            { name: 'snob', image: '1', title: 'Adelshof', levels: 1 }, // 15
                            { name: 'church', image: '3', title: 'Kirche', levels: 3 }, // 16
                            { name: 'watchtower', image: '3', title: 'Wachturm', levels: 20 } // 17
                        ];
                        const FUZZ_MIN_INDEX = 15;
                        const MAX_HIDE_LEVEL = 10;
                        const MAX_MARKET_LEVEL = 25;

                        const strategyKey = ctx.keys.strategy;
                        const fuzzKey = ctx.keys.fuzz;
                        const delayKey = ctx.keys.delay;
                        const initDoneKey = ctx.keys.initDone;
                        const claimRewardsKey = ctx.keys.claimRewards;
                        let queueCursor = 0;

                        // Offizielle Spiel-Voraussetzungen (Tribalwars Wiki)
                        const prereqs = {
                            0: {5: 1}, // wood
                            1: {5: 1}, // stone
                            2: {5: 1}, // iron
                            3: {5: 1}, // farm
                            4: {5: 1}, // storage
                            5: {}, // main
                            6: {}, // place
                            7: {6: 1}, // statue
                            8: {5: 5, 9: 1}, // smith (HQ 5, barracks 1)
                            9: {5: 3}, // barracks (HQ 3)
                            10: {5: 10, 9: 5, 8: 5}, // stable (HQ 10, barracks 5, smith 5)
                            11: {5: 10, 8: 10}, // workshop/garage (HQ 10, smith 10)
                            12: {5: 2, 4: 2}, // market
                            13: {9: 1}, // wall
                            14: {}, // hide
                            15: {5: 20, 8: 20, 12: 10}, // snob
                            16: {5: 15}, // church
                            17: {5: 10} // watchtower
                        };
                        function checkPrereqs(building, levels) {
                            const reqs = prereqs[building] || {};
                            for (let dep in reqs) {
                                if (levels[parseInt(dep)] < reqs[dep]) return false;
                            }
                            return true;
                        }

                        function simulatedLevelsAt(arr, pos) {
                            const simulated = Array(codes.length).fill(0);
                            for (let i = 0; i < pos && i < arr.length; i++) {
                                const code = parseInt(arr[i], 10);
                                if (!isNaN(code)) simulated[code]++;
                            }
                            return simulated;
                        }

                        function countBuildingInQueue(arr, codeStr) {
                            let n = 0;
                            for (let i = 0; i < arr.length; i++) {
                                if (arr[i] === codeStr) n++;
                            }
                            return n;
                        }

                        function readVillageBuildingLevels() {
                            const levels = Array(codes.length).fill(0);
                            for (let code = 0; code < codes.length; code++) {
                                const name = codes[code].name;
                                let lv = parseInt(game.village.buildings[name], 10);
                                if (isNaN(lv) || lv < 0) {
                                    const $row = $('#main_buildrow_' + name);
                                    if ($row.length) {
                                        const txt = ($row.find('span').first().text() || $row.text() || '');
                                        const m = txt.match(/(\d+)/);
                                        lv = m ? parseInt(m[1], 10) : 0;
                                    } else {
                                        lv = 0;
                                    }
                                }
                                levels[code] = Math.min(lv, codes[code].levels);
                            }
                            return levels;
                        }

                        function fuzzPoolForInjection(arr, strategy, factor) {
                            const f = Math.max(0, Math.min(10, parseInt(factor, 10) || 0));
                            const choices = [];
                            const hideCount = countBuildingInQueue(arr, '14');
                            const marketCount = countBuildingInQueue(arr, '12');
                            if (hideCount < MAX_HIDE_LEVEL) choices.push('14');
                            if (marketCount < MAX_MARKET_LEVEL) choices.push('12');
                            if (strategy === 2 && f >= 4) {
                                const aggressive = ['4', '9', '10'];
                                if (f >= 6) aggressive.push('8');
                                if (f >= 8) aggressive.push('11');
                                for (let i = 0; i < aggressive.length; i++) {
                                    const code = aggressive[i];
                                    const c = parseInt(code, 10);
                                    if (countBuildingInQueue(arr, code) < codes[c].levels) {
                                        choices.push(code);
                                    }
                                }
                            }
                            return choices;
                        }

                        function getSetupFromUI() {
                            const strategy = parseInt($('select#fmh-strategy').val(), 10) || 2;
                            const delayMin = Math.max(0, parseFloat(String($('input#fmh-delay-min').val()).replace(',', '.')) || 0);
                            const delayMs = Math.round(delayMin * 60 * 1000);
                            const fuzz = Math.max(0, Math.min(10, parseInt($('input#fmh-fuzz').val(), 10) || 0));
                            return { strategy: strategy === 1 ? 1 : 2, delayMs, fuzz };
                        }

                        function saveVillageSetup(setup) {
                            GM_setValue(strategyKey, setup.strategy);
                            GM_setValue(fuzzKey, setup.fuzz);
                            GM_setValue(delayKey, setup.delayMs);
                            GM_setValue(initDoneKey, true);
                        }

                        function initializeVillageQueue() {
                            const setup = getSetupFromUI();
                            saveVillageSetup(setup);
                            return ctx.buildTemplateQueue(setup.strategy, setup.fuzz, worldLimits());
                        }

                        function applyZufallsstartToVillage() {
                            const q = ctx.initVillageZufallsstart
                                ? ctx.initVillageZufallsstart(worldLimits())
                                : ctx.buildTemplateQueue(1, ctx.maxFuzz || 10, worldLimits());
                            queue = q;
                            pendingVillageSetup = false;
                            pinSet(ZUFALLSSTART_TPL, q);
                            selected = ZUFALLSSTART_TPL;
                            GM_setValue(kSelected(), ZUFALLSSTART_TPL);
                            if (ctx.setActiveTemplate) ctx.setActiveTemplate(ZUFALLSSTART_TPL);
                            notifyPanel();
                            return q;
                        }

                        const ZUFALLSSTART_TPL = 1;

                        function syncQueueFromDOM() {
                            const data = [];
                            $('td[role="fmh-element"]').each(function() {
                                const raw = $(this).attr('data-code');
                                const code = raw != null && raw !== '' ? parseInt(raw, 10) : NaN;
                                data.push(isNaN(code) ? '-' : String(code));
                            });
                            while (data.length > 0 && data[data.length - 1] === '-') {
                                data.pop();
                            }
                            queue = data;
                            return queue;
                        }

                        function generateCurrentLevelsQueue() {
                            const targetLevels = readVillageBuildingLevels();
                            const currentLevels = Array(codes.length).fill(0);
                            const newQueue = [];
                            const preferOrder = [5, 4, 3, 6, 7, 0, 1, 2, 12, 9, 8, 10, 11, 13, 14, 15, 16, 17];

                            while (true) {
                                const possible = [];
                                for (let code = 0; code < codes.length; code++) {
                                    if (currentLevels[code] < targetLevels[code] && checkPrereqs(code, currentLevels)) {
                                        possible.push(code);
                                    }
                                }
                                if (!possible.length) break;

                                let chosen = null;
                                for (let i = 0; i < preferOrder.length; i++) {
                                    const code = preferOrder[i];
                                    if (possible.indexOf(code) >= 0) {
                                        chosen = code;
                                        break;
                                    }
                                }
                                if (chosen === null) chosen = possible[0];

                                newQueue.push(chosen + '');
                                currentLevels[chosen]++;
                            }
                            return newQueue;
                        }

                        let count = ctx.buildTemplateCount || BUILD_TEMPLATE_COUNT;
                        let selected = clampBuildTemplateSlot(GM_getValue(kSelected(), 1));
                        if (selected > count) selected = 1;
                        let queue = pinGet(selected);
                        const villageInitDone = !!GM_getValue(initDoneKey, false);
                        let pendingVillageSetup = !villageInitDone && queue.length === 0;
                        if (pendingVillageSetup) {
                            applyZufallsstartToVillage();
                        }
                        let colors = { default: '', built: '#5a09', building: '#5af9', unbuildable: '#aaa9', error: '#a009' };
                        let collapsedStored = GM_getValue(ctx.keys.mainBuildingCollapsed, null);
                        let state = collapsedStored === '1' ? 'plus' : (collapsedStored === '0' ? 'minus' : GM_getValue(ctx.keys.queueState, 'minus'));
                        let quests = false;
                        let claimRewards = GM_getValue(claimRewardsKey, false);
                        const savedStrategy = parseInt(GM_getValue(strategyKey, '1'), 10) || 1;
                        const savedFuzz = parseInt(GM_getValue(fuzzKey, String(ctx.maxFuzz != null ? ctx.maxFuzz : (ctx.defaultFuzz != null ? ctx.defaultFuzz : 4))), 10);
                        const savedFuzzVal = Math.max(0, Math.min(10, isNaN(savedFuzz) ? (ctx.maxFuzz || ctx.defaultFuzz || 4) : savedFuzz));
                        const savedDelayMin = (parseInt(GM_getValue(delayKey, '0'), 10) || 0) / 60000;
                        let columns = 20;
                        let rerun = 5;
                        let wait = true;
                        let disable = false;
                        let icon = code => '<i class="icon building-' + codes[code].name + '" style="height: 16px; vertical-align: -3px;"></i><b>00</b>';
                        let element = code => {
                            let html = '<td role="fmh-element"' + (isNaN(code) ? '' : ' data-code="' + code + '"') + ' style="text-align: center; white-space: nowrap;">';
                            return html + (isNaN(code) ? ('\u00a0').repeat(8) : icon(code)) + '</td>';
                        };
                        let adjust = content => {
                            let levels = {};
                            $('td[role="fmh-element"]').each(function() {
                                let code = $(this).data('code');
                                if (!isNaN(code)) {
                                    let level = levels[code] || 1;
                                    let current = game.village.buildings[codes[code].name];
                                    let next = $('a.btn-build[data-building="' + codes[code].name + '"]').data('level-next');
                                    if (!next && $('tr.buildorder_' + codes[code].name).length) next = codes[code].levels + 1;
                                    if (content) $(this).children('b').html(('0' + level).slice(-2));
                                    if (!current) {
                                        $(this).css('background-color', colors.unbuildable);
                                    } else if (parseInt(current) >= level) {
                                        $(this).css('background-color', colors.built);
                                    } else if (level > codes[code].levels) {
                                        $(this).css('background-color', colors.error);
                                    } else if (level < next) {
                                        $(this).css('background-color', colors.building);
                                    } else {
                                        $(this).css('background-color', colors.default);
                                    }
                                    levels[code] = ++level;
                                }
                            });
                        };
                        let display = (function display() {
                            $('div#fmh-queue').remove();
                            const toggleSrc = (state === 'plus')
                                ? (ctx.graphicUrl ? ctx.graphicUrl('plus.webp') : 'graphic/plus.png')
                                : (ctx.graphicUrl ? ctx.graphicUrl('minus.webp') : 'graphic/minus.png');
                            let html = '<div id="fmh-queue"><br/><table class="vis" style="width: 100%;"><tr>';
                            html += '<th colspan="' + columns + '" style="text-align: center; background-color: #c1a264;">';
                            html += '<img id="fmh-toggle" src="' + toggleSrc + '" alt="" style="cursor:pointer;vertical-align:middle;width:14px;height:14px;margin-right:6px;" title="Bauvorlagen ein-/ausklappen"/>';
                            html += 'Bauvorlagen';
                            html += '<input type="button" id="fmh-am-export" value="AM Export" class="btn" style="float:right;width:auto;min-width:72px;margin:0 2px;font-size:11px;padding:2px 6px;" title="Vorlage als Account-Manager-Base64 in die Zwischenablage"/>';
                            html += '</th></tr><tbody id="fmh-queue-body"' + (state === 'plus' ? ' style="display:none;"' : '') + '>';
                            html += '<tr>';
                            html += '<td colspan="' + columns + '" style="text-align: center;">';
                            html += '<input type="button" id="bauvorlage1" value="Minen" class="btn" style="width: 10%;' + (state === 'plus' ? ' display: none;' : '') + '"/>';
                            html += '<input type="button" id="bauvorlage2" value="Balanced" class="btn" style="width: 10%;' + (state === 'plus' ? ' display: none;' : '') + '"/>';
                            html += '<input type="button" id="bauvorlage3" value="Vorlage 3" class="btn" style="width: 10%;' + (state === 'plus' ? ' display: none;' : '') + '"/>';
                            html += '</td></tr>';

                            // Queue rows
                            if (queue.length) {
                                let rowOpen = false;
                                for (let i = 0; i < queue.length; i++) {
                                    let code = queue[i];
                                    if (i % columns === 0) {
                                        if (rowOpen) html += '</tr>';
                                        html += '<tr role="fmh-row" ' + (state === 'plus' ? ' style="display: none;"' : '') + '>';
                                        rowOpen = true;
                                    }
                                    html += isNaN(code) ? element() : element(code);
                                }
                                // Pad the last row with empties if not full
                                let remainingInRow = queue.length % columns;
                                if (remainingInRow === 0) remainingInRow = columns;
                                if (remainingInRow < columns && rowOpen) {
                                    html += element().repeat(columns - remainingInRow);
                                }
                                if (rowOpen) html += '</tr>';
                                // If ended on a full row, add an extra empty row for adding
                                if (queue.length % columns === 0 && queue.length > 0) {
                                    html += '<tr role="fmh-row" ' + (state === 'plus' ? ' style="display: none;"' : '') + '>' + element().repeat(columns) + '</tr>';
                                }
                            } else {
                                html += '<tr role="fmh-row" ' + (state === 'plus' ? ' style="display: none;"' : '') + '>' + element().repeat(columns) + '</tr>';
                            }

                            html += '<tr id="fmh-separator"' + (state === 'plus' ? ' style="display: none;"' : '') + '>';
                            html += '<td colspan="' + columns + '" style="text-align: center; background-color: #c1a264;">&#8593; DK: Herausnehmen &#8593; DK + STRG: Entfernen &#8593;</td></tr>';
                            for (let i = 0; i < Math.ceil(codes.length / columns); i++) {
                                html += '<tr' + (state === 'plus' ? ' style="display: none;"' : '') + '>';
                                for (let ii = 0; ii < columns; ii++) {
                                    let code = i * columns + ii;
                                    if (codes[code]) {
                                        html += '<td id="fmh-drag-' + code + '" data-code="' + code + '" title="' + codes[code].title + '" style="text-align: center;" draggable="true">';
                                        html += '<img src="' + (ctx.getBuildingGraphicUrl ? ctx.getBuildingGraphicUrl(codes[code].name, 1) : '') + '" style="max-width: 25px; max-height: 25px; object-fit:contain;" onerror="if(!this.dataset.fb){this.dataset.fb=1;this.src=this.src.replace(/\\.webp/i,\'.png\');}"/>' + '</td>';
                                    } else {
                                        html += '<td></td>';
                                    }
                                }
                                html += '</tr>';
                            }
                            html += '</tr><tr' + (state === 'plus' ? ' style="display: none;"' : '') + '>';
                            html += '<td colspan="' + columns + '" style="text-align: center; background-color: #c1a264;">&#8593; DK: Hinzufügen &#8593; D&D: Dazwischenschieben &#8593; D&D + STRG: Ersetzen &#8593;</td></tr><tr>';
                            html += '<td colspan="' + columns + '" style="text-align: center;"><select id="fmh-template" style="margin-right: 3px; vertical-align: 1px;">';
                            for (let i = 1; i <= count; i++) {
                                const tplLabel = ctx.getTemplateDisplayName ? ctx.getTemplateDisplayName(i) : ('Vorlage ' + i);
                                html += '<option value="' + i + '"' + (selected === i ? ' selected' : '') + '>' + tplLabel + '</option>';
                            }
                            html += '</select><input type="button" id="fmh-add" value="+" class="btn" style="width: 3%;' + (state === 'plus' ? ' display: none;' : '') + '"/>';
                            html += '<input type="button" id="fmh-remove" value="-" class="btn" style="width: 3%;' + (state === 'plus' ? ' display: none;' : '') + '"/>';
                            html += '<input type="button" id="fmh-clear" value="X" class="btn" style="width: 3%;' + (state === 'plus' ? ' display: none;' : '') + '"/>';
                            html += '<input type="checkbox" id="fmh-safety" style="vertical-align: -2.5px;' + (state === 'plus' ? ' display: none;' : '') + '"/>';
                            html += '<input type="button" id="fmh-default" value="Standard" class="btn" style="width: 10%;' + (state === 'plus' ? ' display: none;' : '') + '" disabled/>';
                            html += '<input type="button" id="fmh-save" value="Speichern" class="btn" style="width: 10%;' + (state === 'plus' ? ' display: none;' : '') + '"/>';
                            html += '<input type="button" id="fmh-rerandom" value="Dorf neu" class="btn" style="width: 10%; background:#c44; color:white; ' + (state === 'plus' ? ' display: none;' : '') + '"/>';
                            html += '<br style="' + (state === 'plus' ? ' display: none;' : '') + '"/>';
                            html += '<div id="fmh-setup-panel" style="margin:6px 0;padding:6px;background:#f5ecd8;border:1px solid #c1a264;text-align:center;' + (state === 'plus' ? ' display:none;' : '') + '">';
                            html += '<b>Dorf-Setup</b> ';
                            html += '<select id="fmh-strategy" style="margin:0 4px;"><option value="1"' + (savedStrategy === 1 ? ' selected' : '') + '>Minen</option><option value="2"' + (savedStrategy === 2 ? ' selected' : '') + '>Balanced</option></select>';
                            html += ' Delay <input type="number" id="fmh-delay-min" min="0" step="0.5" value="' + savedDelayMin + '" style="width:48px;margin:0 2px;"/> min';
                            html += ' Fuzz <input type="number" id="fmh-fuzz" min="0" max="10" value="' + savedFuzzVal + '" style="width:36px;margin:0 4px;" title="0=kein Random, 4=8 Zufalls-Gebäude (f×2), 4+=Balanced: Speicher/Kaserne/Stall, 8+=Schmiede/Werkstatt"/>';
                            html += '<input type="button" id="fmh-setup-apply" value="Setup &amp; Queue" class="btn" style="width:12%;"/>';
                            html += '<input type="button" id="fmh-apply-fuzz" value="Fuzz anwenden" class="btn" style="width:11%;margin-left:4px;" title="Randomizer auf aktuelle Vorlage (Minen/Balanced)"/>';
                            html += '</div>';
                            if (ctx.saveAccountTemplate) {
                                html += '<div id="fmh-account-panel" style="margin:6px 0;padding:6px;background:#e8f0e8;border:1px solid #6a9a6a;text-align:center;' + (state === 'plus' ? ' display:none;' : '') + '">';
                                html += '<b>Account-Vorlage</b> (' + escAttr(game.player.name) + ') ';
                                html += '<input type="button" id="fmh-account-save" value="Account speichern" class="btn" style="width:14%;margin:2px;"/>';
                                html += '<input type="button" id="fmh-account-load" value="Account laden" class="btn" style="width:14%;margin:2px;"/>';
                                html += '<input type="button" id="fmh-account-all" value="An alle Dörfer" class="btn" style="width:14%;margin:2px;background:#4a6;color:#fff;"/>';
                                html += '</div>';
                            }
                            if (ctx.importAccountManagerTemplate) {
                                html += '<div id="fmh-am-import-panel" style="margin:6px 0;padding:6px;background:#e8eef8;border:1px solid #6a7a9a;text-align:center;' + (state === 'plus' ? ' display:none;' : '') + '">';
                                html += '<b>Account-Manager Import</b><br/>';
                                html += '<textarea id="fmh-am-import-ta" rows="2" placeholder="Base64 aus Dorf-Manager…" style="width:96%;margin:4px 0;font-size:11px;box-sizing:border-box;"></textarea><br/>';
                                html += '<input type="button" id="fmh-am-import-btn" value="AM → aktuelle Vorlage" class="btn" style="width:22%;margin:2px;"/>';
                                html += '<input type="button" id="fmh-am-preview-btn" value="Vorschau" class="btn" style="width:12%;margin:2px;"/>';
                                html += '<div id="fmh-am-import-hint" style="font-size:11px;color:#444;margin-top:4px;text-align:left;white-space:pre-wrap;"></div>';
                                html += '</div>';
                            }
                            html += '<input type="button" id="fmh-current" value="Ist-Zustand" class="btn" style="width: 12%; background:#4c4; color:white; margin-top:4px;' + (state === 'plus' ? ' display: none;' : '') + '"/>';
                            html += ' Wall <input type="number" id="fmh-wall-level" min="1" max="20" value="1" style="width:36px;margin:0 2px;" title="Anzahl Wall-Stufen an Cursor-Position"/>';
                            html += '<input type="button" id="fmh-wall-insert" value="Wall einfügen" class="btn" style="width:11%;margin-left:2px;" title="Klicke zuerst eine Queue-Zelle (grüner Rand)"/>';
                            html += '<label style="margin-left:8px;font-size:11px;"><input type="checkbox" id="fmh-claim-rewards"' + (claimRewards ? ' checked' : '') + '/> Quest-Belohnungen</label>';
                            html += '<input type="file" id="fmh-file" accept="application/json,.json" style="display:none;' + (state === 'plus' ? '' : '') + '"/>';
                            html += '<input type="button" id="fmh-import" value="Import" class="btn" style="width: 8%; margin-left:3px;' + (state === 'plus' ? ' display: none;' : '') + '"/>';
                            html += '<a id="fmh-export" href="data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(queue)) + '" download="queue.json" class="btn" style="width: 8%; margin-left:3px;' + (state === 'plus' ? ' display: none;' : '') + '">Export</a>';
                            html += '<input type="button" id="fmh-start" value="Starten" class="btn" style="width: 10%; margin-left:6px;' + (state === 'plus' ? ' display: none;' : '') + '" ' + (disable ? ' disabled' : '') + '/></td></tr>';
                            html += '</tbody></table></div>';
                            if (!mountMainBuildingQueue($, html)) {
                                const cv = document.getElementById('content_value');
                                if (cv) cv.insertAdjacentHTML('beforeend', html);
                                else $('body').append(html);
                            }
                            adjust(true);

                            return display;
                        })();
                        root.__fmhMainBuildingSync = {
                            persistFromDom: persistQueueToStorage,
                            reloadFromStorage: reloadQueueFromStorage,
                            schedulePersist: schedulePersistQueue
                        };
                        let update = setInterval(() => {
                            check() ? $('div#fmh-queue').length ? adjust(false) : display() : clearInterval(update);
                        }, 1000);
                        $('body').on('click', 'img#fmh-toggle', function(event) {
                            const $body = $('#fmh-queue-body');
                            const plusSrc = ctx.graphicUrl ? ctx.graphicUrl('plus.webp') : 'graphic/plus.png';
                            const minusSrc = ctx.graphicUrl ? ctx.graphicUrl('minus.webp') : 'graphic/minus.png';
                            if ($body.is(':visible')) {
                                state = 'plus';
                                $body.hide();
                                $(this).attr('src', plusSrc);
                                GM_setValue(ctx.keys.mainBuildingCollapsed, '1');
                                GM_setValue(ctx.keys.queueState, state);
                            } else {
                                state = 'minus';
                                $body.show();
                                $(this).attr('src', minusSrc);
                                GM_setValue(ctx.keys.mainBuildingCollapsed, '0');
                                GM_setValue(ctx.keys.queueState, state);
                            }
                        });
                        $('body').on('click', 'input#fmh-am-export', function() {
                            syncQueueFromDOM();
                            pinSet(selected, queue);
                            const defaultName = 'Vorlage ' + selected;
                            const name = prompt('Name für AM-Export:', defaultName);
                            if (name === null) return;
                            if (!ctx.exportAccountManagerTemplateToClipboard) {
                                alert('AM-Export nicht verfügbar.');
                                return;
                            }
                            ctx.exportAccountManagerTemplateToClipboard(queue, name).then(r => {
                                if (!r || !r.ok) {
                                    alert((r && r.error) || 'Export fehlgeschlagen');
                                    return;
                                }
                                if (r.copied) {
                                    log('AM-Export „' + r.name + '“ (' + r.entries + ' Einträge, ' + r.steps + ' Schritte) → Zwischenablage', 'ok', 'build');
                                } else {
                                    prompt('Zwischenablage blockiert – Base64 manuell kopieren:', r.b64);
                                }
                            });
                        });
                        $('body').on('change', '#fmh-template', function(event) {
                            selected = clampBuildTemplateSlot($(this).val());
                            GM_setValue(kSelected(), selected);
                            const panelSel = document.getElementById('fmh-lite-template');
                            if (panelSel) panelSel.value = String(selected);
                            queue = pinGet(selected);
                            notifyPanel();
                            display();
                        });
                        $('body').on('click', '#fmh-setup-apply', function() {
                            queue = initializeVillageQueue();
                            pendingVillageSetup = false;
                            pinSet(selected, queue);
                            notifyPanel();
                            display();
                        });
                        $('body').on('click', '#fmh-apply-fuzz', function() {
                            const setup = getSetupFromUI();
                            saveVillageSetup(setup);
                            queue = ctx.buildTemplateQueue(setup.strategy, setup.fuzz, worldLimits());
                            pinSet(selected, queue);
                            notifyPanel();
                            display();
                        });
                        $('body').on('click', '#fmh-rerandom', function() {
                            if (confirm('Zufallsstart neu würfeln?\nMinen + Fuzz ' + (ctx.maxFuzz || 10) + ' – jede Dorf-Queue wird leicht anders.\nDie aktuelle Vorlage wird überschrieben.')) {
                                applyZufallsstartToVillage();
                                display();
                            }
                        });
                        $('body').on('click', '#fmh-current', function() {

                            queue = generateCurrentLevelsQueue();
                            if (!queue.length) {
                                alert('Ist-Zustand: Keine Gebäudestufen erkannt. Bitte Hauptgebäude öffnen und erneut versuchen.');
                                return;
                            }
                            pinSet(selected, queue);
                            GM_setValue(initDoneKey, true);
                            display();
                            notifyPanel();
                        });
                        $('body').on('change', '#fmh-claim-rewards', function() {
                            claimRewards = $(this).prop('checked');
                            GM_setValue(claimRewardsKey, claimRewards);
                        });
                        $('body').on('click', '#fmh-wall-insert', function() {
                            syncQueueFromDOM();
                            const lv = Math.max(1, Math.min(codes[13].levels, parseInt($('input#fmh-wall-level').val(), 10) || 1));
                            const inserts = [];
                            for (let i = 0; i < lv; i++) inserts.push('13');
                            const pos = Math.min(queueCursor, queue.length);
                            queue.splice(pos, 0, ...inserts);
                            display();
                            persistQueueToStorage();
                        });
                        $('body').on('click', 'td[role="fmh-element"]', function() {
                            let idx = 0;
                            const self = this;
                            $('td[role="fmh-element"]').each(function() {
                                if (this === self) {
                                    queueCursor = idx;
                                    return false;
                                }
                                idx++;
                            });
                            $('td[role="fmh-element"]').css('outline', '');
                            $(this).css('outline', '2px solid #4c4');
                        });
                        $('body').on('dblclick', 'td[role="fmh-element"]', function(event) {
                            if (event.ctrlKey) {
                                $(this).replaceWith(element());
                            } else {
                                let html = this;
                                let skip = true;
                                let last = null;
                                $(this).closest('table').find('td[role="fmh-element"]').each(function() {
                                    if (this === html) skip = false;
                                    if (skip) return true;
                                    if (last !== null) $(last).replaceWith($(this).prop('outerHTML'));
                                    last = this;
                                });
                                $(last).replaceWith(element());
                            }
                            adjust(true);
                            schedulePersistQueue();
                        });
                        $('body').on('dblclick', 'td[id^="fmh-drag"]', function(event) {
                            let code = $(this).data('code');
                            let $last = $('td[role="fmh-element"]:has(i):last');
                            let $next = $last.next('td[role="fmh-element"]');
                            if (!$next.length) $next = $last.parent().next('tr[role="fmh-row"]').children(':first');
                            if (!$next.length) $next = $('td[role="fmh-element"]:first:not(:has(i))');
                            $next.replaceWith(element(code));
                            adjust(true);
                            schedulePersistQueue();
                        });
                        $('body').on('dragstart', 'td[id^="fmh-drag"]', function(event) {
                            event.originalEvent.dataTransfer.setData('id', $(this).attr('id'));
                        });
                        $('body').on('dragenter dragover drop', 'td[role="fmh-element"]', function(event) {
                            event.preventDefault();
                            if (event.type === 'drop') {
                                let id = event.originalEvent.dataTransfer.getData('id');
                                let code = $('td#' + id).data('code');
                                if (event.ctrlKey) {
                                    $(this).replaceWith(element(code));
                                } else {
                                    let html = this;
                                    let skip = true;
                                    let last = null;
                                    $(this).closest('table').find('td[role="fmh-element"]').each(function() {
                                        if (this === html) skip = false;
                                        if (skip) return true;
                                        $(this).replaceWith(last === null ? element(code) : last);
                                        last = this;
                                    });
                                }
                                adjust(true);
                                schedulePersistQueue();
                            }
                        });
                        $('body').on('click', 'input#fmh-add', function(event) {
                            $('tr#fmh-separator').before('<tr role="fmh-row">' + element().repeat(columns) + '</tr>');
                            schedulePersistQueue();
                        });
                        $('body').on('click', 'input#fmh-remove', function(event) {
                            $('tr[role="fmh-row"]:last').remove();
                            schedulePersistQueue();
                        });
                        $('body').on('click', 'input#fmh-clear', function(event) {
                            $('td[role="fmh-element"]').replaceWith(element());
                            schedulePersistQueue();
                        });
                        $('body').on('click', 'input#fmh-import', function() {
                            $('input#fmh-file').click();
                        });
                        $('body').on('change', 'input#fmh-file', function() {
                            const file = this.files[0];
                            if (!file) return;
                            const reader = new FileReader();
                            reader.onload = function(ev) {
                                queue = JSON.parse(ev.target.result || '[]') || [];
                                display();
                                persistQueueToStorage();
                            };
                            reader.readAsText(file);
                        });
                        $('body').on('click', 'input#fmh-safety', function(event) {
                            $('input#fmh-default').prop('disabled', !$(this).prop('checked'));
                        });
                        $('body').on('click', 'input#fmh-default', function(event) {
                            const setup = getSetupFromUI();
                            saveVillageSetup(setup);
                            queue = ctx.buildTemplateQueue(setup.strategy, setup.fuzz, worldLimits());
                            pinSet(selected, queue);
                            display();
                        });
                        $('body').on('click', 'input#fmh-save', function(event) {
                            persistQueueToStorage();
                            display();
                        });
                        if (ctx.saveAccountTemplate) {
                            $('body').on('click', '#fmh-account-save', function() {
                                syncQueueFromDOM();
                                pinSet(selected, queue);
                                ctx.saveAccountTemplate(selected);
                            });
                            $('body').on('click', '#fmh-account-load', function() {
                                if (ctx.loadAccountTemplate && ctx.loadAccountTemplate(selected)) {
                                    queue = pinGet(selected);
                                    notifyPanel();
                                    display();
                                }
                            });
                            $('body').on('click', '#fmh-account-all', function() {
                                syncQueueFromDOM();
                                pinSet(selected, queue);
                                if (ctx.broadcastAccountTemplate) ctx.broadcastAccountTemplate(selected);
                            });
                        }
                        if (ctx.importAccountManagerTemplate) {
                            $('body').on('click', '#fmh-am-preview-btn', function() {
                                const text = String($('textarea#fmh-am-import-ta').val() || '');
                                const hint = ctx.previewAccountManagerImport ? ctx.previewAccountManagerImport(text) : '';
                                $('div#fmh-am-import-hint').text(hint || 'Kein Base64 erkannt.');
                            });
                            $('body').on('click', '#fmh-am-import-btn', function() {
                                const text = String($('textarea#fmh-am-import-ta').val() || '');
                                const blocks = ctx.extractAccountManagerBase64Blocks
                                    ? ctx.extractAccountManagerBase64Blocks(text)
                                    : [text.replace(/\s+/g, '')];
                                if (!blocks.length) {
                                    alert('Kein Account-Manager Base64 erkannt.');
                                    return;
                                }
                                const r = ctx.importAccountManagerTemplate(blocks[0], selected, { setActive: true });
                                if (!r || !r.ok) {
                                    alert((r && r.error) || 'Import fehlgeschlagen');
                                    return;
                                }
                                queue = pinGet(selected);
                                if (ctx.setActiveTemplate) ctx.setActiveTemplate(selected);
                                notifyPanel();
                                display();
                                $('div#fmh-am-import-hint').text(
                                    (ctx.formatAccountManagerPreview ? ctx.formatAccountManagerPreview(r, 10) : '') ||
                                    ('Importiert: ' + (r.name || 'AM') + ' (' + r.queue.length + ' Schritte)')
                                );
                            });
                        }
                        $('body').on('click', 'input#fmh-start', function (event) {
                            syncQueueFromDOM();
                            pinSet(selected, queue);
                            if (ctx.isFetchMasterEnabled && !ctx.isFetchMasterEnabled()) {
                                alert('Bot ist aus (Master-Schalter im Seitenpanel).\nQueue-Editor im Hauptgebäude bleibt nutzbar.');
                                return;
                            }
                            $(this).prop('disabled', true);
                            disable = true;
                            ctx.startFetchBuild();
                            alert('Fetch-Build gestartet (Vorlage ' + selected + ', ' + queue.length + ' Schritte).');
                        });
                        $('body').on('click', 'input#bauvorlage1', function(event) {
                            $('select#fmh-strategy').val('1');
                            const setup = getSetupFromUI();
                            setup.strategy = 1;
                            saveVillageSetup(setup);
                            queue = ctx.buildTemplateQueue(1, setup.fuzz, worldLimits());
                            pinSet(selected, queue);
                            notifyPanel();
                            display();
                        });
                        $('body').on('click', 'input#bauvorlage2', function(event) {
                            $('select#fmh-strategy').val('2');
                            const setup = getSetupFromUI();
                            setup.strategy = 2;
                            saveVillageSetup(setup);
                            queue = ctx.buildTemplateQueue(2, setup.fuzz, worldLimits());
                            pinSet(selected, queue);
                            notifyPanel();
                            display();
                        });
                    });
                }
    }

    function bootMainBuildingEditor() {
        if (!isMainScreen()) return;
        const $ = getJq();
        if (!$) return;
        if (document.getElementById('fmh-queue')) return;
        initFmhFetchMainBuilding({
            gd,
            world,
            villageId,
            keys,
            defaultFuzz: DEFAULT_FUZZ,
            getGraphicBase,
            graphicUrl,
            getBuildingGraphicUrl,
            getWorldLimits: () => parseBuildingLimitsFromMain(document.documentElement.outerHTML),
            buildTemplateQueue: (strategy, fuzz, wl) => buildTemplateQueue(strategy, fuzz, wl),
            initVillageZufallsstart: (wl) => initVillageZufallsstart(wl),
            getTemplateDisplayName,
            buildTemplateCount: BUILD_TEMPLATE_COUNT,
            clampBuildTemplateSlot,
            maxFuzz: MAX_FUZZ,
            getQueue,
            saveQueue,
            setActiveTemplate,
            syncSetupFromStorage,
            refreshQueuePreview,
            saveAccountTemplate: (tpl) => saveCurrentAsAccountTemplate(tpl),
            loadAccountTemplate: (tpl) => loadAccountTemplateToVillage(tpl),
            broadcastAccountTemplate: (tpl) => broadcastAccountTemplate(tpl),
            sendBuildQueueToGroup: (groupId, tpl) => sendBuildQueueToGroup(groupId, tpl),
            decodeAccountManagerTemplate,
            encodeAccountManagerTemplate,
            exportAccountManagerTemplateToClipboard,
            importAccountManagerTemplate: (b64, tpl, opts) => importAccountManagerTemplateToSlot(b64, tpl, opts),
            importAccountManagerPageQueue: (tpl, opts) => importAccountManagerPageQueueToSlot(tpl, opts),
            parseAccountManagerQueueFromDom,
            previewAccountManagerImport,
            formatAccountManagerPreview,
            extractAccountManagerBase64Blocks,
            isMainScreen,
            mountMainBuildingQueue,
            startFetchBuild: () => {
                if (!isFetchMasterEnabled()) {
                    alert('Bot ist aus (Master-Schalter im Seitenpanel).\nDer Hauptgebäude-Editor funktioniert weiter.');
                    return;
                }
                const tpl = getActiveTemplate();
                const q = getQueue(tpl);
                if (!q.length) {
                    log('Vorlage ' + tpl + ' ist leer – zuerst speichern.', 'fail', 'build');
                    return;
                }
                setBuildRunEnabled(true);
                log('Build Vorlage ' + tpl + ' (' + q.length + ' Schritte).', 'ok', 'build');
                scheduleBuildLoop();
            }
        });
    }

    let mainEditorWaitMs = 0;
    function waitForMainEditor() {
        if (!isMainScreen()) return;
        const $ = getJq();
        if (!$) {
            mainEditorWaitMs += 200;
            if (mainEditorWaitMs < 60000) setTimeout(waitForMainEditor, 200);
            return;
        }
        if ($('#main_buildrow_wood, #main_buildrow_main, #content_value table.vis, #content_value table, #content_value').length) {
            bootMainBuildingEditor();
        } else if (mainEditorWaitMs < 60000) {
            mainEditorWaitMs += 200;
            setTimeout(waitForMainEditor, 200);
        }
    }
    // ── Boot ─────────────────────────────────────────────────────────────────

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }

    function ensureMasterDefaultsOnFirstLoad() {
        migrateAccountMasterStorage();
        if (gmValueIsEmpty(GM_getValue(keys.fetchMasterEnabled))) {
            writeGmBool(keys.fetchMasterEnabled, true);
        }
        if (gmValueIsEmpty(GM_getValue(keys.accountBuildRun))) {
            writeGmBool(keys.accountBuildRun, true);
            listAccountVillageIdsSync().forEach(vid => {
                const vk = makeVillageKeys(vid);
                if (gmValueIsEmpty(GM_getValue(vk.buildRun))) {
                    writeGmBool(vk.buildRun, true);
                }
            });
        }
    }

    function boot() {
        try {
            ensureMasterDefaultsOnFirstLoad();
            wasSmartSleepMode = isSmartSleepMode();
            maybeAutoExportSettingsBridge();
            maybeAutoImportSettingsBridge();
            bootMigrateBotProtectDiscordState();
            reconcileBotProtectHubLocal();
            reconcileBotProtectHubAccounts(true);
            reconcileBotProtectionState('Boot').catch(() => { /* */ });
            if (isBotProtectionVisible()) markBotProtectionDetected('Boot-DOM');
            injectUI();
            syncPanelRunControls();
            try {
                if (!window.__fmhAccountMasterListeners) {
                    window.__fmhAccountMasterListeners = true;
                    GM_addValueChangeListener(keys.accountBuildRun, () => updateStatusPills());
                    GM_addValueChangeListener(keys.accountRecruitRun, () => updateStatusPills());
                }
            } catch (_) { /* */ }
            installRewardCountHook();
            startHub();
            if (isFetchMasterEnabled()) syncSmartSleepState();
            log('fotzenmaryhoe-Fetchbot geladen (' + world + ', Dorf ' + villageId + ')', 'ok', 'system');
            waitForMainEditor();
            setInterval(() => {
                if (isMainScreen() && !document.getElementById('fmh-queue') && getJq()) {
                    bootMainBuildingEditor();
                }
            }, 2500);
        } catch (e) {
            console.error('[FMH] Boot fehlgeschlagen:', e);
            try {
                if (!document.getElementById('fmh-lite-panel')) {
                    const err = document.createElement('div');
                    err.id = 'fmh-lite-panel';
                    err.style.cssText = 'position:fixed;bottom:12px;right:12px;z-index:2147483647;padding:10px 14px;background:#fdd;border:2px solid #c00;border-radius:8px;font:13px sans-serif;color:#300;max-width:320px;';
                    err.textContent = 'FMH Fehler: ' + (e && e.message ? e.message : String(e));
                    (document.body || document.documentElement).appendChild(err);
                }
            } catch (_) { /* */ }
        }
    }
})();