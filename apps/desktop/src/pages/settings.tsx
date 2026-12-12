/**
 * Einstellungsseite.
 *
 * Konfigurationsseite fuer API-Keys, Locale und TTS-Einstellungen.
 *
 * @module pages/settings
 */

import React, { useState, useEffect, useCallback, FormEvent } from 'react';
import {
  getWebhookConfig,
  isValidWebhookUrl,
  saveWebhookConfig,
  WEBHOOK_STORAGE_KEYS,
} from '../lib/webhook/webhook-client';

/**
 * Verfuegbare Locale-Optionen.
 */
const LOCALE_OPTIONS = [
  { value: 'de-DE', label: 'Deutsch (Deutschland)' },
  { value: 'en-US', label: 'English (US)' },
];

/**
 * Verfuegbare TTS-Stimmenoptionen.
 */
const VOICE_OPTIONS = [
  { value: 'de-DE-Wavenet-A', label: 'Wavenet-A (Weiblich)' },
  { value: 'de-DE-Wavenet-B', label: 'Wavenet-B (Maennlich)' },
  { value: 'de-DE-Wavenet-C', label: 'Wavenet-C (Weiblich)' },
  { value: 'de-DE-Wavenet-D', label: 'Wavenet-D (Maennlich)' },
  { value: 'de-DE-Wavenet-E', label: 'Wavenet-E (Maennlich)' },
  { value: 'de-DE-Wavenet-F', label: 'Wavenet-F (Weiblich)' },
];

/**
 * Schluessel fuer `localStorage`.
 */
const STORAGE_KEYS = {
  apiKey: 'voiceinvoice_google_api_key',
  locale: 'voiceinvoice_locale',
  ttsVoice: 'voiceinvoice_tts_voice',
  ttsRate: 'voiceinvoice_tts_rate',
  n8nWebhookUrl: 'voiceinvoice_n8n_webhook_url',
};

/**
 * Einstellungsseite-Komponente.
 *
 * @returns {React.ReactElement} React-Komponente fuer die Einstellungsseite.
 */
