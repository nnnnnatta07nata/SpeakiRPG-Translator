
// ==UserScript==
// @name         SpeakiRPG 全画面日本語翻訳 v6.0
// @namespace    speakirpg-full-translator
// @version      1.8.5
// @description  全画面翻訳・チャット翻訳済み表示・名前翻訳切替・パーティー一覧除外
// @match        https://speakirpg.overture.io.kr/*
// @grant        GM_xmlhttpRequest
// @connect      translate.googleapis.com
// @run-at       document-idle
// ==/UserScript==

(() => {
    'use strict';

    // ========================================
    // 設定
    // ========================================

    const CONFIG = {
        targetLanguage: 'ja',
        outgoingDefaultLanguage: 'en',

        api: 'https://translate.googleapis.com/translate_a/single',

        requestInterval: 180,
        maxTextLength: 7500,

        chatSuffix: ':翻訳済',
        chatSuffixClass: 'speakirpg-translation-suffix',

        // チャット本文
        chatBodySelector: '.sr-chatbox__body-text',

        // プレイヤー名
        chatSenderSelector: '.sr-chatbox__sender',

        // パーティー一覧
        partySelector: '.sr-party__list',

        // 翻訳対象外
        excludedSelectors: [
            '#speakirpg-translator',
            '#speakirpg-translator-show',
            '.speakirpg-translation-suffix',
            '.speakirpg-chat-translation-text',
            '.speakirpg-chat-translation-row',
            '.speakirpg-chat-translation-content',
            '.speakirpg-chat-timestamp',
            '.speakirpg-large-number',
            '.sr-player-card__name',
            '.sr-player-card__revive-pill',
            // 報酬通知トーストは翻訳しない（経験値・報酬の集計監視のみ行う）
            '.sr-reward-toast-stack',
            // クリック波紋エフェクトは翻訳しない
            '.sr-click-ripple-layer',
            // エモートラジアル全体は翻訳監視・DOM走査の対象外（ゲーム操作UI）
            '.sr-emote-radial',
            '[class*="keybind"]',
            '[class*="key-bind"]',
            '.sr-key-hint',

            // 鉱山画面のHUD全体を除外（鉱石名・深度・ショップ案内・操作UIなど）
            '.mhud',
            // 鉱山HUD・採掘ウェイポイント
            '.sr-waypoint',
            '[slot*="waypoint"]',
            '[class*="mhud"]',
            '[class*="mining-waypoint"]',

            // ミニマップ・マップ凡例・マーカー
            '[class*="minimap"]',
            '[class*="mini-map"]',
            '.sr-map',
            '.sr-map-legend',

            // スキル・戦闘HUD・ターゲット表示
            '.sr-skill-slot',
            '[class*="sr-skill-"]',
            '.sr-target-frame',
            '[class*="sk-hud"]',
            '.sk-overhead',
            '.sk-feedback',
            '.mobile-controls',
            '[class*="mobile-control"]',

            // ミニゲーム・レース・レイドの操作/状態表示
            '.sr-minigame-revive-btn',
            '[class*="sr-minigame"]',
            '[class*="racing-"]',
            '[class*="sr-raid"]',
            '[class*="sr-control"]',
            'kbd',

            // ゲーム内の操作メニュー・装備造形UI・操作ボタン
            '.sr-bottom-menu',
            '.sr-sculpt',
            '[class*="sr-sculpt-"]',
            'button',
            '[role="button"]',
            '.sr-panel__row-label',
            '.sr-panel__section-title',
            '.sr-title-screen__press',

            // パーティー対象ポップアップの名前は翻訳しない（メンション対象名を維持）
            '.sr-party-target__name',

            // 一般パネルの一覧項目は誤翻訳防止のため除外。郵便箱/パッチノートは
            // isExcluded() で個別許可する。

            // パーティー一覧を完全除外
            '.sr-party__list',
            '.sr-party__member',
            '.sr-party__member-main',
            '.sr-party__name-row',
            '.sr-party__name',
            '.sr-party__level',
            '.sr-party__class',
            '.sr-party__leader-badge',
            '.sr-party__hp-track',
            '.sr-party__hp-fill',
            '.sr-party__actions',
            '.sr-party__action-btn',

            'script',
            'style',
            'noscript',
            'textarea',
            'input',
            'select',
            'option',
            'code',
            'pre',
            'canvas',
            'svg',
            'iframe',
            'video',
            'audio'
        ]
    };

    // ========================================
    // ユーザー設定の保存・復元（ページ再読み込み後も保持）
    // ========================================

    const SETTINGS_STORAGE_KEY = 'speakirpg-translator-settings-v1';
    function loadSettings() {
        try {
            const value = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || '{}');
            return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
        } catch (_) { return {}; }
    }
    const savedSettings = loadSettings();
    let chatTimestampEnabled = typeof savedSettings.chatTimestampEnabled === 'boolean' ? savedSettings.chatTimestampEnabled : true;
    let showOriginalUnderTranslation = savedSettings.showOriginalUnderTranslation === true;
    function saveSettings() {
        try {
            localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({
                translating,
                translateNames,
                outgoingTranslationEnabled,
                outgoingLanguage,
                panelHidden,
                panelPosition,
                panelSize,
                chatTimestampEnabled,
                showOriginalUnderTranslation
            }));
        } catch (_) {}
    }

    // ========================================
    // 状態
    // ========================================

    const translationCache = new Map();
    const detectedLanguageCache = new Map();

    const textRecords = new Map();
    const attributeRecords = new Map();
    // 本文要素単位の状態。個々のTextノード記録をまとめ、クリック切替後も状態を保持する。
    const chatMessageTranslationStates = new WeakMap();

    const queue = [];

    const pendingNodes = new WeakSet();
    const pendingAttributes = new WeakMap();

    let translating = typeof savedSettings.translating === 'boolean' ? savedSettings.translating : true;
    let processing = false;
    // タイトル画面が消えてから3秒経過するまで、ページ翻訳の走査・キュー投入を保留する。
    let translationStartupReady = false;

    // プレイヤー名翻訳
    let translateNames = typeof savedSettings.translateNames === 'boolean' ? savedSettings.translateNames : false;

    let translatedCount = 0;
    let errorCount = 0;
    let extensionContextInvalidated = false;

    // 翻訳済みラベルの色（ユーザー設定）。ページ内で保持する。
    const SUFFIX_COLOR_STORAGE_KEY = 'speakirpg-translator-suffix-color';
    let chatSuffixColor = '#ffb347';
    try {
        const savedSuffixColor = localStorage.getItem(SUFFIX_COLOR_STORAGE_KEY);
        if (savedSuffixColor && /^#[0-9a-f]{6}$/i.test(savedSuffixColor)) {
            chatSuffixColor = savedSuffixColor;
        }
    } catch (_) {}

    // 自分宛てメンションの強調色。ページ保存値を優先し、storage初期値で巻き戻さない。
    const MENTION_COLOR_DEFAULT = '#ffcc00';
    const MENTION_COLOR_STORAGE_KEY = 'speakirpg-translator-mention-color';
    let mentionHighlightColor = MENTION_COLOR_DEFAULT;
    let mentionColorChangedLocally = false;
    function applyMentionHighlightColor(color) {
        if (!/^#[0-9a-f]{6}$/i.test(String(color || ''))) return false;
        mentionHighlightColor = color;
        document.documentElement.style.setProperty('--speakirpg-mention-color', color);
        const picker = document.getElementById('speakirpg-mention-color');
        if (picker && picker.value !== color) picker.value = color;
        return true;
    }
    let hasPageColor = false;
    try {
        const localColor = localStorage.getItem(MENTION_COLOR_STORAGE_KEY);
        if (localColor && applyMentionHighlightColor(localColor)) hasPageColor = true;
    } catch (_) {}
    try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
            chrome.storage.local.get('mentionHighlightColor', result => {
                if (chrome.runtime?.lastError || mentionColorChangedLocally) return;
                // storageに保存値があれば常に最新の正本として採用。未保存時だけページ保存値を使う。
                if (Object.prototype.hasOwnProperty.call(result, 'mentionHighlightColor') && applyMentionHighlightColor(result.mentionHighlightColor)) {
                    try { localStorage.setItem(MENTION_COLOR_STORAGE_KEY, mentionHighlightColor); } catch (_) {}
                } else if (hasPageColor) {
                    chrome.storage.local.set({ mentionHighlightColor: mentionHighlightColor });
                }
            });
            chrome.storage.onChanged.addListener((changes, area) => {
                if (area === 'local' && changes.mentionHighlightColor) {
                    const color = changes.mentionHighlightColor.newValue;
                    if (applyMentionHighlightColor(color)) {
                        try { localStorage.setItem(MENTION_COLOR_STORAGE_KEY, color); } catch (_) {}
                    }
                }
            });
        }
    } catch (_) {}

    // 巨大数表示設定。既定はON。K/M/B/Tを日本語の万・億・兆へ変換する。
    const LARGE_NUMBER_KEY = 'convertLargeNumbers';
    let convertLargeNumbers = true;
    function formatJapaneseLargeNumber(raw, suffix) {
        const value = Number(raw.replace(/,/g, ''));
        if (!Number.isFinite(value)) return null;
        const scales = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
        const result = value * scales[suffix.toLowerCase()];
        if (!Number.isFinite(result)) return null;
        const units = [
            [1e12, '兆'], [1e8, '億'], [1e4, '万']
        ];
        for (const [base, unit] of units) {
            if (result >= base) {
                const n = result / base;
                return `${Number(n.toFixed(2)).toLocaleString('ja-JP')}${unit}`;
            }
        }
        return Math.round(result).toLocaleString('ja-JP');
    }
    function refreshLargeNumberDisplay(root = document) {
        const bodies = [];
        if (root instanceof Element && root.matches('.sr-chatbox__body-text')) bodies.push(root);
        root.querySelectorAll?.('.sr-chatbox__body-text').forEach(el => bodies.push(el));
        for (const body of bodies) {
            body.querySelectorAll('.speakirpg-large-number').forEach(span => {
                const original = span.dataset.originalNumber || span.textContent || '';
                if (convertLargeNumbers) {
                    const m = original.match(/^(\d[\d,]*(?:\.\d+)?)\s*([KMBT])$/i);
                    const converted = m ? formatJapaneseLargeNumber(m[1], m[2]) : null;
                    if (converted && span.textContent !== converted) span.textContent = converted;
                } else {
                    span.replaceWith(document.createTextNode(original));
                }
            });
            if (!convertLargeNumbers) continue;
            const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
                acceptNode(node) {
                    if (!node.nodeValue || !/[KMBT]/i.test(node.nodeValue)) return NodeFilter.FILTER_REJECT;
                    if (node.parentElement?.closest('.speakirpg-large-number, .speakirpg-mentioned-name')) return NodeFilter.FILTER_REJECT;
                    return NodeFilter.FILTER_ACCEPT;
                }
            });
            const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
            for (const node of nodes) {
                const text = node.nodeValue || '';
                const re = /(^|[^\p{L}\p{N}_])((?:\d[\d,]*(?:\.\d+)?)\s*[KMBT])(?=$|[^\p{L}\p{N}_])/giu;
                let match, cursor = 0, changed = false;
                const fragment = document.createDocumentFragment();
                while ((match = re.exec(text))) {
                    const fullStart = match.index, token = match[2];
                    const tokenStart = fullStart + (match[1] || '').length;
                    const tokenMatch = token.match(/^(\d[\d,]*(?:\.\d+)?)\s*([KMBT])$/i);
                    const converted = tokenMatch ? formatJapaneseLargeNumber(tokenMatch[1], tokenMatch[2]) : null;
                    if (!converted) continue;
                    if (fullStart > cursor) fragment.appendChild(document.createTextNode(text.slice(cursor, fullStart)));
                    if (match[1]) fragment.appendChild(document.createTextNode(match[1]));
                    const span = document.createElement('span');
                    span.className = 'speakirpg-large-number';
                    span.dataset.originalNumber = token;
                    span.textContent = converted;
                    fragment.appendChild(span);
                    cursor = tokenStart + token.length; changed = true;
                }
                if (changed) {
                    if (cursor < text.length) fragment.appendChild(document.createTextNode(text.slice(cursor)));
                    node.replaceWith(fragment);
                }
            }
        }
    }
    try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
            chrome.storage.local.get({ [LARGE_NUMBER_KEY]: true }, result => {
                convertLargeNumbers = result[LARGE_NUMBER_KEY] !== false;
                const toggle = document.getElementById('speakirpg-large-number-toggle');
                if (toggle) toggle.checked = convertLargeNumbers;
                refreshLargeNumberDisplay(document);
            });
            chrome.storage.onChanged.addListener((changes, area) => {
                if (area === 'local' && changes[LARGE_NUMBER_KEY]) {
                    convertLargeNumbers = changes[LARGE_NUMBER_KEY].newValue !== false;
                    const toggle = document.getElementById('speakirpg-large-number-toggle');
                    if (toggle) toggle.checked = convertLargeNumbers;
                    refreshLargeNumberDisplay(document);
                }
            });
        }
    } catch (_) {}

    // //nataMod.Log 用の診断情報。要素ごとの集計と直近ログを保持する。
    const recentTranslationLogs = [];
    const MAX_TRANSLATION_LOGS = 300;

    const diagnostic = {
        startedAt: new Date().toISOString(),
        counters: { scheduleText: 0, acceptedText: 0, excludedText: 0, scheduleAttribute: 0, acceptedAttribute: 0, excludedAttribute: 0, apiRequests: 0, cacheHits: 0, translatedText: 0, translatedAttribute: 0, errors: 0 },
        elements: new Map(),
        events: [],
        maxEvents: 4000
    };

    function describeElement(node) {
        const el = getElement(node);
        if (!el) return { tag: '(none)', id: '', className: '', selector: '(none)', parent: '' };
        const cls = typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '');
        const parent = el.parentElement;
        return {
            tag: el.tagName.toLowerCase(), id: el.id || '', className: cls,
            selector: el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (cls ? '.' + cls.trim().split(/\s+/).join('.') : ''),
            parent: parent ? parent.tagName.toLowerCase() + (parent.id ? '#' + parent.id : '') + (parent.className && typeof parent.className === 'string' ? '.' + parent.className.trim().split(/\s+/).join('.') : '') : ''
        };
    }

    function getTranslationLocation(node, attribute = '') {
        const el = getElement(node);
        if (!el) return '場所不明';
        const chatRow = el.closest('.sr-chatbox__row');
        if (chatRow) {
            const sender = chatRow.querySelector('.sr-chatbox__sender');
            const name = (sender?.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80);
            return `チャット${name ? `（送信者: ${name}）` : ''} / ${describeElement(el).selector}`;
        }
        const panelTitle = el.closest('.sr-panel')?.querySelector('.sr-panel__title')?.textContent?.trim();
        if (panelTitle) return `${panelTitle}パネル / ${describeElement(el).selector}`;
        return `${describeElement(el).selector}${attribute ? `（属性: ${attribute}）` : ''}`;
    }

    function recordTranslationLog(node, original, translated, attribute = '') {
        const source = String(original ?? '').trim();
        const result = String(translated ?? '').trim();
        if (!source || !result || source === result) return false;
        recentTranslationLogs.push({
            time: new Date().toLocaleString('ja-JP', { hour12: false }),
            location: getTranslationLocation(node, attribute),
            type: attribute ? `属性翻訳: ${attribute}` : (isChatBody(node) ? 'チャット翻訳' : '画面テキスト翻訳'),
            original: source.slice(0, 1000),
            translated: result.slice(0, 1000)
        });
        if (recentTranslationLogs.length > MAX_TRANSLATION_LOGS) {
            recentTranslationLogs.splice(0, recentTranslationLogs.length - MAX_TRANSLATION_LOGS);
        }
        return true;
    }

    function downloadTranslationLog() {
        const entries = recentTranslationLogs.slice().reverse();
        const lines = [
            'SpeakiRPG Translator 翻訳ログ',
            `作成日時: ${new Date().toLocaleString('ja-JP', { hour12: false })}`,
            `収録件数: ${entries.length}件（最大${MAX_TRANSLATION_LOGS}件）`,
            '',
            ...entries.flatMap((entry, index) => [
                `===== ${index + 1}. ${entry.time} =====`,
                `翻訳箇所: ${entry.location}`,
                `種類: ${entry.type}`,
                `結果: ${entry.status || '翻訳完了'}`,
                `翻訳前: ${entry.original}`,
                `翻訳後: ${entry.translated}`,
                ''
            ])
        ];
        if (!entries.length) lines.push('このページで翻訳完了したログはまだありません。');
        const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `SpeakiRPG-Translation-Log-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        console.info('[SpeakiRPG Translator] 翻訳ログを出力しました', { count: entries.length });
        showExtensionChatNotice(`翻訳ログを作成しました（${entries.length}件 / 最大${MAX_TRANSLATION_LOGS}件）`);
    }

    function recordDiagnostic(kind, node, text, extra = {}) {
        const info = describeElement(node);
        const key = [kind, info.tag, info.id, info.className, extra.attribute || ''].join('|');
        let item = diagnostic.elements.get(key);
        if (!item) {
            item = { kind, ...info, attribute: extra.attribute || '', count: 0, examples: [] };
            diagnostic.elements.set(key, item);
        }
        item.count++;
        const sample = String(text ?? '').trim().replace(/\s+/g, ' ').slice(0, 220);
        if (sample && item.examples.length < 4 && !item.examples.includes(sample)) item.examples.push(sample);
        const event = { time: new Date().toISOString(), kind, ...info, attribute: extra.attribute || '', reason: extra.reason || '', text: sample };
        diagnostic.events.push(event);
        if (diagnostic.events.length > diagnostic.maxEvents) diagnostic.events.shift();
    }

    function downloadDiagnosticLog() {
        const report = {
            title: 'SpeakiRPG Translator diagnostic log',
            generatedAt: new Date().toISOString(),
            startedAt: diagnostic.startedAt,
            page: location.href,
            userAgent: navigator.userAgent,
            counters: diagnostic.counters,
            translationStatus: { translating, translatedCount, errorCount, queuedJobs: queue.length, cacheEntries: translationCache.size },
            elementSummary: [...diagnostic.elements.values()].sort((a, b) => b.count - a.count),
            recentEvents: diagnostic.events
        };
        const blob = new Blob(['\ufeff' + JSON.stringify(report, null, 2)], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `SpeakiRPG-Translator-Log-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        console.info('[SpeakiRPG Translator] 診断ログを出力しました', report);
    }

    // ========================================
    // 基本関数
    // ========================================

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function getElement(node) {
        if (!node) return null;

        if (node.nodeType === Node.ELEMENT_NODE) {
            return node;
        }

        return node.parentElement || null;
    }

    // チャット本文の取得。通常クラス名に加え、GMDT専用クラスや
    // row直下の本文要素も認識する（サイト側DOMの差異・再描画に対応）。
    function getChatBodyElement(node) {
        const el = getElement(node);
        if (!el) return null;

        try {
            const explicit = el.closest(CONFIG.chatBodySelector);
            if (explicit) return explicit;
        } catch (_) { /* selector差異時はrow構造から判定 */ }

        // GMDT側で本文クラス名が異なる場合のフォールバック。
        const gmdtBody = el.closest('.speechirpg-gmdt-message, [data-speakirpg-mention-signature]');
        if (gmdtBody && !gmdtBody.closest(CONFIG.chatSenderSelector)) return gmdtBody;

        const row = el.closest('.sr-chatbox__row');
        if (!row) return null;
        const markedBody = row.querySelector('.speechirpg-gmdt-message, [data-speakirpg-mention-signature]');
        if (markedBody && !markedBody.closest(CONFIG.chatSenderSelector)) return markedBody;

        // 標準DOMではrowの直下に送信者と本文が並ぶ。
        // 送信者以外の最初の要素を本文として扱う。
        for (const child of row.children) {
            if (child.matches(CONFIG.chatSenderSelector) || child.matches('.speakirpg-chat-timestamp')) continue;
            if (child.closest(CONFIG.chatSenderSelector)) continue;
            return child;
        }
        return null;
    }

    // ========================================
    // 除外判定
    // ========================================

    // 郵便箱・パッチノートは表示/非表示にかかわらず翻訳対象にする。
    // ゲームのパネル名は日本語で固定されているため、パネルタイトルで対象を限定する。
    function getTranslatableInfoPanel(el) {
        if (!(el instanceof Element)) return null;
        const panel = el.closest('.sr-panel');
        if (!panel) return null;
        const title = String(panel.querySelector('.sr-panel__header .sr-panel__title')?.textContent || '')
            .replace(/\s+/g, ' ').trim();
        if (title === '郵便箱' || title === 'パッチノート' || title === 'イベント') return { panel, title };
        return null;
    }

    // 拡張機能の更新通知を、ゲーム本来の郵便と同じ .sr-list-item 構造で表示する。
    // 専用クラスは isExcluded() で翻訳対象外となり、翻訳MutationObserverとの循環を防ぐ。
    let updateMailNotices = null;
    let updateMailLoadStarted = false;

    function getUpdateMailNoticeId(notice, index) {
        return String(notice?.id || `${notice?.version || 'unknown'}-${notice?.installedAt || index}`);
    }

    function createUpdateMailNoticeRow(notice, index) {
        const noticeId = getUpdateMailNoticeId(notice, index);
        const row = document.createElement('div');
        row.className = 'sr-list-item speakirpg-update-mail';
        row.dataset.speakirpgUpdateMailId = noticeId;
        row.setAttribute('data-speakirpg-update-mail', 'true');

        const main = document.createElement('div');
        main.className = 'sr-list-item__main';

        const heading = document.createElement('span');
        heading.className = 'sr-list-item__title';
        heading.textContent = typeof notice.title === 'string' && notice.title.trim()
            ? notice.title
            : 'SpeakiRPG Translator を更新しました！';

        const message = document.createElement('span');
        message.className = 'sr-list-item__subtitle';
        message.textContent = typeof notice.message === 'string' && notice.message.trim()
            ? notice.message
            : `バージョン ${notice.previousVersion || '不明'} から ${notice.version || '不明'} に更新されました。`;

        const meta = document.createElement('span');
        meta.className = 'sr-list-item__meta';
        const parsedDate = notice.installedAt ? new Date(notice.installedAt) : null;
        const dateText = parsedDate && !Number.isNaN(parsedDate.getTime())
            ? parsedDate.toLocaleString('ja-JP')
            : '';
        meta.textContent = dateText ? `更新日時：${dateText}` : '更新通知';

        const confirmButton = document.createElement('button');
        confirmButton.type = 'button';
        confirmButton.className = 'sr-btn sr-btn--primary';
        confirmButton.textContent = '確認';
        confirmButton.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            if (!Array.isArray(updateMailNotices)) return;

            const confirmedAt = new Date().toISOString();
            const nextNotices = updateMailNotices.map((item, itemIndex) =>
                getUpdateMailNoticeId(item, itemIndex) === noticeId
                    ? { ...item, read: true, confirmedAt }
                    : item
            );
            updateMailNotices = nextNotices;
            renderUpdateMailNotices();

            try {
                chrome.storage.local.set({ speakirpgUpdateNotices: nextNotices }, () => {
                    if (chrome.runtime?.lastError) {
                        console.warn('[SpeakiRPG Translator] 更新通知の確認状態を保存できませんでした:', chrome.runtime.lastError.message);
                    }
                });
            } catch (error) {
                console.warn('[SpeakiRPG Translator] 更新通知の確認状態を保存できませんでした:', error);
            }
        });

        main.append(heading, message, meta);
        row.append(main, confirmButton);
        return row;
    }

    function isMailboxPanel(panel) {
        if (!(panel instanceof Element) || !panel.matches('.sr-panel')) return false;
        const title = String(panel.querySelector('.sr-panel__header .sr-panel__title')?.textContent || '')
            .replace(/\s+/g, ' ').trim();
        return title === '郵便箱';
    }

    // ページ全体のMutationObserverから、郵便箱に関係する変更だけを抽出する。
    // 無関係なゲームHUDの更新ごとに郵便箱全体を再描画しない。
    function mutationTouchesMailbox(mutation) {
        const target = getElement(mutation.target);
        if (target?.closest('.sr-panel') && isMailboxPanel(target.closest('.sr-panel'))) return true;

        for (const node of [...(mutation.addedNodes || []), ...(mutation.removedNodes || [])]) {
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            if (node.matches('.sr-panel') && isMailboxPanel(node)) return true;
            const parentPanel = node.closest('.sr-panel');
            if (parentPanel && isMailboxPanel(parentPanel)) return true;
            for (const panel of node.querySelectorAll?.('.sr-panel') || []) {
                if (isMailboxPanel(panel)) return true;
            }
        }
        return false;
    }

    function renderUpdateMailNotices() {
        if (!Array.isArray(updateMailNotices)) return;

        const unreadNotices = updateMailNotices
            .map((notice, index) => ({ notice, index }))
            .filter(({ notice }) =>
                notice && typeof notice === 'object' &&
                notice.read !== true &&
                (typeof notice.title === 'string' || typeof notice.message === 'string')
            )
            .sort((a, b) => {
                const aTime = Date.parse(a.notice.installedAt || '') || 0;
                const bTime = Date.parse(b.notice.installedAt || '') || 0;
                return bTime - aTime;
            });

        document.querySelectorAll('.sr-panel').forEach(panel => {
            const title = String(panel.querySelector('.sr-panel__header .sr-panel__title')?.textContent || '')
                .replace(/\s+/g, ' ').trim();
            if (title !== '郵便箱') return;

            const body = panel.querySelector('.sr-panel__body');
            if (!body) return;

            const existingRows = [...body.querySelectorAll('.sr-list-item.speakirpg-update-mail[data-speakirpg-update-mail-id]')];
            const wantedIds = new Set(unreadNotices.map(({ notice, index }) => getUpdateMailNoticeId(notice, index)));

            // 確認済み、または履歴から削除された拡張機能の通知だけを取り除く。
            // ゲーム本来の郵便や、ほかの通知には触れない。
            for (const row of existingRows) {
                if (!wantedIds.has(row.dataset.speakirpgUpdateMailId)) row.remove();
            }

            const currentIds = new Set(
                [...body.querySelectorAll('.sr-list-item.speakirpg-update-mail[data-speakirpg-update-mail-id]')]
                    .map(row => row.dataset.speakirpgUpdateMailId)
            );
            const fragment = document.createDocumentFragment();

            // 新しい通知を先頭へ追加。既存行は再生成しない。
            for (const { notice, index } of unreadNotices) {
                const noticeId = getUpdateMailNoticeId(notice, index);
                if (currentIds.has(noticeId)) continue;
                fragment.appendChild(createUpdateMailNoticeRow(notice, index));
            }
            if (fragment.childElementCount) body.insertBefore(fragment, body.firstChild);

            const mailRows = [...body.querySelectorAll('.sr-list-item')];
            const hasMail = mailRows.length > 0;
            const stateNodes = [...body.querySelectorAll('.sr-state')];

            if (hasMail) {
                // 郵便が1件でも入ったら、空表示または読み込み中表示だけを取り除く。
                // ほかの .sr-state や通知行は削除しない。
                for (const state of stateNodes) {
                    const stateText = String(state.querySelector('.sr-state__text')?.textContent || '').trim();
                    const isOurEmptyState = state.dataset.speakirpgMailEmpty === 'true';
                    const isLoadingState = /読み込み中|ロード中|loading/i.test(stateText);
                    if (isOurEmptyState || isLoadingState) state.remove();
                }
                return;
            }

            // 郵便が0件なら、ゲーム側の「読み込み中」表示を空箱メッセージへ差し替える。
            // 既存の別通知・エラー表示は変更せず、そのまま残す。
            let emptyState = stateNodes.find(state => {
                const stateText = String(state.querySelector('.sr-state__text')?.textContent || '').trim();
                return state.dataset.speakirpgMailEmpty === 'true' || /読み込み中|ロード中|loading/i.test(stateText);
            });

            if (!emptyState) {
                // .sr-state が無い場合のみ専用の空状態を追加する。
                // 別内容の .sr-state が存在している場合は上書きしない。
                if (stateNodes.length) return;
                emptyState = document.createElement('div');
                emptyState.className = 'sr-state';
                const emptyText = document.createElement('div');
                emptyText.className = 'sr-state__text';
                emptyState.appendChild(emptyText);
                body.appendChild(emptyState);
            }

            const emptyText = emptyState.querySelector('.sr-state__text');
            // 同じ値を再設定するとTextNodeが作り直されMutationObserverが再発火する。
            // 実際に値が変わる場合だけDOMを更新して、自己誘発ループを防ぐ。
            if (emptyText && emptyText.textContent !== '受信した郵便はありません') {
                emptyText.textContent = '受信した郵便はありません';
            }
            if (emptyState.dataset.speakirpgMailEmpty !== 'true') {
                emptyState.dataset.speakirpgMailEmpty = 'true';
            }
            if (emptyState.hidden) emptyState.hidden = false;
            if (emptyState.hasAttribute('aria-hidden')) emptyState.removeAttribute('aria-hidden');
        });
    }

    function ensureUpdateMailNotices() {
        if (updateMailNotices !== null) {
            renderUpdateMailNotices();
            return;
        }
        if (updateMailLoadStarted) return;
        updateMailLoadStarted = true;

        try {
            if (typeof chrome === 'undefined' || !chrome.storage?.local) {
                updateMailNotices = [];
                return;
            }
            // 初期読み込みより先に変更監視を登録し、起動直後の通知保存を取りこぼさない。
            chrome.storage.onChanged.addListener((changes, area) => {
                if (area !== 'local' || !changes.speakirpgUpdateNotices) return;
                updateMailNotices = Array.isArray(changes.speakirpgUpdateNotices.newValue)
                    ? changes.speakirpgUpdateNotices.newValue
                    : [];
                renderUpdateMailNotices();
            });

            chrome.storage.local.get({ speakirpgUpdateNotices: [] }, result => {
                if (chrome.runtime?.lastError) {
                    updateMailNotices = [];
                    renderUpdateMailNotices();
                    return;
                }
                updateMailNotices = Array.isArray(result.speakirpgUpdateNotices)
                    ? result.speakirpgUpdateNotices
                    : [];
                renderUpdateMailNotices();
            });
        } catch (error) {
            updateMailNotices = [];
            console.warn('[SpeakiRPG Translator] 更新通知を読み込めませんでした:', error);
        }
    }

    // パッチノート本文の原文/翻訳表示状態。タイトルとは独立して本文だけを切り替える。
    const patchNoteBodyOriginalStates = new WeakMap();
    const PATCH_NOTE_BODY_BUTTON_CLASS = 'speakirpg-info-body-original-toggle';

    function setPatchNoteBodyDisplay(body, showOriginal) {
        if (!body) return;
        patchNoteBodyOriginalStates.set(body, showOriginal);
        for (const [textNode, record] of textRecords) {
            if (!textNode.isConnected || !body.contains(textNode) || record.completed !== true) continue;
            // 表示中の文字列が原文/翻訳文のどちらでも、記録済みの正しい側へ切り替える。
            // 外部DOM更新で別内容に置き換わったノードは上書きしない。
            if (textNode.nodeValue !== record.original && textNode.nodeValue !== record.translated) continue;
            textNode.nodeValue = showOriginal ? record.original : record.translated;
            record.showOriginal = showOriginal;
        }
        const button = body.nextElementSibling?.classList.contains(PATCH_NOTE_BODY_BUTTON_CLASS)
            ? body.nextElementSibling
            : null;
        if (button) {
            button.textContent = showOriginal ? '翻訳' : '原文';
            button.setAttribute('aria-label', showOriginal ? '翻訳文に戻す' : '原文を表示');
            button.title = showOriginal ? '翻訳文に戻す' : '原文を表示';
        }
    }

    function ensurePatchNoteOriginalButtons(root = document) {
        // 追加された本文ノードからも所属パネルを特定する。
        // Document・Element・Text・ShadowRootのいずれが渡されても安全に処理する。
        const candidates = new Set();
        const rootElement = root instanceof Element ? root : (root?.parentElement || null);
        if (rootElement) {
            const ownerPanel = rootElement.closest('.sr-panel');
            if (ownerPanel) candidates.add(ownerPanel);
            if (rootElement.matches('.sr-panel')) candidates.add(rootElement);
        }
        if (root && typeof root.querySelectorAll === 'function') {
            root.querySelectorAll('.sr-panel').forEach(panel => candidates.add(panel));
        }
        for (const panel of candidates) {
            const title = String(panel.querySelector('.sr-panel__header .sr-panel__title')?.textContent || '')
                .replace(/\s+/g, ' ').trim();
            if (title !== 'パッチノート' && title !== 'イベント') continue;

            // 旧バージョンが追加したタイトル側の切替ボタンが残っていれば除去する。
            panel.querySelectorAll('.speakirpg-patchnote-original-toggle').forEach(button => button.remove());

            // タイトル側には切替ボタンを設置しない。本文専用のボタンだけを配置する。
            panel.querySelectorAll('.sr-panel__body .sr-list-item').forEach(row => {
                const body = row.querySelector('.sr-list-item__main > div[style*="white-space: pre-wrap"]');
                if (!body || body.nextElementSibling?.classList.contains(PATCH_NOTE_BODY_BUTTON_CLASS)) return;
                const button = document.createElement('button');
                button.type = 'button';
                button.className = PATCH_NOTE_BODY_BUTTON_CLASS;
                const showOriginal = patchNoteBodyOriginalStates.get(body) === true;
                button.textContent = showOriginal ? '翻訳' : '原文';
                button.title = showOriginal ? '翻訳文に戻す' : '原文を表示';
                button.setAttribute('aria-label', button.title);
                button.style.cssText = 'display:inline-block;margin-top:6px;padding:2px 7px;border:1px solid currentColor;border-radius:5px;background:transparent;color:inherit;font:inherit;font-size:.82em;cursor:pointer;vertical-align:middle;white-space:nowrap;';
                button.addEventListener('click', event => {
                    event.preventDefault();
                    event.stopPropagation();
                    setPatchNoteBodyDisplay(body, patchNoteBodyOriginalStates.get(body) !== true);
                });
                body.insertAdjacentElement('afterend', button);
            });
        }
    }

    function isTranslatableInfoPanelNode(node) {
        const el = getElement(node);
        if (!el) return false;
        const info = getTranslatableInfoPanel(el);
        if (!info) return false;
        // パネル見出し/ヘッダーは翻訳しない。本文内の一覧タイトル・説明・メタ情報・
        // pre-wrapのパッチ本文は翻訳対象。
        if (el.closest('.sr-panel__header')) return false;
        return !!el.closest('.sr-panel__body');
    }

    function isExcluded(node) {
        const el = getElement(node);
        if (!el) return true;
        if (el.closest('.speakirpg-update-mail')) return true;

        const infoPanel = getTranslatableInfoPanel(el);
        if (infoPanel) {
            // 郵便箱/パッチノートだけは、従来の「一般パネル本文」「一覧タイトル」除外を
            // 解除する。他の除外（ボタン、入力欄、コード、HUD等）は引き続き適用する。
            if (el.closest('.sr-panel__header')) return true;
            const remainingSelectors = CONFIG.excludedSelectors.filter(selector =>
                selector !== '.sr-panel__body:has(.sr-list-item__title)' &&
                selector !== '.sr-list-item__title'
            );
            return !!el.closest(remainingSelectors.join(','));
        }

        // それ以外のパネルは従来どおり一覧全体を除外する。
        return !!el.closest(
            CONFIG.excludedSelectors.join(',') + ', .sr-panel__body:has(.sr-list-item__title), .sr-list-item__title'
        );
    }

    // ========================================
    // チャット判定
    // ========================================

    function isChatBody(node) {
        // 送信者名はチャット本文として扱わない。row内の本文フォールバックに
        // 巻き込まれると、名前に本文用の翻訳済みラベルが付くため先に除外する。
        if (isChatSender(node)) return false;
        const body = getChatBodyElement(node);
        return !!body && !body.closest(CONFIG.chatSenderSelector);
    }

    function isChatSender(node) {
        const el = getElement(node);

        return !!el?.closest(
            CONFIG.chatSenderSelector
        );
    }

    function getChatSenderElement(node) {
        const el = getElement(node);
        return el?.closest(CONFIG.chatSenderSelector) || null;
    }

    // GMDT強調対象の送信者名。設定は拡張機能ストレージで管理し、初期値は従来互換のGMDT。
    const DEFAULT_GMDT_BOLD_SENDERS = ['GMDT', 'shimy', 'natta07nata', '다케존'];
    let gmdtBoldSenders = new Set(DEFAULT_GMDT_BOLD_SENDERS);
    function normalizeGmdtSenderName(value) {
        return String(value || '').replace(/\s+/g, ' ').trim().replace(/^\[([^\]]+)\]$/, '$1').trim().toLocaleUpperCase();
    }
    function parseGmdtBoldSenders(value) {
        const entries = Array.isArray(value) ? value : String(value || '').split(/[\r\n,;、]+/);
        return [...new Set(entries.map(normalizeGmdtSenderName).filter(Boolean))];
    }
    function isGmdtSender(node) {
        const sender = getChatSenderElement(node);
        if (!sender) return false;
        // 時刻表示など拡張機能が挿入した表示文字列を送信者名から除外する。
        const clone = sender.cloneNode(true);
        clone.querySelectorAll?.('.speakirpg-chat-timestamp').forEach(el => el.remove());
        const name = normalizeGmdtSenderName(clone.textContent);
        return gmdtBoldSenders.has(name);
    }

    function isGmdtMessageBody(body) {
        const row = body instanceof Element ? body.closest('.sr-chatbox__row') : null;
        const sender = row?.querySelector(CONFIG.chatSenderSelector);
        return !!sender && isGmdtSender(sender);
    }

    function getChatMessageTranslationState(body, create = false) {
        if (!(body instanceof Element)) return null;
        let state = chatMessageTranslationStates.get(body);
        if (!state && create) {
            state = {
                original: [],
                translated: [],
                records: new Set(),
                showOriginal: false,
                gmdt: isGmdtMessageBody(body)
            };
            chatMessageTranslationStates.set(body, state);
        }
        return state || null;
    }

    function registerChatMessageTranslationRecord(node, record) {
        const body = getChatBodyElement(node);
        if (!body) return;
        const state = getChatMessageTranslationState(body, true);
        const entry = { node, record };
        state.records.add(entry);
        state.original.push(record.original);
        state.translated.push(record.translated);
        state.gmdt = isGmdtMessageBody(body);
        return state.showOriginal === true;
    }

    function styleGmdtSender(node) {
        const sender = getChatSenderElement(node);
        if (!sender) return;
        const active = isGmdtSender(sender);
        sender.classList.toggle('speakirpg-gmdt-sender', active);
        const row = sender.closest('.sr-chatbox__row');
        if (row) refreshGmdtRow(row);
    }

    // GMDT強調時にゲーム側のinline color指定が本文の色を黒へ戻さないよう、
    // 強調対象の子要素にも色/太字を適用する。解除時は元のinline指定へ戻す。
    const gmdtInlineStyleRecords = new WeakMap();
    function setGmdtInlineStyle(element, active) {
        if (!(element instanceof HTMLElement) || element.closest('.' + CONFIG.chatSuffixClass)) return;
        const properties = ['color', 'font-weight'];
        if (active) {
            if (!gmdtInlineStyleRecords.has(element)) {
                const saved = {};
                for (const property of properties) {
                    saved[property] = {
                        value: element.style.getPropertyValue(property),
                        priority: element.style.getPropertyPriority(property)
                    };
                }
                gmdtInlineStyleRecords.set(element, saved);
            }
            // computedStyleで比較し、CSSOMによる色表記の正規化差でMutationObserverが
            // 同じstyle属性を無限に書き換えないようにする。
            const computed = getComputedStyle(element);
            if (computed.color !== 'rgb(255, 177, 74)' ||
                element.style.getPropertyPriority('color') !== 'important') {
                element.style.setProperty('color', '#ffb14a', 'important');
            }
            if (computed.fontWeight !== '800' ||
                element.style.getPropertyPriority('font-weight') !== 'important') {
                element.style.setProperty('font-weight', '800', 'important');
            }
            return;
        }

        const saved = gmdtInlineStyleRecords.get(element);
        if (!saved) return;
        for (const property of properties) {
            const previous = saved[property];
            if (previous.value) element.style.setProperty(property, previous.value, previous.priority);
            else element.style.removeProperty(property);
        }
        gmdtInlineStyleRecords.delete(element);
    }

    function applyGmdtBodyStyles(body, active) {
        if (!(body instanceof Element)) return;
        setGmdtInlineStyle(body, active);
        body.querySelectorAll('*').forEach(element => setGmdtInlineStyle(element, active));
    }

    // DOM再描画・本文差し替え後にも、行/送信者/本文それぞれの強調クラスを必ず同期する。
    function refreshGmdtRow(row) {
        if (!(row instanceof Element)) return;
        const sender = row.querySelector(CONFIG.chatSenderSelector);
        const active = !!sender && isGmdtSender(sender);
        row.classList.toggle('speakirpg-gmdt-row', active);
        if (sender) sender.classList.toggle('speakirpg-gmdt-sender', active);
        const body = getChatBodyElement(row);
        if (body) {
            body.classList.toggle('speakirpg-gmdt-message', active);
            const messageState = getChatMessageTranslationState(body, false);
            if (messageState) messageState.gmdt = active;
            applyGmdtBodyStyles(body, active);
        }
    }

    function loadGmdtBoldSenders() {
        if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
        try {
            chrome.storage.local.get({ gmdtBoldSenders: DEFAULT_GMDT_BOLD_SENDERS }, result => {
                if (chrome.runtime?.lastError) return;
                gmdtBoldSenders = new Set(parseGmdtBoldSenders(result.gmdtBoldSenders));
                refreshGmdtHighlights(document);
            });
            chrome.storage.onChanged?.addListener((changes, area) => {
                if (area !== 'local' || !changes.gmdtBoldSenders) return;
                gmdtBoldSenders = new Set(parseGmdtBoldSenders(changes.gmdtBoldSenders.newValue));
                refreshGmdtHighlights(document);
            });
        } catch (_) { /* ストレージ利用不可でも従来のGMDT判定で継続 */ }
    }
    loadGmdtBoldSenders();

    // ========================================
    // 翻訳対象判定
    // ========================================

    function isJapaneseOnlyText(text) {
        if (typeof text !== 'string') return false;
        const value = text.trim();
        if (!value) return false;
        const hasJapaneseKana = /[\u3040-\u30ff]/.test(value);
        const hasLatinOrKorean = /[a-zA-Z\uac00-\ud7a3]/.test(value);
        return hasJapaneseKana && !hasLatinOrKorean;
    }

    function shouldTranslate(text) {
        if (typeof text !== 'string') return false;

        const value = text.trim();

        if (!value) return false;

        if (value.length < 2) return false;

        if (value.length > CONFIG.maxTextLength) {
            return false;
        }

        // ひらがな・カタカナを含み、英字・韓国語を含まない文章は日本語として扱う。
        // 日本語のみの文章は翻訳せず、呼び出し元でスキップログを記録する。
        if (isJapaneseOnlyText(value)) return false;

        const hasLatinOrKorean = /[a-zA-Z\uac00-\ud7a3]/.test(value);
        const hasHan = /[\u3400-\u9fff]/.test(value);

        // 英語・韓国語・中国語（漢字のみ）が含まれる文章を対象にする。
        if (!hasLatinOrKorean && !hasHan) return false;

        // URL
        if (/^(https?:\/\/|www\.)/i.test(value)) {
            return false;
        }

        // 数字・記号だけの文章
        if (/^[0-9\s.,:+\-/%#()[\]]+$/.test(value)) {
            return false;
        }

        return true;
    }

    // ========================================
    // 翻訳API
    // ========================================

    // @メンションを翻訳APIへ一切送らず、前後の文章だけを翻訳する。
    // プレースホルダー方式は翻訳API側でトークン自体が変形されることがあるため使用しない。
    function getKnownMentionNames() {
        const names = new Set();
        // ゲーム画面に実際に表示されているプレイヤー名を候補として収集する。
        // これにより「@Playerこんにちは」のように区切りがない場合も、
        // Playerだけをメンションとして識別し、後続文章を翻訳できる。
        const selectors = [
            '.sr-player-card__name',
            '.sr-chatbox__sender',
            '.sr-chatbox__row[data-player-name]'
        ];
        document.querySelectorAll(selectors.join(',')).forEach(element => {
            const rowName = element.getAttribute?.('data-player-name');
            const raw = rowName || element.textContent || '';
            const name = typeof cleanMentionName === 'function'
                ? cleanMentionName(raw)
                : String(raw).trim().split(/\s+/)[0];
            const normalized = String(name || '').replace(/^@/, '').trim();
            if (normalized && normalized.length <= 40 && !/\s/.test(normalized)) {
                names.add(normalized);
            }
        });
        // プレイヤー名だけでなく、チャンネル・職業・クエスト等の特殊メンションも保護する。
        try { for (const target of getSpecialMentionHighlightTargets()) if (target?.name) names.add(String(target.name).replace(/^@/, '').trim()); } catch (_) {}
        return [...names].sort((a, b) => b.length - a.length);
    }

    function splitOutgoingMentions(source) {
        const knownNames = getKnownMentionNames();
        const parts = [];
        let cursor = 0;
        let searchFrom = 0;

        while (searchFrom < source.length) {
            const at = source.indexOf('@', searchFrom);
            if (at < 0) break;

            let matchedName = '';
            const remainder = source.slice(at + 1);
            for (const name of knownNames) {
                if (remainder.slice(0, name.length).toLocaleLowerCase() === name.toLocaleLowerCase()) {
                    matchedName = name;
                    break;
                }
            }

            // DOMから名前を取得できない場合の互換用フォールバック。
            // ASCII系ユーザー名は後続の日本語・韓国語・漢字本文と分離できる。
            if (!matchedName) {
                const fallback = remainder.match(/^[A-Za-z0-9_][A-Za-z0-9_.-]*/);
                if (fallback) matchedName = fallback[0];
            }

            if (!matchedName) {
                searchFrom = at + 1;
                continue;
            }

            if (at > cursor) parts.push({ text: source.slice(cursor, at), mention: false });
            parts.push({ text: '@' + matchedName, mention: true });
            cursor = at + matchedName.length + 1;
            searchFrom = cursor;
        }

        if (!parts.length) return null;
        if (cursor < source.length) parts.push({ text: source.slice(cursor), mention: false });
        return parts;
    }

    // メンション名は翻訳APIへ送らず、前後の文章を個別に翻訳する。
    // 翻訳APIが空白を削除しても、送信前にメンションとの区切りを補完する。
    async function translatePreservingMentions(text, targetLanguage = CONFIG.targetLanguage) {
        const source = String(text);
        const sourceParts = splitOutgoingMentions(source);
        if (!sourceParts) return translateText(source, targetLanguage);

        const translatedParts = [];
        for (const part of sourceParts) {
            if (part.mention) {
                translatedParts.push({ text: part.text, mention: true });
                continue;
            }
            // 空白だけの断片は翻訳APIへ送らず、メンション前後の区切りとして正規化する。
            const content = part.text.trim();
            if (!content) continue;
            const detectedRuns = detectInlineLanguageRuns(content, targetLanguage);
            const explicitSource = detectedRuns.length ? detectedRuns[0].language : 'auto';
            const translated = await translateText(content, targetLanguage, explicitSource);
            if (translated) translatedParts.push({ text: String(translated).trim(), mention: false });
        }

        let output = '';
        let previousWasMention = false;
        for (const part of translatedParts) {
            if (!part.text) continue;
            if (part.mention) {
                // メンション直前に本文がある場合は必ず半角スペースを1つ確保。
                if (output && !/\s$/.test(output)) output += ' ';
                output += part.text;
            } else {
                const startsWithPunctuation = /^[,.;:!?、。！？)\]】』」]/u.test(part.text);
                // メンション直後の本文は句読点で始まらない限り半角スペースで分離。
                if (output && previousWasMention && !startsWithPunctuation && !/\s$/.test(output)) output += ' ';
                output += part.text;
            }
            previousWasMention = part.mention;
        }
        return output;
    }

    function isContextInvalidatedError(error) {
        return /extension context invalidated|context invalidated|receiving end does not exist/i
            .test(String(error?.message || error || ''));
    }

    function handleContextInvalidated() {
        if (extensionContextInvalidated) return;

        extensionContextInvalidated = true;
        translating = false;
        queue.length = 0;

        const toggle = panel?.querySelector?.('#speakirpg-toggle');
        if (toggle) toggle.textContent = '開始';

        updatePanel();
        console.warn(
            '[SpeakiRPG Translator] 拡張機能との接続が切れました。拡張機能を更新した場合は、このページを再読み込みしてください。'
        );
    }

    // チャット本文内の複数言語を分離して翻訳する。
    // 例: 韓国語 + 英語 + 日本語が同じText nodeに入っていても、
    // 翻訳対象言語ごとにAPIへ渡し、元の文字列の順序・空白・句読点を保って再結合する。
    function detectInlineLanguageRuns(text, targetLanguage = CONFIG.targetLanguage) {
        const source = String(text || '');
        const hasJapaneseKana = /[\u3040-\u30ff]/u.test(source);
        const patterns = [
            { language: 'ko', regex: /[\uac00-\ud7a3\d]+(?:[ \t]+[\uac00-\ud7a3\d]+)*/gu },
            // スペイン語のアクセント文字・ñも含めてラテン文字列を取得し、語彙で英語と区別する。
            { language: 'latin', regex: /[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+(?:['’][A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+)*(?:[ \t]+[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+(?:['’][A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+)*)*/gu },
            // かなを含む本文の漢字は日本語として扱う。かながない漢字列は中国語候補。
            { language: 'zh-CN', regex: /[\u4e00-\u9fff]+/gu, skip: hasJapaneseKana }
        ];
        const spanishWords = new Set('hola gracias por favor por qué porque cómo como estás está estoy estamos eres es son soy tiene tienes tengo tener bueno buena buenos buenas amigo amiga amigos amigas mucho mucha muy pero para con sin desde hasta dónde cuando cuál quién también sí no quiero quieres queremos pueden puede puedo hablar idioma español'.split(' '));
        const portugueseWords = new Set('olá ola obrigado obrigada você voces vocês não sim bom boa dia noite tudo bem estou estamos somos muito muita mas para com sem onde quando também amigo amiga amigos amigas vocês estáo estão ação coração pão mãe irmão português portuguesa obrigado obrigada beleza tudo'.split(' '));
        const matches = [];
        for (const pattern of patterns) {
            if (pattern.skip) continue;
            for (const match of source.matchAll(pattern.regex)) {
                if (!match[0] || !match[0].trim()) continue;
                let language = pattern.language;
                if (language === 'latin') {
                    const normalizedWords = match[0].toLocaleLowerCase('es').match(/[a-záéíóúüñ]+/gu) || [];
                    const hasPortugueseAccent = /[ãõç]/iu.test(match[0]);
                    const hasPortugueseWord = normalizedWords.some(word => portugueseWords.has(word));
                    const hasSpanishAccent = /[áéíóúüñ¿¡]/iu.test(match[0]);
                    const hasSpanishWord = normalizedWords.some(word => spanishWords.has(word));
                    language = hasPortugueseAccent || hasPortugueseWord ? 'pt' : (hasSpanishAccent || hasSpanishWord ? 'es' : 'en');
                }
                matches.push({ start: match.index, end: match.index + match[0].length, text: match[0], language });
            }
        }
        matches.sort((a, b) => a.start - b.start || b.end - a.end);

        // 重複範囲を避け、同じ言語の隣接する部分は1つにまとめる。
        const runs = [];
        let lastEnd = -1;
        for (const match of matches) {
            if (match.start < lastEnd) continue;
            const previous = runs[runs.length - 1];
            if (previous && previous.language === match.language && source.slice(previous.end, match.start).trim() === '') {
                previous.end = match.end;
                previous.text = source.slice(previous.start, match.end);
            } else {
                runs.push({ ...match });
            }
            lastEnd = match.end;
        }
        return runs;
    }

    async function translateMixedLanguageChat(text, targetLanguage = CONFIG.targetLanguage) {
        const source = String(text || '');
        const runs = detectInlineLanguageRuns(source, targetLanguage);
        if (!runs.length) {
            // 英語・スペイン語・韓国語・中国語のいずれも検出できない場合は従来処理を維持。
            const result = await translateText(source, targetLanguage);
            const detected = detectedLanguageCache.get(targetLanguage + '\u0000' + source);
            return { result, translationOnly: result, sourceLanguages: detected ? [detected] : [] };
        }

        const output = [];
        const translatedForeignRuns = [];
        const sourceLanguages = [];
        let cursor = 0;
        for (const run of runs) {
            const gap = source.slice(cursor, run.start);
            output.push(gap);
            const shouldTranslateRun = run.language !== targetLanguage;
            if (!shouldTranslateRun) {
                output.push(run.text);
            } else {
                // ローマ字表記も英語として翻訳APIへ明示して渡す（自動判定の誤認識を防ぐ）。
                const translated = await translateText(run.text, targetLanguage, run.language === 'en' ? 'en' : run.language);
                output.push(translated);
                if (translated.trim() !== run.text.trim() && !sourceLanguages.includes(run.language)) {
                    sourceLanguages.push(run.language);
                }
                // 日本語を含む混在文では、翻訳行には外国語部分のみを載せる。
                if (targetLanguage === 'ja') {
                    const nextRun = runs.find(candidate => candidate.start >= run.end);
                    const tail = source.slice(run.end, nextRun ? nextRun.start : source.length);
                    const safeTail = /^[\\s\\p{P}\\p{S}]*$/u.test(tail) ? tail : '';
                    translatedForeignRuns.push({ start: run.start, end: run.end, text: translated + safeTail });
                }
            }
            cursor = run.end;
        }
        output.push(source.slice(cursor));
        let translationOnly = output.join('');
        if (targetLanguage === 'ja' && /[ぁ-ゖァ-ヺ]/u.test(source)) {
            translationOnly = translatedForeignRuns.map(run => run.text).join(' ');
        }
        return { result: output.join(''), translationOnly, containsJapaneseMixed: targetLanguage === 'ja' && /[ぁ-ゖァ-ヺ]/u.test(source) && runs.some(run => run.language !== targetLanguage), sourceLanguages };
    }

    async function translateChatContentPreservingMentions(text, targetLanguage = CONFIG.targetLanguage) {
        const source = String(text || '');
        const parts = splitOutgoingMentions(source) || [{ text: source, mention: false }];
        const output = [];
        const translationOnlyParts = [];
        const sourceLanguages = [];
        for (const part of parts) {
            if (part.mention) {
                output.push(part.text);
                continue;
            }
            // 混在言語を分割する前に辞書語を保護する。
            // これにより「韓国語 + 辞書登録済み英語 + 日本語」のような本文でも
            // 辞書語が英語ランとして翻訳されず、指定した訳語を確実に復元できる。
            const protectedGlossary = protectGlossaryTerms(part.text, targetLanguage);
            // 辞書置換だけで本文が完結している場合は翻訳APIを呼ばない。
            // その場合は「複数言語翻訳済」などの翻訳ラベルも付けない。
            const translated = shouldTranslate(protectedGlossary.text)
                ? await translateMixedLanguageChat(protectedGlossary.text, targetLanguage)
                : { result: protectedGlossary.text, sourceLanguages: [] };
            output.push(restoreGlossaryTerms(translated.result, protectedGlossary.replacements));
            translationOnlyParts.push(restoreGlossaryTerms(translated.translationOnly ?? translated.result, protectedGlossary.replacements));
            for (const language of translated.sourceLanguages) {
                if (!sourceLanguages.includes(language)) sourceLanguages.push(language);
            }
        }
        return { result: output.join(''), translationOnly: translationOnlyParts.join(' '), sourceLanguages };
    }


    // ========================================
    // v1.9.0: ゲーム専用辞書・キーワード強調
    // ========================================
    const GLOSSARY_STORAGE_KEY = 'speakirpg-translator-glossary-v1';
    const KEYWORDS_STORAGE_KEY = 'speakirpg-translator-keywords-v1';
    let glossaryEntries = [];
    let keywordEntries = [];
    // v2.0.0: 設定/従来のユーザー辞書とは独立した韓国語・英語辞書。
    let importedDictionaryEntries = [];
    const DICTIONARY_KO_KEY = 'speakirpgDictionaryKoJa';
    const DICTIONARY_EN_KEY = 'speakirpgDictionaryEnJa';
    try {
        const savedGlossary = JSON.parse(localStorage.getItem(GLOSSARY_STORAGE_KEY) || '[]');
        if (Array.isArray(savedGlossary)) glossaryEntries = savedGlossary
            .filter(item => item && typeof item.source === 'string' && typeof item.target === 'string' && item.source.trim() && item.target.trim())
            .slice(0, 200);
        const savedKeywords = JSON.parse(localStorage.getItem(KEYWORDS_STORAGE_KEY) || '[]');
        if (Array.isArray(savedKeywords)) keywordEntries = [...new Set(savedKeywords.filter(v => typeof v === 'string').map(v => v.trim()).filter(Boolean))].slice(0, 100);
    } catch (_) {}

    function escapeRegExp(value) {
        return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    function getDictionaryEntries(targetLanguage = 'ja') {
        // 既存のユーザー登録辞書を優先。韓国語/英語の外部辞書は日本語訳時だけ適用。
        return [...glossaryEntries, ...(targetLanguage === 'ja' ? importedDictionaryEntries : [])]
            .filter(item => item && typeof item.source === 'string' && typeof item.target === 'string' && item.source.trim() && item.target.trim())
            .sort((a, b) => b.source.length - a.source.length);
    }
    function protectGlossaryTerms(source, targetLanguage = 'ja') {
        let protectedText = String(source);
        const replacements = [];
        const entries = getDictionaryEntries(targetLanguage);
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const isKorean = /[\uAC00-\uD7AF]/u.test(entry.source);
            const isEnglish = /[A-Za-z]/u.test(entry.source) && !isKorean;
            if (isKorean && !/[\uAC00-\uD7AF]/u.test(protectedText)) continue;
            if (isEnglish && !/[A-Za-z]/u.test(protectedText)) continue;
            const token = `\uE000${String.fromCharCode(0xE100 + (i % 0x1900))}\uE001`;
            const escaped = escapeRegExp(entry.source).replace(/ /g, '\\s+');
            // 単語途中・@ユーザー名・URL内・ID/数値の一部には一致させない。
            const pattern = new RegExp(`(?<![\\p{L}\\p{N}_@])${escaped}(?![\\p{L}\\p{N}_])`, 'giu');
            protectedText = protectedText.replace(pattern, (match, offset, whole) => {
                const before = whole.slice(Math.max(0, offset - 256), offset);
                if (/(?:https?:\/\/|www\.)[^\s]*$/i.test(before)) return match;
                if (/@[\w.-]*$/u.test(before)) return match;
                return token;
            });
            if (protectedText.includes(token)) replacements.push({ token, target: entry.target });
        }
        return { text: protectedText, replacements };
    }
    function restoreGlossaryTerms(result, replacements) {
        let output = String(result);
        for (const item of replacements || []) output = output.split(item.token).join(item.target);
        return output;
    }

    function refreshKeywordHighlights() {
        if (!window.CSS?.highlights || typeof Highlight !== 'function') return;
        try {
            CSS.highlights.delete('speakirpg-keywords');
            if (!keywordEntries.length) return;
            const ranges = [];
            const escaped = keywordEntries.slice(0, 100).sort((a, b) => b.length - a.length).map(escapeRegExp);
            if (!escaped.length) return;
            const matcher = new RegExp(escaped.join('|'), 'giu');
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
                acceptNode(node) {
                    const parent = node.parentElement;
                    if (!parent || panel?.contains(parent) || parent.closest('#speakirpg-translator-show, .speakirpg-translation-suffix, script, style, textarea, input, [contenteditable="true"]')) return NodeFilter.FILTER_REJECT;
                    if (!parent.closest('.sr-chatbox')) return NodeFilter.FILTER_REJECT;
                    return NodeFilter.FILTER_ACCEPT;
                }
            });
            let node;
            while ((node = walker.nextNode())) {
                matcher.lastIndex = 0;
                let match;
                while ((match = matcher.exec(node.nodeValue || ''))) {
                    const range = document.createRange();
                    range.setStart(node, match.index);
                    range.setEnd(node, match.index + match[0].length);
                    ranges.push(range);
                    if (!match[0].length) matcher.lastIndex++;
                }
            }
            if (ranges.length) CSS.highlights.set('speakirpg-keywords', new Highlight(...ranges));
        } catch (error) {
            console.debug('[SpeakiRPG Translator] キーワード強調を更新できません:', error);
        }
    }

    try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
            chrome.storage.local.get({ speakirpgGlossary: glossaryEntries, speakirpgKeywords: keywordEntries }, result => {
                if (Array.isArray(result.speakirpgGlossary)) glossaryEntries = result.speakirpgGlossary
                    .filter(item => item && typeof item.source === 'string' && typeof item.target === 'string' && item.source.trim() && item.target.trim()).slice(0, 200);
                if (Array.isArray(result.speakirpgKeywords)) keywordEntries = [...new Set(result.speakirpgKeywords.filter(v => typeof v === 'string').map(v => v.trim()).filter(Boolean))].slice(0, 100);
                refreshKeywordHighlights();
            });
            chrome.storage.onChanged.addListener((changes, area) => {
                if (area !== 'local') return;
                if (changes.speakirpgGlossary && Array.isArray(changes.speakirpgGlossary.newValue)) {
                    glossaryEntries = changes.speakirpgGlossary.newValue;
                    try { localStorage.setItem(GLOSSARY_STORAGE_KEY, JSON.stringify(glossaryEntries)); } catch (_) {}
                    translationCache.clear();
                }
                if (changes.speakirpgKeywords && Array.isArray(changes.speakirpgKeywords.newValue)) {
                    keywordEntries = changes.speakirpgKeywords.newValue;
                    try { localStorage.setItem(KEYWORDS_STORAGE_KEY, JSON.stringify(keywordEntries)); } catch (_) {}
                    refreshKeywordHighlights();
                }
            });
        }
    } catch (_) {}

    let dictionaryLoadPromise = null;
    // 外部辞書ファイルを初回起動時に読み込み、Chrome storageへ独立保存する。
    // 辞書のインポート・更新はstorage.onChangedで即時反映する。
    function rebuildImportedDictionaryEntries(koData, enData) {
        const next = [];
        const addTerms = (data, expectedLanguage) => {
            if (!data || data.language !== expectedLanguage || data.targetLanguage !== 'ja' || !data.terms || typeof data.terms !== 'object' || Array.isArray(data.terms)) return;
            for (const [source, target] of Object.entries(data.terms)) {
                if (typeof source !== 'string' || typeof target !== 'string' || !source.trim() || !target.trim()) continue;
                if (source.length > 100 || target.length > 100) continue;
                next.push({ source: source.trim(), target: target.trim(), dictionaryLanguage: expectedLanguage });
            }
        };
        addTerms(koData, 'ko');
        addTerms(enData, 'en');
        importedDictionaryEntries = next;
        translationCache.clear();
    }
    try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
            let resolveDictionaryLoad;
            dictionaryLoadPromise = new Promise(resolve => { resolveDictionaryLoad = resolve; });
            chrome.storage.local.get([DICTIONARY_KO_KEY, DICTIONARY_EN_KEY], async result => {
                if (chrome.runtime?.lastError) { dictionaryLoadPromise = null; resolveDictionaryLoad(); return; }
                let koData = result[DICTIONARY_KO_KEY];
                let enData = result[DICTIONARY_EN_KEY];
                try {
                    if (!koData) {
                        const response = await fetch(chrome.runtime.getURL('dictionary/dictionary-ko-ja.json'));
                        if (response.ok) koData = await response.json();
                    }
                    if (!enData) {
                        const response = await fetch(chrome.runtime.getURL('dictionary/dictionary-en-ja.json'));
                        if (response.ok) enData = await response.json();
                    }
                    const save = {};
                    if (!result[DICTIONARY_KO_KEY] && koData) save[DICTIONARY_KO_KEY] = koData;
                    if (!result[DICTIONARY_EN_KEY] && enData) save[DICTIONARY_EN_KEY] = enData;
                    if (Object.keys(save).length) chrome.storage.local.set(save);
                } catch (error) {
                    console.warn('[SpeakiRPG Translator] 辞書ファイルの初期読み込みに失敗:', error);
                }
                rebuildImportedDictionaryEntries(koData, enData);
                dictionaryLoadPromise = null;
                resolveDictionaryLoad();
            });

            chrome.storage.onChanged.addListener((changes, area) => {
                if (area !== 'local' || (!changes[DICTIONARY_KO_KEY] && !changes[DICTIONARY_EN_KEY])) return;
                chrome.storage.local.get([DICTIONARY_KO_KEY, DICTIONARY_EN_KEY], result => {
                    if (chrome.runtime?.lastError) return;
                    rebuildImportedDictionaryEntries(result[DICTIONARY_KO_KEY], result[DICTIONARY_EN_KEY]);
                });
            });
        }
    } catch (error) {
        console.warn('[SpeakiRPG Translator] 辞書ストレージを初期化できません:', error);
    }

    if (!document.getElementById('speakirpg-keyword-highlight-style')) {
        const highlightStyle = document.createElement('style');
        highlightStyle.id = 'speakirpg-keyword-highlight-style';
        highlightStyle.textContent = '::highlight(speakirpg-keywords){background:rgba(255,205,55,.42);color:#ffe082;text-decoration:underline;text-decoration-color:#ffca28;text-decoration-thickness:2px;}';
        (document.head || document.documentElement).appendChild(highlightStyle);
    }

    let keywordHighlightObserver = null;
    function startKeywordHighlightObserver() {
        if (keywordHighlightObserver || !document.body) return;
        keywordHighlightObserver = new MutationObserver(() => {
            if (keywordHighlightObserver._scheduled) return;
            keywordHighlightObserver._scheduled = true;
            requestAnimationFrame(() => {
                keywordHighlightObserver._scheduled = false;
                refreshKeywordHighlights();
            });
        });
        keywordHighlightObserver.observe(document.body, { childList: true, characterData: true, subtree: true });
        refreshKeywordHighlights();
    }
    if (document.body) startKeywordHighlightObserver();
    else document.addEventListener('DOMContentLoaded', startKeywordHighlightObserver, { once: true });

    function translateText(text, targetLanguage = CONFIG.targetLanguage, sourceLanguage = 'auto') {
        if (dictionaryLoadPromise) return dictionaryLoadPromise.then(() => translateText(text, targetLanguage, sourceLanguage));
        if (extensionContextInvalidated) {
            return Promise.reject(new Error('拡張機能との接続が無効です。ページを再読み込みしてください。'));
        }

        if (typeof text === 'string' && text.length > CONFIG.maxTextLength) {
            const chunks = [];
            let rest = text;
            while (rest.length > CONFIG.maxTextLength) {
                let cut = rest.lastIndexOf('。', CONFIG.maxTextLength);
                for (const mark of ['！', '？', '.', '!', '?', '\n', '，', ',']) {
                    const candidate = rest.lastIndexOf(mark, CONFIG.maxTextLength);
                    if (candidate > cut) cut = candidate + mark.length - 1;
                }
                if (cut < Math.floor(CONFIG.maxTextLength * 0.5)) cut = CONFIG.maxTextLength;
                else cut += 1;
                chunks.push(rest.slice(0, cut));
                rest = rest.slice(cut);
            }
            if (rest) chunks.push(rest);
            return Promise.all(chunks.map(chunk => translateText(chunk, targetLanguage, sourceLanguage))).then(parts => parts.join(''));
        }
        // 辞書を編集した場合に、旧辞書で作成した翻訳キャッシュを再利用しない。
        const glossarySignature = getDictionaryEntries(targetLanguage)
            .map(entry => `${entry.source}\u0001${entry.target}`)
            .join('\u0002');
        const cacheKey = targetLanguage + '\u0000' + glossarySignature + '\u0000' + text;
        if (translationCache.has(cacheKey)) {
            diagnostic.counters.cacheHits++;
            return Promise.resolve(translationCache.get(cacheKey));
        }
        const glossaryProtected = protectGlossaryTerms(text, targetLanguage);
        const requestText = glossaryProtected.text;
        diagnostic.counters.apiRequests++;

        if (typeof chrome === 'undefined' || !chrome.runtime?.id) {
            handleContextInvalidated();
            return Promise.reject(new Error('Extension context invalidated'));
        }

        return chrome.runtime.sendMessage({
            type: 'SPEAKIRPG_TRANSLATE',
            text: requestText,
            targetLanguage,
            sourceLanguage
        }).then(response => {
            if (!response || !response.ok || typeof response.result !== 'string') {
                throw new Error(response?.error || '翻訳結果を取得できません');
            }
            const finalResult = restoreGlossaryTerms(response.result, glossaryProtected.replacements);
            translationCache.set(cacheKey, finalResult);
            if (response.sourceLanguage) {
                detectedLanguageCache.set(cacheKey, response.sourceLanguage);
            }
            return finalResult;
        }).catch(error => {
            if (isContextInvalidatedError(error)) {
                handleContextInvalidated();
            }
            throw error;
        });
    }

    // ========================================
    // キュー
    // ========================================

    function enqueue(job) {
        queue.push(job);
        processQueue();
    }

    async function processQueue() {
        if (!translationStartupReady || processing) return;

        processing = true;

        while (queue.length > 0) {
            if (!translating) break;

            const job = queue.shift();

            try {
                await job();
            } catch (error) {
                console.error(
                    '[SpeakiRPG Translator]',
                    error
                );
            }
        }

        processing = false;
        updatePanel();
    }

    // ========================================
    // テキスト翻訳
    // ========================================

    function scheduleText(node, force = false) {
        if (!translationStartupReady) return;
        if (!translating && !force) return;
        diagnostic.counters.scheduleText++;

        if (!node || node.nodeType !== Node.TEXT_NODE) {
            return;
        }

        if (!node.isConnected) return;

        // 除外要素もログに記録し、翻訳対象の誤判定を調査できるようにする。
        if (isExcluded(node)) {
            diagnostic.counters.excludedText++;
            recordDiagnostic('excluded-text', node, node.nodeValue, { reason: 'excludedSelectors に一致' });
            return;
        }

        // GMDT は翻訳せず、太字・オレンジ色で強調する。
        if (isChatSender(node) && isGmdtSender(node)) {
            styleGmdtSender(node);
            return;
        }

        // 名前翻訳OFFならプレイヤー名を除外
        if (isChatSender(node) && !translateNames) {
            return;
        }

        if (pendingNodes.has(node)) return;

        const original = node.nodeValue;

        if (isJapaneseOnlyText(original)) {
            return;
        }
        if (!shouldTranslate(original)) return;
        diagnostic.counters.acceptedText++;
        recordDiagnostic('queued-text', node, original);

        const previous = textRecords.get(node);

        // 翻訳完了済みノードは、原文・翻訳文のどちらがDOMに表示されていても再登録しない。
        // パッチノート本文は同じTextNodeのnodeValueを原文/翻訳文へ切り替えるため、
        // translated側だけを未処理と誤認するとMutationObserverが翻訳キューへ再投入し続け、
        // 待機数が1～2件を往復するループや、原文ボタンを押しても翻訳文へ戻る問題が発生する。
        if (previous?.completed === true &&
            (previous.original === original || previous.translated === original)) return;
        if (previous) {
            if (previous.translationElement?.isConnected) previous.translationElement.remove();
            if (previous.suffixElement?.isConnected) previous.suffixElement.remove();
            textRecords.delete(node);
        }

        pendingNodes.add(node);

        enqueue(async () => {
            pendingNodes.delete(node);

            if (!translating && !force) return;

            if (!node.isConnected || isExcluded(node)) {
                return;
            }

            if (isChatSender(node) && !translateNames) {
                return;
            }

            const current = node.nodeValue;

            if (!shouldTranslate(current)) return;

            const existing = textRecords.get(node);
            // キュー待機中に同じ原文が既に処理されていれば、API呼び出しもDOM挿入もしない。
            if (existing?.completed === true && existing.original === current) return;

            const originalText = current;

            const leading =
                originalText.match(/^\s*/)?.[0] || '';

            const trailing =
                originalText.match(/\s*$/)?.[0] || '';

            let content = originalText.trim();

            // 翻訳済み文字列の重複を防止
            if (content.endsWith(CONFIG.chatSuffix)) {
                content = content.slice(
                    0,
                    -CONFIG.chatSuffix.length
                ).trim();
            }

            if (!shouldTranslate(content)) return;

            try {
                const chatTranslation = isChatBody(node)
                    ? await translateChatContentPreservingMentions(content)
                    : null;
                const result = chatTranslation
                    ? chatTranslation.result
                    : await translateText(content);
                const detectedSourceLanguages = chatTranslation?.sourceLanguages?.length
                    ? chatTranslation.sourceLanguages
                    : [detectedLanguageCache.get(CONFIG.targetLanguage + '\u0000' + content) || 'auto'];

                if (!translating) return;

                if (
                    !node.isConnected ||
                    node.nodeValue !== originalText ||
                    isExcluded(node)
                ) {
                    return;
                }

                const isChatMessage = isChatBody(node);
                // 翻訳前後が同じ場合、チャットには翻訳文も翻訳済みラベルも追加しない。
                const changed = String(result).trim() !== content.trim();
                if (isChatMessage && !changed) {
                    // completedとして記録し、MutationObserverによる同一文の再翻訳ループを防ぐ。
                    textRecords.set(node, {
                        original: originalText,
                        translated: originalText,
                        suffixElement: null,
                        translationElement: null,
                        showOriginal: false,
                        unchanged: true,
                        completed: true
                    });
                    recordDiagnostic('unchanged-chat-translation', node, originalText, { reason: '翻訳結果が原文と同一' });
                    return;
                }

                // 実際に文章が変化したチャット本文だけ翻訳済みを追加
                const sourceLanguageLabels = {
                    en: '英語', ko: '韓国語',
                    'zh-CN': '中国語（簡体字）', 'zh-TW': '中国語（繁体字）',
                    zh: '中国語', ja: '中国語'
                };
                // 翻訳された各部分の言語を重複なく表示する。
                const sourceLabels = [...new Set(detectedSourceLanguages.map(language => {
                    const normalized = typeof language === 'string' ? language.split('-')[0] : '';
                    const key = sourceLanguageLabels[language]
                        ? language
                        : (sourceLanguageLabels[normalized] ? normalized : '');
                    return key ? sourceLanguageLabels[key] : '';
                }).filter(Boolean))];
                const sourceLabel = sourceLabels.length ? sourceLabels.join('・') : '複数言語';
                const translated = leading + result + trailing;
                // 原文の親要素には翻訳色を設定しない。原文はゲーム本来の色を維持し、
                // 翻訳色は翻訳テキスト／翻訳済みラベルだけに適用する。
                let translationElement = null;
                let suffixElement = null;

                if (showOriginalUnderTranslation && isChatMessage && node.parentNode) {
                    const body = getChatBodyElement(node);
                    const sourceRow = body?.closest('.sr-chatbox__row') || body;
                    if (sourceRow) {
                        // 翻訳は別の兄弟行にせず、原文 .sr-chatbox__row の子要素として格納する。
                        // これによりゲーム本来の行レイアウト・文字サイズ・継承スタイルを維持する。
                        let translatedRow = sourceRow.querySelector(':scope > .speakirpg-chat-translation-row');
                        if (!translatedRow) {
                            translatedRow = document.createElement('div');
                            translatedRow.className = 'speakirpg-chat-translation-row';
                            translatedRow.dataset.sourceRow = '1';
                            translatedRow.style.display = 'block';
                            translatedRow.style.width = '100%';
                            translatedRow.style.flex = '0 0 100%';
                            translatedRow.style.boxSizing = 'border-box';
                            translatedRow.style.marginTop = '2px';
                            translatedRow.style.whiteSpace = 'pre-wrap';
                            translatedRow.style.font = 'inherit';
                            translatedRow.style.fontSize = 'inherit';
                            translatedRow.style.fontWeight = 'normal';
                            sourceRow.appendChild(translatedRow);
                        }

                        const sender = sourceRow.querySelector(CONFIG.chatSenderSelector);
                        const playerName = sourceRow.dataset.playerName || sender?.textContent?.replace(/^\s*\[?\d{1,2}:\d{2}\]?\s*/, '').replace(/^\[|\]$/g, '').trim() || '';
                        let senderLabel = translatedRow.querySelector('.speakirpg-chat-translation-sender');
                        if (!senderLabel) {
                            senderLabel = document.createElement('span');
                            senderLabel.className = 'speakirpg-chat-translation-sender';
                            senderLabel.style.fontWeight = 'normal';
                            senderLabel.style.fontSize = 'inherit';
                            senderLabel.style.fontFamily = 'inherit';
                            senderLabel.style.marginRight = '6px';
                            translatedRow.appendChild(senderLabel);
                        }
                        senderLabel.textContent = playerName ? `[${playerName.replace(/^\[|\]$/g, '').trim()}]` : '';
                        senderLabel.style.color = sender ? getComputedStyle(sender).color : 'inherit';

                        let translatedContent = translatedRow.querySelector('.speakirpg-chat-translation-content');
                        if (!translatedContent) {
                            translatedContent = document.createElement('span');
                            translatedContent.className = 'speakirpg-chat-translation-content';
                            translatedContent.style.font = 'inherit';
                            translatedContent.style.fontSize = 'inherit';
                            translatedContent.style.fontWeight = 'normal';
                            translatedRow.appendChild(translatedContent);
                        }
                        translationElement = document.createElement('span');
                        translationElement.className = 'speakirpg-chat-translation-text';
                        translationElement.dataset.speakirpgTranslated = 'true';
                        translationElement.textContent = chatTranslation?.translationOnly?.trim() || translated;
                        translationElement.style.color = chatSuffixColor;
                        translationElement.style.font = 'inherit';
                        translationElement.style.fontSize = 'inherit';
                        translationElement.style.fontWeight = 'normal';
                        translationElement.style.whiteSpace = 'pre-wrap';
                        translatedContent.replaceChildren(translationElement);
                    }
                }

                const translationRecord = {
                    original: originalText,
                    translated,
                    suffixElement: null,
                    translationElement,
                    showOriginal: false,
                    completed: true
                };
                textRecords.set(node, translationRecord);

                // パッチノート/イベントは一覧項目ごとの本文ボタンで原文・翻訳を切り替える。

                const messageOriginalMode = isChatMessage
                    ? registerChatMessageTranslationRecord(node, translationRecord)
                    : false;
                if (messageOriginalMode) translationRecord.showOriginal = true;

                const infoPanelTitle = getTranslatableInfoPanel(node)?.title;
                const patchNoteBody = (infoPanelTitle === 'パッチノート' || infoPanelTitle === 'イベント')
                    ? node.parentElement?.closest('.sr-list-item')?.querySelector('.sr-list-item__main > div[style*="white-space: pre-wrap"]')
                    : null;
                const patchNoteShowOriginal = !!patchNoteBody &&
                    patchNoteBody.contains(node) && patchNoteBodyOriginalStates.get(patchNoteBody) === true;
                if (patchNoteShowOriginal) translationRecord.showOriginal = true;

                if (translationElement && !messageOriginalMode && !patchNoteShowOriginal) {
                    // 原文は維持し、翻訳行だけを原文行の直下に表示する。
                    node.nodeValue = originalText;
                } else {
                    node.nodeValue = (messageOriginalMode || patchNoteShowOriginal) ? originalText : translated;
                    // 原文表示OFF時は従来形式：翻訳文の横に言語付き「翻訳済」を表示。
                    if (isChatMessage && !messageOriginalMode && !patchNoteShowOriginal && result.trim() !== content.trim()) {
                        suffixElement = document.createElement('span');
                        suffixElement.className = CONFIG.chatSuffixClass;
                        suffixElement.textContent = ` :${sourceLabel}翻訳済`;
                        suffixElement.style.cursor = 'pointer';
                        suffixElement.style.color = chatSuffixColor;
                        suffixElement.title = 'クリックして原文を表示';
                        node.parentNode?.insertBefore(suffixElement, node.nextSibling);
                        translationRecord.suffixElement = suffixElement;
                        suffixElement.addEventListener('click', event => {
                            event.preventDefault();
                            event.stopPropagation();
                            const showingOriginal = node.nodeValue === translationRecord.original;
                            node.nodeValue = showingOriginal ? translationRecord.translated : translationRecord.original;
                            suffixElement.textContent = showingOriginal ? ` :${sourceLabel}翻訳済` : ' :原文';
                            suffixElement.title = showingOriginal ? 'クリックして原文を表示' : 'クリックして翻訳文を表示';
                            // 原文へ戻したときは、同じメッセージに残った翻訳専用行も確実に除去する。
                            if (!showingOriginal) {
                                node.parentElement?.closest('.sr-chatbox__row')
                                    ?.querySelector(':scope > .speakirpg-chat-translation-row')?.remove();
                                translationRecord.translationElement = null;
                            }
                        });
                    }
                }

                // 「翻訳済み」件数は監査ログに実際に記録された件数と一致させる。
                if (recordTranslationLog(node, originalText, result)) {
                    translatedCount = recentTranslationLogs.length;
                }
                diagnostic.counters.translatedText++;
                recordDiagnostic('translated-text', node, originalText, { reason: '翻訳完了' });

            } catch (error) {
                if (isContextInvalidatedError(error) || extensionContextInvalidated) {
                    handleContextInvalidated();
                    return;
                }

                errorCount++;
                diagnostic.counters.errors++;
                recordDiagnostic('translation-error', node, originalText, { reason: String(error) });
                console.warn(
                    '[SpeakiRPG Translator] 翻訳失敗:',
                    error
                );
            }

            updatePanel();

            await sleep(CONFIG.requestInterval);
        });
    }


    // ========================================
    // チャット本文クリック：原文/翻訳切替・未翻訳文の手動翻訳
    // ========================================

    function findChatTextNode(body, target) {
        // 翻訳記録と一致するノードを優先し、装飾span内の別テキストを誤選択しない。
        for (const [textNode, record] of textRecords) {
            if (!textNode.isConnected || !body.contains(textNode.parentNode)) continue;
            if (textNode.nodeValue !== record.original && textNode.nodeValue !== record.translated) continue;
            const parent = textNode.parentElement;
            if (parent && (target === body || parent === target || parent.contains(target) || target.contains(parent))) {
                return textNode;
            }
        }
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        let fallback = null;
        while (walker.nextNode()) {
            const textNode = walker.currentNode;
            if (!textNode.nodeValue?.trim() || isExcluded(textNode) || isChatSender(textNode)) continue;
            const parent = textNode.parentElement;
            if (!parent || parent.closest('.' + CONFIG.chatSuffixClass)) continue;
            if (target === body || parent === target || parent.contains(target) || target.contains(parent)) {
                if (!fallback) fallback = textNode;
                if (parent === target || parent.contains(target)) return textNode;
            }
        }
        return fallback;
    }

    document.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : event.target?.parentElement;
        if (!target || target.closest('.' + CONFIG.chatSuffixClass)) return;
        const body = getChatBodyElement(target);
        if (!body) return;

        // 1つの本文内に複数のspan/テキストノードがある場合も、
        // textRecordsに保持された各ノードをまとめて切り替える。
        // 表示中の文字列から翻訳状態を推測せず、本文単位のmessageState.showOriginalで切り替える。
        const state = getChatMessageTranslationState(body, false);
        const records = [];
        if (state) {
            for (const entry of [...state.records]) {
                const textNode = entry.node;
                const record = entry.record;
                if (!textNode.isConnected || !body.contains(textNode)) {
                    state.records.delete(entry);
                    continue;
                }
                if (textNode.nodeValue !== record.original && textNode.nodeValue !== record.translated) continue;
                records.push([textNode, record]);
            }
        }

        // 古いDOMで状態Mapだけが残っている場合も互換動作できるように補完。
        if (!records.length) {
            for (const [textNode, record] of textRecords) {
                if (!textNode.isConnected || !body.contains(textNode)) continue;
                if (textNode.nodeValue !== record.original && textNode.nodeValue !== record.translated) continue;
                records.push([textNode, record]);
            }
        }

        if (records.length) {
            // 翻訳済みチャットはクリックしても原文/翻訳を切り替えない。
            return;
        }

        // まだ翻訳記録のないチャットは従来どおりクリックで手動翻訳する。
        const node = findChatTextNode(body, target);
        if (node && shouldTranslate(node.nodeValue)) scheduleText(node, true);
    }, true);

    // ========================================
    // 属性翻訳
    // ========================================

    // 翻訳してよい属性を明示的に限定する。
    // style/class/disabled は表示・制御用データであり、文章ではないため絶対に翻訳しない。
    const TRANSLATABLE_ATTRIBUTES = new Set(['title', 'placeholder', 'aria-label']);

    function scheduleAttribute(el, attr) {
        if (!translationStartupReady) return;
        if (!TRANSLATABLE_ATTRIBUTES.has(attr)) return;
        if (!translating || !el || !el.isConnected) {
            return;
        }

        diagnostic.counters.scheduleAttribute++;
        if (isExcluded(el)) {
            diagnostic.counters.excludedAttribute++;
            recordDiagnostic('excluded-attribute', el, el.getAttribute(attr), { attribute: attr, reason: 'excludedSelectors に一致' });
            return;
        }

        const value = el.getAttribute(attr);

        if (isJapaneseOnlyText(value)) {
            return;
        }
        if (!shouldTranslate(value)) return;
        diagnostic.counters.acceptedAttribute++;
        recordDiagnostic('queued-attribute', el, value, { attribute: attr });

        let records = attributeRecords.get(el);

        if (!records) {
            records = new Map();
            attributeRecords.set(el, records);
        }

        const previous = records.get(attr);

        if (
            previous &&
            previous.translated === value
        ) {
            return;
        }

        let pending = pendingAttributes.get(el);

        if (!pending) {
            pending = new Set();
            pendingAttributes.set(el, pending);
        }

        if (pending.has(attr)) return;

        pending.add(attr);

        enqueue(async () => {
            pending.delete(attr);

            if (!translating || !el.isConnected) {
                return;
            }

            if (isExcluded(el)) return;

            const original = el.getAttribute(attr);

            if (!shouldTranslate(original)) return;

            try {
                const result = await translateText(original);

                if (!translating) return;

                if (
                    !el.isConnected ||
                    el.getAttribute(attr) !== original ||
                    isExcluded(el)
                ) {
                    return;
                }

                records.set(attr, {
                    original,
                    translated: result
                });

                el.setAttribute(attr, result);
                // 属性翻訳もログに記録できた場合だけ件数へ反映する。
                if (recordTranslationLog(el, original, result, attr)) {
                    translatedCount = recentTranslationLogs.length;
                }
                diagnostic.counters.translatedAttribute++;
                recordDiagnostic('translated-attribute', el, original, { attribute: attr, reason: '翻訳完了' });

            } catch (error) {
                if (isContextInvalidatedError(error) || extensionContextInvalidated) {
                    handleContextInvalidated();
                    return;
                }
                errorCount++;
                diagnostic.counters.errors++;
                recordDiagnostic('attribute-error', el, original, { attribute: attr, reason: String(error) });
                console.warn('[SpeakiRPG Translator] 属性翻訳失敗:', error);
            }

            updatePanel();

            await sleep(CONFIG.requestInterval);
        });
    }

    // ========================================
    // DOM走査
    // ========================================

    function scan(root = document.body) {
        if (!translationStartupReady || !root) return;
        ensurePatchNoteOriginalButtons(root);
        if (!translating) return;

        if (root.nodeType === Node.TEXT_NODE) {
            scheduleText(root);
            return;
        }

        if (root.nodeType === Node.ELEMENT_NODE && isExcluded(root)) return;
        if (!root.querySelectorAll && root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;

        const attributeSelector = '[title], [placeholder], [aria-label]';
        const walker = document.createTreeWalker(
            root,
            NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
            {
                acceptNode(node) {
                    if (node.nodeType === Node.ELEMENT_NODE) {
                        if (isExcluded(node)) return NodeFilter.FILTER_REJECT;
                        return NodeFilter.FILTER_ACCEPT;
                    }
                    return NodeFilter.FILTER_ACCEPT;
                }
            }
        );

        if (root.nodeType === Node.ELEMENT_NODE && root.matches(attributeSelector)) {
            scanAttributes(root);
        }

        // 大きなゲームDOMを一度に走査すると起動処理やパネル操作を長時間ブロックする。
        // 1回あたり最大200ノードに分割し、ブラウザへ描画・ゲーム処理の時間を返す。
        const processChunk = () => {
            if (!translationStartupReady || !translating) return;
            let processed = 0;
            let node;
            while (processed < 200 && (node = walker.nextNode())) {
                processed++;
                if (node.nodeType === Node.TEXT_NODE) {
                    scheduleText(node);
                    continue;
                }

                if (node.matches?.(attributeSelector)) scanAttributes(node);
                if (node.shadowRoot) scan(node.shadowRoot);
            }
            if (node) setTimeout(processChunk, 0);
        };
        processChunk();

        if (root.nodeType === Node.ELEMENT_NODE && root.shadowRoot) {
            scan(root.shadowRoot);
        }
    }

    function scanAttributes(el) {
        if (isExcluded(el)) return;

        for (const attr of [
            'title',
            'placeholder',
            'aria-label'
        ]) {
            if (el.hasAttribute(attr)) {
                scheduleAttribute(el, attr);
            }
        }
    }

    // ========================================
    // 原文復元
    // ========================================

    function restoreAll() {
        for (const [node, record] of textRecords) {
            if (
                node.isConnected &&
                node.nodeValue === record.translated
            ) {
                node.nodeValue = record.original;
            }
            if (record.suffixElement?.isConnected) record.suffixElement.remove();
            if (record.translationElement?.isConnected) record.translationElement.remove();
            const parent = node.parentElement;
            if (parent?.hasAttribute('data-speakirpg-original-color')) {
                parent.style.color = parent.getAttribute('data-speakirpg-original-color') || '';
                parent.removeAttribute('data-speakirpg-original-color');
            }
        }

        // 原文復元時は本文単位の状態も破棄し、古い翻訳記録から再表示されないようにする。
        const clearedMessageStates = new Set();
        for (const [node] of textRecords) {
            const body = getChatBodyElement(node);
            const state = body ? getChatMessageTranslationState(body, false) : null;
            if (!state || clearedMessageStates.has(state)) continue;
            clearedMessageStates.add(state);
            state.records.clear();
            state.original.length = 0;
            state.translated.length = 0;
            state.showOriginal = false;
        }

        textRecords.clear();

        for (const [el, records] of attributeRecords) {
            if (!el.isConnected) continue;

            for (const [attr, record] of records) {
                if (
                    el.getAttribute(attr) === record.translated
                ) {
                    el.setAttribute(attr, record.original);
                }
            }
        }

        attributeRecords.clear();

        translatedCount = 0;

        updatePanel();
    }

    // ========================================
    // パネル作成
    // ========================================

    const panel = document.createElement('div');

    panel.id = 'speakirpg-translator';

    panel.style.cssText = `
        position:fixed;
        top:70px;
        right:225px;
        z-index:2147483647;
        width:255px;
        height:auto;
        min-width:220px;
        min-height:180px;
        max-width:calc(100vw - 12px);
        max-height:calc(100vh - 12px);
        resize:both;
        overflow:auto;
        overscroll-behavior:contain;
        padding:11px;
        box-sizing:border-box;
        background:rgba(15,20,30,.97);
        color:white;
        border:1px solid #46b6a5;
        border-radius:10px;
        font:13px/1.6 sans-serif;
        box-shadow:0 4px 18px rgba(0,0,0,.5);
    `;

    let panelPosition = (savedSettings.panelPosition &&
        Number.isFinite(savedSettings.panelPosition.left) && Number.isFinite(savedSettings.panelPosition.top))
        ? { left: Math.max(0, savedSettings.panelPosition.left), top: Math.max(0, savedSettings.panelPosition.top) }
        : null;
    if (panelPosition) {
        panel.style.left = `${panelPosition.left}px`;
        panel.style.top = `${panelPosition.top}px`;
        panel.style.right = 'auto';
    }
    let panelSize = (savedSettings.panelSize &&
        Number.isFinite(savedSettings.panelSize.width) && Number.isFinite(savedSettings.panelSize.height))
        ? { width: Math.max(220, savedSettings.panelSize.width), height: Math.max(180, savedSettings.panelSize.height) }
        : null;
    if (panelSize) {
        panel.style.width = `${Math.min(panelSize.width, window.innerWidth - 12)}px`;
        panel.style.height = `${Math.min(panelSize.height, window.innerHeight - 12)}px`;
    }
    let panelHidden = savedSettings.panelHidden === true;

    panel.innerHTML = `
        <div id="speakirpg-drag"
            style="
                display:flex;
                position:sticky;
                top:-11px;
                z-index:5;
                padding:5px 0 7px;
                background:rgba(15,20,30,.99);
                align-items:center;
                justify-content:space-between;
                gap:8px;
                font-weight:bold;
                cursor:move;
                margin-bottom:8px;
                user-select:none;
            ">
            <span>🌐 SpeakiRPG 日本語翻訳</span>
            <span id="speakirpg-panel-version" style="flex:none;font-size:11px;font-weight:600;color:#9ccfc7;">v${chrome.runtime.getManifest().version}</span>
        </div>

        <div id="speakirpg-status"
            style="
                white-space:pre-line;
                margin-bottom:9px;
                color:#d8eeee;
            ">
            翻訳準備中...
        </div>

        <section id="speakirpg-reward-monitor" style="margin:0 0 11px;padding:8px;border:1px solid #45615f;border-radius:7px;">
            <div style="font-weight:bold;margin-bottom:6px;color:#fff;">経験値・報酬モニター</div>
            <div id="speakirpg-reward-latest" style="font-size:11px;color:#d8eeee;white-space:pre-wrap;">報酬通知を待機中...</div>
            <div id="speakirpg-level-estimate" style="font-size:11px;color:#9ccfc7;margin-top:5px;">レベルアップ予測：経験値データ待ち</div>
        </section>

        <div id="speakirpg-game-settings" style="margin:0 0 11px;padding:8px;border:1px solid #45615f;border-radius:7px;">
            <div style="font-weight:bold;margin-bottom:6px;color:#fff;">ゲーム設定（チェック項目）</div>
            <div id="speakirpg-game-settings-list" style="display:flex;flex-direction:column;gap:6px;">
                <span data-game-settings-placeholder="true" style="font-size:11px;color:#b9d5d1;">ゲーム内の設定画面を開くと、設定項目がここに表示されます。</span>
            </div>
        </div>

        <section id="speakirpg-name-colors" style="margin:0 0 11px;padding:8px;border:1px solid #45615f;border-radius:7px;">
            <div style="font-weight:bold;margin-bottom:7px;color:#fff;">名前・翻訳・メンションの色</div>
            <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:7px;color:#d8eeee;">
                フレンド名
                <input id="speakirpg-friend-name-color" type="color" value="#ff9b35" style="width:42px;height:25px;padding:0;border:0;background:transparent;cursor:pointer;">
            </label>
            <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:7px;color:#d8eeee;">
                パーティーメンバー名
                <input id="speakirpg-party-name-color" type="color" value="#4da3ff" style="width:42px;height:25px;padding:0;border:0;background:transparent;cursor:pointer;">
            </label>
            <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:7px;color:#d8eeee;">
                翻訳テキスト
                <input id="speakirpg-suffix-color" type="color" value="${chatSuffixColor}" style="width:42px;height:25px;padding:0;border:0;background:transparent;cursor:pointer;">
            </label>
            <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;color:#d8eeee;">
                自分宛てメンション
                <input id="speakirpg-mention-color" type="color" value="${mentionHighlightColor}" style="width:42px;height:25px;padding:0;border:0;background:transparent;cursor:pointer;">
            </label>
        </section>

        <section id="speakirpg-translation-settings" style="margin:0 0 11px;padding:8px;border:1px solid #45615f;border-radius:7px;">
            <div style="font-weight:bold;margin-bottom:7px;color:#fff;">翻訳設定</div>
            <div style="display:flex;flex-direction:column;gap:9px;">
                <label style="display:flex;align-items:center;gap:7px;cursor:pointer;color:#fff;">
                    <input id="speakirpg-large-number-toggle" type="checkbox" style="accent-color:#46b6a5">
                    巨大数を日本語単位に変換する
                </label>
                <label style="display:flex;align-items:center;gap:7px;cursor:pointer;color:#fff;">
                    <input id="speakirpg-name-toggle" type="checkbox" style="accent-color:#46b6a5">
                    プレイヤー名も翻訳する
                </label>
                <label style="display:flex;align-items:center;gap:7px;cursor:pointer;color:#fff;">
                    <input id="speakirpg-original-under-translation-toggle" type="checkbox" style="accent-color:#46b6a5">
                    翻訳文の下に原文を表示する
                </label>
                <label style="display:flex;align-items:center;gap:7px;cursor:pointer;color:#fff;">
                    <input id="speakirpg-chat-timestamp-toggle" type="checkbox" style="accent-color:#46b6a5">
                    チャットに時刻を表示する
                </label>
            </div>
        </section>


        <div id="speakirpg-outgoing-settings" style="margin:8px 0 10px;padding:8px;border:1px solid #45615f;border-radius:7px;">
            <div style="font-weight:bold;margin-bottom:6px;color:#fff;">送信翻訳</div>
            <label style="display:flex;align-items:center;gap:7px;margin-bottom:7px;cursor:pointer;">
                <input id="speakirpg-outgoing-toggle" type="checkbox" style="accent-color:#46b6a5">
                送信メッセージを翻訳する
            </label>
            <div style="font-size:12px;margin-bottom:4px;color:#cde5e2;">送信先の言語</div>
            <select id="speakirpg-outgoing-language" style="width:100%;padding:5px;border-radius:5px;">
                <option value="en">英語</option>
                <option value="es">スペイン語</option>
                <option value="pt">ポルトガル語</option>
                <option value="ko">韓国語</option>
                <option value="zh-CN">中国語（簡体字）</option>
                <option value="zh-TW">中国語（繁体字）</option>
            </select>
            <div id="speakirpg-outgoing-status" style="font-size:11px;color:#b9d5d1;margin-top:5px;">送信翻訳はOFFです</div>
        </div>

        <div id="speakirpg-presets" style="margin:8px 0 10px;padding:8px;border:1px solid #45615f;border-radius:7px;">
            <div style="font-weight:bold;margin-bottom:6px;color:#fff;">定型文</div>
            <textarea id="speakirpg-preset-input" maxlength="20" rows="2" placeholder="定型文を入力（20文字以内）" style="width:100%;box-sizing:border-box;resize:vertical;padding:6px;border-radius:5px;font:12px sans-serif;"></textarea>
            <button id="speakirpg-preset-add" type="button" style="width:100%;margin-top:5px;">定型文を追加</button>
            <div id="speakirpg-preset-list" style="display:flex;flex-direction:column;gap:5px;margin-top:7px;"></div>
            <div id="speakirpg-preset-status" style="font-size:11px;color:#b9d5d1;margin-top:5px;" aria-live="polite"></div>
        </div>

        <div id="speakirpg-v190-tools" style="margin:8px 0 10px;padding:8px;border:1px solid #45615f;border-radius:7px;">
            <div style="font-weight:bold;margin-bottom:6px;color:#fff;">辞書・キーワード強調</div>
            <label style="display:block;font-size:11px;color:#d8eeee;margin-bottom:4px;">ゲーム専用辞書（1行に「原語 = 置換後」）</label>
            <textarea id="speakirpg-glossary-input" rows="4" placeholder="Mining = 採掘&#10;Guild = ギルド" style="width:100%;box-sizing:border-box;resize:vertical;padding:6px;border-radius:5px;font:11px/1.5 monospace;"></textarea>
            <label style="display:block;font-size:11px;color:#d8eeee;margin:7px 0 4px;">強調キーワード（1行に1語）</label>
            <textarea id="speakirpg-keywords-input" rows="3" placeholder="募集&#10;交換&#10;Help&#10;Party" style="width:100%;box-sizing:border-box;resize:vertical;padding:6px;border-radius:5px;font:11px/1.5 monospace;"></textarea>
            <button id="speakirpg-save-v190-tools" type="button" style="width:100%;margin-top:6px;">辞書・キーワードを保存</button>
            <div id="speakirpg-v190-tools-status" style="font-size:11px;color:#b9d5d1;margin-top:5px;" aria-live="polite"></div>
            <div style="font-size:10px;color:#b9d5d1;margin-top:4px;">辞書は翻訳前に用語を保護し、指定語へ置換します。キーワード強調はチャット本文のみ対象です。</div>
        </div>
        <div id="speakirpg-backup-tools" style="margin:8px 0 10px;padding:8px;border:1px solid #45615f;border-radius:7px;">
            <div style="font-weight:bold;margin-bottom:6px;color:#fff;">設定バックアップ</div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px;">
                <button id="speakirpg-export-settings" type="button">バックアップ保存</button>
                <button id="speakirpg-import-settings" type="button">バックアップ復元</button>
            </div>
            <input id="speakirpg-import-file" type="file" accept="application/json,.json" hidden>
            <div id="speakirpg-backup-status" style="font-size:11px;color:#b9d5d1;margin-top:5px;" aria-live="polite"></div>
            <div style="font-size:10px;color:#b9d5d1;margin-top:4px;">定型文・翻訳パネル設定・辞書・キーワード・拡張機能設定をJSON形式で保存します。</div>
        </div>

        <div style="
            display:grid;
            grid-template-columns:1fr 1fr;
            gap:5px;
        ">
            <button id="speakirpg-fall-emote" type="button" title="ゲーム内の既存エモート「倒れる」を実行します" style="display:none;">倒れる</button>
            <button id="speakirpg-dance-emote" type="button" title="ゲーム内の既存エモート「ダンス」を実行します" style="display:none;">ダンス</button>
            <button id="speakirpg-toggle">停止</button>
            <button id="speakirpg-rescan">再翻訳</button>
            <button id="speakirpg-restore">原文復元</button>
            <button id="speakirpg-hide">非表示</button>
        </div>
    `;

    document.body.appendChild(panel);

    // 各セクションを個別に折りたたむ（全体一括ではない）。状態はこのページ内で保持。
    const collapsibleSections = [
        ['speakirpg-reward-monitor', '経験値・報酬モニター'],
        ['speakirpg-game-settings', 'ゲーム設定（チェック項目）'],
        ['speakirpg-name-colors', '名前・翻訳・メンションの色'],
        ['speakirpg-translation-settings', '翻訳設定'],
        ['speakirpg-outgoing-settings', '送信翻訳'],
        ['speakirpg-presets', '定型文'],
        ['speakirpg-v190-tools', '辞書・キーワード強調'],
        ['speakirpg-backup-tools', '設定バックアップ']
    ];
    const addSectionCollapse = (section, title, body) => {
        if (!section || section.dataset.collapseReady === 'true') return;
        section.dataset.collapseReady = 'true';
        const header = section.querySelector(':scope > div:first-child');
        if (!header) return;
        header.textContent = title;
        header.style.cssText += ';display:flex;align-items:center;justify-content:space-between;gap:8px;';
        const pinButton = document.createElement('button');
        pinButton.type = 'button'; pinButton.textContent = '📌';
        pinButton.title = 'この項目を画面に固定';
        pinButton.setAttribute('aria-pressed', 'false');
        pinButton.style.cssText = 'flex:none;width:25px;height:21px;padding:0;border:1px solid #78918e;border-radius:4px;background:#263b3a;color:#fff;cursor:pointer;line-height:1;';
        header.appendChild(pinButton);
        const button = document.createElement('button');
        button.type = 'button'; button.textContent = '−';
        button.title = 'この項目だけ折りたたむ';
        button.setAttribute('aria-expanded', 'true');
        button.style.cssText = 'flex:none;width:23px;height:21px;padding:0;border:1px solid #78918e;border-radius:4px;background:#263b3a;color:#fff;cursor:pointer;font-weight:bold;line-height:1;';
        header.appendChild(button);
        const content = document.createElement('div');
        content.dataset.collapseContent = 'true';
        while (header.nextSibling) content.appendChild(header.nextSibling);
        section.appendChild(content);
        button.addEventListener('click', event => {
            event.stopPropagation();
            const collapsed = content.hidden;
            content.hidden = !collapsed;
            button.textContent = collapsed ? '−' : '+';
            button.setAttribute('aria-expanded', collapsed ? 'true' : 'false');
        });
    };
    for (const [id, title] of collapsibleSections) addSectionCollapse(panel.querySelector('#' + id), title);

    // ピン留め項目は独立した小窓として右下に配置。3段を上限にし、4個目から左列へ送る。
    // 各小窓は右下のリサイズハンドルで個別にサイズ変更できる。
    const pinnedLayer = document.createElement('div');
    pinnedLayer.id = 'speakirpg-pinned-layer';
    pinnedLayer.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483000;display:none;grid-auto-flow:column;grid-template-rows:repeat(3,max-content);grid-auto-columns:max-content;align-content:end;gap:7px;width:max-content;max-width:calc(100vw - 24px);max-height:calc(100vh - 36px);overflow:auto;direction:rtl;pointer-events:none;';
    (document.body || document.documentElement).appendChild(pinnedLayer);
    // ゲーム下部ドックが表示されている時だけ、その上端より少し上へピン留めを配置。
    // 3段分の高さを確保し、縦に4つ以上積み上がらないようにする。
    const updatePinnedLayerOffset = () => {
        const dock = document.querySelector('.sr-dock');
        let bottom = 12;
        if (dock) {
            const rect = dock.getBoundingClientRect();
            const style = getComputedStyle(dock);
            if (style.display !== 'none' && style.visibility !== 'hidden' && rect.height > 0 && rect.bottom >= window.innerHeight - 80) {
                bottom = Math.max(12, Math.ceil(window.innerHeight - rect.top + 8));
            }
        }
        const availableHeight = Math.max(240, window.innerHeight - bottom - 24);
        const cardMaxHeight = Math.max(120, Math.floor((availableHeight - 14) / 3));
        const bottomValue = bottom + 'px';
        const availableValue = availableHeight + 'px';
        if (pinnedLayer.style.bottom !== bottomValue) pinnedLayer.style.bottom = bottomValue;
        if (pinnedLayer.style.maxHeight !== availableValue) pinnedLayer.style.maxHeight = availableValue;
        if (pinnedLayer.style.gridTemplateRows !== 'repeat(3, max-content)') pinnedLayer.style.gridTemplateRows = 'repeat(3, max-content)';
        pinnedLayer.dataset.cardMaxHeight = String(cardMaxHeight);
        pinnedLayer.querySelectorAll(':scope > *').forEach(card => {
            const maxValue = availableHeight + 'px';
            if (card.style.maxHeight !== maxValue) card.style.maxHeight = maxValue;
        });
    };
    updatePinnedLayerOffset();
    window.addEventListener('resize', updatePinnedLayerOffset, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
        const dockResizeObserver = new ResizeObserver(updatePinnedLayerOffset);
        const currentDock = document.querySelector('.sr-dock');
        if (currentDock) dockResizeObserver.observe(currentDock);
        const dockFinder = new MutationObserver(() => {
            const dock = document.querySelector('.sr-dock');
            if (dock && dock !== currentDock) dockResizeObserver.observe(dock);
            updatePinnedLayerOffset();
        });
        dockFinder.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
    }
    const pinnedSectionState = new Set();
    const pinPlaceholders = new Map();
    const pinnedSizeState = {};
    const pinnedSizeSaveTimers = new Map();
    const savePinnedSectionSize = section => {
        if (!section?.id || !pinnedSectionState.has(section.id)) return;
        const rect = section.getBoundingClientRect();
        const width = Math.round(rect.width);
        const height = Math.round(rect.height);
        if (width < 100 || height < 100) return;
        pinnedSizeState[section.id] = { width, height };
        const oldTimer = pinnedSizeSaveTimers.get(section.id);
        if (oldTimer) clearTimeout(oldTimer);
        const timer = setTimeout(() => {
            try { chrome.storage.local.set({ speakirpgPinnedSectionSizes: pinnedSizeState }); } catch (_) {}
            pinnedSizeSaveTimers.delete(section.id);
        }, 250);
        pinnedSizeSaveTimers.set(section.id, timer);
    };
    const pinnedSizeObserver = typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(entries => entries.forEach(entry => savePinnedSectionSize(entry.target)))
        : null;
    const setSectionPinned = (section, pinned) => {
        if (!section) return;
        const id = section.id;
        const header = section.querySelector(':scope > div:first-child');
        const pinButton = header?.querySelector('button[aria-pressed]');
        if (pinned) {
            if (!pinPlaceholders.has(id)) {
                const placeholder = document.createComment('speakirpg-pinned-' + id);
                section.parentNode?.insertBefore(placeholder, section);
                pinPlaceholders.set(id, placeholder);
            }
            pinnedSectionState.add(id);
            section.style.pointerEvents = 'auto';
            section.style.direction = 'ltr';
            section.style.boxSizing = 'border-box';
            const savedSize = pinnedSizeState[id];
            const initialCardHeight = Number(pinnedLayer.dataset.cardMaxHeight) || Math.max(160, Math.floor((window.innerHeight - 38) / 3));
            const availableCardHeight = Math.max(initialCardHeight, window.innerHeight - (parseFloat(pinnedLayer.style.bottom) || 12) - 24);
            section.style.width = Math.min(savedSize?.width || 340, window.innerWidth - 24) + 'px';
            section.style.minWidth = '240px';
            section.style.maxWidth = 'min(600px, calc(100vw - 24px))';
            section.style.height = Math.min(savedSize?.height || initialCardHeight, availableCardHeight) + 'px';
            section.style.minHeight = '120px';
            section.style.maxHeight = availableCardHeight + 'px';
            section.style.resize = 'both';
            section.style.overflow = 'auto';
            section.style.background = 'rgba(15,20,30,.97)';
            section.style.boxShadow = '0 4px 18px rgba(0,0,0,.35)';
            pinnedLayer.appendChild(section);
            try { pinnedSizeObserver?.observe(section); } catch (_) {}
        } else {
            try { pinnedSizeObserver?.unobserve(section); } catch (_) {}
            savePinnedSectionSize(section);
            pinnedSectionState.delete(id);
            const placeholder = pinPlaceholders.get(id);
            if (placeholder?.parentNode) placeholder.parentNode.insertBefore(section, placeholder);
            placeholder?.remove();
            pinPlaceholders.delete(id);
            for (const property of ['pointer-events', 'direction', 'box-sizing', 'width', 'min-width', 'max-width', 'height', 'min-height', 'max-height', 'resize', 'overflow', 'background', 'box-shadow']) {
                section.style.removeProperty(property);
            }
        }
        if (pinButton) {
            pinButton.setAttribute('aria-pressed', pinned ? 'true' : 'false');
            pinButton.textContent = pinned ? '📍' : '📌';
            pinButton.title = pinned ? 'ピン留めを解除' : 'この項目を画面に固定';
        }
        pinnedLayer.style.display = pinnedSectionState.size ? 'flex' : 'none';
        try { chrome.storage.local.set({ speakirpgPinnedSections: [...pinnedSectionState] }); } catch (_) {}
    };
    for (const [id] of collapsibleSections) {
        const section = panel.querySelector('#' + id);
        const pinButton = section?.querySelector(':scope > div:first-child button[aria-pressed]');
        pinButton?.addEventListener('click', event => {
            event.stopPropagation();
            setSectionPinned(section, !pinnedSectionState.has(id));
        });
    }
    try {
        chrome.storage.local.get({ speakirpgPinnedSections: [], speakirpgPinnedSectionSizes: {} }, result => {
            Object.assign(pinnedSizeState, result.speakirpgPinnedSectionSizes && typeof result.speakirpgPinnedSectionSizes === 'object' ? result.speakirpgPinnedSectionSizes : {});
            const ids = Array.isArray(result.speakirpgPinnedSections) ? result.speakirpgPinnedSections : [];
            for (const id of ids) {
                if (!collapsibleSections.some(([known]) => known === id)) continue;
                const section = panel.querySelector('#' + id);
                if (section) {
                    // 読み込み時は保存状態を復元し、不要な再保存は問題ない同値更新に留める。
                    setSectionPinned(section, true);
                }
            }
        });
    } catch (_) {}


    // 報酬通知・現在XP・レベルアップ予測を監視する。
    const rewardLatest = panel.querySelector('#speakirpg-reward-latest');
    const levelEstimate = panel.querySelector('#speakirpg-level-estimate');

    let xpSamples = [];
    let totalXpObserved = 0;
    let lastRewardText = '';
    let currentExp = null;
    let requiredExp = null;

    const parseNumber = value => Number(String(value || '').replace(/[,，\s]/g, '')) || 0;

    // 数値省略表示（2,272K / 8,965K）も読めるようにする。
    // K/M/B は表示用の概数なので、正確な値がtitleにある場合は必ずtitleを優先する。
    const parseExpValue = value => {
        const match = String(value || '').trim().match(/^([\d,，]+(?:\.\d+)?)\s*([KMB])?$/i);
        if (!match) return null;
        const number = Number(match[1].replace(/[,，]/g, ''));
        if (!Number.isFinite(number)) return null;
        const unit = (match[2] || '').toUpperCase();
        return Math.round(number * (unit === 'K' ? 1e3 : unit === 'M' ? 1e6 : unit === 'B' ? 1e9 : 1));
    };

    // プレイヤーカードの経験値を取得。title属性は省略前の正確な値を保持しているため最優先。
    const readCurrentExp = () => {
        const cards = [...document.querySelectorAll('.sr-player-card')];
        const card = cards.find(el => el.closest('.sr-dock__left'))
            || cards.find(el => el.querySelector('.sr-player-card__exp-track[title]'))
            || cards[0];
        const track = card?.querySelector('.sr-player-card__exp-track');
        if (!track) return false;

        const exactSource = (track.getAttribute('title') || '').trim();
        const exactMatch = exactSource.match(/([\d,，]+)\s*\/\s*([\d,，]+)/);
        if (exactMatch) {
            currentExp = parseNumber(exactMatch[1]);
            requiredExp = parseNumber(exactMatch[2]);
            return true;
        }

        // titleがない場合のみ、画面上の表示（例: 2,272K / 8,965K）をフォールバック利用。
        const line = track.querySelector('.sr-player-card__exp-value__line');
        const source = (line?.textContent || '').trim();
        const match = source.match(/([\d,，]+(?:\.\d+)?\s*[KMB]?)\s*\/\s*([\d,，]+(?:\.\d+)?\s*[KMB]?)/i);
        if (!match) return false;
        const current = parseExpValue(match[1]);
        const required = parseExpValue(match[2]);
        if (current === null || required === null) return false;
        currentExp = current;
        requiredExp = required;
        return true;
    };

    const estimateLevel = () => {
        readCurrentExp();
        const now = Date.now();
        xpSamples = xpSamples.filter(x => now - x.time <= 15 * 60 * 1000);
        const gain = xpSamples.reduce((sum, x) => sum + x.amount, 0);
        const spanMinutes = xpSamples.length > 1
            ? Math.max(0.1, (xpSamples[xpSamples.length - 1].time - xpSamples[0].time) / 60000)
            : 0;
        const rate = spanMinutes > 0 ? gain / spanMinutes : 0;
        const remaining = currentExp !== null && requiredExp !== null
            ? Math.max(0, requiredExp - currentExp) : null;

        const currentText = currentExp !== null
            ? `現在経験値：${currentExp.toLocaleString()} / ${requiredExp.toLocaleString()} XP`
            : '現在経験値：プレイヤーカードから取得できません';
        if (!rate) {
            levelEstimate.textContent = `${currentText}\n経験値速度：計測中（報酬を複数回取得してください）`;
        } else if (remaining === null) {
            levelEstimate.textContent = `${currentText}\n経験値速度：約 ${rate.toFixed(1)} XP/分\n残り時間：必要経験値を取得できないため算出不可`;
        } else {
            levelEstimate.textContent = `${currentText}\n経験値速度：約 ${rate.toFixed(1)} XP/分\n次レベルまで約 ${Math.ceil(remaining / rate)} 分（残り ${remaining.toLocaleString()} XP）`;
        }
    };

    const parseReward = text => {
        const xpMatch = text.match(/(?:\+\s*)?([\d,.]+)\s*(?:EXP|XP|経験値)/i)
            || text.match(/(?:経験値|EXP|XP)\s*[:：+]?\s*([\d,.]+)/i);
        const moneyMatch = text.match(/(?:\+\s*)?([\d,.]+)\s*(?:Gold|GOLD|コイン|ゴールド|\$)/i)
            || text.match(/(?:Gold|コイン|ゴールド)\s*[:：+]?\s*([\d,.]+)/i);
        return { xp: parseNumber(xpMatch?.[1]), money: parseNumber(moneyMatch?.[1]) };
    };

    const processRewardText = text => {
        text = String(text || '').replace(/\s+/g, ' ').trim();
        if (!text || text === lastRewardText) return;
        lastRewardText = text;
        const reward = parseReward(text);
        if (reward.xp > 0) {
            totalXpObserved += reward.xp;
            xpSamples.push({ time: Date.now(), amount: reward.xp });
        }
        rewardLatest.textContent =
            `${text.slice(0, 240)}\n今回：経験値 +${reward.xp.toLocaleString()} / お金 +${reward.money.toLocaleString()}\n累計獲得経験値：${totalXpObserved.toLocaleString()}`;
        estimateLevel();
    };

    const attachRewardObserver = root => {
        if (!root || root.dataset.speakirpgRewardObserved === 'true') return;
        root.dataset.speakirpgRewardObserved = 'true';
        const read = () => {
            // トースト単位で読むことで、スタック全体の連結テキストによる重複を抑制。
            const toastNodes = [...root.children];
            if (toastNodes.length) {
                for (const node of toastNodes) processRewardText(node.innerText || node.textContent);
            } else {
                processRewardText(root.innerText || root.textContent);
            }
        };
        new MutationObserver(read).observe(root, {
            childList: true, subtree: true, characterData: true, attributes: true
        });
        read();
    };

    const rewardRoot = document.querySelector('.sr-reward-toast-stack');
    if (rewardRoot) attachRewardObserver(rewardRoot);
    else {
        const rewardWatcher = new MutationObserver(() => {
            const root = document.querySelector('.sr-reward-toast-stack');
            if (root) { attachRewardObserver(root); rewardWatcher.disconnect(); }
        });
        rewardWatcher.observe(document.documentElement, { childList: true, subtree: true });
    }

    // 経験値バーは通知がない間も更新されるため、カード部分のDOM変化を監視。
    const expObserver = new MutationObserver(() => estimateLevel());
    const observeExpCard = () => {
        const card = document.querySelector('.sr-player-card');
        if (card && card.dataset.speakirpgExpObserved !== 'true') {
            card.dataset.speakirpgExpObserved = 'true';
            expObserver.observe(card, { childList: true, subtree: true, characterData: true, attributes: true });
            estimateLevel();
        }
    };
    observeExpCard();
    const cardWatcher = new MutationObserver(observeExpCard);
    cardWatcher.observe(document.documentElement, { childList: true, subtree: true });
    estimateLevel();

    // .sr-click-ripple-layer 内に生成される .sr-click-ripple の left/top(px) を取得。
    const formatRipple = ripple => {
        const style = ripple.getAttribute('style') || '';
        const left = style.match(/(?:^|;)\s*left\s*:\s*(-?[\d.]+)\s*px/i)
            || (ripple.style.left ? [null, parseFloat(ripple.style.left)] : null);
        const top = style.match(/(?:^|;)\s*top\s*:\s*(-?[\d.]+)\s*px/i)
            || (ripple.style.top ? [null, parseFloat(ripple.style.top)] : null);
        const x = left ? Number(left[1]) : null;
        const y = top ? Number(top[1]) : null;
        return { x, y, style, className: typeof ripple.className === 'string' ? ripple.className : '' };
    };
    let rippleHistory = [];
    const recordRipple = node => {
        if (!(node instanceof Element)) return;
        const ripples = [];
        if (node.matches('.sr-click-ripple')) ripples.push(node);
        ripples.push(...node.querySelectorAll('.sr-click-ripple'));
        for (const ripple of ripples) {
            const info = formatRipple(ripple);
            const label = info.x !== null && info.y !== null
                ? `クリック位置：X=${info.x}px / Y=${info.y}px`
                : `クリック波紋：位置を解析できません（style="${info.style}"）`;
            rippleHistory.unshift(label);
            rippleHistory = rippleHistory.slice(0, 12);
        }
        if (rippleHistory.length) {
            try { chrome.storage?.local?.set({ speakirpgClickHistory: rippleHistory.slice() }); } catch (_) {}
        }
    };
    const attachRippleObserver = root => {
        if (!root || root.dataset.speakirpgRippleObserved === 'true') return;
        root.dataset.speakirpgRippleObserved = 'true';
        new MutationObserver(records => {
            for (const record of records) {
                for (const node of record.addedNodes) recordRipple(node);
                // left/top が後からstyle属性に設定されるケースにも対応。
                if (record.type === 'attributes' && record.target.matches?.('.sr-click-ripple')) {
                    recordRipple(record.target);
                }
            }
        }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
        root.querySelectorAll('.sr-click-ripple').forEach(recordRipple);
    };
    const rippleLayer = document.querySelector('.sr-click-ripple-layer');
    if (rippleLayer) attachRippleObserver(rippleLayer);
    else {
        const rippleWatcher = new MutationObserver(() => {
            const root = document.querySelector('.sr-click-ripple-layer');
            if (root) { attachRippleObserver(root); rippleWatcher.disconnect(); }
        });
        rippleWatcher.observe(document.documentElement, { childList: true, subtree: true });
    }

    // ゲーム内「設定」画面のチェック項目をポップアップに複製する。
    // Shadow DOM全体を毎回走査せず、通常DOMの設定パネルだけを対象にする。
    const gameSettingsList = panel.querySelector('#speakirpg-game-settings-list');
    const gameSettingsMirrorByInput = new WeakMap();
    let gameSettingsSyncing = false;

    function syncGameSettingsCheckboxes() {
        if (!gameSettingsList || gameSettingsSyncing) return;
        gameSettingsSyncing = true;
        try {
            const originals = [...document.querySelectorAll(
                '.sr-settings__page label.sr-panel__row--check input[type="checkbox"]'
            )].filter(input => !panel.contains(input));
            const live = new Set(originals);

            for (const mirror of [...gameSettingsList.querySelectorAll('input[data-game-setting-mirror="true"]')]) {
                const original = mirror.__gameSettingOriginal;
                if (!original || !original.isConnected || !live.has(original)) mirror.closest('label')?.remove();
            }

            for (const original of originals) {
                let mirror = gameSettingsMirrorByInput.get(original);
                if (!mirror || !mirror.isConnected) {
                    const sourceLabel = original.closest('label');
                    const labelText = (sourceLabel?.querySelector('span')?.textContent || sourceLabel?.textContent || '').trim();
                    if (!labelText) continue;
                    const label = document.createElement('label');
                    label.style.cssText = 'display:flex;align-items:center;gap:7px;color:#fff;cursor:pointer;font-size:12px;line-height:1.45;';
                    mirror = document.createElement('input');
                    mirror.type = 'checkbox';
                    mirror.dataset.gameSettingMirror = 'true';
                    mirror.style.cssText = 'accent-color:#46b6a5;flex:none;';
                    mirror.__gameSettingOriginal = original;
                    const text = document.createElement('span');
                    text.textContent = labelText;
                    label.append(mirror, text);
                    gameSettingsList.appendChild(label);
                    gameSettingsMirrorByInput.set(original, mirror);
                    mirror.addEventListener('change', () => {
                        if (gameSettingsSyncing) return;
                        const target = mirror.__gameSettingOriginal;
                        if (!target?.isConnected || target.disabled) return;
                        // 元のcheckboxをクリックし、ゲーム本体のイベント/保存処理を実行する。
                        target.click();
                        syncGameSettingsCheckboxes();
                    });
                }
                mirror.checked = original.checked;
                mirror.disabled = original.disabled;
            }

            // ゲーム側の見出し（.sr-panel__section-title）配下に属する項目は
            // ひとまとまりのグループとして扱い、単独項目より下へ並べる。
            const belongsToSectionGroup = input => {
                const page = input.closest('.sr-settings__page');
                let cursor = input.closest('label');
                while (cursor && cursor !== page) {
                    let previous = cursor.previousElementSibling;
                    while (previous) {
                        if (previous.matches?.('.sr-panel__section-title')) return true;
                        previous = previous.previousElementSibling;
                    }
                    cursor = cursor.parentElement;
                }
                return !!input.closest('.sr-settings__group, fieldset, [data-settings-group]');
            };
            const checkboxMirrorLabels = [...gameSettingsList.querySelectorAll('label')]
                .filter(label => label.querySelector('input[data-game-setting-mirror="true"]'));
            checkboxMirrorLabels.sort((a, b) => {
                const aGrouped = a.querySelector('input')?.__gameSettingOriginal
                    ? belongsToSectionGroup(a.querySelector('input').__gameSettingOriginal) : false;
                const bGrouped = b.querySelector('input')?.__gameSettingOriginal
                    ? belongsToSectionGroup(b.querySelector('input').__gameSettingOriginal) : false;
                return Number(aGrouped) - Number(bGrouped);
            });
            checkboxMirrorLabels.forEach(label => gameSettingsList.appendChild(label));

            // 音量などのrangeスライダーも翻訳パネルにミラー表示する。
            const rangeInputs = [...document.querySelectorAll('.sr-settings__page input[type="range"]')].filter(input => !panel.contains(input));
            const liveRanges = new Set(rangeInputs);
            for (const mirror of [...gameSettingsList.querySelectorAll('input[data-game-range-mirror="true"]')]) {
                const original = mirror.__gameSettingOriginal;
                if (!original || !original.isConnected || !liveRanges.has(original)) mirror.closest('[data-game-range-row]')?.remove();
            }
            for (const original of rangeInputs) {
                let mirror = original.__speakirpgRangeMirror;
                if (!mirror || !mirror.isConnected) {
                    // ゲームの音量スライダーはlabel要素ではなく、
                    // .sr-panel__row内の .sr-panel__row-label と兄弟要素として配置される。
                    const sourceRow = original.closest('.sr-panel__row');
                    const sourceLabel = original.closest('label');
                    const labelText = (
                        sourceRow?.querySelector('.sr-panel__row-label')?.textContent ||
                        sourceLabel?.querySelector('span')?.textContent ||
                        sourceLabel?.textContent ||
                        original.getAttribute('aria-label') ||
                        original.getAttribute('name') ||
                        '設定'
                    ).trim();
                    const row = document.createElement('label');
                    row.dataset.gameRangeRow = 'true';
                    row.style.cssText = 'display:flex;flex-direction:column;gap:3px;color:#fff;font-size:12px;';
                    const title = document.createElement('span'); title.textContent = labelText;
                    const controls = document.createElement('span'); controls.style.cssText = 'display:flex;align-items:center;gap:7px;';
                    mirror = document.createElement('input'); mirror.type = 'range'; mirror.dataset.gameRangeMirror = 'true';
                    mirror.min = original.min; mirror.max = original.max; mirror.step = original.step || '1';
                    mirror.style.cssText = 'flex:1;min-width:0;accent-color:#46b6a5;';
                    const value = document.createElement('output'); value.style.cssText = 'min-width:34px;text-align:right;color:#b9d5d1;';
                    mirror.__gameSettingOriginal = original; mirror.__gameSettingValue = value;
                    controls.append(mirror, value); row.append(title, controls); gameSettingsList.appendChild(row);
                    original.__speakirpgRangeMirror = mirror;
                    const getRangeLabel = target => (
                        target.closest('.sr-panel__row')?.querySelector('.sr-panel__row-label')?.textContent ||
                        target.closest('label')?.textContent ||
                        target.getAttribute('aria-label') ||
                        target.getAttribute('name') ||
                        ''
                    ).trim();
                    const rangeLabel = getRangeLabel(original);
                    const volumeKey = /BGM/i.test(rangeLabel) ? 'speakirpgBgmVolume'
                        : /効果音|SE|sound effect/i.test(rangeLabel) ? 'speakirpgSfxVolume'
                        : (/音量|volume/i.test(rangeLabel) ? 'speakirpgGameVolume' : null);
                    if (volumeKey && !original.dataset.speakirpgVolumeSync) {
                        original.dataset.speakirpgVolumeSync = 'true';
                        const updateGameVolumeNumber = () => {
                            // 添付HTMLではrangeの直後のspanが現在値表示。
                            const numberNode = original.nextElementSibling;
                            if (numberNode && numberNode.tagName === 'SPAN') numberNode.textContent = original.value;
                        };
                        const saveVolume = () => {
                            updateGameVolumeNumber();
                            const numeric = Number(original.value);
                            const min = Number(original.min || 0), max = Number(original.max || 100);
                            if (Number.isFinite(numeric) && Number.isFinite(min) && Number.isFinite(max) && max > min) {
                                const percent = Math.round((numeric - min) / (max - min) * 100);
                                const key = volumeKey === 'speakirpgGameVolume'
                                    ? (/BGM|background music/i.test(rangeLabel) ? 'speakirpgBgmVolume' : /効果音|SE|sound effect/i.test(rangeLabel) ? 'speakirpgSfxVolume' : 'speakirpgGameVolume')
                                    : volumeKey;
                                chrome.storage.local.set({ [key]: percent });
                            }
                        };
                        // input中はゲーム本体の音量だけを更新する。storageへの保存は
                        // ドラッグ終了時(change)に限定し、連続したstorage往復で音が揺れるのを防ぐ。
                        original.addEventListener('change', () => {
                            if (original.dataset.speakirpgApplyingStoredVolume === 'true') return;
                            saveVolume();
                        });
                        const syncMirror = () => {
                            const currentMirror = original.__speakirpgRangeMirror;
                            updateGameVolumeNumber();
                            if (currentMirror?.isConnected) {
                                currentMirror.value = original.value;
                                if (currentMirror.__gameSettingValue) currentMirror.__gameSettingValue.textContent = original.value;
                            }
                        };
                        original.addEventListener('input', syncMirror);
                        original.addEventListener('change', syncMirror);
                        // ゲーム内設定を常に正とする。起動時にstorageの値をゲームへ書き戻すと、
                        // ゲーム側の初期値(例: 100%)を上書きしてしまうため復元処理は行わない。
                        // ゲーム内スライダーの変更値はchange時に保存し、翻訳ポップアップの
                        // ミラースライダー操作も同じchange経由で保存する。
                    }
                    const applyMirrorValue = eventType => {
                        const target = mirror.__gameSettingOriginal;
                        if (!target?.isConnected || target.disabled) return;
                        if (target.value !== mirror.value) {
                            target.value = mirror.value;
                            target.dispatchEvent(new Event(eventType, { bubbles: true }));
                        }
                        value.textContent = mirror.value;
                    };
                    // ドラッグ中はinputだけをゲームへ渡し、保存はchange(指を離した時)のみ。
                    mirror.addEventListener('input', () => applyMirrorValue('input'));
                    mirror.addEventListener('change', () => applyMirrorValue('change'));
                }
                mirror.min = original.min; mirror.max = original.max; mirror.step = original.step || '1';
                mirror.value = original.value; mirror.disabled = original.disabled;
                if (mirror.__gameSettingValue) mirror.__gameSettingValue.textContent = original.value;
            }
            // 音量の保存値を起動時にゲーム側へ書き戻さない。
            // ゲーム内設定が常に優先され、翻訳ポップアップのミラー操作だけが
            // ゲームrangeを変更する。変更後の値は上のchangeハンドラーで保存される。
            const placeholder = gameSettingsList.querySelector('[data-game-settings-placeholder="true"]');
            if (originals.length || rangeInputs.length) placeholder?.remove();
            else if (!placeholder) {
                const note = document.createElement('span');
                note.dataset.gameSettingsPlaceholder = 'true';
                note.style.cssText = 'font-size:11px;color:#b9d5d1;';
                note.textContent = 'ゲーム内の設定画面を開くと、チェック項目がここに表示されます。';
                gameSettingsList.appendChild(note);
            }
        } finally {
            gameSettingsSyncing = false;
        }
    }

    // ゲーム側のチェック変更をポップアップへ反映。
    document.addEventListener('change', event => {
        const target = event.target;
        if (target instanceof HTMLInputElement && target.type === 'checkbox' && target.closest('.sr-settings__page')) {
            syncGameSettingsCheckboxes();
        }
    }, true);
    syncGameSettingsCheckboxes();

    // ========================================
    // 再表示ボタン
    // ========================================

    const showButton = document.createElement('button');

    showButton.id = 'speakirpg-translator-show';

    showButton.textContent = '🌐 翻訳';

    showButton.style.cssText = `
        position:fixed;
        top:50px;
        right:140px;
        z-index:2147483647;
        display:none;
        padding:9px 14px;
        border:1px solid #46b6a5;
        border-radius:8px;
        background:rgba(15,20,30,.97);
        color:white;
        font:13px sans-serif;
        cursor:pointer;
        box-shadow:0 3px 12px #0007;
    `;

    document.body.appendChild(showButton);

    // ゲーム本体はopen Shadow DOM内にHUDを置くため、documentだけでなく
    // 開いているShadowRootも再帰的に検索する。
    function deepQuerySelectorAll(selector, root = document) {
        const found = [];
        const visit = current => {
            if (!current) return;
            try { found.push(...current.querySelectorAll(selector)); } catch (_) {}
            let elements = [];
            try { elements = current.querySelectorAll('*'); } catch (_) {}
            for (const element of elements) {
                if (element.shadowRoot) visit(element.shadowRoot);
            }
        };
        visit(root);
        return [...new Set(found)];
    }

    function getMineHudElements() {
        return deepQuerySelectorAll('.mhud');
    }

    // チャット行に初回検出時刻を付与する。SPAで再描画されても同じ行には重複追加しない。
    function formatChatClock(date = new Date()) {
        return `[${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}]`;
    }
    function applyChatTimestamp(row) {
        if (!(row instanceof Element)) return;
        const sender = row.querySelector(CONFIG.chatSenderSelector);
        if (!sender) return;
        const existing = sender.querySelector('.speakirpg-chat-timestamp');
        if (!chatTimestampEnabled) {
            existing?.remove();
            return;
        }
        if (existing) return;
        const stamp = document.createElement('span');
        stamp.className = 'speakirpg-chat-timestamp';
        stamp.textContent = row.dataset.speakirpgChatTime || formatChatClock();
        row.dataset.speakirpgChatTime = stamp.textContent;
        sender.insertBefore(stamp, sender.firstChild);
    }
    function refreshChatTimestamps(root = document) {
        const rows = [];
        if (root instanceof Element && root.matches('.sr-chatbox__row')) rows.push(root);
        root.querySelectorAll?.('.sr-chatbox__row').forEach(row => rows.push(row));
        rows.forEach(applyChatTimestamp);
    }

    // GMDT/登録送信者の投稿は、本文DOMが差し替わっても行・名前・本文の強調を再適用。
    function refreshGmdtHighlights(root = document) {
        const rows = [];
        if (root instanceof Element && root.matches('.sr-chatbox__row')) rows.push(root);
        root.querySelectorAll?.('.sr-chatbox__row').forEach(row => rows.push(row));
        // root自体が送信者/本文の場合も所属行を更新する。
        const ownRow = root instanceof Element ? root.closest('.sr-chatbox__row') : null;
        if (ownRow && !rows.includes(ownRow)) rows.push(ownRow);
        rows.forEach(refreshGmdtRow);
    }

    function isInsideAnyPlayerMine() {
        // 自分/他人を問わず、ゲームHUDの鉱山表示（worldTag）で判定する。
        // チャット本文や通常ページの文章は判定対象に含めない。
        return getMineHudElements().some(hud => {
            const worldTag = hud.querySelector('.worldTag');
            const label = (worldTag?.innerText || worldTag?.textContent || '').trim();
            return /.+の鉱山/u.test(label);
        });
    }

    let mineToolbarResizeObserver = null;
    let mineToolbarMutationObserver = null;
    let observedMineRoots = new WeakSet();

    function updateShowButtonPosition() {
        const mineHuds = getMineHudElements();
        const activeHud = mineHuds.find(hud => {
            const tag = hud.querySelector('.worldTag');
            return !!tag && /.+の鉱山/u.test((tag.innerText || tag.textContent || '').trim());
        });
        if (activeHud) {
            const topBar = activeHud.querySelector('.topBar');
            const timer = topBar?.querySelector('.sessionTimer');
            if (timer && getComputedStyle(timer).display !== 'none') {
                const rect = timer.getBoundingClientRect();
                // 残り時間表示の直下に固定。右端を揃え、画面端からはみ出さないようにする。
                const buttonWidth = showButton.offsetWidth || 100;
                const left = Math.max(4, Math.min(window.innerWidth - buttonWidth - 4, rect.right - buttonWidth));
                const top = Math.max(4, Math.min(window.innerHeight - showButton.offsetHeight - 4, rect.bottom + 6));
                showButton.style.left = `${left}px`;
                showButton.style.top = `${top}px`;
                showButton.style.right = 'auto';
                showButton.dataset.minePosition = 'true';
                showButton.dataset.mineAnchor = 'timer';
                observeMineToolbar(activeHud, topBar, timer);
                return;
            }
            const toolbar = topBar?.querySelector('.topButtons');
            if (toolbar) {
                const rect = toolbar.getBoundingClientRect();
                const top = Math.max(4, Math.min(window.innerHeight - 44, rect.bottom + 8));
                showButton.style.top = `${top}px`;
                showButton.style.right = 'auto';
                showButton.style.left = `${Math.max(4, Math.min(window.innerWidth - showButton.offsetWidth - 4, rect.right))}px`;
                showButton.dataset.minePosition = 'true';
                showButton.dataset.mineAnchor = 'toolbar';
                observeMineToolbar(activeHud, topBar, timer || toolbar);
                return;
            }
        }

        showButton.dataset.minePosition = 'false';
        showButton.dataset.mineAnchor = '';
        showButton.style.left = 'auto';
        showButton.style.top = '70px';
        showButton.style.right = '225px';
    }

    function observeMineToolbar(hud, topBar, anchor) {
        if (typeof ResizeObserver !== 'undefined') {
            if (!mineToolbarResizeObserver) {
                mineToolbarResizeObserver = new ResizeObserver(() => {
                    if (panel.style.display === 'none') updateShowButtonPosition();
                });
            }
            try { if (topBar) mineToolbarResizeObserver.observe(topBar); } catch (_) {}
            try { if (anchor) mineToolbarResizeObserver.observe(anchor); } catch (_) {}
            try { mineToolbarResizeObserver.observe(hud); } catch (_) {}
        }
        const root = hud.getRootNode();
        if (root && root instanceof ShadowRoot && !observedMineRoots.has(root)) {
            observedMineRoots.add(root);
            mineToolbarMutationObserver = mineToolbarMutationObserver || new MutationObserver(() => {
                if (panel.style.display === 'none') updateShowButtonPosition();
            });
            mineToolbarMutationObserver.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
        }
    }

    function registerMineShadowRoots(root = document) {
        let hosts = [];
        try { hosts = root.querySelectorAll ? root.querySelectorAll('*') : []; } catch (_) {}
        for (const host of hosts) {
            if (!host.shadowRoot) continue;
            const hud = host.shadowRoot.querySelector('.mhud');
            const toolbar = hud?.querySelector('.topBar .topButtons');
            if (hud && toolbar) observeMineToolbar(hud, toolbar);
            // open ShadowRootがさらにネストされるケースも探索する。
            registerMineShadowRoots(host.shadowRoot);
        }
    }

    window.addEventListener('resize', () => {
        if (panel.style.display === 'none') updateShowButtonPosition();
    }, { passive: true });
    window.addEventListener('scroll', () => {
        if (panel.style.display === 'none' && showButton.dataset.minePosition === 'true') updateShowButtonPosition();
    }, true);

    function showTranslatorPanel() {
        panel.style.display = 'block';
        showButton.style.display = 'none';
        panelHidden = false;
        saveSettings();
    }

    function hideTranslatorPanel() {
        updateShowButtonPosition();
        panel.style.display = 'none';
        showButton.style.display = 'block';
        panelHidden = true;
        saveSettings();
    }

    showButton.addEventListener('click', showTranslatorPanel);

    // Nキーでコマンド入力モード。チャット欄への入力だけを許可し、
    // 終了時には押下状態が残らないようにゲーム側へキー解放を通知する。
    let commandInputMode = false;
    let commandModePermission = false;
    // ポップアップ側のGMDT送信者設定欄も、//NataVarと同じ権限状態に同期する。
    try { chrome.storage?.local?.set({ gmdtSettingsVisible: false }); } catch (_) {}
    let commandEnterPending = false;
    let commandModeIndicator = null;
    const gameKeysDown = new Map();
    const fallEmoteButton = panel.querySelector('#speakirpg-fall-emote');
    const danceEmoteButton = panel.querySelector('#speakirpg-dance-emote');

    function updateFallEmoteButtonVisibility() {
        if (!fallEmoteButton) return;
        // 既存のコマンド権限状態だけを表示条件に使用する。
        for (const button of [fallEmoteButton, danceEmoteButton]) {
            if (!button) continue;
            button.style.display = commandModePermission ? '' : 'none';
            button.setAttribute('aria-hidden', commandModePermission ? 'false' : 'true');
        }
    }

    let syntheticEmoteKeyHeld = false;
    function dispatchEmoteKey(type) {
        window.dispatchEvent(new KeyboardEvent(type, {key:'t',code:'KeyT',keyCode:84,which:84,bubbles:true,cancelable:true,composed:true}));
        syntheticEmoteKeyHeld = type === 'keydown';
    }

    async function triggerExistingEmote(emoteName) {
        if (!commandModePermission) { updateFallEmoteButtonVisibility(); return false; }
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        const visible = element => {
            if (!element?.isConnected) return false;
            const style = getComputedStyle(element), rect = element.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
        };
        try {
            // 鉱山のボタン型パレット。非表示ならゲーム本体の「エモート」切替ボタンで開く。
            const miningPalettes = deepQuerySelectorAll('.emotePalette');
            for (const palette of miningPalettes) {
                if (!visible(palette)) {
                    // 鉱山HUDのボタンは言語設定で表示名が変わるため、表示文字・title/aria-labelを併用。
                    const miningToggle = [...deepQuerySelectorAll('button, [role="button"]')].find(el => {
                        if (panel.contains(el) || !visible(el) || el.disabled) return false;
                        const label = [el.textContent, el.getAttribute('title'), el.getAttribute('aria-label')]
                            .filter(Boolean).join(' ').toLowerCase();
                        return label.includes('エモート') || label.includes('emote');
                    });
                    if (miningToggle) {
                        miningToggle.click();
                        for (let i = 0; i < 20 && !visible(palette); i++) await wait(50);
                    }
                }
                if (!visible(palette)) continue;
                const button = [...palette.querySelectorAll('button.emoteCell')].find(el =>
                    (el.querySelector('.emoteLabel')?.textContent || '').trim() === emoteName);
                if (button && !button.disabled && button.getAttribute('aria-disabled') !== 'true') {
                    // ゲーム本体のselect()がパレットを閉じてonSelectを呼ぶ。
                    button.click();
                    return true;
                }
            }

            // 通常マップ: ゲーム本体の入力状態にTキーを押下として渡す。
            // 本体は250ms長押し後にh.open()し、window.mousemoveを登録する。
            const radial = deepQuerySelectorAll('.sr-emote-radial')[0];
            if (!radial) throw new Error('normal map radial element not found');
            const label = [...radial.querySelectorAll('.sr-emote-radial__label')]
                .find(el => (el.textContent || '').trim() === emoteName);
            if (!label) throw new Error(`emote label not found: ${emoteName}`);
            const wedge = label.previousElementSibling;
            if (!wedge?.classList?.contains('sr-emote-radial__wedge') ||
                wedge.classList.contains('sr-emote-radial__wedge--reserved') ||
                wedge.getAttribute('aria-disabled') === 'true') throw new Error('invalid emote wedge');

            if (!syntheticEmoteKeyHeld) {
                dispatchEmoteKey('keydown');
                await wait(320); // ゲーム本体の250ms長押し判定を待つ
            }
            if (getComputedStyle(radial).display === 'none') {
                throw new Error('game did not open radial after emote keydown');
            }
            const rect = label.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            // Uqn内で登録されるwindow.mousemove -> jqn.updatePointer()を通す。
            window.dispatchEvent(new MouseEvent('mousemove', {
                bubbles: true, cancelable: true, view: window,
                clientX: x, clientY: y, screenX: x, screenY: y
            }));
            await wait(60);
            // overlayElに登録されたpointerdown(button=0) -> onLeftClick()を通す。
            radial.dispatchEvent(new PointerEvent('pointerdown', {
                bubbles: true, cancelable: true, composed: true,
                pointerId: 1, pointerType: 'mouse', isPrimary: true,
                button: 0, buttons: 1, clientX: x, clientY: y
            }));
            await wait(80);
            if (syntheticEmoteKeyHeld) dispatchEmoteKey('keyup');
            await wait(120);
            // ゲーム本体のonLeftClick()/close()に閉じる処理を任せる。
            // DOMのdisplayを直接変更するとゲーム内部状態と食い違うため変更しない。
            if (getComputedStyle(radial).display !== 'none') {
                console.warn('[SpeakiRPG Translator] game emote radial remained open after selection');
            }
            return true;
        } catch (error) {
            console.warn(`[SpeakiRPG Translator] ${emoteName} emote error`, error);
            showExtensionChatNotice(`「${emoteName}」エモートを実行できませんでした。ゲーム内の状態を確認してください`);
            return false;
        } finally {
            // 途中で失敗してもTキーの押下状態を残さない。
            if (syntheticEmoteKeyHeld) dispatchEmoteKey('keyup');
        }
    }


    for (const [button, name] of [[fallEmoteButton, '倒れる'], [danceEmoteButton, 'ダンス']]) {
        if (button) button.addEventListener('click', () => {
            if (!commandModePermission) { updateFallEmoteButtonVisibility(); return; }
            triggerExistingEmote(name);
        });
    }

    function setCommandModePermission(enabled, announce = false) {
        commandModePermission = !!enabled;
        try { chrome.storage?.local?.set({ gmdtSettingsVisible: commandModePermission }); } catch (_) {}
        updateFallEmoteButtonVisibility();
        if (!commandModePermission) {
            if (commandInputMode) setCommandInputMode(false);
            presetFixedCooldownSeconds = null;
            presetMaxLength = DEFAULT_PRESET_MAX_LENGTH;
            if (typeof refreshPresetLengthUI === 'function') refreshPresetLengthUI();
        }
        if (announce) showExtensionChatNotice(`コマンド入力モード権限を${commandModePermission ? '取得' : '剥奪'}しました`);
    }
    updateFallEmoteButtonVisibility();
    function isEditableTarget(target) {
        return target instanceof Element && !!target.closest(
            'input, textarea, select, [contenteditable="true"], [role="textbox"]'
        );
    }

    function isChatInputTarget(target) {
        return target instanceof Element && !!target.closest('.sr-chatbox__input');
    }

    function isChatInputEvent(event) {
        // Shadow DOMやゲーム側のイベント再配送でも実際の入力欄を判定できるよう、
        // retargetされたevent.targetだけでなくcomposedPathも確認する。
        if (isChatInputTarget(event.target)) return true;
        return typeof event.composedPath === 'function' &&
            event.composedPath().some(node => isChatInputTarget(node));
    }

    // 定型文では通常の文章に使わない制御文字・不可視文字・私用文字・
    // Arabic Presentation Forms（例: ﷽ U+FDFD）などを拒否する。
    function hasDisallowedPresetCharacters(value) {
        if (typeof value !== 'string') return true;
        const forbidden = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\uFB50-\uFDFF\uFE70-\uFEFF\uFFFD]/u;
        return forbidden.test(value);
    }

    function normalizePresetText(value) {
        return String(value ?? '').normalize('NFC').trim();
    }

    function dispatchGameKeyUp(key, code, originalTarget) {
        const keyCodeMap = {
            KeyW: 87, KeyA: 65, KeyS: 83, KeyD: 68,
            ArrowUp: 38, ArrowLeft: 37, ArrowDown: 40, ArrowRight: 39,
            Space: 32, ShiftLeft: 16, ShiftRight: 16,
            ControlLeft: 17, ControlRight: 17, AltLeft: 18, AltRight: 18
        };
        const keyCode = keyCodeMap[code] || (key === ' ' ? 32 : 0);
        const targets = [];
        if (originalTarget instanceof EventTarget && originalTarget.isConnected !== false) {
            targets.push(originalTarget);
        }
        // SpeakiRPG側がwindow/document/bodyのいずれにキー監視を置いていても
        // 押下状態を解除できるよう、ゲームの主要なイベント受け口すべてへkeyupを送る。
        targets.push(document, document.body, window);
        const sent = new Set();
        for (const target of targets) {
            if (!target || sent.has(target)) continue;
            sent.add(target);
            target.dispatchEvent(new KeyboardEvent('keyup', {
                key, code: code || key, keyCode, which: keyCode,
                bubbles: true, cancelable: true, composed: true
            }));
        }
    }

    function releaseGameKeys() {
        const releasedCodes = new Set();
        for (const { key, code, target } of gameKeysDown.values()) {
            dispatchGameKeyUp(key, code, target);
            releasedCodes.add(code || key);
        }
        // ゲーム側のkeydownを拡張機能の読み込み前に受けていた場合や、
        // フォーカス移動でkeydownを捕捉できなかった場合も移動入力を強制解除する。
        const movementKeys = [
            ['w', 'KeyW'], ['a', 'KeyA'], ['s', 'KeyS'], ['d', 'KeyD'],
            ['ArrowUp', 'ArrowUp'], ['ArrowLeft', 'ArrowLeft'],
            ['ArrowDown', 'ArrowDown'], ['ArrowRight', 'ArrowRight'],
            [' ', 'Space'], ['Shift', 'ShiftLeft']
        ];
        for (const [key, code] of movementKeys) {
            if (!releasedCodes.has(code)) dispatchGameKeyUp(key, code, null);
        }
        gameKeysDown.clear();
        // キャンバス等がフォーカスを保持している場合のキーリピートも止める。
        if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
        }
    }

    // コマンド入力モード中はチャット入力欄以外のマウス/タッチ/スクロール等を遮断。
    // window captureでゲーム側のdocumentハンドラより先に捕捉する。
    const commandModeBlockedEvents = [
        'click', 'auxclick', 'dblclick', 'contextmenu',
        'mousedown', 'mouseup', 'mousemove',
        'pointerdown', 'pointerup', 'pointermove', 'pointerover', 'pointerout',
        'touchstart', 'touchmove', 'touchend', 'touchcancel',
        'wheel', 'dragstart', 'drag', 'dragend', 'drop'
    ];
    for (const type of commandModeBlockedEvents) {
        window.addEventListener(type, event => {
            if (!commandInputMode || isChatInputEvent(event)) return;
            if (event.cancelable) event.preventDefault();
            event.stopImmediatePropagation();
        }, { capture: true, passive: false });
    }

    // チャット欄以外のキー操作は遮断。チャット欄の文字入力は標準動作を許可しつつ
    // ゲーム側のキー操作ハンドラへは伝播させない（Enterは送信、Escは終了用）。
    window.addEventListener('keydown', event => {
        if (!commandInputMode) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopImmediatePropagation();
            commandEnterPending = false;
            setCommandInputMode(false);
            return;
        }
        if (isChatInputEvent(event)) {
            if (event.key !== 'Enter') event.stopPropagation();
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);

    window.addEventListener('keyup', event => {
        if (!commandInputMode) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        if (isChatInputEvent(event) && event.key === 'Enter') return;
        if (isChatInputEvent(event)) {
            event.stopPropagation();
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);

    function bindCommandInput(input) {
        if (!input || input.dataset.speakirpgCommandBound === 'true') return;
        input.dataset.speakirpgCommandBound = 'true';
        // 通常の文字入力はゲーム側へ伝播させない。
        // Enterだけはサイト本来の送信処理・翻訳処理へ届くよう伝播を許可する。
        input.addEventListener('keydown', event => {
            if (!commandInputMode) return;
            if (event.key !== 'Enter') event.stopPropagation();
        });
        input.addEventListener('keyup', event => {
            if (!commandInputMode) return;
            if (event.key === 'Enter') {
                event.stopPropagation();
                setCommandInputMode(false);
                return;
            }
            event.stopPropagation();
        });
    }

    function bindCurrentChatInputs() {
        document.querySelectorAll('.sr-chatbox__input').forEach(bindCommandInput);
    }

    function setCommandInputMode(enabled) {
        if (commandInputMode === enabled) return;
        commandInputMode = enabled;
        if (enabled) {
            // Nを押す前から移動キー等が押されていた場合の stuck key を防止。
            releaseGameKeys();
            bindCurrentChatInputs();
            if (!commandModeIndicator) {
                commandModeIndicator = document.createElement('div');
                commandModeIndicator.id = 'speakirpg-command-mode-indicator';
                commandModeIndicator.textContent = '⌨ コマンド入力中 — Enterで終了 / Escでキャンセル';
                commandModeIndicator.style.cssText = [
                    'position:fixed', 'left:50%', 'top:12px', 'transform:translateX(-50%)',
                    'z-index:2147483647', 'padding:8px 14px', 'border:1px solid #f0b44d',
                    'border-radius:8px', 'background:rgba(25,22,15,.96)', 'color:#ffe0a3',
                    'font:13px sans-serif', 'pointer-events:none', 'box-shadow:0 3px 12px rgba(0,0,0,.35)'
                ].join(';');
                document.body.appendChild(commandModeIndicator);
            }
            commandModeIndicator.style.display = 'block';
            const chatInput = document.querySelector('.sr-chatbox__input');
            if (chatInput && typeof chatInput.focus === 'function') chatInput.focus();
        } else if (commandModeIndicator) {
            commandModeIndicator.style.display = 'none';
            // モード中のキー入力がゲーム側に押下状態として残らないようにする。
            releaseGameKeys();
        }
    }

    // チャット欄が後から生成・差し替えされても専用ハンドラを付与する。
    const commandInputObserver = new MutationObserver(bindCurrentChatInputs);
    commandInputObserver.observe(document.documentElement, { childList: true, subtree: true });
    bindCurrentChatInputs();

    document.addEventListener('keydown', event => {
        if (!commandInputMode) {
            if (event.key.toLowerCase() === 'n' && !event.repeat &&
                !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey &&
                !isEditableTarget(event.target)) {
                if (commandModePermission) setCommandInputMode(true);
                event.preventDefault();
                event.stopImmediatePropagation();
                return;
            }
            if (event.key && event.code) {
                gameKeysDown.set(event.code, {
                    key: event.key,
                    code: event.code,
                    target: event.target
                });
            }
            return;
        }

        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopImmediatePropagation();
            commandEnterPending = false;
            setCommandInputMode(false);
            return;
        }

        // Enterのkeydownを入力欄で受け取ったことを記録する。
        // keyup時にフォーカス先が変わっていても確実にモードを終了できる。
        if (event.key === 'Enter' && isChatInputEvent(event)) {
            commandEnterPending = true;
            return;
        }

        // チャット入力欄のイベントは入力欄自身のリスナーに処理させる。
        if (isChatInputEvent(event)) return;

        // それ以外の場所ではゲーム操作・ページショートカットを遮断。
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);

    document.addEventListener('keyup', event => {
        if (!commandInputMode) {
            gameKeysDown.delete(event.code || event.key);
            return;
        }
        // Enterのkeyupはdocumentのキャプチャ段階で処理する。
        // ページ側が入力欄のイベント伝播を止めても終了処理が取りこぼされない。
        if (event.key === 'Enter' && (commandEnterPending || isChatInputEvent(event))) {
            commandEnterPending = false;
            setCommandInputMode(false);
            return;
        }
        if (isChatInputEvent(event)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);

    // Pキーで翻訳パネルの表示/非表示を切り替える。
    // 入力欄や編集可能領域での通常入力は妨げない。
    document.addEventListener('keydown', event => {
        if (commandInputMode) return;
        if (event.key.toLowerCase() !== 'p' || event.repeat ||
            event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;

        const target = event.target;
        if (target instanceof Element && target.closest(
            'input, textarea, select, [contenteditable="true"], [role="textbox"]'
        )) return;

        event.preventDefault();
        if (panel.style.display === 'none') showTranslatorPanel();
        else hideTranslatorPanel();
    }, true);

    // ========================================
    // パネル状態更新
    // ========================================

    const status = panel.querySelector(
        '#speakirpg-status'
    );

    function updatePanel() {
        if (!status) return;

        status.textContent =
            (extensionContextInvalidated
                ? '状態: 拡張機能との接続が切れました。ページを再読み込みしてください。'
                : (translating ? '状態: 自動翻訳ON' : '状態: 停止中')) +
            '\n名前翻訳: ' + (translateNames ? 'ON' : 'OFF') +
            '\n翻訳済み: ' + recentTranslationLogs.length +
            '\nエラー: ' + errorCount +
            '\n待機中: ' + queue.length;
    }

    // ========================================
    // ボタン装飾
    // ========================================

    const largeNumberToggle = panel.querySelector('#speakirpg-large-number-toggle');
    if (largeNumberToggle) {
        largeNumberToggle.checked = convertLargeNumbers;
        largeNumberToggle.addEventListener('change', event => {
            convertLargeNumbers = event.target.checked;
            try {
                if (typeof chrome !== 'undefined' && chrome.storage?.local) {
                    chrome.storage.local.set({ [LARGE_NUMBER_KEY]: convertLargeNumbers });
                }
            } catch (error) {
                console.warn('[SpeakiRPG Translator] 巨大数変換設定の保存に失敗しました', error);
            }
            refreshLargeNumberDisplay(document);
        });
    }

    const chatTimestampToggle = panel.querySelector('#speakirpg-chat-timestamp-toggle');
    if (chatTimestampToggle) {
        chatTimestampToggle.checked = chatTimestampEnabled;
        chatTimestampToggle.addEventListener('change', event => {
            chatTimestampEnabled = event.target.checked;
            saveSettings();
            refreshChatTimestamps(document);
        });
    }

    const originalUnderTranslationToggle = panel.querySelector('#speakirpg-original-under-translation-toggle');
    if (originalUnderTranslationToggle) {
        originalUnderTranslationToggle.checked = showOriginalUnderTranslation;
        originalUnderTranslationToggle.addEventListener('change', event => {
            showOriginalUnderTranslation = event.target.checked;
            saveSettings();
            // 表示設定を即時反映するため、現在の翻訳を一度原文に戻して再翻訳する。
            for (const [node, record] of textRecords) {
                if (!record) continue;
                if (node?.isConnected && (node.nodeValue === record.translated || record.showOriginal)) {
                    node.nodeValue = record.original;
                }
                if (record.suffixElement?.isConnected) record.suffixElement.remove();
                if (record.translationElement?.isConnected) record.translationElement.remove();
                const parent = node?.parentElement;
                if (parent?.hasAttribute('data-speakirpg-original-color')) {
                    parent.style.color = parent.getAttribute('data-speakirpg-original-color') || '';
                    parent.removeAttribute('data-speakirpg-original-color');
                }
            }
            textRecords.clear();
            // 原文表示をOFFにした際は翻訳行と処理済みマークをリセットし、現在の表示方式で再生成。
            document.querySelectorAll('.speakirpg-chat-translation-row').forEach(row => row.remove());
            scan(document.body);
        });
    }

    const suffixColorPicker = panel.querySelector('#speakirpg-suffix-color');
    if (suffixColorPicker) {
        suffixColorPicker.addEventListener('input', event => {
            chatSuffixColor = event.target.value;
            try {
                localStorage.setItem(SUFFIX_COLOR_STORAGE_KEY, chatSuffixColor);
            } catch (_) {}
            document.querySelectorAll('.speakirpg-chat-translation-text').forEach(label => {
                label.style.color = chatSuffixColor;
            });
        });
    }
    const mentionColorPicker = panel.querySelector('#speakirpg-mention-color');
    if (mentionColorPicker) {
        const saveMentionColor = event => {
            const color = event.target.value;
            if (!applyMentionHighlightColor(color)) return;
            mentionColorChangedLocally = true;
            try { localStorage.setItem(MENTION_COLOR_STORAGE_KEY, color); } catch (_) {}
            try {
                if (typeof chrome !== 'undefined' && chrome.storage?.local) {
                    chrome.storage.local.set({ mentionHighlightColor: color }, () => {
                        if (chrome.runtime?.lastError) {
                            console.warn('[SpeakiRPG Translator] メンション色の保存に失敗しました', chrome.runtime.lastError.message);
                        }
                    });
                }
            } catch (error) {
                console.warn('[SpeakiRPG Translator] メンション色の保存に失敗しました', error);
            }
        };
        mentionColorPicker.addEventListener('input', saveMentionColor);
        mentionColorPicker.addEventListener('change', saveMentionColor);
    }

    panel.querySelector('#speakirpg-name-toggle').checked = translateNames;
    panel.querySelector('#speakirpg-toggle').textContent = translating ? '停止' : '開始';

    panel.querySelectorAll('button').forEach(button => {
        button.style.cssText = `
            padding:6px 4px;
            border:0;
            border-radius:5px;
            background:#247d76;
            color:white;
            font:12px sans-serif;
            cursor:pointer;
        `;

        button.addEventListener('mouseenter', () => {
            button.style.background = '#319c91';
        });

        button.addEventListener('mouseleave', () => {
            button.style.background = '#247d76';
        });
    });
    // 共通ボタン装飾がcssTextを上書きするため、権限に基づく表示状態を再適用。
    if (fallEmoteButton) fallEmoteButton.style.gridColumn = '1 / 2';
    if (danceEmoteButton) danceEmoteButton.style.gridColumn = '2 / 3';
    updateFallEmoteButtonVisibility();


    // ========================================
    // v1.9.0: 辞書・キーワード設定とバックアップ
    // ========================================
    const glossaryInput = panel.querySelector('#speakirpg-glossary-input');
    const keywordsInput = panel.querySelector('#speakirpg-keywords-input');
    const toolsStatus = panel.querySelector('#speakirpg-v190-tools-status');
    const backupStatus = panel.querySelector('#speakirpg-backup-status');
    const saveToolsButton = panel.querySelector('#speakirpg-save-v190-tools');

    function formatGlossary(entries) {
        return (entries || []).map(item => `${item.source} = ${item.target}`).join('\n');
    }
    function parseGlossary(value) {
        const entries = [];
        for (const line of String(value || '').split(/\r?\n/)) {
            const separator = line.indexOf('=');
            if (separator < 1) continue;
            const source = line.slice(0, separator).trim();
            const target = line.slice(separator + 1).trim();
            if (!source || !target || source.length > 100 || target.length > 100) continue;
            if (!entries.some(item => item.source.toLowerCase() === source.toLowerCase())) entries.push({ source, target });
            if (entries.length >= 200) break;
        }
        return entries;
    }
    function populateV190Settings() {
        if (glossaryInput) glossaryInput.value = formatGlossary(glossaryEntries);
        if (keywordsInput) keywordsInput.value = keywordEntries.join('\n');
    }
    populateV190Settings();
    saveToolsButton?.addEventListener('click', () => {
        const nextGlossary = parseGlossary(glossaryInput.value);
        const nextKeywords = [...new Set(keywordsInput.value.split(/\r?\n|[,;、]/).map(v => v.trim()).filter(v => v && v.length <= 80))].slice(0, 100);
        glossaryEntries = nextGlossary;
        keywordEntries = nextKeywords;
        try {
            localStorage.setItem(GLOSSARY_STORAGE_KEY, JSON.stringify(glossaryEntries));
            localStorage.setItem(KEYWORDS_STORAGE_KEY, JSON.stringify(keywordEntries));
        } catch (_) {}
        translationCache.clear();
        refreshKeywordHighlights();
        try {
            chrome.storage.local.set({ speakirpgGlossary: glossaryEntries, speakirpgKeywords: keywordEntries }, () => {
                toolsStatus.textContent = chrome.runtime.lastError ? '保存に失敗しました' : `保存しました（辞書 ${glossaryEntries.length}件 / キーワード ${keywordEntries.length}件）`;
            });
        } catch (_) { toolsStatus.textContent = '保存に失敗しました'; }
    });

    const exportButton = panel.querySelector('#speakirpg-export-settings');
    const importButton = panel.querySelector('#speakirpg-import-settings');
    const importFile = panel.querySelector('#speakirpg-import-file');
    exportButton?.addEventListener('click', () => {
        const exportData = {
            format: 'speakirpg-translator-backup',
            version: 1,
            createdAt: new Date().toISOString(),
            pageSettings: loadSettings(),
            pageColors: {
                suffix: localStorage.getItem(SUFFIX_COLOR_STORAGE_KEY) || '#ffb347',
                mention: localStorage.getItem(MENTION_COLOR_STORAGE_KEY) || mentionHighlightColor
            },
            presets: (() => { try { return JSON.parse(localStorage.getItem(PRESET_STORAGE_KEY) || '[]'); } catch (_) { return []; } })(),
            glossary: glossaryEntries,
            keywords: keywordEntries
        };
        try {
            chrome.storage.local.get(null, extensionSettings => {
                exportData.extensionSettings = extensionSettings || {};
                const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = url;
                link.download = `SpeakiRPG-Translator-backup-${new Date().toISOString().slice(0, 10)}.json`;
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                backupStatus.textContent = 'バックアップを保存しました';
            });
        } catch (_) { backupStatus.textContent = 'バックアップを作成できませんでした'; }
    });
    importButton?.addEventListener('click', () => importFile?.click());
    importFile?.addEventListener('change', async () => {
        const file = importFile.files?.[0];
        if (!file) return;
        try {
            if (file.size > 2 * 1024 * 1024) throw new Error('ファイルサイズが大きすぎます（2MBまで）');
            const data = JSON.parse(await file.text());
            if (!data || data.format !== 'speakirpg-translator-backup' || data.version !== 1) throw new Error('対応していないバックアップ形式です');
            if (!window.confirm('現在の設定をバックアップ内容で上書きします。続行しますか？')) return;
            if (data.pageSettings && typeof data.pageSettings === 'object') {
                localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(data.pageSettings));
            }
            if (Array.isArray(data.presets)) localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(data.presets.filter(v => typeof v === 'string').slice(0, 30)));
            if (data.pageColors && typeof data.pageColors === 'object') {
                if (/^#[0-9a-f]{6}$/i.test(data.pageColors.suffix || '')) localStorage.setItem(SUFFIX_COLOR_STORAGE_KEY, data.pageColors.suffix);
                if (/^#[0-9a-f]{6}$/i.test(data.pageColors.mention || '')) localStorage.setItem(MENTION_COLOR_STORAGE_KEY, data.pageColors.mention);
            }
            if (Array.isArray(data.glossary)) {
                glossaryEntries = data.glossary.filter(v => v && typeof v.source === 'string' && typeof v.target === 'string').slice(0, 200);
                localStorage.setItem(GLOSSARY_STORAGE_KEY, JSON.stringify(glossaryEntries));
            }
            if (Array.isArray(data.keywords)) {
                keywordEntries = [...new Set(data.keywords.filter(v => typeof v === 'string').map(v => v.trim()).filter(Boolean))].slice(0, 100);
                localStorage.setItem(KEYWORDS_STORAGE_KEY, JSON.stringify(keywordEntries));
            }
            const ext = data.extensionSettings && typeof data.extensionSettings === 'object' ? data.extensionSettings : {};
            await new Promise((resolve, reject) => chrome.storage.local.set({
                ...ext,
                speakirpgGlossary: glossaryEntries,
                speakirpgKeywords: keywordEntries
            }, () => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve()));
            populateV190Settings();
            translationCache.clear();
            refreshKeywordHighlights();
            backupStatus.textContent = '復元しました。ページを再読み込みすると全設定が反映されます。';
        } catch (error) {
            backupStatus.textContent = `復元できませんでした：${error.message || error}`;
        } finally {
            importFile.value = '';
        }
    });

    // ========================================
    // 定型文（localStorage保存）
    // ========================================

    const PRESET_STORAGE_KEY = 'speakirpg-translator-presets-v1';
    const PRESET_LIMIT = 30;
    const DEFAULT_PRESET_MAX_LENGTH = 20;
    let presetMaxLength = DEFAULT_PRESET_MAX_LENGTH;
    let presetFixedCooldownSeconds = null;
    let lastPresetCooldownMs = 0;
    let lastPresetInputAt = 0;
    let lastPresetInputCooldownMs = 0;
    const presetInput = panel.querySelector('#speakirpg-preset-input');
    presetInput.maxLength = presetMaxLength;
    const presetList = panel.querySelector('#speakirpg-preset-list');
    const presetStatus = panel.querySelector('#speakirpg-preset-status');
    let presets = [];
    let presetSendInProgress = false;
    let lastPresetSendAt = 0;
    try {
        const saved = JSON.parse(localStorage.getItem(PRESET_STORAGE_KEY) || '[]');
        if (Array.isArray(saved)) presets = saved
            .filter(item => typeof item === 'string' && item.trim() && item.trim().length <= 100000 && !hasDisallowedPresetCharacters(item))
            .map(normalizePresetText)
            .filter(Boolean)
            .slice(0, PRESET_LIMIT);
    } catch (_) { presets = []; }

    function savePresets() {
        try {
            localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets));
            return true;
        } catch (error) {
            presetStatus.textContent = '定型文を保存できませんでした';
            return false;
        }
    }

    function renderPresets() {
        presetList.replaceChildren();
        presets.forEach((value, index) => {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;align-items:center;gap:4px;padding:4px;background:#202c38;border-radius:5px;';
            const text = document.createElement('div');
            text.textContent = value;
            text.title = value;
            text.style.cssText = 'flex:1;min-width:0;overflow-wrap:anywhere;color:#fff;font-size:11px;';
            const makeButton = (label, title, handler) => {
                const button = document.createElement('button');
                button.type = 'button'; button.textContent = label; button.title = title;
                button.style.cssText = 'flex:0 0 auto;padding:4px 6px;border:0;border-radius:4px;background:#247d76;color:white;font:11px sans-serif;cursor:pointer;';
                button.addEventListener('click', handler);
                return button;
            };
            row.append(text,
                makeButton('入力', '現在のチャット欄の文章を残して、その末尾に定型文を追加します（送信しません）', () => fillPresetToChat(value)),
                makeButton('送信', 'この定型文をチャットへ送信', () => sendPreset(value)),
                makeButton('編集', '定型文を編集', () => {
                    const edited = window.prompt(`定型文を編集してください（${presetMaxLength}文字以内）`, value);
                    if (edited === null) return;
                    const next = normalizePresetText(edited);
                    if (!next || next.length > presetMaxLength) { presetStatus.textContent = `1〜${presetMaxLength}文字で入力してください`; return; }
                    if (hasDisallowedPresetCharacters(next)) { presetStatus.textContent = '特殊文字・制御文字・不可視文字は定型文に使用できません'; return; }
                    presets[index] = next; savePresets(); renderPresets(); presetStatus.textContent = '定型文を更新しました';
                }),
                makeButton('削除', '定型文を削除', () => {
                    const confirmed = window.confirm(`次の定型文を削除しますか？\n\n${value}\n\nこの操作は取り消せません。`);
                    if (!confirmed) { presetStatus.textContent = '削除をキャンセルしました'; return; }
                    presets.splice(index, 1);
                    if (savePresets()) {
                        renderPresets();
                        presetStatus.textContent = '定型文を削除しました';
                    }
                })
            );
            presetList.appendChild(row);
        });
        if (!presets.length) {
            const empty = document.createElement('div'); empty.textContent = '登録済みの定型文はありません';
            empty.style.cssText = 'font-size:11px;color:#b9d5d1;'; presetList.appendChild(empty);
        }
    }

    function getPresetSendCooldownSeconds(value) {
        return presetFixedCooldownSeconds !== null
            ? presetFixedCooldownSeconds
            : 1 + value.length / 2;
    }

    function fillPresetToChat(value) {
        // 「入力」は送信クールダウンの半分。クールダウン中は警告せず何もしません。
        const inputCooldownRemaining = lastPresetInputCooldownMs - (Date.now() - lastPresetInputAt);
        if (inputCooldownRemaining > 0) return;
        const input = document.querySelector('.sr-chatbox__input');
        if (!input) { presetStatus.textContent = 'チャット入力欄が見つかりません'; return; }
        if (hasDisallowedPresetCharacters(value)) { presetStatus.textContent = '特殊文字・制御文字・不可視文字を含む定型文は入力できません'; return; }
        if (value.length > presetMaxLength) { presetStatus.textContent = `定型文は${presetMaxLength}文字以内にしてください`; return; }
        // 既存のチャット入力を消さず、末尾に定型文を追加する。
        const currentText = readInput(input);
        const combinedText = currentText + value;
        writeInput(input, combinedText);
        lastPresetInputAt = Date.now();
        lastPresetInputCooldownMs = getPresetSendCooldownSeconds(value) * 500;
        input.focus();
        try {
            const end = combinedText.length;
            input.setSelectionRange?.(end, end);
        } catch (_) {}
        presetStatus.textContent = currentText
            ? '既存の文章の末尾に定型文を追加しました（未送信）'
            : '定型文をチャット欄に入力しました（未送信）';
    }

    async function sendPreset(value) {
        const input = document.querySelector('.sr-chatbox__input');
        if (!input) { presetStatus.textContent = 'チャット入力欄が見つかりません'; return; }
        if (hasDisallowedPresetCharacters(value)) { presetStatus.textContent = '特殊文字・制御文字・不可視文字を含む定型文は送信できません'; return; }
        if (value.length > presetMaxLength) { presetStatus.textContent = `定型文は${presetMaxLength}文字以内にしてください`; return; }
        if (presetSendInProgress) { presetStatus.textContent = '定型文を送信中です。完了までお待ちください'; return; }
        const remaining = lastPresetCooldownMs - (Date.now() - lastPresetSendAt);
        if (remaining > 0) {
            presetStatus.textContent = `次の定型文はあと${(remaining / 1000).toFixed(1)}秒後に送信できます`;
            return;
        }
        const cooldownSeconds = getPresetSendCooldownSeconds(value);
        const confirmed = window.confirm(`次の定型文をチャットに送信しますか？\n\n${value}\n\n送信後のクールダウン：${cooldownSeconds}秒`);
        if (!confirmed) { presetStatus.textContent = '送信をキャンセルしました'; return; }

        presetSendInProgress = true;
        try {
            writeInput(input, value);
            input.focus();
            let sent = false;
            if (outgoingTranslationEnabled) {
                presetStatus.textContent = '定型文を翻訳して送信しています';
                sent = await translateAndSend(input, input.closest('form'), null, 'enter');
            } else {
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
                input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
                sent = true;
            }
            if (sent) {
                lastPresetSendAt = Date.now();
                lastPresetCooldownMs = cooldownSeconds * 1000;
                presetStatus.textContent = `定型文を送信しました。次の送信は${cooldownSeconds}秒後から可能です`;
            } else {
                presetStatus.textContent = '送信できませんでした。入力内容を確認してください';
            }
        } finally {
            presetSendInProgress = false;
        }
    }

    panel.querySelector('#speakirpg-preset-add').addEventListener('click', () => {
        const value = normalizePresetText(presetInput.value);
        if (!value) { presetStatus.textContent = '定型文を入力してください'; return; }
        if (hasDisallowedPresetCharacters(value)) { presetStatus.textContent = '特殊文字・制御文字・不可視文字は定型文に使用できません'; return; }
        if (value.length > presetMaxLength) { presetStatus.textContent = `${presetMaxLength}文字以内で入力してください`; return; }
        if (presets.length >= PRESET_LIMIT) { presetStatus.textContent = `登録上限は${PRESET_LIMIT}件です`; return; }
        presets.push(value);
        if (savePresets()) { presetInput.value = ''; renderPresets(); presetStatus.textContent = '定型文を保存しました'; }
    });
    renderPresets();

    // ========================================
    // 名前翻訳切り替え
    // ========================================

    panel.querySelector(
        '#speakirpg-name-toggle'
    ).addEventListener('change', event => {
        translateNames = event.target.checked;
        saveSettings();

        if (translateNames) {
            // 以前の表示モードで作られた完了記録が残っていると、原文表示ONでも
            // 名前の翻訳が再予約されない。送信者ノードだけ記録を解除して再走査する。
            for (const [node, record] of [...textRecords]) {
                if (!isChatSender(node)) continue;
                if (node.isConnected && record?.original != null &&
                    (node.nodeValue === record.translated || record.showOriginal)) {
                    node.nodeValue = record.original;
                }
                if (record?.suffixElement?.isConnected) record.suffixElement.remove();
                if (record?.translationElement?.isConnected) record.translationElement.remove();
                textRecords.delete(node);
            }
            document.querySelectorAll(CONFIG.chatSenderSelector).forEach(el => scan(el));
        } else {
            // OFFにした瞬間、翻訳済みのプレイヤー名だけを原文へ戻す。
            for (const [node, record] of textRecords) {
                if (!node.isConnected || !isChatSender(node)) continue;
                if (node.nodeValue === record.translated || record.showOriginal) node.nodeValue = record.original;
                if (record.suffixElement?.isConnected) record.suffixElement.remove();
                textRecords.delete(node);
            }
        }

        updatePanel();
    });

    // ========================================
    // 翻訳ON / OFF
    // ========================================

    panel.querySelector(
        '#speakirpg-toggle'
    ).addEventListener('click', () => {
        if (extensionContextInvalidated) {
            updatePanel();
            return;
        }

        translating = !translating;
        saveSettings();

        panel.querySelector(
            '#speakirpg-toggle'
        ).textContent = translating ? '停止' : '開始';

        if (translating) {
            scan();
            processQueue();
        }

        updatePanel();
    });

    // ========================================
    // 再スキャン
    // ========================================

    panel.querySelector(
        '#speakirpg-rescan'
    ).addEventListener('click', () => {
        if (extensionContextInvalidated) {
            updatePanel();
            return;
        }
        scan();
        processQueue();
        updatePanel();
    });

    // ========================================
    // 原文復元
    // ========================================

    panel.querySelector(
        '#speakirpg-restore'
    ).addEventListener('click', () => {
        restoreAll();
    });

    // ========================================
    // パネル非表示
    // ========================================

    panel.querySelector(
        '#speakirpg-hide'
    ).addEventListener('click', hideTranslatorPanel);

    // ========================================
    // パネル移動
    // ========================================

    const dragHandle = panel.querySelector(
        '#speakirpg-drag'
    );

    let dragging = false;
    let offsetX = 0;
    let offsetY = 0;

    dragHandle.addEventListener('mousedown', event => {
        if (event.button !== 0) return;

        dragging = true;

        const rect = panel.getBoundingClientRect();

        offsetX = event.clientX - rect.left;
        offsetY = event.clientY - rect.top;

        event.preventDefault();
    });

    document.addEventListener('mousemove', event => {
        if (!dragging) return;

        panel.style.left =
            Math.max(0, event.clientX - offsetX) + 'px';

        panel.style.top =
            Math.max(0, event.clientY - offsetY) + 'px';

        panel.style.right = 'auto';
    });

    function savePanelGeometry() {
        if (!panel.isConnected) return;
        const rect = panel.getBoundingClientRect();
        const nextSize = { width: Math.round(rect.width), height: Math.round(rect.height) };
        const nextPosition = { left: Math.round(rect.left), top: Math.round(rect.top) };
        const sizeChanged = !panelSize || panelSize.width !== nextSize.width || panelSize.height !== nextSize.height;
        const positionChanged = !panelPosition || panelPosition.left !== nextPosition.left || panelPosition.top !== nextPosition.top;
        if (sizeChanged) panelSize = nextSize;
        if (positionChanged) panelPosition = nextPosition;
        if (sizeChanged || positionChanged) saveSettings();
    }

    document.addEventListener('mouseup', () => {
        savePanelGeometry();
        dragging = false;
    }, true);
    document.addEventListener('pointerup', savePanelGeometry, true);

    // ブラウザー標準のリサイズハンドル操作も確実に保存する。
    // mouseup/pointerup を取り逃した場合に備え、ResizeObserverでも寸法変化を監視する。
    if (typeof ResizeObserver !== 'undefined') {
        let lastObservedSize = null;
        const panelResizeObserver = new ResizeObserver(entries => {
            const entry = entries && entries[0];
            if (!entry) return;
            const width = Math.round(entry.contentRect.width + 22);
            const height = Math.round(entry.contentRect.height + 22);
            if (lastObservedSize && lastObservedSize.width === width && lastObservedSize.height === height) return;
            lastObservedSize = { width, height };
            savePanelGeometry();
        });
        panelResizeObserver.observe(panel);
    }

    // タブを閉じる／ページを移動する直前にも最新の位置と大きさを保存。
    window.addEventListener('pagehide', savePanelGeometry);

    // ========================================
    // 送信メッセージ翻訳
    // ========================================

    let outgoingTranslationEnabled = typeof savedSettings.outgoingTranslationEnabled === 'boolean'
        ? savedSettings.outgoingTranslationEnabled : false;
    let outgoingLanguage = ['en', 'es', 'pt', 'ko', 'zh-CN', 'zh-TW'].includes(savedSettings.outgoingLanguage)
        ? savedSettings.outgoingLanguage : CONFIG.outgoingDefaultLanguage;
    const sendingInputs = new WeakSet();
    const bypassEnter = new WeakSet();
    const bypassButtons = new WeakSet();
    const bypassForms = new WeakSet();

    const outgoingToggle = panel.querySelector('#speakirpg-outgoing-toggle');
    const outgoingLanguageSelect = panel.querySelector('#speakirpg-outgoing-language');
    const outgoingStatus = panel.querySelector('#speakirpg-outgoing-status');
    outgoingToggle.checked = outgoingTranslationEnabled;
    outgoingLanguageSelect.value = outgoingLanguage;

    function setOutgoingStatus(message, isError = false) {
        if (!outgoingStatus) return;
        outgoingStatus.textContent = message;
        outgoingStatus.style.color = isError ? '#ffaaaa' : '#b9d5d1';
    }
    setOutgoingStatus(outgoingTranslationEnabled
        ? `送信時に${getOutgoingLanguageLabel()}へ翻訳します`
        : '送信翻訳はOFFです');

    // チャット入力欄のプレースホルダーを送信翻訳の状態・言語に合わせて変更する。
    const CHAT_INPUT_SELECTOR = '.sr-chatbox__input';
    const DEFAULT_CHAT_PLACEHOLDER = 'Enterで翻訳チャット入力';

    function getOutgoingLanguageLabel() {
        return outgoingLanguageSelect.selectedOptions[0]?.textContent?.trim()
            || '選択した言語';
    }

    function updateChatPlaceholder() {
        document.querySelectorAll(CHAT_INPUT_SELECTOR).forEach(input => {
            if (!input.dataset.speakirpgOriginalPlaceholder) {
                input.dataset.speakirpgOriginalPlaceholder =
                    input.getAttribute('placeholder') || DEFAULT_CHAT_PLACEHOLDER;
            }

            input.setAttribute(
                'placeholder',
                outgoingTranslationEnabled
                    ? `Enterで${getOutgoingLanguageLabel()}チャット入力`
                    : input.dataset.speakirpgOriginalPlaceholder
            );
        });
    }

    // 入力欄が後から生成・再生成された場合にも表示を同期する。
    updateChatPlaceholder();

    outgoingToggle.addEventListener('change', () => {
        outgoingTranslationEnabled = outgoingToggle.checked;
        saveSettings();
        updateChatPlaceholder();
        setOutgoingStatus(outgoingTranslationEnabled
            ? `送信時に${getOutgoingLanguageLabel()}へ翻訳します`
            : '送信翻訳はOFFです');
    });

    outgoingLanguageSelect.addEventListener('change', () => {
        outgoingLanguage = outgoingLanguageSelect.value;
        saveSettings();
        updateChatPlaceholder();
        if (outgoingTranslationEnabled) {
            setOutgoingStatus(`送信時に${getOutgoingLanguageLabel()}へ翻訳します`);
        }
    });

    function isTextInput(el) {
        if (!(el instanceof Element)) return false;
        if (el.closest('#speakirpg-translator')) return false;

        // SpeakiRPGの実際のチャット入力欄だけを対象にする。
        // 鉱山画面の設定欄・検索欄などは送信翻訳の対象にしない。
        return el.matches('.sr-chatbox__input');
    }

    function readInput(el) {
        if (!el) return '';
        return el.isContentEditable || el.getAttribute('contenteditable') === 'true'
            ? el.innerText
            : el.value;
    }

    function writeInput(el, value) {
        if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') {
            el.textContent = value;
        } else {
            const setter = Object.getOwnPropertyDescriptor(
                Object.getPrototypeOf(el), 'value'
            )?.set;
            if (setter) setter.call(el, value);
            else el.value = value;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function findComposer(root) {
        if (!root) return null;
        if (isTextInput(root)) return root;
        const candidates = root.querySelectorAll?.(
            'textarea, input:not([type]), input[type="text"], [contenteditable="true"], [role="textbox"]'
        ) || [];
        for (const candidate of candidates) {
            if (isTextInput(candidate) && candidate.getClientRects().length) return candidate;
        }
        return null;
    }

    function findChatInputFrom(target) {
        if (isTextInput(target)) return target;
        if (!(target instanceof Element)) return null;

        const form = target.closest('form');
        if (form) {
            const input = findComposer(form);
            if (input) return input;
        }

        let current = target;
        for (let depth = 0; current && depth < 7; depth++, current = current.parentElement) {
            if (current.matches?.('[class*="chatbox"], [class*="chat-input"], [class*="chat-input"], form')) {
                const input = findComposer(current);
                if (input) return input;
            }
        }
        return null;
    }

    function findSendButton(input, preferredButton = null) {
        if (preferredButton) return preferredButton;
        const form = input.closest('form');
        const root = form || input.closest('[class*="chatbox"]') || input.parentElement?.parentElement;
        if (!root) return null;
        return root.querySelector('button[type="submit"], input[type="submit"], button[class*="send"], [aria-label*="send"], [aria-label*="送信"]');
    }

    const OUTGOING_CHUNK_LIMIT_DEFAULT = 250;
    let outgoingChunkLimit = OUTGOING_CHUNK_LIMIT_DEFAULT;
    try {
        chrome.storage.local.get({ speakirpgOutgoingChunkLimit: OUTGOING_CHUNK_LIMIT_DEFAULT }, result => {
            const value = Number(result.speakirpgOutgoingChunkLimit);
            if (Number.isSafeInteger(value) && value >= 50 && value <= 2000) outgoingChunkLimit = value;
        });
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area !== 'local' || !changes.speakirpgOutgoingChunkLimit) return;
            const value = Number(changes.speakirpgOutgoingChunkLimit.newValue);
            if (Number.isSafeInteger(value) && value >= 50 && value <= 2000) outgoingChunkLimit = value;
        });
    } catch (_) {}
    const OUTGOING_CHUNK_INTERVAL_MS = 1100;

    // 50文字以内で分割。可能なら空白・句読点の直後で区切り、単語やメンションを壊しにくくする。
    function splitOutgoingMessage(text, limit = outgoingChunkLimit) {
        const chars = Array.from(String(text));
        if (chars.length <= limit) return [String(text)];
        const chunks = [];
        let remaining = chars;
        while (remaining.length > limit) {
            let cut = limit;
            const lowerBound = Math.floor(limit * 0.6);
            for (let i = limit - 1; i >= lowerBound; i--) {
                if (/\s|[。．.!！?？、，,;；:：]/u.test(remaining[i])) {
                    cut = i + 1;
                    break;
                }
            }
            // @プレイヤー名の途中では分割しない
            const prefix = remaining.slice(0, cut).join('');
            const at = prefix.lastIndexOf('@');
            if (at >= 0 && !/\s/u.test(prefix.slice(at)) && cut < remaining.length) {
                const nextSpace = remaining.findIndex((ch, i) => i >= cut && /\s/u.test(ch));
                if (nextSpace > cut && nextSpace <= limit + 20) cut = nextSpace;
            }
            chunks.push(remaining.slice(0, cut).join(''));
            remaining = remaining.slice(cut);
        }
        const tail = remaining.join('');
        if (tail) chunks.push(tail);
        return chunks.filter(Boolean);
    }

    function dispatchOutgoingChunk(input, form, button, trigger) {
        if (trigger === 'enter') {
            if (form) {
                bypassForms.add(form);
                if (button && button.form === form) form.requestSubmit(button);
                else form.requestSubmit();
            } else {
                bypassEnter.add(input);
                input.dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
                    bubbles: true, cancelable: true
                }));
                input.dispatchEvent(new KeyboardEvent('keyup', {
                    key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
                    bubbles: true, cancelable: true
                }));
                setTimeout(() => bypassEnter.delete(input), 0);
            }
        } else if (form) {
            bypassForms.add(form);
            if (button && button.form === form) form.requestSubmit(button);
            else form.requestSubmit();
        } else {
            const sendButton = findSendButton(input, button);
            if (sendButton) {
                bypassButtons.add(sendButton);
                sendButton.click();
            } else {
                return false;
            }
        }
        return true;
    }

    function waitForOutgoingChunk() {
        return new Promise(resolve => setTimeout(resolve, OUTGOING_CHUNK_INTERVAL_MS));
    }

    async function translateAndSend(input, form = null, button = null, trigger = 'button') {
        if (!outgoingTranslationEnabled || !input || sendingInputs.has(input)) return false;
        const rawOriginal = readInput(input);
        const expandedOriginal = expandSpecialMentionTokens(rawOriginal);
        if (expandedOriginal !== rawOriginal) writeInput(input, expandedOriginal);
        let original = readInput(input);
        if (!original.trim()) return false;
        const forcedLanguageMatch = original.match(/^\.(jp|ja|en|es|pt|ko|zh|zh-cn|zh-tw)\s+([\s\S]+)$/i);
        const forcedLanguageMap = { jp: 'ja', ja: 'ja', en: 'en', es: 'es', pt: 'pt', ko: 'ko', zh: 'zh-CN', 'zh-cn': 'zh-CN', 'zh-tw': 'zh-TW' };
        const forcedLanguage = forcedLanguageMatch ? forcedLanguageMap[forcedLanguageMatch[1].toLowerCase()] : null;
        const messageToTranslate = forcedLanguageMatch ? forcedLanguageMatch[2].trim() : original.trim();
        if (!messageToTranslate) return false;

        sendingInputs.add(input);
        setOutgoingStatus('送信文を翻訳しています...');
        try {
            const translated = await translatePreservingMentions(messageToTranslate, forcedLanguage || outgoingLanguage);
            // 翻訳完了までに入力内容が変わっていたら、上書き・送信しない
            if (!input.isConnected || readInput(input) !== original) {
                setOutgoingStatus('入力内容が変更されたため送信を中止しました', true);
                return true;
            }

            if (Array.from(translated).length >= 50) {
                const accepted = window.confirm(
                    `翻訳文が50文字以上あります。分割して送信しますか？\n\n【原文】\n${messageToTranslate}\n\n【翻訳文】\n${translated}\n\n分割上限：${outgoingChunkLimit}文字`
                );
                if (!accepted) {
                    writeInput(input, original);
                    setOutgoingStatus('分割送信をキャンセルしました');
                    return true;
                }
            }
            const chunks = splitOutgoingMessage(translated);
            if (!chunks.length) {
                setOutgoingStatus('翻訳結果が空のため送信できません', true);
                return true;
            }

            for (let index = 0; index < chunks.length; index++) {
                if (!input.isConnected) throw new Error('チャット入力欄が見つかりません');
                // 2通目以降も送信直前に入力欄へセット。1通ごとに送信イベントを発生させる。
                writeInput(input, chunks[index]);
                if (index === 0 && chunks.length === 1) setOutgoingStatus('翻訳して送信しました');
                else setOutgoingStatus(`翻訳文を分割送信しています (${index + 1}/${chunks.length})`);
                const sent = dispatchOutgoingChunk(input, form, button, trigger);
                if (!sent) {
                    setOutgoingStatus('翻訳しましたが送信ボタンが見つかりません。入力欄を確認してください', true);
                    return true;
                }
                if (index < chunks.length - 1) await waitForOutgoingChunk();
            }
            if (chunks.length > 1) setOutgoingStatus(`${chunks.length}通に分割して送信しました（各${outgoingChunkLimit}文字以内）`);
            return true;
        } catch (error) {
            setOutgoingStatus('送信翻訳に失敗しました。原文のまま残しています', true);
            console.warn('[SpeakiRPG Translator] 送信文翻訳失敗:', error);
            return true;
        } finally {
            sendingInputs.delete(input);
        }
    }

    // 拡張機能からの通知をチャットログ内へ表示する（サーバーには送信しない）。
    function showExtensionChatNotice(message) {
        const log = document.querySelector('.sr-chatbox__log') || document.querySelector('.sr-chatbox');
        if (!log) {
            console.info(`[SpeakiRPG Translator] ${message}`);
            return;
        }
        const row = document.createElement('div');
        row.className = 'sr-chatbox__row speakirpg-extension-notice';
        row.style.cssText = 'display:block;padding:4px 7px;margin:2px 0;color:#ffe0a3;background:rgba(35,45,58,.82);border-left:3px solid #e0a43a;border-radius:3px;font-size:12px;overflow-wrap:anywhere;';
        row.textContent = `[SpeakiRPG Translator] ${message}`;
        log.appendChild(row);
        log.scrollTop = log.scrollHeight;
    }

    function refreshPresetLengthUI() {
        presetInput.maxLength = presetMaxLength;
        presetInput.placeholder = `定型文を入力（${presetMaxLength}文字以内）`;
        renderPresets();
    }

    function handleNataCommand(input) {
        const command = readInput(input).trim();
        if (!command) return false;

        if (/^\/\/NataTRlog$/i.test(command)) {
            writeInput(input, '');
            if (!commandModePermission) {
                showExtensionChatNotice('//NataTRlog はコマンド権限がある場合のみ使用できます');
                return true;
            }
            downloadTranslationLog();
            return true;
        }

        if (/^\/\/NataVar$/i.test(command)) {
            setCommandModePermission(!commandModePermission, false);
            writeInput(input, '');
            showExtensionChatNotice(`コマンド入力モード権限を${commandModePermission ? '取得' : '剥奪'}しました`);
            return true;
        }

        if (/^\/\/Nataimg$/i.test(command)) {
            const icon = document.querySelector('.sr-dock__left .sr-player-card .sr-class-icon, .sr-player-card .sr-class-icon, .sr-dock__left .sr-class-icon');
            const describe = el => {
                if (!el) return null;
                const attrs = {};
                for (const attr of (el.attributes || [])) attrs[attr.name] = attr.value;
                return { tag: el.tagName, className: el.className?.baseVal || el.className || '', attributes: attrs, title: el.getAttribute('title'), ariaLabel: el.getAttribute('aria-label'), text: (el.textContent || '').trim().slice(0, 160), outerHTML: el.outerHTML?.slice(0, 1800) };
            };
            const info = {
                found: !!icon,
                icon: describe(icon),
                parent: describe(icon?.parentElement),
                classBadge: describe(icon?.closest('[class*="class-badge"]')),
                playerCard: describe(icon?.closest('.sr-player-card')),
                detectedProfession: getMyProfessionMentionName(),
                selectedProfessionItem: (() => {
                    const popover = [...document.querySelectorAll('.sr-potion-popover')].find(el => el.style.display !== 'none' && getComputedStyle(el).display !== 'none');
                    return (popover?.querySelector('.sr-potion-popover__item--selected .sr-list-item__title')?.textContent || '').trim();
                })()
            };
            console.log('[SpeakiRPG Translator //Nataimg]', info);
            writeInput(input, '');
            showExtensionChatNotice(`//Nataimg 職業アイコン情報をコンソールへ出力しました（取得: ${info.found ? 'あり' : 'なし'} / 判定職業: ${info.detectedProfession || '未取得'}）。F12のConsoleを確認してください。`);
            return true;
        }

        const cooldownMatch = command.match(/^\/\/NataTextVar\s+(\d+(?:\.\d+)?)s$/i);
        if (cooldownMatch) {
            writeInput(input, '');
            if (!commandModePermission) {
                presetFixedCooldownSeconds = null;
                showExtensionChatNotice('権限がないため定型文クールダウン設定は無効です（文字数連動に戻しました）');
                return true;
            }
            const seconds = Number(cooldownMatch[1]);
            if (!Number.isFinite(seconds) || seconds < 0 || seconds > 86400) {
                showExtensionChatNotice('クールダウン秒数は0〜86400の数値で指定してください');
                return true;
            }
            presetFixedCooldownSeconds = seconds;
            showExtensionChatNotice(`定型文クールダウンを${seconds}秒固定にしました`);
            return true;
        }

        const maxMatch = command.match(/^\/\/NataTextMaxVar\s+(\d+)t$/i);
        if (maxMatch) {
            writeInput(input, '');
            if (!commandModePermission) {
                presetMaxLength = DEFAULT_PRESET_MAX_LENGTH;
                refreshPresetLengthUI();
                showExtensionChatNotice(`権限がないため定型文の最大文字数を初期値${DEFAULT_PRESET_MAX_LENGTH}文字に戻しました`);
                return true;
            }
            const maxLength = Number(maxMatch[1]);
            if (!Number.isSafeInteger(maxLength) || maxLength < 1 || maxLength > 100000) {
                showExtensionChatNotice('最大文字数は1〜100000の整数で指定してください');
                return true;
            }
            presetMaxLength = maxLength;
            refreshPresetLengthUI();
            showExtensionChatNotice(`定型文の最大文字数を${maxLength}文字に変更しました`);
            return true;
        }
        return false;
    }

    // Nata系の設定コマンドは通常チャットへ送信せず、拡張機能内で処理する。
    document.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        const input = findChatInputFrom(event.target);
        if (!input) return;
        if (handleNataCommand(input)) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }, true);

    // チャット欄で //nataMod.Log をEnterすると、送信せず診断ログを保存する。
    document.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        const input = findChatInputFrom(event.target);
        if (!commandInputMode || !input || readInput(input).trim() !== '//nataMod.Log') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        writeInput(input, '');
        downloadDiagnosticLog();
        if (typeof setOutgoingStatus === 'function') {
            setOutgoingStatus('診断ログをダウンロードしました（チャットには送信していません）');
        }
    }, true);

    document.addEventListener('click', event => {
        if (!outgoingTranslationEnabled || !(event.target instanceof Element)) return;
        const button = event.target.closest('button, input[type="submit"]');
        if (!button) return;
        if (bypassButtons.has(button)) {
            bypassButtons.delete(button);
            return;
        }
        const input = findChatInputFrom(button);
        if (!input) return;
        const form = button.form || button.closest('form');
        event.preventDefault();
        event.stopImmediatePropagation();
        translateAndSend(input, form, button);
    }, true);

    document.addEventListener('submit', event => {
        if (!outgoingTranslationEnabled) return;
        const form = event.target;
        if (!(form instanceof HTMLFormElement)) return;
        if (bypassForms.has(form)) {
            bypassForms.delete(form);
            return;
        }
        const input = findComposer(form);
        if (!input) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        translateAndSend(input, form, event.submitter || null);
    }, true);

    document.addEventListener('keydown', event => {
        if (!outgoingTranslationEnabled || event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        const input = findChatInputFrom(event.target);
        if (!input) return;

        // 翻訳後に拡張機能が再発火するEnterイベントは通過させる
        if (bypassEnter.has(input)) {
            bypassEnter.delete(input);
            return;
        }

        // Enter送信をいったん止め、翻訳完了後にEnter送信を再実行する
        event.preventDefault();
        event.stopImmediatePropagation();
        translateAndSend(input, input.closest('form'), null, 'enter');
    }, true);

    // チャット入力欄がSPA側で再生成された場合、プレースホルダーを再適用する。
    const composerPlaceholderObserver = new MutationObserver(() => {
        updateChatPlaceholder();
    });
    composerPlaceholderObserver.observe(document.documentElement, {
        childList: true,
        subtree: true
    });


    // ========================================
    // メンション補助
    // ========================================

    const MENTION_STYLE_ID = 'speakirpg-mention-style';
    if (!document.getElementById(MENTION_STYLE_ID)) {
        const mentionStyle = document.createElement('style');
        mentionStyle.id = MENTION_STYLE_ID;
        mentionStyle.textContent = `
            .sr-chatbox__sender.speakirpg-gmdt-sender,
            .sr-chatbox__row.speakirpg-gmdt-row .sr-chatbox__sender {
                font-weight: 800 !important;
                color: #ff8a00 !important;
                text-shadow: 0 0 5px rgba(255,138,0,.55) !important;
            }
            .sr-chatbox__row.speakirpg-gmdt-row > :not(.sr-chatbox__sender),
            .sr-chatbox__row.speakirpg-gmdt-row .sr-chatbox__body-text,
            .sr-chatbox__row.speakirpg-gmdt-row .speechirpg-gmdt-message,
            .sr-chatbox__body-text.speakirpg-gmdt-message,
            .speechirpg-gmdt-message {
                font-weight: 800 !important;
                color: #ffb14a !important;
                background: rgba(255, 138, 0, .13) !important;
                border-left: 3px solid #ff8a00 !important;
                padding-left: 5px !important;
                text-shadow: 0 0 4px rgba(255, 138, 0, .28) !important;
            }
            .sr-chatbox__row.speakirpg-gmdt-row > :not(.sr-chatbox__sender) *,
            .sr-chatbox__row.speakirpg-gmdt-row .sr-chatbox__body-text *,
            .sr-chatbox__row.speakirpg-gmdt-row .speechirpg-gmdt-message *,
            .speechirpg-gmdt-message *:not(.speakirpg-translation-suffix) {
                color: #ffb14a !important;
                font-weight: 800 !important;
                text-shadow: 0 0 4px rgba(255,138,0,.28) !important;
            }
            .sr-chatbox__row.speakirpg-gmdt-row .speakirpg-translation-suffix,
            .speechirpg-gmdt-message .speakirpg-translation-suffix {
                color: inherit;
                font-weight: normal !important;
                text-shadow: none !important;
            }
            .speakirpg-chat-timestamp {
                display: inline !important;
                color: #9daebc !important;
                font-weight: 500 !important;
                margin-right: 0 !important;
                white-space: nowrap !important;
            }
            .sr-chatbox__body-text .speakirpg-mentioned-name {
                font-weight: 700 !important;
                color: var(--speakirpg-mention-color, #ffcc00) !important;
            }
            .sr-chatbox__sender.speakirpg-mention-clickable,
            .sr-party-target__name.speakirpg-mention-clickable,
            .sr-list-item__title.speakirpg-mention-clickable {
                cursor: pointer !important;
            }
        `;
        (document.head || document.documentElement).appendChild(mentionStyle);
    }

    // 名前色はゲーム内パネルと拡張機能側の保存値を共有する。
    const friendNameColorInput = panel.querySelector('#speakirpg-friend-name-color');
    const partyNameColorInput = panel.querySelector('#speakirpg-party-name-color');
    const validPlayerColor = value => /^#[0-9a-f]{6}$/i.test(String(value || ''));
    const loadPlayerNameColors = values => {
        const friend = validPlayerColor(values.speakirpgFriendNameColor) ? values.speakirpgFriendNameColor : '#ff9b35';
        const party = validPlayerColor(values.speakirpgPartyNameColor) ? values.speakirpgPartyNameColor : '#4da3ff';
        if (friendNameColorInput) friendNameColorInput.value = friend;
        if (partyNameColorInput) partyNameColorInput.value = party;
        applyPlayerNameColors({ speakirpgFriendNameColor: friend, speakirpgPartyNameColor: party });
    };
    try {
        chrome.storage.local.get({ speakirpgFriendNameColor: '#ff9b35', speakirpgPartyNameColor: '#4da3ff' }, loadPlayerNameColors);
        for (const [input, key] of [[friendNameColorInput, 'speakirpgFriendNameColor'], [partyNameColorInput, 'speakirpgPartyNameColor']]) {
            if (!input) continue;
            const save = () => chrome.storage.local.set({ [key]: input.value });
            input.addEventListener('input', save);
            input.addEventListener('change', save);
        }
    } catch (_) {}

    // フレンド名・パーティー名の色はCSS変数で適用する。
    const NAME_COLOR_STYLE_ID = 'speakirpg-player-name-colors';
    if (!document.getElementById(NAME_COLOR_STYLE_ID)) {
        const style = document.createElement('style');
        style.id = NAME_COLOR_STYLE_ID;
        style.textContent = `
            .sr-chatbox__sender--friend,
            .sr-chatbox__sender--フレンド,
            .sr-chatbox__row.speakirpg-friend-row .sr-chatbox__sender,
            .sr-chatbox__sender[data-player-type="friend"],
            .sr-chatbox__sender[data-relation="friend"] {
                color: var(--speakirpg-friend-name-color, #ff9b35) !important;
            }
            .sr-chatbox__sender--party,
            .sr-chatbox__sender--パーティ,
            .sr-chatbox__sender--パーティー,
            .sr-chatbox__row.speakirpg-party-row .sr-chatbox__sender,
            .sr-chatbox__sender[data-player-type="party"],
            .sr-chatbox__sender[data-relation="party"] {
                color: var(--speakirpg-party-name-color, #4da3ff) !important;
            }
        `;
        (document.head || document.documentElement).appendChild(style);
    }
    const playerNameColorState = { friend: '#ff9b35', party: '#4da3ff' };
    function applyPlayerNameColors(values = {}) {
        if (validPlayerColor(values.speakirpgFriendNameColor)) playerNameColorState.friend = values.speakirpgFriendNameColor;
        if (validPlayerColor(values.speakirpgPartyNameColor)) playerNameColorState.party = values.speakirpgPartyNameColor;
        document.documentElement.style.setProperty('--speakirpg-friend-name-color', playerNameColorState.friend);
        document.documentElement.style.setProperty('--speakirpg-party-name-color', playerNameColorState.party);
        if (typeof schedulePlayerNameColorRefresh === 'function') schedulePlayerNameColorRefresh();
    }
    try {
        chrome.storage.local.get(['speakirpgFriendNameColor', 'speakirpgPartyNameColor'], applyPlayerNameColors);
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area !== 'local') return;
            const values = {};
            if (changes.speakirpgFriendNameColor) values.speakirpgFriendNameColor = changes.speakirpgFriendNameColor.newValue;
            if (changes.speakirpgPartyNameColor) values.speakirpgPartyNameColor = changes.speakirpgPartyNameColor.newValue;
            if (Object.keys(values).length) {
                applyPlayerNameColors(values);
                if (values.speakirpgFriendNameColor && friendNameColorInput) friendNameColorInput.value = values.speakirpgFriendNameColor;
                if (values.speakirpgPartyNameColor && partyNameColorInput) partyNameColorInput.value = values.speakirpgPartyNameColor;
            }
        });
    } catch (_) {}

    // ゲーム側はチャット行やパーティー欄を再描画する際に名前色をinline styleで
    // 白へ戻すことがあるため、フレンド/パーティー判定クラスが付いた名前へ
    // 保存色を !important で再適用する。変更監視は対象名だけに限定し、無限更新を防ぐ。
    const playerNameInlineColorRecords = new WeakMap();
    const FRIEND_NAME_COLOR_SELECTOR = [
        '.sr-chatbox__sender--friend',
        '.sr-chatbox__sender--フレンド',
        '.sr-chatbox__sender[data-player-type="friend"]',
        '.sr-chatbox__sender[data-relation="friend"]',
        '.sr-chatbox__row.speakirpg-friend-row .sr-chatbox__sender'
    ].join(',');
    const PARTY_NAME_COLOR_SELECTOR = [
        '.sr-chatbox__sender--party',
        '.sr-chatbox__sender--パーティ',
        '.sr-chatbox__sender--パーティー',
        '.sr-chatbox__sender[data-player-type="party"]',
        '.sr-chatbox__sender[data-relation="party"]',
        '.sr-chatbox__row.speakirpg-party-row .sr-chatbox__sender'
    ].join(',');
    // 実際のゲームDOMでは --フレンド / --パーティー のように日本語の
    // modifier class が付く版があるため、クラス名を直接調べて分類する。
    function getPlayerNameColorType(element) {
        if (!(element instanceof Element)) return null;
        if (!element.matches('.sr-chatbox__sender')) return null;
        const classes = [...element.classList];
        if (classes.some(name => name.includes('フレンド'))) return 'friend';
        if (classes.some(name => name.includes('パーティ'))) return 'party';
        if (element.matches(FRIEND_NAME_COLOR_SELECTOR)) return 'friend';
        if (element.matches(PARTY_NAME_COLOR_SELECTOR)) return 'party';
        return null;
    }
    function enforcePlayerNameColor(element, color) {
        if (!(element instanceof HTMLElement)) return;
        if (!playerNameInlineColorRecords.has(element)) {
            playerNameInlineColorRecords.set(element, {
                value: element.style.getPropertyValue('color'),
                priority: element.style.getPropertyPriority('color')
            });
        }
        if (element.style.getPropertyValue('color').trim().toLowerCase() !== color.toLowerCase() ||
            element.style.getPropertyPriority('color') !== 'important') {
            element.style.setProperty('color', color, 'important');
        }
    }
    function restorePlayerNameColor(element) {
        const saved = playerNameInlineColorRecords.get(element);
        if (!saved) return;
        if (saved.value) element.style.setProperty('color', saved.value, saved.priority);
        else element.style.removeProperty('color');
        playerNameInlineColorRecords.delete(element);
    }
    function refreshPlayerNameColorTargets() {
        const active = new Set();
        document.querySelectorAll('.sr-chatbox__sender').forEach(element => {
            if (element.closest('.speakirpg-gmdt-sender')) return;
            const type = getPlayerNameColorType(element);
            if (!type) return;
            active.add(element);
            enforcePlayerNameColor(element, playerNameColorState[type]);
        });
        // マーカーが外れた要素だけ、適用前のinline色へ戻す。
        // WeakMapは列挙できないため、監視対象として保持したSetを別途管理する。
        for (const element of [...playerNameColorObservedElements]) {
            if (!element.isConnected || !active.has(element)) {
                restorePlayerNameColor(element);
                playerNameColorObservedElements.delete(element);
            }
        }
        for (const element of active) playerNameColorObservedElements.add(element);
    }
    const playerNameColorObservedElements = new Set();
    let playerNameColorRefreshQueued = false;
    function schedulePlayerNameColorRefresh() {
        if (playerNameColorRefreshQueued) return;
        playerNameColorRefreshQueued = true;
        requestAnimationFrame(() => {
            playerNameColorRefreshQueued = false;
            refreshPlayerNameColorTargets();
        });
    }
    const playerNameColorObserver = new MutationObserver(records => {
        let relevant = false;
        for (const record of records) {
            if (record.type === 'childList') {
                const changedNodes = [...record.addedNodes, ...record.removedNodes];
                if (changedNodes.some(node => node instanceof Element &&
                    (node.matches('.sr-chatbox__sender') ||
                     node.querySelector('.sr-chatbox__sender')))) {
                    relevant = true;
                    break;
                }
            } else if (record.type === 'attributes' && record.target instanceof Element &&
                (record.target.matches('.sr-chatbox__sender') ||
                 getPlayerNameColorType(record.target))) {
                relevant = true;
                break;
            }
        }
        if (relevant) schedulePlayerNameColorRefresh();
    });
    playerNameColorObserver.observe(document.documentElement, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: ['class', 'style', 'data-player-type', 'data-relation']
    });
    refreshPlayerNameColorTargets();

    function cleanMentionName(value) {
        // プレイヤー名は最初の半角スペースまで。後続の称号・状態表示は含めない。
        const firstToken = String(value || '').trim().split(' ')[0] || '';
        return firstToken.replace(/^\[|\]$/g, '').trim();
    }

    function getMyMentionNames() {
        const names = new Set();

        // 自分の名前はゲーム画面左下のプレイヤーカードから取得する。
        // 例: .sr-dock__left .sr-player-card__name -> natta07nata
        document.querySelectorAll('.sr-dock__left .sr-player-card__name, .sr-player-card__name').forEach(nameElement => {
            const playerName = cleanMentionName(nameElement.textContent);
            if (playerName) names.add(playerName);
        });

        // 互換用に、チャット側が自分の投稿へ付与する名前情報も併用する。
        document.querySelectorAll('.sr-chatbox__row[data-player-name] .sr-chatbox__sender--mine').forEach(sender => {
            const row = sender.closest('.sr-chatbox__row');
            const accountName = cleanMentionName(row?.getAttribute('data-player-name'));
            const visibleName = cleanMentionName(sender.textContent);
            if (accountName) names.add(accountName);
            if (visibleName) names.add(visibleName);
        });
        return [...names].filter(Boolean);
    }

    function isMentionedInText(text, names) {
        if (!text || !names.length) return false;
        return names.some(name => {
            const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            try {
                return new RegExp(`(^|[^\\p{L}\\p{N}_])@${escaped}(?=$|[^A-Za-z0-9_.-])`, 'iu').test(text);
            } catch (_) {
                return new RegExp(`(^|\\W)@${escaped}(?=$|\\W)`, 'i').test(text);
            }
        });
    }

    let myProfessionMentionCache = '';

    // プレイヤーカードの職業アイコンはCanvas描画で文字情報を持たないため、
    // 役職ポップアップの各アイコン画像とCanvas画素を照合し、役職名との対応を保存する。
    // 一度対応を学習すれば、以後ポップアップを開かなくてもカードのアイコンだけで判定できる。
    const professionIconStorageKey = 'speakirpg-profession-icon-map-v1';
    // Canvasごとに直近の画素データと署名を保持する。
    // ゲーム所有Canvasの2Dコンテキストには触れず、読み取り専用オフスクリーンCanvasへ
    // drawImage()で転写してから画素を読む。これにより既存コンテキストの属性/状態を壊さない。
    const professionCanvasSignatureCache = new WeakMap();
    const professionReadbackCanvasCache = new WeakMap();

    function getProfessionCanvasSignature(canvas) {
        if (!(canvas instanceof HTMLCanvasElement) || !canvas.width || !canvas.height) return '';
        try {
            const width = canvas.width;
            const height = canvas.height;
            if (!width || !height) return '';

            let readback = professionReadbackCanvasCache.get(canvas);
            if (!readback) {
                const offscreen = document.createElement('canvas');
                const context = offscreen.getContext('2d', { willReadFrequently: true });
                if (!context) return '';
                readback = { canvas: offscreen, context, width: 0, height: 0 };
                professionReadbackCanvasCache.set(canvas, readback);
            }

            // 元Canvasのサイズ変更にも追従。オフスクリーン側だけをリサイズする。
            if (readback.width !== width || readback.height !== height) {
                readback.canvas.width = width;
                readback.canvas.height = height;
                readback.width = width;
                readback.height = height;
            }

            const ctx = readback.context;
            ctx.clearRect(0, 0, width, height);
            ctx.drawImage(canvas, 0, 0, width, height);

            // 署名計算1回につきgetImageData()は必ず1回。
            const imageData = ctx.getImageData(0, 0, width, height);
            const pixels = imageData.data;
            const previous = professionCanvasSignatureCache.get(canvas);

            // キャッシュは前回の全画素と比較するため、画素が変化した場合は必ず再計算。
            if (previous && previous.width === width && previous.height === height &&
                previous.pixels.length === pixels.length) {
                let unchanged = true;
                for (let i = 0; i < pixels.length; i++) {
                    if (pixels[i] !== previous.pixels[i]) {
                        unchanged = false;
                        break;
                    }
                }
                if (unchanged) return previous.signature;
            }

            // 既存の10×10サンプリングと量子化方式を維持。
            const size = 10;
            const values = [];
            for (let gy = 0; gy < size; gy++) {
                const y0 = Math.floor(gy * height / size);
                const y1 = Math.max(y0 + 1, Math.floor((gy + 1) * height / size));
                for (let gx = 0; gx < size; gx++) {
                    const x0 = Math.floor(gx * width / size);
                    const x1 = Math.max(x0 + 1, Math.floor((gx + 1) * width / size));
                    let r = 0, g = 0, b = 0, a = 0, count = 0;
                    for (let y = y0; y < Math.min(height, y1); y++) {
                        for (let x = x0; x < Math.min(width, x1); x++) {
                            const offset = (y * width + x) * 4;
                            r += pixels[offset];
                            g += pixels[offset + 1];
                            b += pixels[offset + 2];
                            a += pixels[offset + 3];
                            count++;
                        }
                    }
                    if (!count) return '';
                    values.push(
                        Math.round(r / count / 32),
                        Math.round(g / count / 32),
                        Math.round(b / count / 32),
                        Math.round(a / count / 32)
                    );
                }
            }

            const signature = values.join(',');
            professionCanvasSignatureCache.set(canvas, {
                width,
                height,
                pixels: new Uint8ClampedArray(pixels),
                signature
            });
            return signature;
        } catch (_) {
            // サイズ0、tainted canvas、描画/読み取り失敗は識別不能として扱い、
            // 翻訳拡張機能全体の処理は継続する。
            return '';
        }
    }
    function loadProfessionIconMap() {
        try { return JSON.parse(localStorage.getItem(professionIconStorageKey) || '{}') || {}; }
        catch (_) { return {}; }
    }
    function saveProfessionIconRole(canvas, role) {
        const signature = getProfessionCanvasSignature(canvas);
        if (!signature || !role) return;
        const map = loadProfessionIconMap();
        map[signature] = role;
        try { localStorage.setItem(professionIconStorageKey, JSON.stringify(map)); } catch (_) {}
    }
    function lookupProfessionIconRole(canvas) {
        const signature = getProfessionCanvasSignature(canvas);
        if (!signature) return '';
        const map = loadProfessionIconMap();
        if (map[signature]) return map[signature];
        // Canvasの寸法違い・描画アンチエイリアス差を考慮し、近似画像も照合する。
        const current = signature.split(',').map(Number);
        let bestRole = '', bestScore = Infinity;
        for (const [savedSignature, role] of Object.entries(map)) {
            const saved = savedSignature.split(',').map(Number);
            if (saved.length !== current.length) continue;
            let score = 0;
            for (let i = 0; i < current.length; i++) score += Math.abs(current[i] - saved[i]);
            score /= current.length;
            if (score < bestScore) { bestScore = score; bestRole = role; }
        }
        return bestScore <= 1.8 ? bestRole : '';
    }

    function getMyProfessionMentionName() {
        const knownRoles = ['アタッカー', 'タンク', 'ヒーラー'];
        const normalizeRole = value => {
            const cleaned = String(value || '').replace(/\s+/g, ' ').trim();
            return knownRoles.find(role => cleaned === role || cleaned.includes(role)) || '';
        };
        const card = document.querySelector('.sr-dock__left .sr-player-card, .sr-player-card');
        const playerIcon = card?.querySelector('.sr-player-card__class-badge .sr-class-icon, .sr-player-card__class-badge canvas, .sr-class-icon');

        // 役職ポップアップが開いている場合、各役職のラベルとアイコン画像の対応を学習する。
        const popovers = [...document.querySelectorAll('.sr-potion-popover')];
        for (const popover of popovers) {
            const visible = popover.style.display !== 'none' && getComputedStyle(popover).display !== 'none';
            if (!visible) continue;
            for (const item of popover.querySelectorAll('.sr-potion-popover__item')) {
                const role = normalizeRole(item.querySelector('.sr-list-item__title, .sr-potion-popover__title')?.textContent);
                const icon = item.querySelector('canvas.sr-class-icon, canvas');
                if (role && icon) saveProfessionIconRole(icon, role);
            }
            const selected = popover.querySelector('.sr-potion-popover__item--selected .sr-list-item__title, .sr-potion-popover__item--selected .sr-potion-popover__title');
            const selectedRole = normalizeRole(selected?.textContent);
            if (selectedRole) {
                myProfessionMentionCache = selectedRole;
                // カード側のアイコンにも同じ役職名を直接ひも付けておく。
                if (playerIcon) saveProfessionIconRole(playerIcon, selectedRole);
                return selectedRole;
            }
        }

        // ポップアップが閉じていても、常時表示されるプレイヤーカードのCanvas画像から役職を復元。
        const iconRole = lookupProfessionIconRole(playerIcon);
        if (iconRole) {
            myProfessionMentionCache = iconRole;
            return iconRole;
        }

        // バッジに文字属性が付与されているゲーム版にも対応。
        if (card) {
            const badgeCandidates = [...card.querySelectorAll('.sr-player-card__class-badge, [class*="class-badge"], [data-class], [data-job], [data-profession]')];
            for (const el of badgeCandidates) {
                const values = [el.getAttribute('data-class-name'), el.getAttribute('data-class'), el.getAttribute('data-classname'), el.getAttribute('data-job-name'), el.getAttribute('data-job'), el.getAttribute('data-profession-name'), el.getAttribute('data-profession'), el.getAttribute('aria-label'), el.getAttribute('data-tooltip'), el.getAttribute('data-tooltip-content'), el.textContent];
                for (const value of values) {
                    const role = normalizeRole(value);
                    if (role) { myProfessionMentionCache = role; if (playerIcon) saveProfessionIconRole(playerIcon, role); return role; }
                }
            }
        }
        return myProfessionMentionCache;
    }

    // 設定 > 操作 の復活キーを読み取る。
    // 設定パネルや「操作」タブが非表示でも、ゲームがDOMに保持している設定行を直接参照する。
    function getReviveKeyFromControls() {
        const keyPattern = /^(?:キー\s*)?([A-Z0-9]|F\d{1,2}|SPACE|SHIFT|CTRL|ALT|ENTER|TAB|ESC|END|HOME|INSERT|DELETE|PAGEUP|PAGEDOWN)$/i;
        const normalizeKey = value => {
            const match = String(value || '').trim().match(keyPattern);
            return match ? match[1].toUpperCase() : '';
        };

        // .sr-panel が display:none、操作ページが hidden の場合も対象にする。
        const pages = [...document.querySelectorAll('.sr-settings__page')];
        const roots = pages.length ? pages : [...document.querySelectorAll('.sr-panel')];
        for (const root of roots) {
            const rows = root.querySelectorAll('.sr-panel__row');
            for (const row of rows) {
                const label = row.querySelector('.sr-panel__row-label');
                if (!label || !/^(?:復活|revive)$/i.test((label.textContent || '').trim())) continue;

                // 現行ゲームDOMでは、項目名の次のspanが割り当てキー。
                const valueEl = label.nextElementSibling;
                const directKey = normalizeKey(valueEl?.getAttribute('data-key') || valueEl?.textContent);
                if (directKey) return directKey;

                // DOM構造が変わった場合に備えた代替取得。
                const keyEl = row.querySelector('kbd, [data-key], [class*="keybind"], [class*="key-bind"], input');
                const nestedKey = normalizeKey(keyEl?.getAttribute('data-key') || keyEl?.value || keyEl?.textContent);
                if (nestedKey) return nestedKey;

                const text = String(row.textContent || '').replace(label.textContent || '', ' ');
                const fallback = text.match(/\b(SPACE|SHIFT|CTRL|ALT|ENTER|TAB|ESC|END|HOME|INSERT|DELETE|PAGEUP|PAGEDOWN|F\d{1,2}|[A-Z0-9])\b/i);
                if (fallback) return fallback[1].toUpperCase();
            }
        }

        // 古いDOM形式向けのフォールバック。
        for (const row of document.querySelectorAll('.sr-panel__row, .sr-list-item')) {
            if (!/復活|revive/i.test(row.textContent || '')) continue;
            const keyEl = row.querySelector('kbd, [data-key], [class*="keybind"], [class*="key-bind"], input');
            const raw = keyEl?.getAttribute('data-key') || keyEl?.value || keyEl?.textContent || '';
            const key = normalizeKey(raw);
            if (key) return key;
        }
        return '';
    }

    function refreshReviveKeyLabel(root = document) {
        const labels = [];
        const selector = '.sr-player-card__revive-pill, .sr-hp-gauge__dead-overlay';
        if (root instanceof Element && root.matches(selector)) labels.push(root);
        root.querySelectorAll?.(selector).forEach(el => labels.push(el));
        if (!labels.length) return;
        const key = getReviveKeyFromControls();
        for (const labelEl of labels) {
            const existing = (labelEl.textContent || '').match(/([A-Z0-9]|F\d{1,2})\s*キー/i);
            const reviveKey = key || (existing ? existing[1].toUpperCase() : 'R');
            const label = labelEl.matches('.sr-hp-gauge__dead-overlay')
                ? `戦闘不能 — ${reviveKey}キーで復活`
                : `${reviveKey}キーで復活`;
            if (labelEl.textContent.trim() !== label) labelEl.textContent = label;
        }
    }

    function getCompletedQuestMentionNames() {
        const names = new Set();
        // クエスト一覧の各行を個別に判定する。外側の一覧コンテナ全体を
        // 「受け取り済」と誤認して、未受取クエストまで対象にしない。
        const candidates = new Set(document.querySelectorAll(
            '.sr-list-item, [data-quest-id], [class*="quest-item"], [class*="quest-row"]'
        ));
        for (const item of candidates) {
            const rowText = String(item.textContent || '').replace(/\s+/g, ' ').trim();
            if (!/受け取り済(?:み)?/.test(rowText)) continue;

            const title = item.matches('.sr-list-item__title, [class*="quest-title"], [class*="quest-name"]')
                ? item
                : item.querySelector('.sr-list-item__title, [class*="quest-title"], [class*="quest-name"], [class*="__title"], [class*="__name"]');
            const name = cleanMentionName(title?.textContent || '');
            if (!name || /^(クエスト|受け取り済み?|完了)$/.test(name)) continue;
            names.add(name);
        }
        return [...names];
    }

    function getSpecialMentionHighlightTargets() {
        const targets = [];
        const channel = getCurrentChannelNumber();
        if (channel !== null) targets.push({ name: `チャンネル${channel}`, pattern: `チャンネル\\s*${channel}`, kind: 'channel' });
        const profession = getMyProfessionMentionName();
        if (profession) targets.push({ name: profession, kind: 'profession' });
        getCompletedQuestMentionNames().forEach(name => targets.push({ name, kind: 'quest' }));
        // @設定 と @イベント は意図的に対象外。
        return targets;
    }

    // ショップ内ではメンション機能を無効化する。
    function isInsideShop(element) {
        return !!element?.closest('.sr-shop, .sr-shop-panel, .sr-shop-modal, [data-panel="shop"], [class*="shop"]');
    }

    function refreshMentionHighlights(root = document) {
        const names = getMyMentionNames();
        const specialTargets = getSpecialMentionHighlightTargets();
        const allTargets = [
            ...names.map(name => ({ name, kind: 'player' })),
            ...specialTargets
        ];
        const rows = [];
        if (root instanceof Element && root.matches('.sr-chatbox__row')) rows.push(root);
        root.querySelectorAll?.('.sr-chatbox__row').forEach(row => rows.push(row));
        for (const row of rows) {
            if (isInsideShop(row)) continue;
            const body = row.querySelector('.sr-chatbox__body-text');
            if (!body) continue;
            const text = body.textContent || '';
            const signature = `${allTargets.map(item => `${item.kind}:${item.name}`).join('\u001f')}\u001e${text}`;
            if (body.dataset.speakirpgMentionSignature === signature) continue;

            // 前回追加した装飾だけを外し、メッセージ本文の元の色・装飾は維持する。
            body.querySelectorAll('.speakirpg-mentioned-name').forEach(span => {
                span.replaceWith(document.createTextNode(span.textContent || ''));
            });
            if (!allTargets.length || !text) {
                body.dataset.speakirpgMentionSignature = signature;
                continue;
            }

            const sortedTargets = [...allTargets].sort((a, b) => b.name.length - a.name.length);
            const escapedNames = sortedTargets.map(item => item.pattern || item.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
            let mentionRegex;
            try {
                // 自分の名前・現在チャンネル・自分の職業へのメンションを本文内で強調。
                mentionRegex = new RegExp(`(@(?:${escapedNames.join('|')}))(?=$|[^A-Za-z0-9_.-])`, 'giu');
            } catch (_) {
                mentionRegex = new RegExp(`(@(?:${escapedNames.join('|')}))(?=$|[^A-Za-z0-9_])`, 'gi');
            }

            const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
                acceptNode(node) {
                    if (!node.nodeValue || !node.nodeValue.includes('@')) return NodeFilter.FILTER_REJECT;
                    if (node.parentElement?.closest('.speakirpg-mentioned-name')) return NodeFilter.FILTER_REJECT;
                    return NodeFilter.FILTER_ACCEPT;
                }
            });
            const textNodes = [];
            while (walker.nextNode()) textNodes.push(walker.currentNode);
            for (const node of textNodes) {
                const source = node.nodeValue || '';
                mentionRegex.lastIndex = 0;
                let match;
                let cursor = 0;
                let changed = false;
                const fragment = document.createDocumentFragment();
                while ((match = mentionRegex.exec(source)) !== null) {
                    const mention = match[1] || '';
                    const start = match.index;
                    if (start > cursor) fragment.appendChild(document.createTextNode(source.slice(cursor, start)));
                    const span = document.createElement('span');
                    const matchedTarget = sortedTargets.find(item => item.kind === 'channel'
                        ? new RegExp(`^(?:${item.pattern})$`, 'i').test(mention.slice(1))
                        : mention.slice(1).toLowerCase() === item.name.toLowerCase());
                    span.className = 'speakirpg-mentioned-name';
                    if (matchedTarget?.kind === 'channel') span.classList.add('speakirpg-channel-mention');
                    if (matchedTarget?.kind === 'profession') span.classList.add('speakirpg-profession-mention');
                    if (matchedTarget?.kind === 'quest') span.classList.add('speakirpg-quest-mention');
                    span.textContent = mention;
                    fragment.appendChild(span);
                    cursor = start + mention.length;
                    changed = true;
                }
                if (changed) {
                    if (cursor < source.length) fragment.appendChild(document.createTextNode(source.slice(cursor)));
                    node.replaceWith(fragment);
                }
            }
            // childList監視が装飾を再処理し続けないよう、加工後の本文で署名を確定。
            body.dataset.speakirpgMentionSignature = `${allTargets.map(item => `${item.kind}:${item.name}`).join('\u001f')}\u001e${body.textContent || ''}`;
        }
        refreshLargeNumberDisplay(root);
    }

    function getMentionNameFromElement(element) {
        const row = element.closest('.sr-chatbox__row');
        const target = element.closest('.sr-party-target');
        const candidates = [
            element.getAttribute('data-player-name'),
            element.getAttribute('data-username'),
            element.getAttribute('data-name'),
            row?.getAttribute('data-player-name'),
            target?.getAttribute('data-player-name'),
            target?.getAttribute('data-username'),
            target?.getAttribute('data-name')
        ];
        for (const candidate of candidates) {
            const name = cleanMentionName(candidate);
            if (name) return name;
        }
        return cleanMentionName(element.textContent);
    }

    function insertMention(name) {
        const input = document.querySelector('.sr-chatbox__input');
        if (!input) return;
        const mention = `@${name}`;
        const start = Number.isInteger(input.selectionStart) ? input.selectionStart : input.value.length;
        const end = Number.isInteger(input.selectionEnd) ? input.selectionEnd : start;
        const before = input.value.slice(0, start);
        const after = input.value.slice(end);
        const prefix = before && !/\s$/.test(before) ? ' ' : '';
        // メンション直後には必ず半角スペースを1つ確保する。
        const suffix = after.startsWith(' ') ? '' : ' ';
        const inserted = `${prefix}${mention}${suffix}`;
        if (typeof input.setRangeText === 'function') {
            input.setRangeText(inserted, start, end, 'end');
        } else {
            input.value = before + inserted + after;
            const caret = before.length + inserted.length;
            input.setSelectionRange(caret, caret);
        }
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: inserted }));
        input.focus();
    }

    // 特殊メンションを実プレイヤー名へ展開する。
    function getMyMentionName() {
        return getMyMentionNames()[0] || '';
    }

    function getPartyMentionNames() {
        const names = new Set();
        const self = getMyMentionName();
        if (self) names.add(self);
        document.querySelectorAll('.sr-party__list .sr-party__name, .sr-party__list .sr-party-target__name, .sr-party__member .sr-party__name, .sr-party__member [data-player-name], .sr-party__member [data-username]').forEach(el => {
            const name = cleanMentionName(el.getAttribute('data-player-name') || el.getAttribute('data-username') || el.textContent);
            if (name) names.add(name);
        });
        return [...names];
    }

    function getChatParticipantNames() {
        const names = new Set();
        const selfNames = new Set(getMyMentionNames().map(n => n.toLowerCase()));
        document.querySelectorAll('.sr-chatbox__row').forEach(row => {
            const sender = row.querySelector('.sr-chatbox__sender');
            const name = cleanMentionName(row.getAttribute('data-player-name') || sender?.textContent);
            if (name && !selfNames.has(name.toLowerCase())) names.add(name);
        });
        return [...names];
    }

    function getChannelPanel() {
        // 実際のゲームDOMではチャンネル変更パネルは #app の子孫。
        // display:none の状態でもDOMから取得する（可視判定は行わない）。
        const app = document.querySelector('#app');
        const roots = app ? [app] : [document];
        for (const root of roots) {
            const panels = [...root.querySelectorAll('.sr-panel')];
            const panel = panels.find(item =>
                /チャンネル(?:変更)?/.test(item.querySelector('.sr-panel__title')?.textContent || '')
            );
            if (panel) return panel;
        }
        return null;
    }

    function getChannelNumberFromText(value) {
        const match = String(value || '').replace(/\s+/g, ' ').match(/(?:チャンネル|channel)\s*#?\s*(\d+)/i);
        return match ? Number(match[1]) : null;
    }

    function isChannelListRow(row) {
        if (!(row instanceof Element) || !row.matches('.sr-list-item, [role="listitem"]')) return false;
        const title = row.querySelector('.sr-list-item__title, [class*="channel-title"], [class*="channel-name"]');
        const action = row.querySelector('.sr-list-item__action button, button');
        const channelTitle = String(title?.textContent || '').replace(/\s+/g, ' ').trim();
        const actionText = String(action?.textContent || '').replace(/\s+/g, ' ').trim();
        return getChannelNumberFromText(channelTitle) !== null
            && !!action
            && /^(移動|現在のチャンネル)$/.test(actionText);
    }

    function isChannelListElement(element) {
        const el = element instanceof Element ? element : element?.parentElement;
        if (!el) return false;
        const row = el.closest('.sr-list-item');
        if (row && isChannelListRow(row)) return true;
        // ゲーム側が一覧を .sr-panel の外側/ポータルに描画する場合も拾う。
        const rows = el.querySelectorAll?.('.sr-list-item') || [];
        return [...rows].some(isChannelListRow);
    }

    function isChannelPanelElement(element) {
        const el = element instanceof Element ? element : element?.parentElement;
        if (!el) return false;
        const panel = el.closest('.sr-panel');
        return (!!panel && /チャンネル(?:変更)?/.test(panel.querySelector('.sr-panel__title')?.textContent || ''))
            || isChannelListElement(el);
    }

    // 非表示パネルの一覧は移動直後に古い内容を保持するため、
    // 「移動」ボタンを押したときの移動先を暫定的な現在地として保持する。
    // パネルが次回更新されて移動先が「現在のチャンネル」になれば実DOMに同期する。
    let channelMoveOverride = null;

    function getCurrentChannelNumber() {
        // 設定 > チャンネルの一覧は、パネルの開閉や表示形式によって
        // .sr-panel / .sr-list-item の外側に描画される場合がある。
        // まず「現在のチャンネル」ボタンから近傍の行をたどって現在地を読む。
        const currentButtons = [...document.querySelectorAll('button')].filter(button =>
            String(button.textContent || '').replace(/\s+/g, ' ').trim() === '現在のチャンネル'
        );
        for (const button of currentButtons) {
            let candidate = button;
            for (let depth = 0; candidate && depth < 6; depth++, candidate = candidate.parentElement) {
                const title = candidate.querySelector?.('.sr-list-item__title, [class*="channel-title"], [class*="channel-name"]');
                const fromTitle = getChannelNumberFromText(title?.textContent);
                if (fromTitle !== null) {
                    const row = button.closest('.sr-list-item, [role="listitem"]');
                    if (channelMoveOverride !== null && channelMoveOverride !== fromTitle) continue;
                    if (channelMoveOverride === fromTitle) channelMoveOverride = null;
                    return fromTitle;
                }
                const fromText = getChannelNumberFromText(candidate.textContent);
                if (fromText !== null && candidate !== document.body && candidate !== document.documentElement) {
                    if (channelMoveOverride !== null && channelMoveOverride !== fromText) continue;
                    if (channelMoveOverride === fromText) channelMoveOverride = null;
                    return fromText;
                }
            }
        }

        // 従来DOM形式も維持。非表示のチャンネル変更パネルを優先する。
        const panel = getChannelPanel();
        const roots = panel ? [panel, document] : [document];
        const seen = new Set();
        for (const root of roots) {
            for (const row of root.querySelectorAll('.sr-list-item, [role="listitem"]')) {
                if (seen.has(row)) continue;
                seen.add(row);
                if (!isChannelListRow(row)) continue;
                const button = row.querySelector('.sr-list-item__action button, button');
                const buttonText = String(button?.textContent || '').replace(/\s+/g, ' ').trim();
                if (buttonText !== '現在のチャンネル') continue;
                const title = row.querySelector('.sr-list-item__title, [class*="channel-title"], [class*="channel-name"]');
                const actualChannel = getChannelNumberFromText(title?.textContent || row.textContent);
                if (actualChannel === null) continue;
                if (channelMoveOverride !== null && channelMoveOverride !== actualChannel) continue;
                if (channelMoveOverride === actualChannel) channelMoveOverride = null;
                return actualChannel;
            }
        }

        // 非表示一覧が古い場合は、クリックされた移動先を優先する。
        if (Number.isInteger(channelMoveOverride)) return channelMoveOverride;

        // 補助的なdata属性・aria属性にも対応。
        const selectors = '[data-current-channel], [data-channel-current="true"], [aria-current="true"][class*="channel"], [class*="current-channel"]';
        for (const el of document.querySelectorAll(selectors)) {
            const value = [el.getAttribute('data-current-channel'), el.getAttribute('data-channel'), el.getAttribute('aria-label'), el.getAttribute('title'), el.textContent].filter(Boolean).join(' ');
            const match = value.match(/(?:チャンネル|channel)\s*#?\s*(\d+)/i);
            if (match) return Number(match[1]);
        }
        return null;
    }

    function expandSpecialMentionTokens(value) {
        const self = getMyMentionName();
        return String(value).replace(/@(Me|My|Party|Random)(?=$|\s|[、。,.!?！？])/giu, (token, kind) => {
            const key = String(kind).replace(/\s+/g, '').toLowerCase();
            if (key === 'me' || key === 'my') return self ? `@${self}` : token;
            if (key === 'party') {
                const names = getPartyMentionNames();
                return names.length ? names.map(name => `@${name}`).join(' ') : token;
            }
            if (key === 'random') {
                const names = getChatParticipantNames();
                if (!names.length) return token;
                return `@${names[Math.floor(Math.random() * names.length)]}`;
            }
            return token;
        });
    }

    const specialMentionInputs = new WeakSet();
    document.addEventListener('input', event => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return;
        if (!input.matches('.sr-chatbox__input') || input.isComposing || specialMentionInputs.has(input)) return;
        const start = input.selectionStart;
        const end = input.selectionEnd;
        const original = input.value;
        const expanded = expandSpecialMentionTokens(original);
        if (expanded === original) return;
        // 入力途中の @Me 等は確定前に置換しない。空白・句読点が入力された時点で展開する。
        specialMentionInputs.add(input);
        try {
            const caret = Number.isInteger(start) ? start : original.length;
            const nextCaret = Math.max(0, caret + (expanded.length - original.length));
            input.value = expanded;
            input.setSelectionRange(nextCaret, nextCaret);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        } finally {
            specialMentionInputs.delete(input);
        }
    }, true);

    function isSettingsFriendQuestMentionTarget(element) {
        if (!(element instanceof Element)) return false;
        if (element.closest('.sr-potion-popover') || isInsideShop(element)) return false;
        const row = element.closest('.sr-list-item');
        if (!row || isChannelListRow(row)) return false;
        const panel = element.closest('.sr-panel');
        const panelTitle = String(panel?.querySelector('.sr-panel__title')?.textContent || '').replace(/\s+/g, ' ').trim();
        // 設定内のフレンド/クエスト一覧。ゲーム側の版によっては独立パネルになるため、
        // パネル名が直接「フレンド」「クエスト」の場合も対象にする。
        return !!element.closest('.sr-settings__page') || /設定|フレンド|クエスト/.test(panelTitle);
    }

    document.addEventListener('click', event => {
        if (!(event.target instanceof Element)) return;
        if (event.target.closest('.sr-potion-popover')) return;
        const nameElement = event.target.closest('.sr-chatbox__sender, .sr-party-target__name, .sr-panel .sr-list-item__title.speakirpg-mention-clickable');
        if (!nameElement || isInsideShop(nameElement)) return;

        // チャンネル変更パネルのチャンネル名は、移動ボタンとは別に
        // クリックで「@チャンネルN」をチャット入力欄へ挿入できるようにする。
        // 移動ボタン自体のクリック処理には介入しない。
        if (nameElement.matches('.sr-list-item__title')) {
            const row = nameElement.closest('.sr-list-item, [role="listitem"]');
            if (row && isChannelListRow(row)) {
                const channel = getChannelNumberFromText(nameElement.textContent);
                if (channel === null) return;
                event.preventDefault();
                event.stopPropagation();
                insertMention(`チャンネル${channel}`);
                return;
            }
            if (!isSettingsFriendQuestMentionTarget(nameElement)) return;
        }
        const name = getMentionNameFromElement(nameElement);
        if (!name) return;
        event.preventDefault();
        event.stopPropagation();
        insertMention(name);
    }, true);

    function markMentionClickTargets(root = document) {
        const targets = [];
        root.querySelectorAll?.('.sr-chatbox__sender, .sr-party-target__name, .sr-panel .sr-list-item__title').forEach(el => targets.push(el));
        if (root instanceof Element && root.matches('.sr-chatbox__sender, .sr-party-target__name, .sr-panel .sr-list-item__title')) targets.push(root);
        for (const el of targets) {
            if (isInsideShop(el)) continue;
            // 設定 > フレンド/クエストの一覧名もクリックでメンション入力へ戻す。
            // チャンネル一覧や通常設定の操作ラベルには適用しない。
            if (el.matches('.sr-panel .sr-list-item__title') && !el.closest('.sr-potion-popover')) {
                const row = el.closest('.sr-list-item, [role="listitem"]');
                // チャンネル変更画面のチャンネル名もクリックメンション対象。
                // 「移動」ボタンは対象に含めず、従来のチャンネル移動操作を維持する。
                if (row && isChannelListRow(row)) {
                    el.classList.add('speakirpg-mention-clickable');
                    if (!el.hasAttribute('title')) el.title = 'クリックしてメンション';
                    continue;
                }
                if (!isSettingsFriendQuestMentionTarget(el)) continue;
                el.classList.add('speakirpg-mention-clickable');
                if (!el.hasAttribute('title')) el.title = 'クリックしてメンション';
                continue;
            }
            el.classList.add('speakirpg-mention-clickable');
            if (!el.hasAttribute('title')) el.title = 'クリックしてメンション';
        }
    }


// ========================================
// パーティーメンバー死亡判定・名前を赤色にする
// ========================================

(() => {
    'use strict';

    const STYLE_ID = 'sr-party-death-style';

    // 死亡時の名前の色
    if (!document.getElementById(STYLE_ID)) {
        const style = document.createElement('style');
        style.id = STYLE_ID;

        style.textContent = `
            .sr-party__name.sr-player-dead {
                color: #ff3030 !important;
                font-weight: bold !important;
                text-shadow: 0 0 4px rgba(255, 0, 0, 0.35);
            }
        `;

        document.head.appendChild(style);
    }

    function checkPartyDeaths() {
        const members = document.querySelectorAll(
            '.sr-party__member'
        );

        members.forEach(member => {
            const name = member.querySelector(
                '.sr-party__name'
            );

            const hp = member.querySelector(
                '.sr-party__hp-fill'
            );

            if (!name || !hp) return;

            // HPゲージの幅を取得
            const inlineWidth = hp.style.width;
            const computedWidth = getComputedStyle(hp).width;

            let hpPercent = null;

            // style="width: 0%;" などから取得
            const match = inlineWidth.match(
                /^\s*([\d.]+)\s*%\s*$/
            );

            if (match) {
                hpPercent = Number(match[1]);
            } else {
                // インライン指定がない場合はゲージの実幅から判定
                const track = hp.closest('.sr-party__hp-track');

                if (track) {
                    const trackWidth = track.getBoundingClientRect().width;
                    const fillWidth = hp.getBoundingClientRect().width;

                    if (trackWidth > 0) {
                        hpPercent = fillWidth / trackWidth * 100;
                    }
                }
            }

            // HPが0なら死亡扱い
            const dead = hpPercent !== null && hpPercent <= 0;

            name.classList.toggle(
                'sr-player-dead',
                dead
            );
        });
    }

    // 初回判定
    checkPartyDeaths();

    // HP変更を監視
    const observer = new MutationObserver(() => {
        checkPartyDeaths();
    });

    function startObserver() {
        const party = document.querySelector('.sr-party__list');

        if (party) {
            observer.observe(party, {
                subtree: true,
                childList: true,
                attributes: true,
                attributeFilter: ['style', 'class']
            });
        }
    }

    startObserver();

    // パーティー一覧が後から生成される場合にも対応
    const pageObserver = new MutationObserver(() => {
        if (!document.querySelector('.sr-party__list')) return;

        startObserver();
        checkPartyDeaths();
    });

    pageObserver.observe(document.body, {
        childList: true,
        subtree: true
    });

    // 念のため定期確認
    setInterval(checkPartyDeaths, 1000);

    console.log('[SpeakiRPG] プレイヤー死亡判定を開始しました');
})();


    ensureUpdateMailNotices();

    // ========================================
    // DOM変更監視
    // ========================================

    // チャット最下部を閲覧中だけ、翻訳による行高変化に追従する。
    // 上の履歴を読んでいる場合はスクロール位置を維持する。
    let chatAutoScrollLog = null;
    let chatWasAtBottom = true;
    let chatScrollResizeObserver = null;
    let chatScrollMutationObserver = null;
    let chatScrollScheduled = false;

    function isChatLogAtBottom(log, tolerance = 48) {
        return !!log && (log.scrollHeight - log.scrollTop - log.clientHeight) <= tolerance;
    }

    function scheduleChatBottomFollow() {
        if (!chatAutoScrollLog || !chatWasAtBottom || chatScrollScheduled) return;
        chatScrollScheduled = true;
        requestAnimationFrame(() => {
            chatScrollScheduled = false;
            if (!chatAutoScrollLog?.isConnected || !chatWasAtBottom) return;
            chatAutoScrollLog.scrollTop = chatAutoScrollLog.scrollHeight;
        });
    }

    function attachChatAutoScroll() {
        const log = document.querySelector('.sr-chatbox__log');
        if (!log || log === chatAutoScrollLog) return;
        chatScrollMutationObserver?.disconnect();
        chatScrollResizeObserver?.disconnect();
        chatAutoScrollLog = log;
        chatWasAtBottom = isChatLogAtBottom(log);
        log.addEventListener('scroll', () => {
            chatWasAtBottom = isChatLogAtBottom(log);
        }, { passive: true });
        chatScrollMutationObserver = new MutationObserver(() => scheduleChatBottomFollow());
        chatScrollMutationObserver.observe(log, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'class'] });
        if (typeof ResizeObserver !== 'undefined') {
            chatScrollResizeObserver = new ResizeObserver(() => scheduleChatBottomFollow());
            chatScrollResizeObserver.observe(log);
            log.querySelectorAll('.sr-chatbox__row').forEach(row => chatScrollResizeObserver.observe(row));
            // 後から追加された行もサイズ監視へ登録
            chatScrollMutationObserver.disconnect();
            chatScrollMutationObserver = new MutationObserver(() => {
                log.querySelectorAll('.sr-chatbox__row').forEach(row => chatScrollResizeObserver.observe(row));
                scheduleChatBottomFollow();
            });
            chatScrollMutationObserver.observe(log, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'class'] });
        }
    }

    attachChatAutoScroll();

    let lastMentionChannel = getCurrentChannelNumber();
    let lastMentionProfession = getMyProfessionMentionName();
    let lastMentionQuestSignature = getCompletedQuestMentionNames().sort().join('\u001f');
    let mentionRefreshFrame = 0;
    function scheduleAllMentionRefresh() {
        if (mentionRefreshFrame) cancelAnimationFrame(mentionRefreshFrame);
        mentionRefreshFrame = requestAnimationFrame(() => {
            mentionRefreshFrame = 0;
            const nextChannel = getCurrentChannelNumber();
            lastMentionChannel = nextChannel;
            lastMentionProfession = getMyProfessionMentionName();
            lastMentionQuestSignature = getCompletedQuestMentionNames().sort().join('\u001f');
            refreshMentionHighlights(document);
        });
    }
    // チャンネル移動はゲーム側の非同期更新を待って複数回再判定する。
    // パネルが閉じたままでも、隠れた一覧の「現在のチャンネル」表示を読み取る。
    function scheduleChannelMentionRefreshBurst() {
        [0, 80, 250, 600, 1200].forEach(delay => setTimeout(scheduleAllMentionRefresh, delay));
    }
    // 役職の選択状態もゲーム側で遅れて反映されることがあるため、
    // ポップアップ表示・選択変更後にチャンネルと同様の遅延再判定を行う。
    function scheduleProfessionMentionRefreshBurst() {
        [0, 80, 250, 600, 1200, 2000, 3000].forEach(delay => setTimeout(scheduleAllMentionRefresh, delay));
    }
    // #app 内の非表示パネルは開閉せずに維持されるため、
    // ゲーム側の非同期レンダリング後も現在地ラベルを定期確認する。
    // 値が変化した場合だけチャット全体のメンション色を再計算する。
    setInterval(() => {
        const channel = getCurrentChannelNumber();
        if (channel !== null && channel !== lastMentionChannel) {
            lastMentionChannel = channel;
            scheduleChannelMentionRefreshBurst();
        }
        // プレイヤーカードのCanvasはDOM属性を変えずに再描画される場合があるため、
        // ポップアップの開閉に依存せず定期的に画像照合し、役職変化を検知する。
        const profession = getMyProfessionMentionName();
        if (profession && profession !== lastMentionProfession) {
            lastMentionProfession = profession;
            scheduleProfessionMentionRefreshBurst();
        }
        // クエストの受け取り状態は非同期で更新されることがあるため、
        // 一覧を開いていない状態も含めて定期確認し、受取直後に色を反映する。
        const questSignature = getCompletedQuestMentionNames().sort().join('\u001f');
        if (questSignature !== lastMentionQuestSignature) {
            lastMentionQuestSignature = questSignature;
            scheduleAllMentionRefresh();
        }
    }, 500);
    document.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const button = target.closest('.sr-list-item__action button');
        const row = button?.closest('.sr-list-item');
        if (!button || !row || !isChannelListRow(row)) return;
        const actionText = String(button.textContent || '').replace(/\s+/g, ' ').trim();
        if (actionText !== '移動' || button.disabled) return;
        const title = String(row.querySelector('.sr-list-item__title')?.textContent || '');
        const match = title.match(/チャンネル\s*(\d+)/);
        if (!match) return;

        const requestedChannel = Number(match[1]);
        const previousChannel = Number.isInteger(lastMentionChannel)
            ? lastMentionChannel
            : getCurrentChannelNumber();
        // ゲーム側のクリック処理が非同期で、非表示パネルのDOMが古いままでも
        // クリック直後からチャットのチャンネルメンションを移動先へ切り替える。
        channelMoveOverride = requestedChannel;
        lastMentionChannel = requestedChannel;
        scheduleChannelMentionRefreshBurst();

        // 移動失敗時は .sr-top-slot のステータストーストに
        // sr-status-toast--visible が付く。クールダウン等の失敗通知なら
        // 移動先の暫定値を破棄し、移動前のチャンネルへ戻す。
        const rollbackFailedMove = () => {
            if (channelMoveOverride !== requestedChannel) return false;
            const failed = [...document.querySelectorAll('.sr-status-toast--visible[role="status"], .sr-status-toast--visible')]
                .some(el => {
                    const message = `${el.getAttribute('title') || ''} ${el.textContent || ''}`.replace(/\s+/g, ' ').trim();
                    return /チャンネル変更.*(?:クールダウン|できません|失敗)|(?:クールダウン|戦闘中).*チャンネル変更|チャンネルを変更できません/.test(message);
                });
            if (!failed) return false;
            channelMoveOverride = Number.isInteger(previousChannel) ? previousChannel : null;
            lastMentionChannel = Number.isInteger(previousChannel) ? previousChannel : null;
            scheduleChannelMentionRefreshBurst();
            return true;
        };
        // トーストのDOM追加・表示切替のタイミング差を吸収するため複数回確認。
        [0, 100, 250, 500, 800, 1200, 2000, 3000].forEach(delay =>
            setTimeout(rollbackFailedMove, delay)
        );
    }, true);

    const observer = new MutationObserver(mutations => {
        if (mutations.some(mutationTouchesMailbox)) ensureUpdateMailNotices();
        attachChatAutoScroll();
        refreshReviveKeyLabel(document);
        const currentMentionChannel = getCurrentChannelNumber();
        if (currentMentionChannel !== lastMentionChannel) scheduleAllMentionRefresh();
        // 非表示ボタンは鉱山HUDの有無に応じて位置を切り替える。
        if (panel.style.display === 'none') updateShowButtonPosition();
        let refreshAllMentions = false;
        for (const mutation of mutations) {
            // チャンネルパネルの内容・現在地ボタン・表示状態が更新されたら、
            // パネルが非表示でも現在チャンネルを読み直してチャット全体を再判定。
            if (isChannelPanelElement(mutation.target)) scheduleChannelMentionRefreshBurst();
            // 役職ポップアップが開いた/選択役職が変わった時点で、取得した役職のメンション色を更新。
            if (mutation.target instanceof Element && mutation.target.closest('.sr-potion-popover')) {
                refreshAllMentions = true;
                scheduleProfessionMentionRefreshBurst();
            }

            if (mutation.type === 'characterData') {
                if (mutation.target.parentElement?.closest('.sr-player-card__name, .sr-player-card__class-badge, [class*="class-badge"], .sr-player-card')) refreshAllMentions = true;
                const target = mutation.target;
                if (isChatSender(target)) { styleGmdtSender(target); applyChatTimestamp(target.parentElement?.closest('.sr-chatbox__row')); }
                if (isChatBody(target)) refreshGmdtHighlights(target.parentElement?.closest('.sr-chatbox__row') || target.parentElement);
                const changedElement = target.parentElement;
                if (changedElement?.closest('.sr-party-target__name')) markMentionClickTargets(changedElement.closest('.sr-party-target__name'));
                if (isChatBody(target)) refreshMentionHighlights(target.parentElement?.closest('.sr-chatbox__row') || target.parentElement);
                // テキストの直接更新はチャット本文/名前だけを監視対象にする。
                // HUDやゲーム画面の頻繁な数値更新で不要な予約を発生させない。
                if (!isExcluded(target) && (
                    isChatBody(target) ||
                    (translateNames && isChatSender(target)) ||
                    isTranslatableInfoPanelNode(target)
                )) {
                    scheduleText(target);
                }
            }

            if (mutation.type === 'childList') {
                for (const added of mutation.addedNodes) {
                    if (added.nodeType === Node.TEXT_NODE) {
                        if (added.parentElement?.closest('.sr-potion-popover')) {
                            refreshAllMentions = true;
                            scheduleProfessionMentionRefreshBurst();
                        }
                        scheduleText(added);
                        const parent = added.parentElement;
                        if (parent?.closest('.sr-party-target__name')) markMentionClickTargets(parent.closest('.sr-party-target__name'));
                        if (parent?.closest('.sr-chatbox__row')) refreshMentionHighlights(parent.closest('.sr-chatbox__row'));
                    } else if (
                        added.nodeType === Node.ELEMENT_NODE
                    ) {
                        // 設定画面が遅れてDOMへ追加された時だけ、チェック一覧を更新する。
                        if (added.matches?.('.sr-settings__page, .sr-settings-panel') ||
                            added.querySelector?.('.sr-settings__page, .sr-settings-panel')) {
                            syncGameSettingsCheckboxes();
                        }
                        if (added.matches?.('.sr-potion-popover, .sr-potion-popover__item, .sr-potion-popover__item--selected') || added.closest?.('.sr-potion-popover')) {
                            refreshAllMentions = true;
                            scheduleProfessionMentionRefreshBurst();
                        }
                        if (added.matches?.('.sr-player-card__name, .sr-player-card__class-badge, [class*="class-badge"], .sr-class-icon, [data-class], [data-job]') || added.querySelector?.('.sr-player-card__name, .sr-player-card__class-badge, [class*="class-badge"], .sr-class-icon, [data-class], [data-job]')) refreshAllMentions = true;
                        registerMineShadowRoots(added);
                        if (added.matches?.(CONFIG.chatSenderSelector)) styleGmdtSender(added);
                        added.querySelectorAll?.(CONFIG.chatSenderSelector).forEach(styleGmdtSender);
                        refreshChatTimestamps(added);
                        refreshGmdtHighlights(added);
                        markMentionClickTargets(added);
                        if (added.matches?.('.sr-chatbox__row') || added.closest?.('.sr-chatbox__log') || added.querySelector?.('.sr-chatbox__row')) {
                            refreshMentionHighlights(added.closest?.('.sr-chatbox__log') || added);
                        }
                        if (
                            added.id === 'speakirpg-translator' ||
                            added.id === 'speakirpg-translator-show'
                        ) {
                            continue;
                        }

                        // パーティー一覧は走査しない
                        if (isExcluded(added)) {
                            continue;
                        }

                        scan(added);
                    }
                }
            }

            if (mutation.type === 'attributes') {
                const el = mutation.target;
                const attr = mutation.attributeName;
                if (el.matches?.('.sr-potion-popover, .sr-potion-popover__item') || el.closest?.('.sr-potion-popover')) {
                    refreshAllMentions = true;
                    scheduleProfessionMentionRefreshBurst();
                }
                if (el.closest?.('.sr-player-card') && (el.matches?.('.sr-class-icon, .sr-player-card__class-badge, [class*="class-badge"], [data-class], [data-job]') || el.closest?.('.sr-player-card__class-badge, [class*="class-badge"]'))) refreshAllMentions = true;

                if ((attr === 'style' || attr === 'class') && isChatBody(el)) {
                    // ゲーム側がspan等のinline色を後から更新した場合もGMDT色を再適用。
                    // 既に適用済みの値ならsetGmdtInlineStyleは書き換えないためObserverは循環しない。
                    refreshGmdtHighlights(el);
                }
                // DOM監視にはstyle/classも含むが、翻訳キューへ渡すのは
                // 人間向け文章を保持する属性だけに限定する。
                if (TRANSLATABLE_ATTRIBUTES.has(attr) &&
                    !isExcluded(el) && (isChatBody(el) || isChatSender(el))) {
                    scheduleAttribute(el, attr);
                }
            }
        }
        if (refreshAllMentions) refreshMentionHighlights(document);
    });

    observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
            'title',
            'placeholder',
            'aria-label',
            'class',
            'style',
            'disabled'
        ]
    });

    // ========================================
    // 初回起動
    // ========================================

    ensurePatchNoteOriginalButtons(document);
    document.querySelectorAll(CONFIG.chatSenderSelector).forEach(styleGmdtSender);
    refreshChatTimestamps(document);
    refreshGmdtHighlights(document);
    markMentionClickTargets(document);
    refreshMentionHighlights(document);
    refreshLargeNumberDisplay(document);
    refreshReviveKeyLabel(document);
    updateShowButtonPosition();

    // タイトル画面の演出中に大量のDOM翻訳を始めると、ゲーム本体の起動処理と
    // 競合する場合がある。タイトル画面が非表示/DOMから消えた後、さらに3秒待って開始。
    // 初期DOMの生成が遅い環境では、最大10秒間タイトル画面の出現を待ってから判定する。
    function startTranslationAfterTitleScreen() {
        const waitStartedAt = Date.now();
        let titleScreenSeen = false;
        let titleScreenGoneAt = 0;
        const timer = setInterval(() => {
            if (translationStartupReady) {
                clearInterval(timer);
                return;
            }

            const titleScreen = document.querySelector('.sr-title-screen');
            let titleScreenVisible = false;
            if (titleScreen) {
                const style = getComputedStyle(titleScreen);
                const rect = titleScreen.getBoundingClientRect();
                titleScreenVisible = style.display !== 'none' &&
                    style.visibility !== 'hidden' &&
                    Number(style.opacity || 1) > 0.02 &&
                    rect.width > 0 && rect.height > 0;
            }

            if (titleScreenVisible) {
                titleScreenSeen = true;
                titleScreenGoneAt = 0;
                return;
            }

            // タイトル画面が確認できた場合は消失時点から3秒待つ。
            // タイトル画面が一度も生成されない特殊ケースは、初期化から10秒後を
            // 終了扱いとして同じく3秒待ち、翻訳が永久に停止しないようにする。
            if (!titleScreenSeen && Date.now() - waitStartedAt < 10000) return;
            if (!titleScreenGoneAt) titleScreenGoneAt = Date.now();
            if (Date.now() - titleScreenGoneAt < 3000) return;

            clearInterval(timer);
            translationStartupReady = true;
            scan(document.body);
            processQueue();
            updatePanel();
            console.log('[SpeakiRPG Translator] タイトル画面終了後の待機が完了したため翻訳を開始しました');
        }, 250);
    }
    startTranslationAfterTitleScreen();

    updatePanel();
    if (panelHidden) hideTranslatorPanel();

    console.log(
        `[SpeakiRPG Translator] Chrome v${chrome.runtime.getManifest().version} 起動完了`
    );

})();
