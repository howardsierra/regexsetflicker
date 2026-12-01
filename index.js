/**
 * Regex Set Flicker — a SillyTavern extension.
 *
 * Group global regex scripts into named "sets", then switch a whole set on or
 * off in one click. A set can be linked to one or more UI themes so its regexes
 * switch on automatically when you change to any of those themes.
 */

const MODULE = 'regexSetFlicker';
const LOG = '[Regex Set Flicker]';

const DEFAULTS = Object.freeze({
    /** @type {RegexSet[]} */
    sets: [],
    selectedSetId: null,
    /** Turning a set on turns off the scripts that belong only to other sets. */
    exclusive: true,
    /** Switch sets automatically when the UI theme changes. */
    autoSwitch: true,
    /** What to do when switching to a theme with no linked set: 'keep' | 'off'. */
    noThemeAction: 'keep',
    /** Re-render the open chat after switching, so display regexes update. */
    reloadChat: true,
    /** Show a toast when a set is switched automatically. */
    notify: true,
});

/**
 * @typedef {object} ScriptRef
 * @property {string} id   Regex script id
 * @property {string} name Script name at the time it was added (fallback if the id changes)
 *
 * @typedef {object} RegexSet
 * @property {string} id
 * @property {string} name
 * @property {ScriptRef[]} scripts
 * @property {string[]} themes Linked UI theme names (a theme links to at most one set)
 */

// ---------------------------------------------------------------------------
// Data helpers
// ---------------------------------------------------------------------------

const ctx = () => SillyTavern.getContext();

function settings() {
    const es = ctx().extensionSettings;
    if (!es[MODULE] || typeof es[MODULE] !== 'object') {
        es[MODULE] = structuredClone(DEFAULTS);
    }
    const s = es[MODULE];
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (s[key] === undefined) s[key] = structuredClone(value);
    }
    if (!Array.isArray(s.sets)) s.sets = [];
    for (const set of s.sets) {
        if (!Array.isArray(set.scripts)) set.scripts = [];
        // Migrate the old single-theme field.
        if (!Array.isArray(set.themes)) {
            set.themes = typeof set.theme === 'string' && set.theme ? [set.theme] : [];
        }
        delete set.theme;
    }
    return s;
}

function save() {
    ctx().saveSettingsDebounced();
}

/** @returns {any[]} The global regex scripts (live objects). */
function globalScripts() {
    const list = ctx().extensionSettings.regex;
    return Array.isArray(list) ? list : [];
}