export default function SettingsPage(): React.ReactElement {
  // Form state
  const [apiKey, setApiKey] = useState('');
  const [locale, setLocale] = useState('de-DE');
  const [ttsVoice, setTtsVoice] = useState('de-DE-Wavenet-C');
  const [ttsRate, setTtsRate] = useState(1.0);
  const [webhookError, setWebhookError] = useState('');
  const [webhookEnabled, setWebhookEnabled] = useState(false);
  const [backupUrl, setBackupUrl] = useState('');
  const [n8nWebhookUrl, setN8nWebhookUrl] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);

  // UI state
  const [isSaving, setIsSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'success' | 'error' | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [showResetDialog, setShowResetDialog] = useState(false);

  // Load saved settings on mount
  useEffect(() => {
    const savedApiKey = localStorage.getItem(STORAGE_KEYS.apiKey);
    const savedLocale = localStorage.getItem(STORAGE_KEYS.locale);
    const savedVoice = localStorage.getItem(STORAGE_KEYS.ttsVoice);
    const savedRate = localStorage.getItem(STORAGE_KEYS.ttsRate);
    const config = getWebhookConfig();
    setWebhookEnabled(config.enabled);
    setBackupUrl(config.backupUrl || '');
    const savedWebhook = config.url || localStorage.getItem(STORAGE_KEYS.n8nWebhookUrl);

    if (savedApiKey) setApiKey(savedApiKey);
    if (savedLocale) setLocale(savedLocale);
    if (savedVoice) setTtsVoice(savedVoice);
    if (savedRate) setTtsRate(parseFloat(savedRate));
    if (savedWebhook) setN8nWebhookUrl(savedWebhook);
  }, []);

  /**
   * Schaltet die Sichtbarkeit des API-Keys um (Maskierung ein/aus).
   *
   * @returns {void} Kein Rueckgabewert.
   */
  const toggleApiKeyVisibility = useCallback(() => {
    setShowApiKey((prev) => !prev);
  }, []);

  const validateWebhooks = useCallback(() => {
    const valid =
      !webhookEnabled ||
      (isValidWebhookUrl(n8nWebhookUrl) && (!backupUrl || isValidWebhookUrl(backupUrl)));
    setWebhookError(valid ? '' : 'Ungueltige Webhook URL');
    return valid;
  }, [webhookEnabled, n8nWebhookUrl, backupUrl]);

  /**
   * Validiert das Formular.
   *
   * @returns {boolean} `true`, wenn das Formular gueltig ist, sonst `false`.
   */
  const validateForm = useCallback((): boolean => {
    if (!apiKey.trim()) {
      setErrorMessage('API Key ist erforderlich');
      return false;
    }
    if (!validateWebhooks()) return false;
    setErrorMessage('');
    return true;
  }, [apiKey, validateWebhooks]);

  /**
   * Speichert die Einstellungen in `localStorage`.
   *
   * @returns {Promise<void>} Promise, die nach Abschluss des Speicherns aufgeloest wird.
   */
  const handleSave = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      setSaveStatus(null);

      if (!validateForm()) {
        return;
      }

      setIsSaving(true);

      try {
        localStorage.setItem(STORAGE_KEYS.apiKey, apiKey);
        localStorage.setItem(STORAGE_KEYS.locale, locale);
        localStorage.setItem(STORAGE_KEYS.ttsVoice, ttsVoice);
        localStorage.setItem(STORAGE_KEYS.ttsRate, ttsRate.toString());
        saveWebhookConfig({ enabled: webhookEnabled, url: n8nWebhookUrl, backupUrl });
        if (n8nWebhookUrl) {
          localStorage.setItem(STORAGE_KEYS.n8nWebhookUrl, n8nWebhookUrl);
        } else {
          localStorage.removeItem(STORAGE_KEYS.n8nWebhookUrl);
        }

        setSaveStatus('success');

        // Clear success message after 3 seconds
        setTimeout(() => {
          setSaveStatus(null);
        }, 3000);
      } catch (err) {
        setSaveStatus('error');
        setErrorMessage('Fehler beim Speichern der Einstellungen');
      } finally {
        setIsSaving(false);
      }
    },
    [apiKey, locale, ttsVoice, ttsRate, n8nWebhookUrl, webhookEnabled, backupUrl, validateForm]
  );

  /**
   * Oeffnet den Bestaetigungsdialog zum Zuruecksetzen.
   *
   * @returns {void} Kein Rueckgabewert.
   */
  const handleResetClick = useCallback(() => {
    setShowResetDialog(true);
  }, []);

  /**
   * Bricht das Zuruecksetzen ab und schliesst den Dialog.
   *
   * @returns {void} Kein Rueckgabewert.
   */
  const handleResetCancel = useCallback(() => {
    setShowResetDialog(false);
  }, []);

  /**
   * Bestaetigt das Zuruecksetzen und loescht alle gespeicherten Einstellungen.
   *
   * @returns {void} Kein Rueckgabewert.
   */
  const handleResetConfirm = useCallback(() => {
    localStorage.removeItem(STORAGE_KEYS.apiKey);
    localStorage.removeItem(STORAGE_KEYS.locale);
    localStorage.removeItem(STORAGE_KEYS.ttsVoice);
    localStorage.removeItem(STORAGE_KEYS.ttsRate);
    localStorage.removeItem(STORAGE_KEYS.n8nWebhookUrl);

    for (const key of Object.values(WEBHOOK_STORAGE_KEYS)) localStorage.removeItem(key);
    setWebhookError('');
    setWebhookEnabled(false);
    setBackupUrl('');
    // Reset form to defaults
    setApiKey('');
    setLocale('de-DE');
    setTtsVoice('de-DE-Wavenet-C');
    setTtsRate(1.0);
    setN8nWebhookUrl('');
    setShowResetDialog(false);
    setSaveStatus(null);
    setErrorMessage('');
  }, []);

  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-6">Einstellungen</h1>

      <form noValidate role="form" onSubmit={handleSave} className="space-y-8">
        {/* API Configuration Section */}
        <section role="group" aria-labelledby="api-section">
          <h2 id="api-section" className="text-lg font-medium text-gray-900 dark:text-white mb-4">
            API-Konfiguration
          </h2>
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6 space-y-4">
            <div>
              <label
                htmlFor="apiKey"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
              >
                Google AI API Key
              </label>
              <div className="relative">
                <input
                  type={showApiKey ? 'text' : 'password'}
                  id="apiKey"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="AIza..."
                  className="block w-full pr-10 rounded-md border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white shadow-sm focus:border-blue-500 focus:ring-blue-500"
                  aria-invalid={!!errorMessage}
                  aria-describedby={errorMessage ? 'apiKey-error' : undefined}
                />
                <button
                  type="button"
                  onClick={toggleApiKeyVisibility}
                  className="absolute inset-y-0 right-0 px-3 flex items-center text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300"
                >
                  {showApiKey ? 'Ausblenden' : 'Anzeigen'}
                </button>
              </div>
              {errorMessage && (
                <p id="apiKey-error" className="mt-1 text-sm text-red-600">
                  {errorMessage}
                </p>
              )}
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                Ihr API-Schluessel fuer Google Gemini und Cloud TTS
              </p>
            </div>
          </div>
        </section>

        {/* Integration Section */}
        <section role="group" aria-labelledby="integration-section">
          <h2
            id="integration-section"
            className="text-lg font-medium text-gray-900 dark:text-white mb-4"
          >
            Automatisierung &amp; Webhooks
          </h2>
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6 space-y-4">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={webhookEnabled}
                onChange={(e) => {
                  setWebhookEnabled(e.target.checked);
                  setWebhookError('');
                }}
              />
              Webhooks aktivieren
            </label>
            <div>
              <label
                htmlFor="n8nWebhookUrl"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
              >
                n8n Webhook URL
              </label>
              <input
                type="url"
                id="n8nWebhookUrl"
                disabled={!webhookEnabled}
                onBlur={validateWebhooks}
                value={n8nWebhookUrl}
                onChange={(e) => setN8nWebhookUrl(e.target.value)}
                placeholder="https://n8n.example.com/webhook/..."
                className="block w-full rounded-md border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white shadow-sm focus:border-blue-500 focus:ring-blue-500"
              />
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                URL fuer den n8n Webhook, an den Daten gesendet werden sollen
              </p>
            </div>
            <label className="block text-sm font-medium">
              Backup Webhook URL
              <input
                type="url"
                disabled={!webhookEnabled}
                onBlur={validateWebhooks}
                value={backupUrl}
                onChange={(e) => setBackupUrl(e.target.value)}
                className="mt-1 block w-full rounded-md border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white shadow-sm"
              />
            </label>
            {webhookError && <p role="alert">{webhookError}</p>}
          </div>
        </section>

        {/* Language Section */}
        <section role="group" aria-labelledby="language-section">
          <h2
            id="language-section"
            className="text-lg font-medium text-gray-900 dark:text-white mb-4"
          >
            Sprache
          </h2>
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6 space-y-4">
            <div>
              <label
                htmlFor="locale"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
              >
                Sprache/Region
              </label>
              <select
                id="locale"
                value={locale}
                onChange={(e) => setLocale(e.target.value)}
                className="block w-full rounded-md border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white shadow-sm focus:border-blue-500 focus:ring-blue-500"
              >
                {LOCALE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                Bestimmt Sprache fuer Transkription und UI
              </p>
            </div>
          </div>
        </section>

        {/* TTS Section */}
        <section role="group" aria-labelledby="tts-section">
          <h2 id="tts-section" className="text-lg font-medium text-gray-900 dark:text-white mb-4">
            Sprachausgabe (TTS)
          </h2>
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6 space-y-4">
            <div>
              <label
                htmlFor="ttsVoice"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
              >
                Stimme
              </label>
              <select
                id="ttsVoice"
                value={ttsVoice}
                onChange={(e) => setTtsVoice(e.target.value)}
                className="block w-full rounded-md border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white shadow-sm focus:border-blue-500 focus:ring-blue-500"
              >
                {VOICE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="ttsRate"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
              >
                Sprechgeschwindigkeit: {ttsRate.toFixed(1)}x
              </label>
              <input
                type="range"
                id="ttsRate"
                min="0.5"
                max="2.0"
                step="0.1"
                value={ttsRate}
                onChange={(e) => setTtsRate(parseFloat(e.target.value))}
                className="block w-full"
              />
              <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400">
                <span>Langsam (0.5x)</span>
                <span>Normal (1.0x)</span>
                <span>Schnell (2.0x)</span>
              </div>
            </div>
          </div>
        </section>

        {/* Save Status */}
        {saveStatus && (
          <div
            role="status"
            className={`p-4 rounded-md ${
              saveStatus === 'success'
                ? 'bg-green-50 text-green-800 dark:bg-green-900/50 dark:text-green-300'
                : 'bg-red-50 text-red-800 dark:bg-red-900/50 dark:text-red-300'
            }`}
          >
            {saveStatus === 'success' ? 'Einstellungen gespeichert!' : 'Fehler beim Speichern'}
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex justify-between">
          <button
            type="button"
            onClick={handleResetClick}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 dark:bg-gray-700 dark:text-gray-300 dark:border-gray-600 dark:hover:bg-gray-600"
          >
            Zuruecksetzen
          </button>
          <button
            type="submit"
            disabled={isSaving}
            className="px-4 py-2 text-sm font-medium text-white bg-blue-600 border border-transparent rounded-md hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSaving ? 'Speichert...' : 'Speichern'}
          </button>
        </div>
      </form>

      {/* Reset Confirmation Dialog */}
      {showResetDialog && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-dialog-title"
        >
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xl p-6 max-w-sm w-full mx-4">
            <h3
              id="reset-dialog-title"
              className="text-lg font-medium text-gray-900 dark:text-white mb-4"
            >
              Zuruecksetzen bestaetigen
            </h3>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">
              Moechten Sie alle Einstellungen auf die Standardwerte zuruecksetzen? Diese Aktion kann
              nicht rueckgaengig gemacht werden.
            </p>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={handleResetCancel}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 dark:bg-gray-700 dark:text-gray-300 dark:border-gray-600 dark:hover:bg-gray-600"
              >
                Abbrechen
              </button>
              <button
                type="button"
                onClick={handleResetConfirm}
                className="px-4 py-2 text-sm font-medium text-white bg-red-600 border border-transparent rounded-md hover:bg-red-700"
              >
                Ja, zuruecksetzen
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
