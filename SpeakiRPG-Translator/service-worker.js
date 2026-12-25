'use strict';

// 任意のGitHub更新機能。github-updater.js が存在するときだけ読み込む。
// ファイルが削除・未同梱でも例外をここで処理し、翻訳用Service Workerを停止させない。
try {
    importScripts('github-updater.js');
} catch (error) {
    console.info('[SpeakiRPG Translator] GitHub更新機能は無効です（github-updater.js がありません）。');
}

const API_URL = 'https://translate.googleapis.com/translate_a/single';
const FALLBACK_API_URL = 'https://api.mymemory.translated.net/get';
const ALLOWED_LANGUAGES = new Set(['ja', 'en', 'es', 'pt', 'ko', 'zh-CN', 'zh-TW']);

const ALLOWED_SOURCE_LANGUAGES = new Set(['auto', 'en', 'es', 'pt', 'ko', 'ja', 'zh-CN', 'zh-TW']);
const MAX_TRANSLATION_TEXT_LENGTH = 1500;

// 翻訳要求は対象ゲームのタブから送られたものだけ受け付ける。
// Webページ自身や別サイトからのメッセージによるAPI利用を抑止する。
function isTrustedTranslationSender(sender) {
    if (!sender || sender.id !== chrome.runtime.id || !sender.url) return false;
    try {
        const url = new URL(sender.url);
        return url.origin === 'https://speakirpg.overture.io.kr'
            && /^https:\/\/speakirpg\.overture\.io\.kr\//i.test(sender.url)
            && Number.isInteger(sender.tab?.id);
    } catch (_) {
        return false;
    }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type !== 'SPEAKIRPG_TRANSLATE') return;
    if (!isTrustedTranslationSender(sender)) {
        sendResponse({ ok: false, error: '許可されていない送信元です' });
        return;
    }

    const text = typeof message.text === 'string' ? message.text : '';
    const targetLanguage = ALLOWED_LANGUAGES.has(message.targetLanguage)
        ? message.targetLanguage
        : 'ja';
    const sourceLanguage = ALLOWED_SOURCE_LANGUAGES.has(message.sourceLanguage)
        ? message.sourceLanguage
        : 'auto';

    if (!text.trim() || text.length > MAX_TRANSLATION_TEXT_LENGTH) {
        sendResponse({ ok: false, error: '翻訳する文章が空、または長すぎます' });
        return;
    }

    const url = new URL(API_URL);
    url.search = new URLSearchParams({
        client: 'gtx',
        sl: sourceLanguage,
        tl: targetLanguage,
        dt: 't',
        q: text
    }).toString();

    fetch(url.toString(), { method: 'GET' })
        .then(async response => {
            if (!response.ok) throw new Error(`Google翻訳 HTTP ${response.status}`);
            return response.json();
        })
        .then(data => {
            if (!Array.isArray(data?.[0])) throw new Error('Google翻訳の応答形式が不正です');
            const result = data[0].map(item => item?.[0] || '').join('');
            if (!result) throw new Error('Google翻訳の結果が空です');
            const detectedSourceLanguage = typeof data[2] === 'string' ? data[2] : '';
            sendResponse({ ok: true, result, targetLanguage, sourceLanguage: detectedSourceLanguage || sourceLanguage, provider: 'google' });
        })
        .catch(async googleError => {
            try {
                // Googleがアクセス制限ページへ転送した場合はMyMemoryへ切り替える。
                const sourceLanguage = detectSourceLanguage(text, targetLanguage);
                const fallbackUrl = new URL(FALLBACK_API_URL);
                fallbackUrl.search = new URLSearchParams({
                    q: text,
                    langpair: `${sourceLanguage}|${targetLanguage}`
                }).toString();
                const fallbackResponse = await fetch(fallbackUrl.toString(), { method: 'GET' });
                if (!fallbackResponse.ok) throw new Error(`予備翻訳 HTTP ${fallbackResponse.status}`);
                const fallbackData = await fallbackResponse.json();
                const result = fallbackData?.responseData?.translatedText;
                if (fallbackData?.responseStatus !== 200 || typeof result !== 'string' || !result.trim()) {
                    throw new Error(fallbackData?.responseDetails || '予備翻訳の結果を取得できません');
                }
                sendResponse({ ok: true, result: decodeHtmlEntities(result), targetLanguage, sourceLanguage, provider: 'mymemory', fallback: true });
            } catch (fallbackError) {
                sendResponse({
                    ok: false,
                    error: `Google翻訳が制限され、予備翻訳にも失敗しました。Google: ${googleError?.message || '通信エラー'} / 予備: ${fallbackError?.message || '通信エラー'}`
                });
            }
        });

    return true;
});


