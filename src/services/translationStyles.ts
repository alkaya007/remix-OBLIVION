import type { TranslationStyleId } from '../types';

export interface TranslationStyleProfile {
  id: TranslationStyleId;
  label: string;
  shortLabel: string;
  description: string;
}

export const TRANSLATION_STYLE_PROFILES: TranslationStyleProfile[] = [
  {
    id: 'litrpg',
    label: 'LitRPG / Sistem',
    shortLabel: 'LitRPG / Sistem',
    description:
      'Oyun arayüzü bildirimlerini, köşeli parantez ([Seviye Atladın], [Durum]) mesajlarını ve yetenek açıklamalarını net, düzenli ve teknik bütünlüğüyle aktarır.'
  },
  {
    id: 'xianxia',
    label: 'Xianxia / Wuxia',
    shortLabel: 'Xianxia / Wuxia',
    description:
      'Resmi hitapları (Usta, Kıdemli, Tarikat vb.), klan adlarını ve gelişim aşamalarını koruyan akıcı, epik ve edebi Türkçe.'
  },
  {
    id: 'dark_fantasy',
    label: 'Karanlık Fantastik',
    shortLabel: 'Karanlık Fantastik',
    description:
      'Gotik, kasvetli ve tekinsiz atmosferi, kadim unvanları ve ağırbaşlı diyalog tonunu güçlü bir edebi Türkçeyle korur.'
  },
  {
    id: 'modern',
    label: 'Modern / Akıcı',
    shortLabel: 'Modern / Akıcı',
    description:
      'Karakter diyaloglarını ve anlatımı doğal, akıcı güncel konuşma Türkçesine uyarlar.'
  }
];

export const DEFAULT_TRANSLATION_STYLE: TranslationStyleId = 'litrpg';

export function isValidTranslationStyle(value: unknown): value is TranslationStyleId {
  return (
    value === 'litrpg' ||
    value === 'xianxia' ||
    value === 'dark_fantasy' ||
    value === 'modern'
  );
}

export function getTranslationStyleProfile(id?: TranslationStyleId | null): TranslationStyleProfile {
  return (
    TRANSLATION_STYLE_PROFILES.find((p) => p.id === id) ||
    TRANSLATION_STYLE_PROFILES[0]
  );
}
