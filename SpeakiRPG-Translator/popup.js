'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const versionElement = document.getElementById('version');
  const brandVersionElement = document.getElementById('brand-version');
  const colorInput = document.getElementById('mention-color');
  const colorValue = document.getElementById('mention-color-value');
  const status = document.getElementById('save-status');
  const numberToggle = document.getElementById('convert-large-numbers');
  const gmdtSendersInput = document.getElementById('gmdt-bold-senders');
  const gmdtStatus = document.getElementById('gmdt-save-status');
  const gmdtSettingSection = document.getElementById('gmdt-setting-section');
  const dictionarySettingSection = document.getElementById('dictionary-setting-section');
  const chunkSettingSection = document.getElementById('outgoing-chunk-setting');
  const chunkLimitInput = document.getElementById('outgoing-chunk-limit');
  const chunkStatus = document.getElementById('outgoing-chunk-status');
  const bgmVolumeInput = document.getElementById('bgm-volume');
  const bgmVolumeValue = document.getElementById('bgm-volume-value');
  const sfxVolumeInput = document.getElementById('sfx-volume');
  const sfxVolumeValue = document.getElementById('sfx-volume-value');
  const clickInfoSection = document.getElementById('click-info-setting');
  const clickInfoContent = document.getElementById('click-info-content');

  try {
    const version = chrome.runtime.getManifest().version;
    if (version) {
      versionElement.textContent = `v${version}`;
      if (brandVersionElement) brandVersionElement.textContent = `v${version}`;
    }
  } catch (_) {}

  const DEFAULT_COLOR = '#ffcc00';
  if (!chrome?.storage?.local) {
    status.textContent = '保存機能を利用できません。拡張機能を再読み込みしてください。';
    return;
  }
  let colorEdited = false;
  let numberEdited = false;
  let gmdtEdited = false;
  chrome.storage.local.get({ convertLargeNumbers: true }, result => {
    if (!chrome.runtime.lastError && !numberEdited) numberToggle.checked = result.convertLargeNumbers !== false;
  });
  numberToggle.addEventListener('change', () => {
    numberEdited = true;
    chrome.storage.local.set({ convertLargeNumbers: numberToggle.checked }, () => {
    });
  });
  const DEFAULT_GMDT_SENDERS = ['GMDT', 'shimy', 'natta07nata', '다케존'];
  const formatGmdtSenders = value => Array.isArray(value) ? value.join('\n') : DEFAULT_GMDT_SENDERS.join('\n');
  const updatePermissionSettingVisibility = allowed => {
    const visible = allowed === true;
    for (const section of [gmdtSettingSection, dictionarySettingSection, chunkSettingSection]) {
      if (!section) continue;
      section.hidden = !visible;
      section.setAttribute('aria-hidden', visible ? 'false' : 'true');
    }
  };
  chrome.storage.local.get({ gmdtBoldSenders: DEFAULT_GMDT_SENDERS, gmdtSettingsVisible: false }, result => {
    updatePermissionSettingVisibility(result.gmdtSettingsVisible);
    if (clickInfoSection) {
      const visible = result.gmdtSettingsVisible === true;
      clickInfoSection.hidden = !visible;
      clickInfoSection.setAttribute('aria-hidden', visible ? 'false' : 'true');
    }
    if (chrome.runtime.lastError) {
      gmdtStatus.textContent = '読み込みに失敗しました';
      return;
    }
    if (!gmdtEdited) gmdtSendersInput.value = formatGmdtSenders(result.gmdtBoldSenders);
  });
  let gmdtSaveTimer = 0;
  const saveGmdtSenders = () => {
    gmdtEdited = true;
    const names = [...new Set(gmdtSendersInput.value.split(/[\r\n,;、]+/).map(v => v.trim()).filter(Boolean))];
    gmdtStatus.textContent = '保存中…';
    chrome.storage.local.set({ gmdtBoldSenders: names }, () => {
      gmdtStatus.textContent = chrome.runtime.lastError ? '保存に失敗しました' : `保存しました（${names.length}名）`;
    });
  };
  gmdtSendersInput.addEventListener('change', saveGmdtSenders);
  chrome.storage.local.get({ mentionHighlightColor: DEFAULT_COLOR }, result => {
    if (chrome.runtime.lastError) {
      status.textContent = '設定を読み込めませんでした';
      return;
    }
    const color = /^#[0-9a-f]{6}$/i.test(result.mentionHighlightColor) ? result.mentionHighlightColor : DEFAULT_COLOR;
    if (!colorEdited) {
      colorInput.value = color;
      colorValue.textContent = color;
    }
  });
  const saveColor = () => {
    colorEdited = true;
    const color = colorInput.value;
    colorValue.textContent = color;
    status.textContent = '保存中…';
    chrome.storage.local.set({ mentionHighlightColor: color }, () => {
      status.textContent = chrome.runtime.lastError ? '保存に失敗しました。拡張機能を再読み込みしてください。' : '保存しました';
    });
  };
  colorInput.addEventListener('input', saveColor);
  colorInput.addEventListener('change', saveColor);

  // v2.0.0: 設定JSONとは独立した言語別辞書インポート。
  const dictionaryImportConfig = [
    { language: 'ko', inputId: 'dictionary-ko-file', statusId: 'dictionary-ko-status', storageKey: 'speakirpgDictionaryKoJa', label: '韓国語辞書' },
    { language: 'en', inputId: 'dictionary-en-file', statusId: 'dictionary-en-status', storageKey: 'speakirpgDictionaryEnJa', label: '英語辞書' }
  ];
  for (const config of dictionaryImportConfig) {
    const fileInput = document.getElementById(config.inputId);
    const message = document.getElementById(config.statusId);
    if (!fileInput || !message) continue;
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      message.textContent = '権限を確認中…';
      try {
        const permissionState = await chrome.storage.local.get('gmdtSettingsVisible');
        if (permissionState.gmdtSettingsVisible !== true) {
          updatePermissionSettingVisibility(false);
          throw new Error('コマンド権限を持つ場合のみインポートできます');
        }
        updatePermissionSettingVisibility(true);
        message.textContent = '検証中…';
        if (file.size > 2 * 1024 * 1024) throw new Error('ファイルサイズは2MB以下にしてください');
        const parsed = JSON.parse(await file.text());
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('JSONの最上位はオブジェクトにしてください');
        if (typeof parsed.version !== 'string' || !parsed.version.trim()) throw new Error('version がありません');
        if (parsed.language !== config.language) throw new Error(`language は "${config.language}" にしてください`);
        if (parsed.targetLanguage !== 'ja') throw new Error('targetLanguage は "ja" にしてください');
        if (!parsed.terms || typeof parsed.terms !== 'object' || Array.isArray(parsed.terms)) throw new Error('terms オブジェクトがありません');
        const incoming = Object.entries(parsed.terms);
        if (!incoming.length || incoming.length > 5000) throw new Error('terms は1〜5000件にしてください');
        for (const [source, target] of incoming) {
          if (typeof source !== 'string' || typeof target !== 'string' || !source.trim() || !target.trim()) throw new Error('用語と訳は空でない文字列にしてください');
          if (source.length > 100 || target.length > 100) throw new Error('用語・訳はそれぞれ100文字以内にしてください');
        }
        const currentResult = await chrome.storage.local.get(config.storageKey);
        const current = currentResult[config.storageKey];
        const existingTerms = current?.language === config.language && current?.targetLanguage === 'ja' && current?.terms && typeof current.terms === 'object' && !Array.isArray(current.terms) ? current.terms : {};
        const mergedTerms = Object.assign({}, existingTerms, parsed.terms);
        const dictionary = {
          version: '2.0.0',
          language: config.language,
          targetLanguage: 'ja',
          description: String(parsed.description || `SpeakiRPG ${config.language} game dictionary`),
          terms: mergedTerms,
          termCount: Object.keys(mergedTerms).length,
          importedAt: new Date().toISOString()
        };
        await chrome.storage.local.set({ [config.storageKey]: dictionary });
        message.textContent = `読み込み成功：${incoming.length}件を追加・更新（合計${Object.keys(mergedTerms).length}件）`;
        message.style.color = '#16804a';
      } catch (error) {
        message.textContent = `読み込み失敗：${error?.message || '不明なエラー'}`;
        message.style.color = '#b42318';
      } finally {
        fileInput.value = '';
      }
    });
  }


  const validColor = value => /^#[0-9a-f]{6}$/i.test(String(value || ''));
  chrome.storage.local.get({
    speakirpgOutgoingChunkLimit: 250,
    speakirpgBgmVolume: 50,
    speakirpgSfxVolume: 50,
    speakirpgGameVolume: 50,
    speakirpgClickHistory: []
  }, result => {
    const limit = Number(result.speakirpgOutgoingChunkLimit);
    chunkLimitInput.value = Number.isSafeInteger(limit) && limit >= 50 && limit <= 2000 ? limit : 250;
    const bgm = Number(result.speakirpgBgmVolume ?? result.speakirpgGameVolume ?? 50);
    const sfx = Number(result.speakirpgSfxVolume ?? result.speakirpgGameVolume ?? 50);
    bgmVolumeInput.value = Number.isFinite(bgm) ? Math.max(0, Math.min(100, bgm)) : 50;
    sfxVolumeInput.value = Number.isFinite(sfx) ? Math.max(0, Math.min(100, sfx)) : 50;
    bgmVolumeValue.textContent = bgmVolumeInput.value;
    sfxVolumeValue.textContent = sfxVolumeInput.value;
    if (clickInfoContent && Array.isArray(result.speakirpgClickHistory) && result.speakirpgClickHistory.length) {
      clickInfoContent.textContent = `クリック情報（最新12件）\n${result.speakirpgClickHistory.join('\n')}`;
    }
  });
  chunkLimitInput.addEventListener('change', () => {
    const value = Number(chunkLimitInput.value);
    if (!Number.isSafeInteger(value) || value < 50 || value > 2000) {
      chunkStatus.textContent = '50〜2000の整数を入力してください'; return;
    }
    chrome.storage.local.set({ speakirpgOutgoingChunkLimit: value }, () => {
      chunkStatus.textContent = chrome.runtime.lastError ? '保存に失敗しました' : `保存しました（${value}文字）`;
    });
  });
  // 表示はドラッグ中も追従するが、storage同期は指を離した時だけ行う。
  // 連続保存によるゲーム側スライダーの往復・音量の揺れを防止。
  bgmVolumeInput.addEventListener('input', () => {
    bgmVolumeValue.textContent = bgmVolumeInput.value;
  });
  bgmVolumeInput.addEventListener('change', () => {
    chrome.storage.local.set({ speakirpgBgmVolume: Number(bgmVolumeInput.value) });
  });
  sfxVolumeInput.addEventListener('input', () => {
    sfxVolumeValue.textContent = sfxVolumeInput.value;
  });
  sfxVolumeInput.addEventListener('change', () => {
    chrome.storage.local.set({ speakirpgSfxVolume: Number(sfxVolumeInput.value) });
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.gmdtSettingsVisible) {
      updatePermissionSettingVisibility(changes.gmdtSettingsVisible.newValue);
    }
    if (area === 'local' && changes.convertLargeNumbers && document.activeElement !== numberToggle && !numberEdited) {
      numberToggle.checked = changes.convertLargeNumbers.newValue !== false;
    }
    if (area === 'local' && changes.gmdtBoldSenders && document.activeElement !== gmdtSendersInput && !gmdtEdited) {
      gmdtSendersInput.value = formatGmdtSenders(changes.gmdtBoldSenders.newValue);
    }
    if (area === 'local' && changes.speakirpgOutgoingChunkLimit && document.activeElement !== chunkLimitInput) {
      chunkLimitInput.value = changes.speakirpgOutgoingChunkLimit.newValue;
    }
    if (area === 'local' && changes.speakirpgBgmVolume && document.activeElement !== bgmVolumeInput) {
      bgmVolumeInput.value = changes.speakirpgBgmVolume.newValue;
      bgmVolumeValue.textContent = bgmVolumeInput.value;
    }
    if (area === 'local' && changes.speakirpgSfxVolume && document.activeElement !== sfxVolumeInput) {
      sfxVolumeInput.value = changes.speakirpgSfxVolume.newValue;
      sfxVolumeValue.textContent = sfxVolumeInput.value;
    }
    if (area === 'local' && changes.speakirpgClickHistory && clickInfoContent) {
      clickInfoContent.textContent = `クリック情報（最新12件）\n${(changes.speakirpgClickHistory.newValue || []).join('\n') || 'クリック情報：待機中...'}`;
    }
    if (area === 'local' && changes.gmdtSettingsVisible) {
      const visible = changes.gmdtSettingsVisible.newValue === true;
      clickInfoSection.hidden = !visible;
      clickInfoSection.setAttribute('aria-hidden', visible ? 'false' : 'true');
    }
    if (area === 'local' && changes.mentionHighlightColor && document.activeElement !== colorInput) {
      const color = changes.mentionHighlightColor.newValue;
      if (/^#[0-9a-f]{6}$/i.test(color || '')) {
        colorInput.value = color;
        colorValue.textContent = color;
      }
    }
  });
});
