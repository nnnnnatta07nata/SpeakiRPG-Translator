/*
 * SpeakiRPG Translator - Optional GitHub updater
 *
 * このファイルは任意機能です。
 * service-worker.js の importScripts() は try/catch で保護されています。
 * github-updater.js を削除した場合、GitHub更新確認・通知・ダウンロード機能は
 * 読み込まれず、翻訳など通常機能には影響しません。
 *
 * 公開手順:
 * 1. GitHub Releases に v2.1.21 のようなタグを作成
 * 2. SpeakiRPG-Translator-v2.1.21.zip を Release asset として添付
 * 3. このファイル内のリポジトリ設定はユーザーのリポジトリに設定済み
 *
 * Chromeの解凍型拡張機能は自分自身のファイルを自動上書きできません。
 * ダウンロード後、利用者が展開フォルダを差し替えて chrome://extensions で再読み込みします。
 */
(() => {
    'use strict';

    const REPOSITORY = 'nnnnnatta07nata/SpeakiRPG-Translator';
    const RELEASES_API = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
    const RELEASES_PAGE = `https://github.com/${REPOSITORY}/releases/latest`;
    const CHECK_ALARM = 'speakirpg-github-update-check';
    const CHECK_INTERVAL_MINUTES = 360;
    const STORAGE_KEY = 'speakirpgLastGithubReleaseTag';
    let checking = false;

    function parseVersion(value) {
        const match = String(value || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
        return match ? match.slice(1).map(Number) : null;
    }

    function isNewer(remote, local) {
        const a = parseVersion(remote);
        const b = parseVersion(local);
        if (!a || !b) return false;
        for (let i = 0; i < 3; i++) {
            if (a[i] !== b[i]) return a[i] > b[i];
        }
        return false;
    }

    function getZipAsset(assets, releaseTag) {
        if (!Array.isArray(assets)) return null;
        const candidates = assets.filter(asset =>
            asset && typeof asset.name === 'string' && /\.zip$/i.test(asset.name) &&
            typeof asset.browser_download_url === 'string'
        );
        const expected = candidates.find(asset =>
            asset.name === `SpeakiRPG-Translator-${String(releaseTag || '').startsWith('v') ? String(releaseTag) : `v${releaseTag}`}.zip`
        );
        return expected || candidates.find(asset => /SpeakiRPG-Translator.*\.zip$/i.test(asset.name)) || candidates[0] || null;
    }

    async function checkLatestRelease() {
        if (checking) return;
        checking = true;
        try {
            const response = await fetch(RELEASES_API, {
                method: 'GET',
                headers: { 'Accept': 'application/vnd.github+json' },
                cache: 'no-store'
            });
            // 404 はまだReleaseが作成されていない正常な初期状態として扱う。
            if (response.status === 404) return;
            if (!response.ok) throw new Error(`GitHub API HTTP ${response.status}`);
            const release = await response.json();
            const tag = String(release?.tag_name || '').trim();
            const currentVersion = chrome.runtime.getManifest().version;
            if (!tag || release.draft === true || !isNewer(tag, currentVersion)) return;

            const asset = getZipAsset(release.assets, tag);
            const releaseUrl = typeof release.html_url === 'string' ? release.html_url : RELEASES_PAGE;
            const downloadUrl = asset?.browser_download_url || '';
            const releaseNotes = String(release.body || '').trim().slice(0, 1200);

            const stored = await chrome.storage.local.get({ [STORAGE_KEY]: '' });
            if (stored[STORAGE_KEY] === tag) return;

            const data = await chrome.storage.local.get({ speakirpgUpdateNotices: [] });
            const notices = Array.isArray(data.speakirpgUpdateNotices) ? data.speakirpgUpdateNotices : [];
            if (!notices.some(item => item && item.type === 'github-release' && item.version === tag)) {
                notices.unshift({
                    id: `github-release-${tag}`,
                    type: 'github-release',
                    version: tag,
                    title: `新しいバージョン ${tag} が公開されました`,
                    message: `現在のバージョンは ${currentVersion} です。${releaseNotes ? `\n${releaseNotes}` : '最新版を確認してください。'}`,
                    releaseUrl,
                    downloadUrl,
                    installedAt: new Date().toISOString(),
                    read: false
                });
                await chrome.storage.local.set({ speakirpgUpdateNotices: notices.slice(0, 20) });
            }
            await chrome.storage.local.set({ [STORAGE_KEY]: tag });
        } catch (error) {
            console.warn('[SpeakiRPG Translator] GitHub更新確認に失敗しました:', error?.message || error);
        } finally {
            checking = false;
        }
    }

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message?.type === 'SPEAKIRPG_CHECK_GITHUB_UPDATE') {
            checkLatestRelease().then(() => sendResponse({ ok: true })).catch(error => sendResponse({ ok: false, error: String(error) }));
            return true;
        }
        if (message?.type !== 'SPEAKIRPG_OPEN_GITHUB_UPDATE') return;
        const releaseUrl = String(message.releaseUrl || '');
        const downloadUrl = String(message.downloadUrl || '');
        const validReleaseUrl = releaseUrl.startsWith(`https://github.com/${REPOSITORY}/releases/`);
        const validDownloadUrl = downloadUrl.startsWith(`https://github.com/${REPOSITORY}/releases/download/`);
        if (validDownloadUrl) {
            chrome.downloads.download({
                url: downloadUrl,
                filename: `SpeakiRPG-Translator-${String(message.version || 'latest').replace(/[^\w.-]/g, '')}.zip`,
                conflictAction: 'uniquify',
                saveAs: true
            }, downloadId => {
                if (chrome.runtime.lastError) sendResponse({ ok: false, error: chrome.runtime.lastError.message });
                else sendResponse({ ok: true, downloadId });
            });
            return true;
        }
        if (validReleaseUrl) {
            chrome.tabs.create({ url: releaseUrl }, () => {
                if (chrome.runtime.lastError) sendResponse({ ok: false, error: chrome.runtime.lastError.message });
                else sendResponse({ ok: true });
            });
            return true;
        }
        sendResponse({ ok: false, error: '許可されていないGitHub URLです' });
        return false;
    });

    // 起動時と6時間ごとに確認。GitHubにReleaseがない場合は何も通知しない。
    chrome.runtime.onStartup.addListener(() => { checkLatestRelease(); });
    chrome.runtime.onInstalled.addListener(() => { checkLatestRelease(); });
    chrome.alarms.create(CHECK_ALARM, { periodInMinutes: CHECK_INTERVAL_MINUTES });
    chrome.alarms.onAlarm.addListener(alarm => {
        if (alarm?.name === CHECK_ALARM) checkLatestRelease();
    });
})();
