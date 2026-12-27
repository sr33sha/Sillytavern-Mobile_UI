/*
 * ST Mobile UI: a phone-shaped frame around SillyTavern.
 *
 * Rules: never move or rebuild SillyTavern's elements. Restyle them, and press
 * their own buttons. Every node, class, listener and observer added here is
 * registered in `cleanups`, so turning the frame off leaves SillyTavern as it was.
 */
(() => {
    const KEY = 'stMobileUI';
    const PHONE_QUERY = '(max-width: 1000px)';
    const context = () => SillyTavern.getContext();
    const $one = (selector, root = document) => root.querySelector(selector);
    const $all = (selector, root = document) => [...root.querySelectorAll(selector)];

    let cleanups = [];
    let active = false;
    let crashed = false;
    let ui = null;
    let tab = 'chats';
    let trapped = false;
    let watchedTopBar = null;
    let statusKey = '';
    let watchedBackdrops = new WeakSet();

    // ---- safety -----------------------------------------------------------

    function safe(fn) {
        return (...args) => {
            if (crashed) return;
            try {
                return fn(...args);
            } catch (error) {
                crash(error);
            }
        };
    }

    function crash(error) {
        console.error('[ST Mobile UI]', error);
        crashed = true;
        deactivate();
        toastr.error('ST Mobile UI hit an error and switched itself off until you reload.');
    }

    function listen(target, type, handler, options) {
        const wrapped = safe(handler);
        target.addEventListener(type, wrapped, options);
        cleanups.push(() => target.removeEventListener(type, wrapped, options));
    }

    function observe(target, options, handler) {
        const observer = new MutationObserver(safe(handler));
        observer.observe(target, options);
        cleanups.push(() => observer.disconnect());
    }

    // ---- small DOM helpers ------------------------------------------------

    function el(tag, attributes = {}, ...children) {
        const node = document.createElement(tag);
        for (const [name, value] of Object.entries(attributes)) {
            if (name === 'onclick') node.addEventListener('click', safe(value));
            else if (value !== null && value !== undefined) node.setAttribute(name, value);
        }
        node.append(...children.filter(child => child !== null && child !== undefined));
        return node;
    }

    const icon = classes => el('i', { class: `fa-solid ${classes}`, 'aria-hidden': 'true' });

    function iconButton(iconClass, label, onclick, extraClass = '') {
        return el('button', { type: 'button', class: `stm-icon-button ${extraClass}`, title: label, 'aria-label': label, onclick }, icon(iconClass));
    }

    /** Keeps taps on our own controls away from SillyTavern's "tap outside closes the drawer" handlers. */
    function shield(node) {
        for (const type of ['mousedown', 'touchstart', 'click']) {
            node.addEventListener(type, event => event.stopPropagation(), { passive: true });
        }
    }

    const isShown = node => !node.classList.contains('displayNone') && node.style.display !== 'none';

    // ---- SillyTavern's drawers (the top bar) ------------------------------

    const drawerContent = drawer => $one(':scope > .drawer-content', drawer);
    const isOpen = drawer => drawerContent(drawer)?.classList.contains('openDrawer');

    function drawers() {
        return $all('#top-settings-holder > .drawer').map(drawer => {
            const iconNode = $one('.drawer-icon', drawer);
            const content = drawerContent(drawer);
            if (!content) return null;
            const faClasses = iconNode ? [...iconNode.classList].filter(name => name.startsWith('fa-')).join(' ') : '';
            return {
                drawer,
                content,
                label: iconNode?.getAttribute('title') || $one('[title]', drawer)?.getAttribute('title') || content.id,
                icon: faClasses || 'fa-puzzle-piece',
            };
        }).filter(Boolean);
    }

    const openDrawerEntry = () => drawers().find(entry => isOpen(entry.drawer));
    const drawerByContentId = id => document.getElementById(id)?.closest('.drawer');

    function toggleDrawer(drawer) {
        $one(':scope > .drawer-toggle', drawer)?.click();
    }

    function openDrawer(drawer) {
        if (drawer && !isOpen(drawer)) toggleDrawer(drawer);
    }

    function closeDrawers() {
        for (const { drawer } of drawers()) {
            if (isOpen(drawer)) toggleDrawer(drawer);
        }
    }

    // ---- where we are -----------------------------------------------------

    const isHome = () => !!$one('#chat > .welcomePanel')
        || (context().characterId === undefined && !context().groupId && context().chat.length === 0);

    function currentChatHead() {
        const { characterId, characters, groupId, groups, name2, getThumbnailUrl } = context();
        if (groupId) {
            return { name: groups.find(group => group.id === groupId)?.name ?? 'Group', avatar: null };
        }
        const character = characterId !== undefined ? characters[characterId] : null;
        if (!character) return { name: name2 || 'Chat', avatar: null };
        const hasAvatar = character.avatar && character.avatar !== 'none';
        return { name: character.name, avatar: hasAvatar ? getThumbnailUrl('avatar', character.avatar) : null };
    }

    // ---- actions ----------------------------------------------------------

    function leaveChat() {
        closeLayers();
        closeDrawers();
        $all('#options a#option_close_chat').pop()?.click();
    }

    function openCharacterCard() {
        closeLayers();
        openDrawer(drawerByContentId('right-nav-panel'));
        $one('#rm_button_selected_ch')?.click();
    }

    function goToTab(name) {
        closeLayers();
        tab = name;
        if (name === 'chats' || name === 'settings') closeDrawers();
        if (name === 'characters') {
            openDrawer(drawerByContentId('right-nav-panel'));
            $one('#rm_button_characters')?.click();
        }
        if (name === 'worldinfo') openDrawer(drawerByContentId('WorldInfo'));
        render();
    }

    // ---- sheets (the + and ⋮ menus) ---------------------------------------

    function closeLayers() {
        ui?.layer.replaceChildren();
        document.documentElement.classList.remove('stm-sheet-open');
    }

    function tile(iconClass, label, onclick) {
        return el('button', {
            type: 'button',
            class: 'stm-tile',
            onclick: () => {
                closeLayers();
                onclick();
            },
        }, el('span', { class: 'stm-tile-icon' }, icon(iconClass)), el('span', {}, label));
    }

    function section(title, tiles) {
        if (!tiles.length) return null;
        return el('section', {}, el('h3', {}, title), el('div', { class: 'stm-grid' }, ...tiles));
    }

    function openSheet(position, ...sections) {
        closeLayers();
        const sheet = el('div', { class: `stm-sheet stm-sheet-${position}`, role: 'dialog', 'aria-modal': 'true' }, ...sections);
        const backdrop = el('div', { class: 'stm-backdrop', onclick: closeLayers });
        ui.layer.append(backdrop, sheet);
        document.documentElement.classList.add('stm-sheet-open');
    }

    /** The label and icon of a menu entry that SillyTavern or an extension made. */
    function menuTile(item) {
        const iconNode = $one('i, .extensionsMenuExtensionButton, [class*="fa-"]', item);
        const own = node => [...node.classList].filter(name => name.startsWith('fa-') && name !== 'fa-lg' && name !== 'fa-fw');
        const classes = own(iconNode ?? item).join(' ') || 'fa-puzzle-piece';
        const label = item.textContent.trim() || item.getAttribute('title') || item.id;
        return tile(classes, label, () => item.click());
    }

    function chatMenuItems() {
        // Opening SillyTavern's own ☰ menu makes it decide which entries apply to this chat.
        const button = $one('#options_button');
        button?.click();
        button?.click();
        return $all('#options .options-content a[id]').filter(isShown).map(menuTile);
    }

    function extensionMenuItems() {
        const menu = $one('#extensionsMenu');
        if (!menu) return [];
        const items = [];
        for (const container of menu.children) {
            if (!isShown(container)) continue;
            const nested = $all('.list-group-item', container);
            const candidates = nested.length ? nested : [container];
            for (const item of candidates) {
                if (isShown(item) && item.textContent.trim()) items.push(menuTile(item));
            }
        }
        return items;
    }

    function openPlusSheet() {
        openSheet('bottom', section('Chat menu', chatMenuItems()), section('Extensions', extensionMenuItems()));
    }

    function chatToolTiles() {
        const tiles = [];
        const press = (id, iconClass, label) => {
            const node = document.getElementById(id);
            if (node && !node.classList.contains('not-in-chat') && !node.classList.contains('displayNone')) {
                tiles.push(tile(iconClass, label, () => node.click()));
            }
        };
        press('option_select_chat', 'fa-address-book', 'Chat files');
        press('option_start_new_chat', 'fa-comments', 'New chat');
        return tiles;
    }

    function openTopMenu() {
        const panels = drawers().map(entry => tile(entry.icon, entry.label, () => openDrawer(entry.drawer)));
        openSheet('top', section('SillyTavern', panels), isHome() ? null : section('This chat', chatToolTiles()));
    }

    // ---- Top Info Bar's strip, behind the pencil ---------------------------

    // Memory Books puts its jobs button, badge and panel on that strip.
    const jobsPanelOpen = () => $one('#top_chat_stmb_jobs.visible');

    function toggleTopBar() {
        if (document.documentElement.classList.toggle('stm-infobar')) return;
        if (jobsPanelOpen()) document.getElementById('stmb-jobs-topbar')?.click();
    }

    /** Copies the Memory Books job count onto the pencil, so a failed job shows while the strip is hidden. */
    function syncBadge() {
        const pencil = ui && $one('.stm-pencil', ui.header);
        if (!pencil) return;
        const source = document.getElementById('stmb-jobs-topbar-badge');
        const text = source && source.style.display !== 'none' ? source.textContent : '';
        let badge = $one('.stm-badge', pencil);
        if (!text) return badge?.remove();
        badge ??= pencil.appendChild(el('span', { class: 'stm-badge' }));
        badge.textContent = text;
        badge.classList.toggle('stm-badge-failed', source.classList.contains('stmb-jobs-badge-failed'));
    }

    function watchTopBar() {
        const bar = document.getElementById('extensionTopBar');
        if (!bar || bar === watchedTopBar) return;
        watchedTopBar = bar;
        observe(bar, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class'] }, syncBadge);
    }

    // ---- holding a message -------------------------------------------------

    const HOLD_MS = 500;
    const HOLD_SLOP = 10;

    function openMessageSheet(message) {
        // SillyTavern's and extensions' own buttons for this message, minus the ones hidden for it.
        const buttons = $all('.mes_buttons > .mes_edit, .extraMesButtons > .mes_button', message)
            .filter(button => button.title && getComputedStyle(button).display !== 'none');
        // The two used most come first.
        const rank = button => button.matches('.mes_edit') ? 0 : button.matches('.mes_copy') ? 1 : 2;
        buttons.sort((a, b) => rank(a) - rank(b));
        const tiles = buttons.map(menuTile);
        tiles.push(tile('fa-solid fa-i-cursor', 'Select text', () => {
            message.classList.add('stm-selectable');
            toastr.info('Hold the text again to select it.');
        }));
        tiles.push(tile('fa-solid fa-trash-can', 'Delete', () => {
            // Delete lives in SillyTavern's edit mode, with its own confirmation setting.
            $one('.mes_edit', message)?.click();
            setTimeout(safe(() => $one('.mes_edit_delete', message)?.click()), 150);
        }));
        openSheet('bottom', section('Message', tiles));
    }

    function watchHolds(chat) {
        let timer = 0;
        let origin = null;
        const cancel = () => clearTimeout(timer);
        cleanups.push(cancel);
        cleanups.push(() => $all('.stm-selectable').forEach(node => node.classList.remove('stm-selectable')));

        listen(chat, 'pointerdown', event => {
            cancel();
            const message = event.target.closest('.mes');
            for (const node of $all('.stm-selectable', chat)) {
                if (node !== message) node.classList.remove('stm-selectable');
            }
            if (!message || !event.target.closest('.mes_text')) return;
            if (event.target.closest('a, button, input, textarea, select, summary, img, video, .menu_button, .interactable')) return;
            if (message.classList.contains('stm-selectable') || $one('#curEditTextarea', message)) return;
            origin = { x: event.clientX, y: event.clientY };
            timer = setTimeout(safe(() => openMessageSheet(message)), HOLD_MS);
        });
        listen(chat, 'pointermove', event => {
            if (origin && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > HOLD_SLOP) cancel();
        });
        listen(chat, 'pointerup', cancel);
        listen(chat, 'pointercancel', cancel);
        listen(chat, 'scroll', cancel, { passive: true });
        listen(chat, 'contextmenu', event => {
            const text = event.target.closest('.mes_text');
            if (text && !text.closest('.stm-selectable') && !event.target.closest('a, img, textarea')) event.preventDefault();
        });
    }

    // ---- Android's back gesture --------------------------------------------

    const isVisible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
    const lastVisible = selector => $all(selector).filter(isVisible).pop();

    /** What "back" can close, topmost first. */
    const backSteps = [
        { find: () => $one('.stm-sheet'), close: closeLayers },
        {
            find: () => $all('dialog.popup[open]').pop(),
            // Only ever cancel or close; "back" must not confirm anything.
            close: popup => $all('.popup-button-cancel, .popup-button-close', popup).find(isVisible)?.click(),
        },
        { find: () => $one('#chat .stm-selectable'), close: node => node.classList.remove('stm-selectable') },
        { find: () => lastVisible('.dragClose'), close: button => button.click() },
        { find: jobsPanelOpen, close: () => document.getElementById('stmb-jobs-topbar')?.click() },
        { find: () => document.documentElement.classList.contains('stm-infobar'), close: toggleTopBar },
        { find: () => $one('#chat #curEditTextarea'), close: area => $one('.mes_edit_cancel', area.closest('.mes'))?.click() },
        { find: openDrawerEntry, close: () => closePanel() },
        { find: () => !isHome(), close: leaveChat },
        { find: () => tab !== 'chats', close: () => goToTab('chats') },
    ];

    function nextBackStep() {
        for (const step of backSteps) {
            const found = step.find();
            if (found) return () => step.close(found);
        }
        return null;
    }

    /** Holds one spare history entry while there is something to close, so "back" lands here. */
    function syncTrap() {
        if (!active || trapped || !nextBackStep()) return;
        history.pushState({ stmTrap: true }, '');
        trapped = true;
    }

    function onBack() {
        if (!trapped) return;
        trapped = false;
        const close = nextBackStep();
        // Nothing left to close: this "back" was meant for the browser.
        if (!close) return history.back();
        close();
        setTimeout(safe(syncTrap), 100);
    }

    // ---- Android's status bar ----------------------------------------------

    // A web page cannot draw behind the status bar, so the bar takes the colour
    // of whatever is at the top of the screen.
    // The last one is Per-Character Background's own layer, when it is installed.
    const BACKDROPS = ['#tt_char_bg_overlay', '#bg_custom', '#bg1'];
    const STRIP = 24;

    function paint(draw) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const pen = canvas.getContext('2d', { willReadFrequently: true });
        draw(pen);
        const [r, g, b] = pen.getImageData(0, 0, 1, 1).data;
        return `#${[r, g, b].map(value => value.toString(16).padStart(2, '0')).join('')}`;
    }

    function setStatusColor(color) {
        const meta = $one('meta[name="theme-color"]');
        if (meta && meta.content !== color) meta.content = color;
    }

    function syncStatusBar() {
        const solid = getComputedStyle(document.body).getPropertyValue('--stm-opaque');
        const base = getComputedStyle(ui.header).backgroundColor;
        const inChat = !isHome() && !openDrawerEntry();
        // The layers fade between pictures, so what was just set beats what is computed.
        const pictureOf = node => node.style.backgroundImage || getComputedStyle(node).backgroundImage;
        const layer = inChat && BACKDROPS.map(selector => $one(selector))
            .find(node => node && getComputedStyle(node).display !== 'none' && pictureOf(node).startsWith('url('));
        const fill = color => paint(pen => { pen.fillStyle = color; pen.fillRect(0, 0, 1, 1); });

        if (!layer) {
            statusKey = '';
            setStatusColor(fill(inChat ? getComputedStyle(ui.header).getPropertyValue('--SmartThemeBlurTintColor') || solid : base));
            return;
        }

        const url = pictureOf(layer).slice(4, -1).replace(/^["']|["']$/g, '');
        const dim = (layer.style.filter || getComputedStyle(layer).filter).match(/brightness\([^)]*\)/)?.[0] ?? 'none';
        const key = `${url} ${dim}`;
        if (key === statusKey) return;
        statusKey = key;

        const image = new Image();
        image.onload = safe(() => {
            if (!active || statusKey !== key) return;
            // The part of the picture that "cover" puts at the top of the screen.
            const { clientWidth: width, clientHeight: height } = layer;
            const scale = Math.max(width / image.width, height / image.height);
            const left = (image.width - width / scale) / 2;
            const top = (image.height - height / scale) / 2;
            setStatusColor(paint(pen => {
                pen.filter = dim;
                pen.drawImage(image, left, top, width / scale, STRIP / scale, 0, 0, 1, 1);
            }));
        });
        image.src = url;
    }

    function watchBackdrops() {
        for (const selector of BACKDROPS) {
            const node = $one(selector);
            if (!node || watchedBackdrops.has(node)) continue;
            watchedBackdrops.add(node);
            observe(node, { attributes: true, attributeFilter: ['style', 'class'] }, syncStatusBar);
        }
    }

    // ---- the text field's hint ---------------------------------------------

    /** SillyTavern's "connected" hint is too long for a phone; its other hints stay. */
    function shortenHint() {
        const area = document.getElementById('send_textarea');
        if (area && area.placeholder === area.getAttribute('connected_text')) area.placeholder = 'Type a message';
    }

    // ---- our own frame ----------------------------------------------------

    function buildSettingsPage() {
        // Characters and World Info have their own tabs.
        const own = new Set(['right-nav-panel', 'WorldInfo']);
        const rows = drawers().filter(entry => !own.has(entry.content.id)).map(entry => el('button', {
            type: 'button',
            class: 'stm-row',
            onclick: () => openDrawer(entry.drawer),
        }, icon(entry.icon), el('span', {}, entry.label), icon('fa-chevron-right')));
        ui.page.replaceChildren(...rows);
    }

    function closePanel() {
        if (isHome() && tab !== 'settings') tab = 'chats';
        closeDrawers();
        render();
    }

    /** Presses the avatar on the character's latest message, so SillyTavern enlarges it as it does in chat. */
    function enlargeAvatar() {
        $all('#chat .mes[is_user="false"][is_system="false"] .avatar').at(-1)?.click();
    }

    function renderHeader(home, panel) {
        const header = ui.header;
        const back = (label, action) => iconButton('fa-arrow-left', label, action);
        const menu = iconButton('fa-ellipsis-vertical', 'SillyTavern menu', openTopMenu);

        if (panel) {
            const title = panel.content.id === 'right-nav-panel' ? (tab === 'characters' && home ? 'Characters' : currentChatHead().name) : panel.label;
            const close = iconButton(home ? 'fa-arrow-left' : 'fa-xmark', 'Close', closePanel);
            header.replaceChildren(close, el('h1', {}, title));
        } else if (home) {
            header.replaceChildren(el('h1', { class: 'stm-title' }, tab === 'settings' ? 'Settings' : 'SillyTavern'), menu);
        } else {
            const chat = currentChatHead();
            const avatar = chat.avatar
                ? el('button', { type: 'button', class: 'stm-avatar stm-avatar-button', title: 'Enlarge avatar', 'aria-label': 'Enlarge avatar', onclick: enlargeAvatar },
                    el('img', { class: 'stm-avatar', src: chat.avatar, alt: '' }))
                : el('span', { class: 'stm-avatar' }, icon('fa-user-group'));
            const name = el('button', { type: 'button', class: 'stm-name', title: 'Character card', onclick: openCharacterCard }, chat.name);
            const pencil = document.getElementById('extensionTopBar')
                ? iconButton('fa-pencil', 'Chat top bar', toggleTopBar, 'stm-pencil')
                : null;
            header.replaceChildren(...[back('Back to chats', leaveChat), avatar, name, pencil, menu].filter(Boolean));
            syncBadge();
        }
    }

    function renderNav() {
        const tabs = [
            ['chats', 'fa-comment', 'Chats'],
            ['characters', 'fa-address-card', 'Characters'],
            ['worldinfo', 'fa-book-atlas', 'World Info'],
            ['settings', 'fa-sliders', 'Settings'],
        ];
        ui.nav.replaceChildren(...tabs.map(([name, iconClass, label]) => el('button', {
            type: 'button',
            'aria-current': tab === name ? 'page' : null,
            onclick: () => goToTab(name),
        }, el('span', {}, icon(iconClass)), label)));
    }

    function render() {
        if (!active) return;
        const root = document.documentElement;
        const home = isHome();
        const panel = openDrawerEntry();

        root.classList.toggle('stm-home', home);
        root.classList.toggle('stm-chat', !home);
        root.classList.toggle('stm-panel', !!panel);
        if (home && root.classList.contains('stm-infobar')) toggleTopBar();
        watchTopBar();
        watchBackdrops();

        renderHeader(home, panel);
        renderNav();

        const showSettings = home && tab === 'settings' && !panel;
        ui.page.hidden = !showSettings;
        if (showSettings) buildSettingsPage();
        syncStatusBar();
        syncTrap();
    }

    /** Coalesces the bursts of changes SillyTavern makes into one redraw. */
    let queued = 0;
    function scheduleRender() {
        if (queued) return;
        queued = requestAnimationFrame(safe(() => {
            queued = 0;
            render();
        }));
    }

    function watchDrawers() {
        const watched = new WeakSet();
        const watchAll = () => {
            for (const { content } of drawers()) {
                if (watched.has(content)) continue;
                watched.add(content);
                observe(content, { attributes: true, attributeFilter: ['class'] }, scheduleRender);
            }
        };
        watchAll();
        // Extensions add their own top-bar drawers, sometimes late.
        const holder = $one('#top-settings-holder');
        if (holder) observe(holder, { childList: true }, () => { watchAll(); scheduleRender(); });
    }

    function onChatChanged() {
        closeLayers();
        // Picking someone in the Characters tab should land in the chat, not on their card.
        if (!isHome() && tab === 'characters') closeDrawers();
        if (!isHome()) tab = 'chats';
        scheduleRender();
    }

    function activate() {
        if (active || crashed) return;
        const sendForm = $one('#leftSendForm');
        const chat = $one('#chat');
        if (!sendForm || !chat) return;
        active = true;

        ui = {
            header: el('header', { id: 'stm-header' }),
            nav: el('nav', { id: 'stm-nav' }),
            page: el('div', { id: 'stm-page' }),
            layer: el('div', { id: 'stm-layer' }),
            plus: iconButton('fa-plus', 'Chat menu and extensions', openPlusSheet),
        };
        ui.plus.id = 'stm-plus';
        for (const node of Object.values(ui)) shield(node);

        document.documentElement.classList.add('stm-on');
        document.body.append(ui.header, ui.page, ui.nav, ui.layer);
        sendForm.prepend(ui.plus);
        cleanups.push(() => Object.values(ui).forEach(node => node.remove()));
        cleanups.push(() => document.documentElement.classList.remove('stm-on', 'stm-home', 'stm-chat', 'stm-panel', 'stm-sheet-open', 'stm-infobar'));

        observe(chat, { childList: true }, scheduleRender);
        watchDrawers();
        watchHolds(chat);

        const statusColor = $one('meta[name="theme-color"]')?.content;
        if (statusColor) cleanups.push(() => setStatusColor(statusColor));

        const area = $one('#send_textarea');
        if (area) {
            observe(area, { attributes: true, attributeFilter: ['placeholder'] }, shortenHint);
            cleanups.push(() => {
                if (area.placeholder === 'Type a message') area.placeholder = area.getAttribute('connected_text');
            });
            shortenHint();
        }
        trapped = !!history.state?.stmTrap;
        listen(window, 'popstate', onBack);
        // Most things worth closing are opened by a tap.
        listen(window, 'click', () => setTimeout(safe(syncTrap), 50), true);
        listen(document, 'keydown', event => { if (event.key === 'Escape') closeLayers(); });

        const { eventSource, eventTypes } = context();
        const chatChanged = safe(onChatChanged);
        eventSource.on(eventTypes.CHAT_CHANGED, chatChanged);
        cleanups.push(() => eventSource.removeListener(eventTypes.CHAT_CHANGED, chatChanged));

        render();
    }

    function deactivate() {
        active = false;
        cancelAnimationFrame(queued);
        queued = 0;
        for (const cleanup of cleanups.splice(0).reverse()) {
            try {
                cleanup();
            } catch (error) {
                console.error('[ST Mobile UI] cleanup failed', error);
            }
        }
        ui = null;
        tab = 'chats';
        watchedTopBar = null;
        watchedBackdrops = new WeakSet();
        statusKey = '';
    }

    // ---- on/off -----------------------------------------------------------

    function settings() {
        const { extensionSettings } = context();
        extensionSettings[KEY] ??= { enabled: true };
        return extensionSettings[KEY];
    }

    function isPhone() {
        return context().isMobile() && window.matchMedia(PHONE_QUERY).matches;
    }

    function apply() {
        const wanted = settings().enabled && isPhone();
        if (wanted) safe(activate)();
        else if (active) deactivate();
    }

    function addToggle() {
        const host = $one('#extensions_settings2') ?? $one('#extensions_settings');
        if (!host) return;
        const checkbox = el('input', { type: 'checkbox', id: 'stm-enabled' });
        checkbox.checked = settings().enabled;
        checkbox.addEventListener('change', () => {
            settings().enabled = checkbox.checked;
            context().saveSettingsDebounced();
            crashed = false;
            apply();
        });
        host.append(el('div', { id: 'stm-settings' },
            el('div', { class: 'inline-drawer' },
                el('div', { class: 'inline-drawer-toggle inline-drawer-header' },
                    el('b', {}, 'ST Mobile UI'),
                    el('div', { class: 'inline-drawer-icon fa-solid fa-circle-chevron-down down' })),
                el('div', { class: 'inline-drawer-content' },
                    el('label', { class: 'checkbox_label', for: 'stm-enabled' }, checkbox, el('span', {}, 'Use the mobile layout on phones'))))));
    }

    jQuery(() => {
        addToggle();
        window.matchMedia(PHONE_QUERY).addEventListener('change', apply);
        const { eventSource, eventTypes } = context();
        // The page is built by now and the loading screen still covers it, so plain SillyTavern never shows.
        eventSource.on(eventTypes.APP_INITIALIZED, apply);
    });
})();
