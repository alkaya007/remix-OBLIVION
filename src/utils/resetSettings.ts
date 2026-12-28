import { clearAllLocalGeminiKeys } from '../services/localKeyPool';
import {
  DYNAMIC_ATMOSPHERE_STORAGE_KEY,
  resetDynamicAtmosphereSetting
} from './bookPalette';
import { resetReaderTypography } from './readerTypography';
import { SYSTEM_BOX_STORAGE_KEY, resetSystemBoxSetting } from './systemBox';

const SETTINGS_STORAGE_KEYS = [
  'oblivion_reader_theme',
  DYNAMIC_ATMOSPHERE_STORAGE_KEY,
  SYSTEM_BOX_STORAGE_KEY,
  'oblivion_reader_typography_v1',
  'oblivion_library_sort_v1',
  'fenrir_reader_font_family',
  'fenrir_reader_font_size',
  'oblivion_recap_enabled',
  'oblivion_recap_intro_enabled',
  'oblivion_recap_cache_v1',
  'oblivion_recap_intro_cache_v1',
  'oblivion_auto_radar_startup',
  'oblivion_radar_links_v1',
  'oblivion_download_notifications',
  'fenrir_tts_rate',
  'fenrir_tts_voice',
  'fenrir_tts_pitch_profile',
  'oblivion_tts_headphone_protect',
  'oblivion_tts_volume_normalize',
  'oblivion_tts_dialogue_sep',
  'oblivion_tts_dialogue_voice',
  'oblivion_tts_notification_panel',
  'oblivion_tts_chapter_end_sleep_check',
  'oblivion_tts_chapter_end_chime',
  'oblivion_tts_auto_cache_next3',
  'oblivion_tts_shake_settings_v1',
  'fenrir_pronunciation_roman_v1',
  'oblivion_instant_translate_enabled',
  'oblivion_translation_selected_model_v2',
  'oblivion_translation_available_models_v2',
  'oblivion_library_view_mode',
  'oblivion_parallel_translate_view',
  'oblivion_auto_glossary_v1'
] as const;

const LOCAL_KEYS_STORAGE_KEY = 'oblivion_local_gemini_keys_v1';

/**
 * Resets reader/UI/TTS/cache settings in localStorage to clean defaults without touching
 * IndexedDB books or reading progress. Also clears local Gemini key cache if requested or malformed.
 */
export function resetAllAppSettings(options?: { clearApiKeys?: boolean }): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;

  for (const key of SETTINGS_STORAGE_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Ignore storage removal errors
    }
  }

  resetReaderTypography();
  resetDynamicAtmosphereSetting();
  resetSystemBoxSetting();

  try {
    if (options?.clearApiKeys) {
      clearAllLocalGeminiKeys();
      localStorage.removeItem(LOCAL_KEYS_STORAGE_KEY);
    } else {
      const raw = localStorage.getItem(LOCAL_KEYS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) {
          clearAllLocalGeminiKeys();
          localStorage.removeItem(LOCAL_KEYS_STORAGE_KEY);
        }
      }
    }
  } catch {
    try {
      clearAllLocalGeminiKeys();
      localStorage.removeItem(LOCAL_KEYS_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
}