function detectSourceLanguage(text, targetLanguage) {
    if (targetLanguage !== 'ja' && /[ぁ-ゟ゠-ヿ]/u.test(text)) return 'ja';
    if (/[\uAC00-\uD7AF]/u.test(text)) return 'ko';
    if (/[\u4E00-\u9FFF]/u.test(text)) return 'zh-CN';
    // ポルトガル語を先に判定。ã/õ/ç や você/não/também 等をスペイン語と誤認しない。
    if (/[ãõç]/iu.test(text) || /\b(olá|ola|obrigado|obrigada|você|voces|vocês|não|nao|também|tambem|estou|estão|somos|bom dia|boa noite|tudo bem|português|portugues)\b/iu.test(text)) return 'pt';
    if (/[áéíóúüñ¿¡]/iu.test(text) || /\b(hola|gracias|por favor|porque|estás|estoy|amigo|amiga|también|bueno|buena|español|espanol)\b/iu.test(text)) return 'es';
    if (/[\u0400-\u04FF]/u.test(text)) return 'ru';
    if (/[\u0600-\u06FF]/u.test(text)) return 'ar';
    if (/[\u0E00-\u0E7F]/u.test(text)) return 'th';
    return 'en';
}

function decodeHtmlEntities(value) {
    return value
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
        .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}


// インストール/更新時にManifestのバージョンを記録し、更新時だけ郵便箱通知を作成する。
chrome.runtime.onInstalled.addListener(details => {
    const currentVersion = chrome.runtime.getManifest().version;

    chrome.storage.local.get({
        speakirpgInstalledVersion: '',
        speakirpgUpdateNotices: []
    }, result => {
        if (chrome.runtime.lastError) {
            console.warn('[SpeakiRPG Translator] 更新バージョン情報を読み込めませんでした:', chrome.runtime.lastError.message);
            return;
        }

        const storedPreviousVersion = String(result.speakirpgInstalledVersion || '').trim();
        const previousVersion = String(details.previousVersion || storedPreviousVersion || '不明').trim();
        const notices = Array.isArray(result.speakirpgUpdateNotices)
            ? result.speakirpgUpdateNotices.filter(item => item && typeof item === 'object')
            : [];

        // 初回インストールでは通知しない。同じバージョンの通知も重複作成しない。
        if (
            details.reason === 'update' &&
            previousVersion !== currentVersion &&
            !notices.some(item => String(item.version || '') === currentVersion)
        ) {
            notices.push({
                id: `update-${currentVersion}`,
                version: currentVersion,
                previousVersion,
                title: 'SpeakiRPG Translator を更新しました！',
                message: `バージョン ${previousVersion} から ${currentVersion} に更新されました。`,
                installedAt: new Date().toISOString(),
                read: false
            });
        }

        chrome.storage.local.set({
            speakirpgInstalledVersion: currentVersion,
            speakirpgUpdateNotices: notices.slice(-10)
        }, () => {
            if (chrome.runtime.lastError) {
                console.warn('[SpeakiRPG Translator] 更新通知を保存できませんでした:', chrome.runtime.lastError.message);
            }
        });
    });
});