function newId() {
    const c = ctx();
    return typeof c.uuidv4 === 'function' ? c.uuidv4() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function getSet(id) {
    return settings().sets.find(s => s.id === id) ?? null;
}

function findSetByName(name) {
    const needle = String(name ?? '').trim().toLowerCase();
    if (!needle) return null;
    const sets = settings().sets;
    return sets.find(s => s.name.toLowerCase() === needle)
        ?? sets.find(s => s.name.toLowerCase().startsWith(needle))
        ?? null;
}

/**
 * Resolves a set's references to live script objects. A reference whose id is
 * gone falls back to a script with the same name (e.g. after re-importing a
 * regex), and its id is repaired.
 * @param {RegexSet} set
 * @returns {{ found: any[], missing: ScriptRef[] }}
 */
function resolveSet(set) {
    const scripts = globalScripts();
    const byId = new Map(scripts.map(s => [s.id, s]));
    const found = [];
    const missing = [];
    let repaired = false;

    for (const ref of set.scripts) {
        let script = byId.get(ref.id);
        if (!script && ref.name) {
            script = scripts.find(s => s.scriptName === ref.name);
            if (script?.id) {
                ref.id = script.id;
                repaired = true;
            }
        }
        if (script) {
            if (!found.includes(script)) found.push(script);
            if (script.scriptName && ref.name !== script.scriptName) {
                ref.name = script.scriptName;
                repaired = true;
            }
        } else {
            missing.push(ref);
        }
    }

    if (repaired) save();
    return { found, missing };
}

/** @returns {'on' | 'off' | 'partial' | 'empty'} */
function setState(set) {
    const { found } = resolveSet(set);
    if (!found.length) return 'empty';
    const on = found.filter(s => !s.disabled).length;
    if (on === found.length) return 'on';
    if (on === 0) return 'off';
    return 'partial';
}

function currentTheme() {
    return ctx().powerUserSettings?.theme ?? '';
}

function availableThemes() {
    const names = [];
    $('#themes option').each(function () {
        const value = String($(this).val() ?? '');
        if (value && !names.includes(value)) names.push(value);
    });
    return names;
}

// ---------------------------------------------------------------------------
// Switching
// ---------------------------------------------------------------------------

/**
 * Sets the disabled flag on scripts and pushes the change everywhere it shows.
 * @param {Map<any, boolean>} changes script -> disabled
 */
async function commit(changes) {
    if (!changes.size) {
        renderAll();
        return 0;
    }

    for (const [script, disabled] of changes) {
        script.disabled = disabled;
        syncRegexPanel(script);
    }
    save();
    renderAll();

    if (settings().reloadChat) {
        try {
            const c = ctx();
            if (c.getCurrentChatId?.()) await c.reloadCurrentChat();
        } catch (err) {
            console.warn(LOG, 'Could not re-render chat', err);
        }
    }
    return changes.size;
}

/** Keeps SillyTavern's own Regex panel toggles in step with the data. */
function syncRegexPanel(script) {
    if (!script?.id) return;
    const row = document.getElementById(script.id);
    if (!row) return;
    $(row).find('.disable_regex').prop('checked', !!script.disabled);
}

/**
 * Turns a set on. In exclusive mode, scripts that belong to other sets (and not
 * to this one) are turned off. Scripts that belong to no set are never touched.
 * @param {RegexSet} set
 */
async function applySet(set) {
    const s = settings();
    const { found } = resolveSet(set);
    const members = new Set(found);
    const changes = new Map();

    if (s.exclusive) {
        for (const other of s.sets) {
            if (other === set) continue;
            for (const script of resolveSet(other).found) {
                if (!members.has(script) && !script.disabled) changes.set(script, true);
            }
        }
    }
    for (const script of members) {
        if (script.disabled) changes.set(script, false);
    }
    return commit(changes);
}

/** Turns every script in a set on or off, ignoring exclusive mode. */
async function setAllInSet(set, enabled) {
    const changes = new Map();
    for (const script of resolveSet(set).found) {
        if (!!script.disabled === enabled) changes.set(script, !enabled);
    }
    return commit(changes);
}

/** Turns off every script that belongs to any set. */
async function turnOffAllSets() {
    const changes = new Map();
    for (const set of settings().sets) {
        for (const script of resolveSet(set).found) {
            if (!script.disabled) changes.set(script, true);
        }
    }
    return commit(changes);
}

// ---------------------------------------------------------------------------
// Theme linking
// ---------------------------------------------------------------------------

let lastTheme = null;

async function checkThemeChange() {
    const theme = currentTheme();
    if (lastTheme === null) {
        lastTheme = theme;
        return;
    }
    if (theme === lastTheme) return;
    lastTheme = theme;

    const s = settings();
    if (!s.autoSwitch) return;

    const linked = s.sets.find(set => set.themes.includes(theme));
    if (linked) {
        await applySet(linked);
        if (s.notify) toastr.info(`Switched to regex set "${linked.name}"`, 'Regex Set Flicker', { timeOut: 2000 });
    } else if (s.noThemeAction === 'off') {
        const changed = await turnOffAllSets();
        if (changed && s.notify) toastr.info('No set linked to this theme — regex sets turned off', 'Regex Set Flicker', { timeOut: 2000 });
    }
}

// ---------------------------------------------------------------------------
// Set management
// ---------------------------------------------------------------------------

async function promptText(message, defaultValue = '') {
    const c = ctx();
    const result = await c.callGenericPopup(message, c.POPUP_TYPE.INPUT, defaultValue);
    if (result === false || result === null || result === undefined) return null;
    const text = String(result).trim();
    return text || null;
}

async function askConfirm(message) {
    const c = ctx();
    const result = await c.callGenericPopup(message, c.POPUP_TYPE.CONFIRM);
    return result === c.POPUP_RESULT.AFFIRMATIVE || result === true || result === 1;
}

function uniqueName(base) {
    const names = new Set(settings().sets.map(s => s.name.toLowerCase()));
    if (!names.has(base.toLowerCase())) return base;
    let i = 2;
    while (names.has(`${base} (${i})`.toLowerCase())) i++;
    return `${base} (${i})`;
}

async function createSet() {
    const suggested = uniqueName(currentTheme() || 'New set');
    const name = await promptText('Name for the new regex set:', suggested);
    if (!name) return;
    const s = settings();
    /** @type {RegexSet} */
    const set = { id: newId(), name: uniqueName(name), scripts: [], themes: [] };
    s.sets.push(set);
    s.selectedSetId = set.id;
    save();
    renderAll();
}

async function renameSet(set) {
    const name = await promptText('Rename regex set:', set.name);
    if (!name || name === set.name) return;
    set.name = uniqueName(name);
    save();
    renderAll();
}

function duplicateSet(set) {
    const s = settings();
    const copy = { ...structuredClone(set), id: newId(), name: uniqueName(`${set.name} copy`), themes: [] };
    s.sets.push(copy);
    s.selectedSetId = copy.id;
    save();
    renderAll();
}

async function deleteSet(set) {
    if (!await askConfirm(`Delete the regex set "${set.name}"? Your regex scripts themselves are not deleted.`)) return;
    const s = settings();
    s.sets = s.sets.filter(x => x !== set);
    s.selectedSetId = s.sets[0]?.id ?? null;
    save();
    renderAll();
}

function setMembership(set, script, member) {
    const has = set.scripts.some(ref => ref.id === script.id);
    if (member && !has) {
        set.scripts.push({ id: script.id, name: script.scriptName ?? '' });
    } else if (!member && has) {
        set.scripts = set.scripts.filter(ref => ref.id !== script.id);
    }
}

/**
 * Links or unlinks a theme. A theme links to one set only, so linking it here
 * takes it away from any other set.
 */
function setThemeLink(set, theme, linked) {
    if (linked) {
        for (const other of settings().sets) {
            if (other !== set) other.themes = other.themes.filter(t => t !== theme);
        }
        if (!set.themes.includes(theme)) set.themes.push(theme);
    } else {
        set.themes = set.themes.filter(t => t !== theme);
    }
    save();
    renderAll();
}

/** Makes the set's members exactly the scripts that are on right now. */
async function captureEnabled(set) {
    const enabled = globalScripts().filter(s => !s.disabled);
    if (set.scripts.length && !await askConfirm(`Replace the scripts in "${set.name}" with the ${enabled.length} global regex script(s) that are on right now?`)) return;
    set.scripts = enabled.map(s => ({ id: s.id, name: s.scriptName ?? '' }));
    save();
    renderAll();
}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

const STATE_LABEL = { on: 'On', off: 'Off', partial: 'Partly on', empty: 'Empty' };

function settingsHtml() {
    return `
<div id="rsf_settings" class="regex-set-flicker">
    <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>Regex Set Flicker</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
            <div class="rsf_section_title">Quick switch</div>
            <div class="rsf_quickbar"></div>

            <hr class="sysHR">

            <div class="rsf_section_title">Sets</div>
            <div class="flex-container alignItemsCenter flexnowrap">
                <select id="rsf_set_select" class="text_pole flex1"></select>
                <div id="rsf_new" class="menu_button menu_button_icon fa-solid fa-plus" title="New set"></div>
                <div id="rsf_rename" class="menu_button menu_button_icon fa-solid fa-pencil" title="Rename set"></div>
                <div id="rsf_duplicate" class="menu_button menu_button_icon fa-solid fa-copy" title="Duplicate set"></div>
                <div id="rsf_delete" class="menu_button menu_button_icon fa-solid fa-trash-can redWarningBG" title="Delete set"></div>
            </div>

            <div id="rsf_editor">
                <div class="rsf_section_title">Linked themes <small class="rsf_theme_summary"></small></div>
                <div class="rsf_theme_list"></div>

                <div class="flex-container rsf_actions">
                    <div id="rsf_apply" class="menu_button menu_button_icon" title="Turn this set on (and, in exclusive mode, turn the other sets off)">
                        <i class="fa-solid fa-bolt"></i><span>Flick on</span>
                    </div>
                    <div id="rsf_all_on" class="menu_button menu_button_icon" title="Turn on every script in this set">
                        <i class="fa-solid fa-toggle-on"></i><span>All on</span>
                    </div>
                    <div id="rsf_all_off" class="menu_button menu_button_icon" title="Turn off every script in this set">
                        <i class="fa-solid fa-toggle-off"></i><span>All off</span>
                    </div>
                    <div id="rsf_capture" class="menu_button menu_button_icon" title="Make this set's scripts exactly the global scripts that are on right now">
                        <i class="fa-solid fa-camera"></i><span>Use what's on now</span>
                    </div>
                </div>

                <div class="rsf_section_title">Scripts in this set</div>
                <div class="flex-container alignItemsCenter flexnowrap">
                    <input id="rsf_filter" class="text_pole flex1" type="search" placeholder="Filter scripts…">
                    <div id="rsf_only_members" class="menu_button menu_button_icon fa-solid fa-filter" title="Show only scripts in this set"></div>
                </div>
                <div class="rsf_missing"></div>
                <div class="rsf_script_list"></div>
                <small class="rsf_hint">Tick the global regex scripts that belong to this set. The switch on the right shows whether each script is on right now.</small>
            </div>
            <div id="rsf_no_sets" class="rsf_hint">No sets yet. Press <i class="fa-solid fa-plus"></i> to make one, then tick the regexes that go with a theme.</div>

            <hr class="sysHR">

            <div class="rsf_section_title">Options</div>
            <label class="checkbox_label" for="rsf_exclusive">
                <input id="rsf_exclusive" type="checkbox">
                <span>Exclusive: turning a set on turns the other sets' scripts off</span>
            </label>
            <label class="checkbox_label" for="rsf_auto">
                <input id="rsf_auto" type="checkbox">
                <span>Switch sets automatically when the theme changes</span>
            </label>
            <label class="rsf_row" for="rsf_no_theme">
                <span>Theme with no linked set</span>
                <select id="rsf_no_theme" class="text_pole flex1">
                    <option value="keep">Leave regexes as they are</option>
                    <option value="off">Turn all sets off</option>
                </select>
            </label>
            <label class="checkbox_label" for="rsf_reload">
                <input id="rsf_reload" type="checkbox">
                <span>Re-render the chat after switching</span>
            </label>
            <label class="checkbox_label" for="rsf_notify">
                <input id="rsf_notify" type="checkbox">
                <span>Notify when a set switches automatically</span>
            </label>
            <small class="rsf_hint">Slash command: <code>/regexset Name</code>, <code>/regexset off</code>, or <code>/regexset</code> to list sets.</small>
        </div>
    </div>
</div>`;
}

let onlyMembers = false;

function renderAll() {
    renderQuickbars();
    renderEditor();
}

/** Builds the row of one-click set buttons; used in the drawer and the wand popup. */
function buildQuickbar(container) {
    const $c = $(container).empty();
    const sets = settings().sets;

    if (!sets.length) {
        $c.append($('<small class="rsf_hint">').text('No sets yet.'));
        return;
    }

    for (const set of sets) {
        const state = setState(set);
        const $btn = $('<div class="menu_button rsf_set_button">')
            .addClass(`rsf_state_${state}`)
            .attr('title', `${set.name}: ${STATE_LABEL[state]}${set.themes.length ? ` — linked to ${set.themes.length > 1 ? 'themes' : 'theme'} ${set.themes.map(t => `"${t}"`).join(', ')}` : ''}. Click to flick this set on.`)
            .append($('<span class="rsf_dot">'))
            .append($('<span class="rsf_set_name">').text(set.name));
        if (set.themes.length) $btn.append($('<i class="fa-solid fa-palette rsf_theme_icon">'));
        $btn.on('click', async () => {
            await applySet(set);
        });
        $c.append($btn);
    }

    const $off = $('<div class="menu_button rsf_set_button rsf_off_button" title="Turn off every script that belongs to a set">')
        .append($('<i class="fa-solid fa-power-off">'))
        .append($('<span>').text('All sets off'));
    $off.on('click', () => turnOffAllSets());
    $c.append($off);
}

function renderQuickbars() {
    $('.rsf_quickbar').each(function () {
        buildQuickbar(this);
    });
}

function renderEditor() {
    const s = settings();
    const $root = $('#rsf_settings');
    if (!$root.length) return;

    $('#rsf_exclusive').prop('checked', s.exclusive);
    $('#rsf_auto').prop('checked', s.autoSwitch);
    $('#rsf_no_theme').val(s.noThemeAction);
    $('#rsf_reload').prop('checked', s.reloadChat);
    $('#rsf_notify').prop('checked', s.notify);

    if (!getSet(s.selectedSetId)) s.selectedSetId = s.sets[0]?.id ?? null;
    const set = getSet(s.selectedSetId);

    const $select = $('#rsf_set_select').empty();
    for (const x of s.sets) {
        $select.append($('<option>').val(x.id).text(x.name));
    }
    $select.val(set?.id ?? '');

    $('#rsf_rename, #rsf_duplicate, #rsf_delete').toggleClass('disabled', !set);
    $('#rsf_editor').toggle(!!set);
    $('#rsf_no_sets').toggle(!set);
    if (!set) return;

    // Theme checklist
    const themes = availableThemes();
    for (const name of set.themes) {
        if (!themes.includes(name)) themes.push(name);
    }
    const $themeList = $root.find('.rsf_theme_list').empty();
    const active = currentTheme();
    for (const name of themes) {
        const takenBy = s.sets.find(x => x !== set && x.themes.includes(name));
        const linked = set.themes.includes(name);
        const $check = $('<input type="checkbox">').prop('checked', linked);
        const $label = $('<label class="rsf_theme_item">')
            .toggleClass('rsf_member', linked)
            .append($check)
            .append($('<span class="rsf_script_name">').text(name).attr('title', name));
        if (name === active) $label.append($('<small class="rsf_also">').text('current'));
        if (takenBy) $label.append($('<small class="rsf_also">').text(`linked to ${takenBy.name}`));
        if (!availableThemes().includes(name)) $label.append($('<small class="rsf_also">').text('theme not found'));
        $check.on('change', function () {
            setThemeLink(set, name, $(this).prop('checked'));
        });
        $themeList.append($label);
    }
    if (!themes.length) {
        $themeList.append($('<small class="rsf_hint">').text('No themes found.'));
    }
    $root.find('.rsf_theme_summary').text(set.themes.length ? `(${set.themes.length})` : '(none)');

    // Missing references
    const { missing } = resolveSet(set);
    const $missing = $root.find('.rsf_missing').empty();
    if (missing.length) {
        const $clean = $('<a href="javascript:void(0)">').text('Remove them');
        $clean.on('click', () => {
            const gone = new Set(missing);
            set.scripts = set.scripts.filter(ref => !gone.has(ref));
            save();
            renderAll();
        });
        $missing.append(
            $('<span>').text(`${missing.length} script(s) in this set no longer exist (${missing.map(m => m.name || m.id).join(', ')}). `),
            $clean,
        );
    }

    // Script list
    $('#rsf_only_members').toggleClass('rsf_active', onlyMembers);
    const filter = String($('#rsf_filter').val() ?? '').trim().toLowerCase();
    const memberIds = new Set(set.scripts.map(ref => ref.id));
    const $list = $root.find('.rsf_script_list').empty();
    const scripts = globalScripts();

    if (!scripts.length) {
        $list.append($('<small class="rsf_hint">').text('You have no global regex scripts yet.'));
        return;
    }

    let shown = 0;
    scripts.forEach((script, index) => {
        const name = script.scriptName || `(unnamed script ${index + 1})`;
        const isMember = memberIds.has(script.id);
        if (onlyMembers && !isMember) return;
        if (filter && !name.toLowerCase().includes(filter)) return;
        shown++;

        const otherSets = s.sets.filter(x => x !== set && x.scripts.some(ref => ref.id === script.id)).map(x => x.name);

        const $row = $('<div class="rsf_script">').toggleClass('rsf_member', isMember);
        const $check = $('<input type="checkbox">').prop('checked', isMember);
        const $label = $('<label class="rsf_script_label">')
            .append($check)
            .append($('<span class="rsf_script_name">').text(name).attr('title', name));
        if (otherSets.length) {
            $label.append($('<small class="rsf_also">').text(`also in ${otherSets.join(', ')}`));
        }
        $check.on('change', function () {
            setMembership(set, script, $(this).prop('checked'));
            save();
            renderAll();
        });

        const $toggle = $('<i class="fa-solid rsf_live_toggle">')
            .addClass(script.disabled ? 'fa-toggle-off' : 'fa-toggle-on rsf_live_on')
            .attr('title', script.disabled ? 'Off right now — click to turn on' : 'On right now — click to turn off');
        $toggle.on('click', () => commit(new Map([[script, !script.disabled]])));

        $row.append($label, $toggle);
        $list.append($row);
    });

    if (!shown) {
        $list.append($('<small class="rsf_hint">').text(onlyMembers ? 'No scripts in this set match.' : 'No scripts match the filter.'));
    }
}

function bindSettingsUi() {
    const s = () => settings();
    const selected = () => getSet(s().selectedSetId);

    $('#rsf_set_select').on('change', function () {
        s().selectedSetId = String($(this).val());
        save();
        renderEditor();
    });
    $('#rsf_new').on('click', () => createSet());
    $('#rsf_rename').on('click', () => selected() && renameSet(selected()));
    $('#rsf_duplicate').on('click', () => selected() && duplicateSet(selected()));
    $('#rsf_delete').on('click', () => selected() && deleteSet(selected()));


    $('#rsf_apply').on('click', () => selected() && applySet(selected()));
    $('#rsf_all_on').on('click', () => selected() && setAllInSet(selected(), true));
    $('#rsf_all_off').on('click', () => selected() && setAllInSet(selected(), false));
    $('#rsf_capture').on('click', () => selected() && captureEnabled(selected()));

    $('#rsf_filter').on('input', () => renderEditor());
    $('#rsf_only_members').on('click', () => {
        onlyMembers = !onlyMembers;
        renderEditor();
    });

    const bindCheckbox = (selector, key) => $(selector).on('change', function () {
        s()[key] = !!$(this).prop('checked');
        save();
    });
    bindCheckbox('#rsf_exclusive', 'exclusive');
    bindCheckbox('#rsf_auto', 'autoSwitch');
    bindCheckbox('#rsf_reload', 'reloadChat');
    bindCheckbox('#rsf_notify', 'notify');
    $('#rsf_no_theme').on('change', function () {
        s().noThemeAction = String($(this).val());
        save();
    });

    // Refresh when the drawer is opened, so the list reflects edits made elsewhere.
    $('#rsf_settings .inline-drawer-toggle').on('click', () => setTimeout(renderAll, 0));
}

function addWandMenuItem() {
    const $menu = $('#extensionsMenu');
    if (!$menu.length || $('#rsf_wand').length) return;
    const $item = $(`
        <div id="rsf_wand" class="list-group-item flex-container flexGap5 interactable" tabindex="0" title="Switch regex sets">
            <div class="fa-solid fa-wand-magic-sparkles extensionsMenuExtensionButton"></div>
            <span>Regex Sets</span>
        </div>`);
    $item.on('click', openQuickPopup);
    $menu.append($item);
}

async function openQuickPopup() {
    const c = ctx();
    const $content = $('<div class="regex-set-flicker rsf_popup">')
        .append($('<h3>').text('Regex Sets'))
        .append($('<div class="rsf_quickbar">'));
    // Render into the popup before it opens; renderQuickbars() keeps it fresh while open.
    buildQuickbar($content.find('.rsf_quickbar'));
    await c.callGenericPopup($content, c.POPUP_TYPE.TEXT, '', { okButton: 'Close', wide: false });
}

// ---------------------------------------------------------------------------
// Slash command
// ---------------------------------------------------------------------------

async function slashCallback(_args, value) {
    const arg = String(value ?? '').trim();
    const sets = settings().sets;

    if (!arg) {
        const list = sets.map(set => `${set.name} (${STATE_LABEL[setState(set)]})`).join(', ');
        toastr.info(list || 'No regex sets yet.', 'Regex sets');
        return sets.map(x => x.name).join(', ');
    }
    if (arg.toLowerCase() === 'off') {
        await turnOffAllSets();
        return '';
    }
    const set = findSetByName(arg);
    if (!set) {
        toastr.warning(`No regex set named "${arg}"`, 'Regex Set Flicker');
        return '';
    }
    await applySet(set);
    return set.name;
}

function registerSlashCommand() {
    const c = ctx();
    const helpString = 'Switches a regex set on by name (turning other sets off in exclusive mode). Use <code>off</code> to turn every set off, or no argument to list sets.';
    try {
        if (c.SlashCommandParser && c.SlashCommand) {
            const enumProvider = () => [
                ...settings().sets.map(set => new c.SlashCommandEnumValue(set.name)),
                new c.SlashCommandEnumValue('off', 'turn every set off'),
            ];
            c.SlashCommandParser.addCommandObject(c.SlashCommand.fromProps({
                name: 'regexset',
                callback: slashCallback,
                returns: 'the name of the set that was switched on',
                unnamedArgumentList: [
                    c.SlashCommandArgument.fromProps({
                        description: 'set name, or "off"',
                        typeList: [c.ARGUMENT_TYPE.STRING],
                        isRequired: false,
                        enumProvider,
                    }),
                ],
                helpString,
            }));
        } else if (typeof c.registerSlashCommand === 'function') {
            c.registerSlashCommand('regexset', slashCallback, [], helpString, true, true);
        }
    } catch (err) {
        console.warn(LOG, 'Could not register /regexset', err);
    }
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

jQuery(async () => {
    settings();

    const $target = $('#extensions_settings2').length ? $('#extensions_settings2') : $('#extensions_settings');
    $target.append(settingsHtml());
    bindSettingsUi();
    addWandMenuItem();
    registerSlashCommand();
    renderAll();

    // When a script is toggled in SillyTavern's own Regex panel, refresh our view.
    $(document).on('input', '#saved_regex_scripts .disable_regex', () => setTimeout(renderAll, 50));

    // Theme changes: the dropdown fires 'change', but /theme and other paths do
    // not, so also check periodically. Both are cheap.
    lastTheme = currentTheme();
    $(document).on('change', '#themes', () => setTimeout(checkThemeChange, 0));
    setInterval(checkThemeChange, 1500);

    // Settings and regex scripts load after extensions; refresh once they're in.
    const c = ctx();
    c.eventSource?.on?.(c.eventTypes?.SETTINGS_LOADED ?? 'settings_loaded', () => {
        lastTheme = currentTheme();
        renderAll();
    });
    c.eventSource?.on?.(c.eventTypes?.APP_READY ?? 'app_ready', () => {
        lastTheme = currentTheme();
        renderAll();
    });

    console.log(LOG, 'Loaded');
});
